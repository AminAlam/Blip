// Draws the README's composed pictures (tools/media_story.py) with Core Graphics and Apple's own fonts
// and symbols: one JSON object a line on stdin, one PNG each.
//
//   {"out": path, "size": [w, h], "corner": r, "draw": [op, ...]}
//
// Pixels, y down. With "corner", everything outside the rounded corners is transparent. The ops:
//   {"image": path, "at": [x, y, w, h], "from": [x, y, w, h], "round": r, "alpha": a}
//        "from" is the part of the picture to use; a height of 0 in "at" keeps its proportions
//   {"rect": [x, y, w, h], "round": r, "fill": c | [c, c], "stroke": c, "line": w, "shadow": {"c", "blur", "dy"}}
//        two fills are a gradient, top to bottom; "glow": [c, c] one from the middle out
//   {"ellipse": [x, y, w, h], "fill": c, "stroke": c, "line": w}
//   {"text": s, "at": [x, y], "font": size, "weight": w, "design": d, "color": c, "align": "center"|"right",
//        "track": t, "width": w, "lines": n, "leading": l}             (y is the top of the first line)
//   {"symbol": name, "at": [x, y], "font": size, "weight": w, "color": c}   (its middle)
//   {"path": [[x, y], ...], "stroke": c, "line": w, "dash": [a, b], "curve": true}
//   {"group": [op, ...], "move": [x, y], "scale": s, "about": [x, y], "turn": degrees, "alpha": a, "clip": [x, y, w, h, r]}
// Colours are [r, g, b] or [r, g, b, a], 0 to 1. Pictures are kept between lines, the newest few.
import AppKit

typealias Op = [String: Any]
func n(_ v: Any?, _ d: CGFloat = 0) -> CGFloat { (v as? NSNumber).map { CGFloat(truncating: $0) } ?? d }
func ns(_ v: Any?) -> [CGFloat] { (v as? [NSNumber])?.map { CGFloat(truncating: $0) } ?? [] }
func color(_ v: Any?) -> NSColor? {
  let c = ns(v)
  return c.count >= 3 ? NSColor(srgbRed: c[0], green: c[1], blue: c[2], alpha: c.count > 3 ? c[3] : 1) : nil
}
func rect(_ v: Any?) -> NSRect { let r = ns(v); return NSRect(x: r[0], y: r[1], width: r[2], height: r[3]) }
let space = CGColorSpace(name: CGColorSpace.sRGB)!

/// The continuous corners of Apple's own shapes, a little softer than an arc.
func rounded(_ r: NSRect, _ q: CGFloat) -> CGPath {
  q > 0 ? CGPath(roundedRect: r, cornerWidth: min(q, r.width / 2), cornerHeight: min(q, r.height / 2), transform: nil) : CGPath(rect: r, transform: nil)
}

var kept: [(String, CGImage)] = []
func picture(_ path: String) -> CGImage {
  if let i = kept.firstIndex(where: { $0.0 == path }) { return kept[i].1 }
  guard let s = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
        let img = CGImageSourceCreateImageAtIndex(s, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary) else {
    fputs("no picture at \(path)\n", stderr); exit(1)
  }
  kept.append((path, img))
  if kept.count > 8 { kept.removeFirst() }
  return img
}

let weights: [String: NSFont.Weight] = ["regular": .regular, "medium": .medium, "semibold": .semibold, "bold": .bold, "heavy": .heavy, "light": .light, "thin": .thin]
func font(_ o: Op) -> NSFont {
  let size = n(o["font"], 16), w = weights[o["weight"] as? String ?? "regular"]!
  var f = NSFont.systemFont(ofSize: size, weight: w)
  let design: NSFontDescriptor.SystemDesign? = ["rounded": .rounded, "mono": .monospaced, "serif": .serif][o["design"] as? String ?? ""]
  if let design, let d = f.fontDescriptor.withDesign(design) { f = NSFont(descriptor: d, size: size)! }
  if o["digits"] as? Bool == true {
    let d = f.fontDescriptor.addingAttributes([.featureSettings: [[NSFontDescriptor.FeatureKey.typeIdentifier: kNumberSpacingType,
                                                                   NSFontDescriptor.FeatureKey.selectorIdentifier: kMonospacedNumbersSelector]]])
    f = NSFont(descriptor: d, size: size)!
  }
  return f
}

func text(_ o: Op) {
  let p = NSMutableParagraphStyle()
  let align = o["align"] as? String
  p.alignment = align == "center" ? .center : align == "right" ? .right : .left
  if let l = o["leading"] { p.minimumLineHeight = n(l); p.maximumLineHeight = n(l) }
  let runs: [Op] = (o["text"] as? String).map { [["text": $0]] } ?? (o["text"] as? [Op] ?? [])
  let s = NSMutableAttributedString()
  for r in runs {
    let m = o.merging(r) { $1 }
    s.append(NSAttributedString(string: m["text"] as! String, attributes: [
      .font: font(m), .foregroundColor: color(m["color"]) ?? .black, .kern: n(m["track"]), .paragraphStyle: p]))
  }
  let at = ns(o["at"])
  if let w = o["width"] {   // wraps; the box starts at x whatever the alignment
    s.draw(with: NSRect(x: at[0], y: at[1], width: n(w), height: 10000), options: [.usesLineFragmentOrigin])
  } else {
    let w = s.size().width
    s.draw(at: NSPoint(x: at[0] - (align == "center" ? w / 2 : align == "right" ? w : 0), y: at[1]))
  }
}

func run(_ ops: [Op], _ c: CGContext) {
  for o in ops {
    c.saveGState()
    defer { c.restoreGState() }
    if let a = o["alpha"], o["group"] == nil { c.setAlpha(n(a, 1)) }
    if let s = o["shadow"] as? Op {
      c.setShadow(offset: CGSize(width: 0, height: -n(s["dy"])), blur: n(s["blur"]), color: (color(s["c"]) ?? .black).cgColor)
    }
    if let path = o["image"] as? String {
      var img = picture(path)
      if o["from"] != nil { img = img.cropping(to: rect(o["from"]))! }
      var r = rect(o["at"])
      if r.height == 0 { r.size.height = r.width * CGFloat(img.height) / CGFloat(img.width) }
      if let q = o["round"] { c.addPath(rounded(r, n(q))); c.clip() }
      c.interpolationQuality = img.width == Int(r.width) && abs(abs(c.ctm.a) - 1) < 0.001 ? .none : .high   // pixel for pixel
      c.translateBy(x: r.minX, y: r.maxY)
      c.scaleBy(x: 1, y: -1)
      c.draw(img, in: CGRect(origin: .zero, size: r.size))
    } else if o["rect"] != nil || o["ellipse"] != nil {
      let r = rect(o["rect"] ?? o["ellipse"])
      let p = o["rect"] != nil ? rounded(r, n(o["round"])) : CGPath(ellipseIn: r, transform: nil)
      if let f = color(o["fill"]) { c.setFillColor(f.cgColor); c.addPath(p); c.fillPath() }
      if let g = (o["fill"] as? [Any])?.compactMap({ color($0) }), g.count >= 2 {
        c.addPath(p); c.clip()
        c.drawLinearGradient(CGGradient(colorsSpace: space, colors: g.map(\.cgColor) as CFArray, locations: nil)!,
                             start: CGPoint(x: r.midX, y: r.minY), end: CGPoint(x: r.midX, y: r.maxY), options: [])
      }
      if let g = (o["glow"] as? [Any])?.compactMap({ color($0) }), g.count >= 2 {
        c.addPath(p); c.clip()
        c.translateBy(x: r.midX, y: r.midY); c.scaleBy(x: 1, y: r.height / r.width)
        c.drawRadialGradient(CGGradient(colorsSpace: space, colors: g.map(\.cgColor) as CFArray, locations: nil)!,
                             startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: r.width / 2, options: [])
      }
      if let s = color(o["stroke"]) { c.setStrokeColor(s.cgColor); c.setLineWidth(n(o["line"], 1)); c.addPath(p); c.strokePath() }
    } else if o["text"] != nil {
      text(o)
    } else if let name = o["symbol"] as? String {
      let conf = NSImage.SymbolConfiguration(pointSize: n(o["font"], 16), weight: weights[o["weight"] as? String ?? "regular"]!)
      guard let img = NSImage(systemSymbolName: name, accessibilityDescription: nil)?.withSymbolConfiguration(conf) else { continue }
      let at = ns(o["at"]), size = img.size
      let tinted = NSImage(size: size, flipped: false) { r in
        img.draw(in: r); (color(o["color"]) ?? .black).set(); r.fill(using: .sourceAtop); return true
      }
      tinted.draw(in: NSRect(x: at[0] - size.width / 2, y: at[1] - size.height / 2, width: size.width, height: size.height),
                  from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    } else if let pts = (o["path"] as? [Any])?.map({ ns($0) }), pts.count > 1 {
      let at = pts.map { CGPoint(x: $0[0], y: $0[1]) }
      c.move(to: at[0])
      if o["curve"] as? Bool == true, at.count == 4 { c.addCurve(to: at[3], control1: at[1], control2: at[2]) }
      else { for p in at.dropFirst() { c.addLine(to: p) } }
      c.setLineCap(.round); c.setLineJoin(.round)
      if let d = o["dash"] { c.setLineDash(phase: n(o["phase"]), lengths: ns(d)) }
      c.setLineWidth(n(o["line"], 1))
      c.setStrokeColor((color(o["stroke"]) ?? .black).cgColor)
      c.strokePath()
    } else if let g = o["group"] as? [Op] {
      let about = o["about"] != nil ? ns(o["about"]) : [0, 0]
      if let m = o["move"] { c.translateBy(x: ns(m)[0], y: ns(m)[1]) }
      c.translateBy(x: about[0], y: about[1])
      if let t = o["turn"] { c.rotate(by: n(t) * .pi / 180) }
      if let s = o["scale"] { c.scaleBy(x: n(s, 1), y: n(s, 1)) }
      c.translateBy(x: -about[0], y: -about[1])
      if let k = o["clip"] { let r = ns(k); c.addPath(rounded(NSRect(x: r[0], y: r[1], width: r[2], height: r[3]), r.count > 4 ? r[4] : 0)); c.clip() }
      let a = n(o["alpha"], 1)
      if a < 1 { c.setAlpha(a); c.beginTransparencyLayer(auxiliaryInfo: nil) }
      run(g, c)
      if a < 1 { c.endTransparencyLayer() }
    }
  }
}

while let line = readLine() {
  autoreleasepool {
    let o = try! JSONSerialization.jsonObject(with: Data(line.utf8)) as! Op
    let size = ns(o["size"]), w = Int(size[0]), h = Int(size[1])
    let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.translateBy(x: 0, y: CGFloat(h))
    c.scaleBy(x: 1, y: -1)
    NSGraphicsContext.current = NSGraphicsContext(cgContext: c, flipped: true)
    if let q = o["corner"], n(q) > 0 { c.addPath(rounded(NSRect(x: 0, y: 0, width: w, height: h), n(q))); c.clip() }
    run(o["draw"] as! [Op], c)
    let d = CGImageDestinationCreateWithURL(URL(fileURLWithPath: o["out"] as! String) as CFURL, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(d, c.makeImage()!, nil)
    CGImageDestinationFinalize(d)
  }
}
