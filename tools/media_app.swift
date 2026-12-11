// The README's pictures of the menu bar app, rendered offscreen from the app's real views.
// tools/media_app.py builds this together with app/*.swift (swiftc -D HARNESS, which leaves out the
// app's own @main) and drives it:
//
//   harness menubar <outdir>                  the real menu bar icon (MenuBarFace) acting out
//                                             sleep, working, needs you, done and idle, in a slice
//                                             of a menu bar: <outdir>/seq/f%04d.png at 50 fps
//   harness popover <script.json> <outdir> [light]
//                                             the real popover (PopoverView), fed by a bridge at
//                                             BUDDY_PORT, while the script posts hook events to it:
//                                             <outdir>/seq/f%04d.png at 20 fps
//   harness live <outdir> <width> <height>    the same popover, under commands on stdin, for the
//                                             README's main animation (tools/media_story.py): a
//                                             picture of the desk <width> x <height> points big, and
//                                             when it was taken, for every tick while it records
//   harness modes <outdir> <width px> <pixels per point>
//                                             the popover's mode buttons (ModeGrid) on a panel, once
//                                             per mode picked, and the arrow pointer: raw pixels for
//                                             the README's screen animation (tools/media_screens.py)
//
// Everything runs in real time, with the app's own timers and animations. Nothing appears on
// screen: the views live in a window that is never shown, and are drawn with CALayer.render(in:)
// at twice the size (the window claims a 2x backing whatever the displays are). Core Animation's
// own animations (the head's glow, the antenna) run in the render server, which render(in:) can't
// see, so their current values are copied from the presentation layers for each frame.

#if HARNESS
import AppKit
import SwiftUI

// MARK: - common

let scale: CGFloat = 2
/// Outside the rounded corners of the picture: made transparent in the GIF (tools/gifinfo.py).
let keyColor = NSColor(srgbRed: 1, green: 0, blue: 1, alpha: 1)

final class RetinaWindow: NSWindow {
  override var backingScaleFactor: CGFloat { scale }
}

/// A picture `size` points big at 2x (or `pixels` per point), drawn with AppKit (y up), its corners
/// rounded off to the key colour.
func picture(_ size: CGSize, corner: CGFloat, pixels: CGFloat = scale, _ draw: () -> Void) -> NSBitmapImageRep {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int((size.width * pixels).rounded()),
                             pixelsHigh: Int((size.height * pixels).rounded()),
                             bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                             colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  rep.size = size
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  draw()
  NSGraphicsContext.restoreGraphicsState()
  roundCorners(rep, radius: corner * pixels)
  return rep
}

/// The picture's pixels as raw bytes, top row first: RGB, or RGBA (premultiplied) with `alpha`.
func writeRaw(_ rep: NSBitmapImageRep, _ path: String, alpha: Bool = false) {
  let w = rep.pixelsWide, h = rep.pixelsHigh, row = rep.bytesPerRow, n = alpha ? 4 : 3
  let src = rep.bitmapData!
  var out = Data(capacity: w * h * n)
  for y in 0..<h {
    for x in 0..<w {
      let p = src + y * row + x * 4
      out.append(p, count: n)
    }
  }
  try! out.write(to: URL(fileURLWithPath: path))
}

/// Pixels outside a rounded rectangle become the key colour; the rest stays opaque (no blending with
/// the key, so no fringe on either a light or a dark page).
func roundCorners(_ rep: NSBitmapImageRep, radius r: CGFloat) {
  guard r > 0, let data = rep.bitmapData else { return }
  let w = rep.pixelsWide, h = rep.pixelsHigh, row = rep.bytesPerRow
  for y in 0..<h {
    for x in 0..<w {
      let px = CGFloat(x) + 0.5, py = CGFloat(y) + 0.5
      let cx = min(max(px, r), CGFloat(w) - r), cy = min(max(py, r), CGFloat(h) - r)
      let p = data + y * row + x * 4
      if (px - cx) * (px - cx) + (py - cy) * (py - cy) > r * r {
        p[0] = 255; p[1] = 0; p[2] = 255; p[3] = 255
      } else {
        p[3] = 255
      }
    }
  }
}

func writePNG(_ rep: NSBitmapImageRep, _ path: String) {
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}

/// A template image in one colour (the menu bar draws template images in its text colour).
func tinted(_ image: NSImage, _ color: NSColor) -> NSImage {
  guard image.isTemplate else { return image }
  return NSImage(size: image.size, flipped: false) { rect in
    image.draw(in: rect)
    color.set()
    rect.fill(using: .sourceAtop)
    return true
  }
}

// MARK: - a slice of the menu bar

struct MenuBar {
  let dark: Bool
  var ink: NSColor { dark ? NSColor(white: 1, alpha: 0.95) : NSColor(white: 0, alpha: 0.85) }
  var barColor: NSColor { dark ? NSColor(srgbRed: 0.13, green: 0.13, blue: 0.145, alpha: 1) : NSColor(srgbRed: 0.93, green: 0.93, blue: 0.94, alpha: 1) }
  /// The clock on the right: the screen pictures' moment, or now (the popover's times are real).
  var clock = "Fri 4 Dec  21:42"
  static let height: CGFloat = 24

  static let gap: CGFloat = 16
  static let symbols = ["switch.2", "magnifyingglass", "wifi"]   // right to left, after the clock

  private func symbol(_ name: String) -> NSImage? {
    NSImage(systemSymbolName: name, accessibilityDescription: nil)?
      .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 13.5, weight: .regular))
  }

  private var clockText: NSAttributedString {
    NSAttributedString(string: clock, attributes: [.font: NSFont.menuBarFont(ofSize: 0), .foregroundColor: ink])
  }

  /// Where the buddy's icon sits (its centre) in a bar `width` wide: the status items are packed
  /// against the clock on the right, as macOS packs them, and the buddy is the next one along.
  func iconX(width: CGFloat) -> CGFloat {
    var x = width - 12 - clockText.size().width
    for name in Self.symbols { if let s = symbol(name) { x -= Self.gap + s.size.width } }
    return x - Self.gap - 9
  }

  /// The bar across `width` at the top of a picture `height` high, with the buddy's `icon`.
  func draw(width: CGFloat, height: CGFloat, icon: NSImage) {
    let top = height - Self.height
    barColor.setFill()
    NSRect(x: 0, y: top, width: width, height: Self.height).fill()
    NSColor(white: 0, alpha: dark ? 0.6 : 0.12).setFill()
    NSRect(x: 0, y: top, width: width, height: 0.5).fill()

    let clock = clockText
    var x = width - 12 - clock.size().width
    clock.draw(at: NSPoint(x: x, y: top + (Self.height - clock.size().height) / 2))
    for name in Self.symbols {
      guard let sym = symbol(name) else { continue }
      let s = sym.size
      x -= Self.gap + s.width
      tinted(sym, ink).draw(in: NSRect(x: x, y: top + (Self.height - s.height) / 2, width: s.width, height: s.height))
    }
    // the buddy: an 18 x 18 point image, as on a real status item
    let ix = iconX(width: width)
    tinted(icon, ink).draw(in: NSRect(x: ix - 9, y: top + (Self.height - 18) / 2, width: 18, height: 18))
  }
}

func desktop(_ rect: NSRect, dark: Bool) {
  let g = dark
    ? NSGradient(starting: NSColor(srgbRed: 0.10, green: 0.105, blue: 0.125, alpha: 1), ending: NSColor(srgbRed: 0.075, green: 0.08, blue: 0.095, alpha: 1))!
    : NSGradient(starting: NSColor(srgbRed: 0.86, green: 0.87, blue: 0.89, alpha: 1), ending: NSColor(srgbRed: 0.80, green: 0.815, blue: 0.84, alpha: 1))!
  g.draw(in: rect, angle: -90)
}

// MARK: - menubar: the icon through its states

func menubar(out: String) {
  // what Claude does, and for how long (s); "done" lasts as long as the app's celebration
  let script: [(Face, Double, String)] = [
    (.sleep, 1.1, "No Claude sessions"),
    (.busy, 2.0, "Claude is working"),
    (.attention, 1.8, "Claude needs you"),
    (.done, doneDuration, "Claude is done"),
    (.idle, 1.4, "Claude is idle"),
  ]
  let button = NSStatusBarButton(frame: NSRect(x: 0, y: 0, width: 24, height: 22))
  let icon = MenuBarFace(button: button)
  icon.show(script[0].0)

  // the real icon, in real time: note every image it puts up
  let start = Date()
  var caption = script[0].2
  var changes: [(Double, NSImage, String)] = [(0, button.image!, caption)]
  var at = script[0].1
  for (face, secs, text) in script.dropFirst() {
    DispatchQueue.main.asyncAfter(deadline: .now() + at) {
      caption = text
      icon.show(face)
      changes.append((Date().timeIntervalSince(start), button.image!, caption))
    }
    at += secs
  }
  let poll = Timer(timeInterval: 0.004, repeats: true) { _ in
    if let img = button.image, img !== changes.last!.1 {
      changes.append((Date().timeIntervalSince(start), img, caption))
    }
  }
  RunLoop.main.add(poll, forMode: .common)
  RunLoop.main.run(until: start.addingTimeInterval(at))
  poll.invalidate()

  // the pictures: one per change, then a 50 fps sequence of links to them
  let size = CGSize(width: 300, height: 62)
  let bar = MenuBar(dark: true)
  let iconX = bar.iconX(width: size.width)
  try? FileManager.default.removeItem(atPath: out)
  try! FileManager.default.createDirectory(atPath: out + "/seq", withIntermediateDirectories: true)
  for (i, (_, img, caption)) in changes.enumerated() {
    let rep = picture(size, corner: 10) {
      desktop(NSRect(origin: .zero, size: size), dark: true)
      bar.draw(width: size.width, height: size.height, icon: img)
      let text = NSAttributedString(string: caption, attributes: [
        .font: NSFont.systemFont(ofSize: 11.5, weight: .medium), .foregroundColor: NSColor(white: 1, alpha: 0.72)])
      text.draw(at: NSPoint(x: iconX - 9, y: (size.height - MenuBar.height - text.size().height) / 2 - 1))
    }
    writePNG(rep, "\(out)/u\(i).png")
  }
  let fps = 50.0
  let n = Int((at * fps).rounded())
  var j = 0
  for k in 0..<n {
    let t = Double(k) / fps
    while j + 1 < changes.count && changes[j + 1].0 <= t { j += 1 }
    try! FileManager.default.createSymbolicLink(atPath: String(format: "\(out)/seq/f%04d.png", k), withDestinationPath: "../u\(j).png")
  }
  print("menubar: \(changes.count) pictures, \(n) frames, \(String(format: "%.2f", at)) s")
}

// MARK: - popover: the real popover while hook events come in

struct Script: Decodable {
  struct Event: Decodable { let t: Double; let path: String; let body: [String: AnyJSON] }
  let events: [Event]
  let end: Double
}

/// Just enough JSON to pass the events on untouched.
enum AnyJSON: Decodable, Encodable {
  case s(String), n(Double), b(Bool), a([AnyJSON]), o([String: AnyJSON]), null
  init(from d: Decoder) throws {
    let c = try d.singleValueContainer()
    if c.decodeNil() { self = .null }
    else if let v = try? c.decode(Bool.self) { self = .b(v) }
    else if let v = try? c.decode(Double.self) { self = .n(v) }
    else if let v = try? c.decode(String.self) { self = .s(v) }
    else if let v = try? c.decode([AnyJSON].self) { self = .a(v) }
    else { self = .o(try c.decode([String: AnyJSON].self)) }
  }
  func encode(to e: Encoder) throws {
    var c = e.singleValueContainer()
    switch self {
    case .s(let v): try c.encode(v)
    case .n(let v): try c.encode(v)
    case .b(let v): try c.encode(v)
    case .a(let v): try c.encode(v)
    case .o(let v): try c.encode(v)
    case .null: try c.encodeNil()
    }
  }
}

func post(_ path: String, _ body: [String: AnyJSON]) {
  var req = URLRequest(url: bridgeURL.appendingPathComponent(path))
  req.httpMethod = "POST"
  req.setValue("application/json", forHTTPHeaderField: "Content-Type")
  req.httpBody = try! JSONEncoder().encode(body)
  URLSession.shared.dataTask(with: req).resume()
}

/// Core Animation runs the layers' animations out of process; for a picture, put their current
/// values (from the presentation layers) into the layers for the moment of drawing.
func withPresentationValues(_ root: CALayer, _ draw: () -> Void) {
  var saved: [(CALayer, Float, CATransform3D)] = []
  func walk(_ l: CALayer) {
    if let keys = l.animationKeys(), !keys.isEmpty, let p = l.presentation() {
      saved.append((l, l.opacity, l.transform))
      l.opacity = p.opacity
      l.transform = p.transform
    }
    l.sublayers?.forEach(walk)
  }
  CATransaction.begin()
  CATransaction.setDisableActions(true)
  walk(root)
  draw()
  for (l, o, t) in saved { l.opacity = o; l.transform = t }
  CATransaction.commit()
}

/// The app's popover in a window that is never shown, fed by the bridge, and the menu bar icon that
/// goes with it (it holds still while the popover is open: MenuBarFace.holdStill).
final class OffscreenPopover {
  let model = BuddyModel()
  let host: NSHostingView<PopoverView>
  let window: RetinaWindow
  let button = NSStatusBarButton(frame: NSRect(x: 0, y: 0, width: 24, height: 22))
  let icon: MenuBarFace

  init(dark: Bool) {
    NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    model.start()
    model.watchScreen(true)   // as the app does when its popover opens (only a buddy has a screen to watch)
    host = NSHostingView(rootView: PopoverView(model: model, form: PopoverForm(), stage: FaceStage(),
                                               setAnimateIcon: { _ in }, openPanel: {}, openLog: {}, quit: {}))
    window = RetinaWindow(contentRect: NSRect(x: -20000, y: -20000, width: 352, height: 700),
                          styleMask: [.borderless], backing: .buffered, defer: false)
    window.appearance = NSApp.appearance
    window.isOpaque = false
    window.backgroundColor = .clear
    window.contentView = host
    icon = MenuBarFace(button: button)
    icon.holdStill = true
    // wait for the bridge's first state, and a moment for the views to settle
    let deadline = CACurrentMediaTime() + 10
    while model.state == nil && CACurrentMediaTime() < deadline { RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05)) }
    guard model.state != nil else { fatalError("no state from the bridge at \(bridgeURL)") }
    RunLoop.main.run(until: Date().addingTimeInterval(0.8))
  }

  /// The popover's content as it is now (only its top `keep` points, if that's all that shows), and
  /// its whole height.
  func shot(keep: CGFloat = .infinity) -> (CGImage, CGFloat) {
    let fit = host.fittingSize
    if host.frame.size != fit {
      window.setContentSize(fit)
      host.frame = NSRect(origin: .zero, size: fit)
      host.layoutSubtreeIfNeeded()
    }
    icon.show(model.face)
    let part = min(keep, fit.height)
    let w = Int(fit.width * scale), h = Int(part * scale)
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.scaleBy(x: scale, y: scale)
    let layer = host.layer!
    if layer.isGeometryFlipped || host.isFlipped {   // (otherwise the layer's y runs up like the context's)
      ctx.translateBy(x: 0, y: part)
      ctx.scaleBy(x: 1, y: -1)
    } else {
      ctx.translateBy(x: 0, y: part - fit.height)
    }
    withPresentationValues(layer) { layer.render(in: ctx) }
    return (ctx.makeImage()!, fit.height)
  }
}

func writeCGImage(_ img: CGImage, _ path: String) {
  let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, "public.png" as CFString, 1, nil)!
  CGImageDestinationAddImage(dest, img, nil)
  CGImageDestinationFinalize(dest)
}

let popoverWidth: CGFloat = 352, popoverArrow: CGFloat = 9

func clockWords(_ date: Date) -> String {
  let f = DateFormatter()
  f.locale = Locale(identifier: "en_GB")
  f.dateFormat = "EEE d MMM  HH:mm"
  return f.string(from: date)
}

/// The desktop, the menu bar and the popover hanging from its icon, in a picture `size` points big.
func drawPopover(_ content: NSImage, height h: CGFloat, size: CGSize, bar: MenuBar, icon: NSImage, dark: Bool) {
  let margin = (size.width - popoverWidth) / 2, arrow = popoverArrow
  let material = dark ? NSColor(srgbRed: 0.165, green: 0.165, blue: 0.17, alpha: 1) : NSColor(srgbRed: 0.955, green: 0.955, blue: 0.96, alpha: 1)
  desktop(NSRect(origin: .zero, size: size), dark: dark)
  // the popover hangs under the icon, moved left as far as it must to stay on screen
  let iconX = bar.iconX(width: size.width)
  bar.draw(width: size.width, height: size.height, icon: icon)
  // the popover: a rounded panel with an arrow up to the icon, and a soft shadow
  let top = size.height - MenuBar.height - 2 - arrow
  let body = NSRect(x: margin, y: top - h, width: popoverWidth, height: h)
  let shape = NSBezierPath(roundedRect: body, xRadius: 11, yRadius: 11)
  let tip = NSBezierPath()
  tip.move(to: NSPoint(x: iconX - arrow - 2, y: top - 0.5))
  tip.curve(to: NSPoint(x: iconX, y: top + arrow), controlPoint1: NSPoint(x: iconX - arrow / 2, y: top), controlPoint2: NSPoint(x: iconX - 2.2, y: top + arrow))
  tip.curve(to: NSPoint(x: iconX + arrow + 2, y: top - 0.5), controlPoint1: NSPoint(x: iconX + 2.2, y: top + arrow), controlPoint2: NSPoint(x: iconX + arrow / 2, y: top))
  tip.close()
  shape.append(tip)
  NSGraphicsContext.saveGraphicsState()
  let shadow = NSShadow()
  shadow.shadowColor = NSColor(white: 0, alpha: dark ? 0.55 : 0.22)
  shadow.shadowBlurRadius = 14
  shadow.shadowOffset = NSSize(width: 0, height: -4)
  shadow.set()
  material.setFill()
  shape.fill()
  NSGraphicsContext.restoreGraphicsState()
  (dark ? NSColor(white: 1, alpha: 0.12) : NSColor(white: 0, alpha: 0.12)).setStroke()
  shape.lineWidth = 0.5
  shape.stroke()
  content.draw(in: body)
}

func popover(scriptPath: String, out: String, dark: Bool) {
  let script = try! JSONDecoder().decode(Script.self, from: Data(contentsOf: URL(fileURLWithPath: scriptPath)))
  let pop = OffscreenPopover(dark: dark)

  try? FileManager.default.removeItem(atPath: out)
  try! FileManager.default.createDirectory(atPath: out + "/raw", withIntermediateDirectories: true)
  let start = Date()
  for e in script.events {
    DispatchQueue.main.asyncAfter(deadline: .now() + e.t) { post(e.path, e.body) }
  }

  // phase 1, in real time: the popover's content (and the icon) 20 times a second
  let fps = 20.0
  var frames: [(Double, CGFloat, NSImage)] = []   // time, content height, icon
  let writer = DispatchQueue(label: "png", qos: .userInitiated)
  let group = DispatchGroup()
  var k = 0
  let tick = Timer(timeInterval: 1 / fps, repeats: true) { _ in
    let t = Date().timeIntervalSince(start)
    let (img, height) = pop.shot()
    let path = String(format: "\(out)/raw/c%04d.png", k)
    k += 1
    frames.append((t, height, pop.button.image!))
    writer.async(group: group) { writeCGImage(img, path) }
  }
  RunLoop.main.add(tick, forMode: .common)
  RunLoop.main.run(until: start.addingTimeInterval(script.end))
  tick.invalidate()
  group.wait()

  // phase 2: each content picture in its popover, hanging from the menu bar
  let margin: CGFloat = 22
  let maxH = frames.map(\.1).max()!
  let size = CGSize(width: popoverWidth + 2 * margin, height: MenuBar.height + 2 + popoverArrow + maxH + margin)
  let bar = MenuBar(dark: dark, clock: clockWords(start))
  try! FileManager.default.createDirectory(atPath: out + "/seq", withIntermediateDirectories: true)
  for (i, (_, h, iconImage)) in frames.enumerated() {
    let content = NSImage(contentsOfFile: String(format: "\(out)/raw/c%04d.png", i))!
    content.size = NSSize(width: popoverWidth, height: h)
    let rep = picture(size, corner: 12) { drawPopover(content, height: h, size: size, bar: bar, icon: iconImage, dark: dark) }
    writePNG(rep, String(format: "\(out)/u%04d.png", i))
  }
  // the sequence goes by when each picture was taken, in case the timer ever came late
  let n = Int((script.end * fps).rounded())
  var j = 0
  for k in 0..<n {
    let t = Double(k) / fps
    while j + 1 < frames.count && frames[j + 1].0 <= t + 0.5 / fps { j += 1 }
    try! FileManager.default.createSymbolicLink(atPath: String(format: "\(out)/seq/f%04d.png", k),
                                                withDestinationPath: String(format: "../u%04d.png", j))
  }
  print("popover: \(frames.count) pictures, \(n) frames, \(String(format: "%.2f", script.end)) s, \(Int(size.width * scale))x\(Int(size.height * scale))")
}

// MARK: - live: the popover on a desk, recorded on command

/// Commands, one a line: `rec` and `pause` (start and stop keeping pictures), `quit` (finish writing,
/// then end). Pictures go to <out>/m%05d.png; <out>/frames.jsonl has one line per tick, {"t", "f"}:
/// the machine's uptime in seconds (CACurrentMediaTime, which the phone's recorder notes too) and the
/// picture. A tick that looks like the one before names its picture again. The menu bar's clock is
/// the time of day, which tools/media_clock.c can move.
func live(out: String, size: CGSize, fps: Double) {
  try? FileManager.default.removeItem(atPath: out)
  try! FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
  let pop = OffscreenPopover(dark: true)
  let writer = DispatchQueue(label: "png", qos: .userInitiated, attributes: .concurrent)
  let group = DispatchGroup()
  let room = DispatchSemaphore(value: 12)   // pictures waiting to be drawn and written, at most
  FileManager.default.createFile(atPath: out + "/frames.jsonl", contents: nil)
  let index = FileHandle(forWritingAtPath: out + "/frames.jsonl")!
  var recording = false, n = 0, last = Data(), lastRest: [AnyHashable] = []
  let keep = size.height - MenuBar.height - 2 - popoverArrow + 20   // the rest hangs below the picture
  let tick = Timer(timeInterval: 1 / fps, repeats: true) { _ in
    guard recording else { return }
    autoreleasepool {
      let t = CACurrentMediaTime()
      let (img, h) = pop.shot(keep: keep)
      let bytes = img.dataProvider!.data! as Data, icon = pop.button.image!, clock = clockWords(Date())
      let rest: [AnyHashable] = [icon, clock, h]
      if bytes != last || rest != lastRest {
        (last, lastRest) = (bytes, rest)
        n += 1
        let path = String(format: "\(out)/m%05d.png", n)
        room.wait()
        writer.async(group: group) {
          let part = CGFloat(img.height) / scale
          let content = NSImage(size: NSSize(width: popoverWidth, height: h), flipped: false) { _ in
            NSImage(cgImage: img, size: NSSize(width: popoverWidth, height: part)).draw(in: NSRect(x: 0, y: h - part, width: popoverWidth, height: part))
            return true
          }
          writePNG(picture(size, corner: 0) {
            drawPopover(content, height: h, size: size, bar: MenuBar(dark: true, clock: clock), icon: icon, dark: true)
          }, path)
          room.signal()
        }
      }
      index.write("{\"t\":\(t),\"f\":\(n)}\n".data(using: .utf8)!)
    }
  }
  RunLoop.main.add(tick, forMode: .common)
  Thread.detachNewThread {
    while let line = readLine() {
      DispatchQueue.main.async {
        switch line {
        case "rec": recording = true
        case "pause": recording = false
        default: tick.invalidate(); group.wait(); print("bye"); fflush(stdout); exit(0)
        }
        print("ok \(CACurrentMediaTime())")
        fflush(stdout)
      }
    }
    exit(0)   // the script is gone
  }
  print("ready")
  fflush(stdout)
  RunLoop.main.run()
}

// MARK: - modes: the popover's mode buttons, for the README's screen animation

/// The popover's mode buttons (the app's own ModeGrid) on a panel `width` pixels wide, at `pixels`
/// pixels per point: one picture per mode picked, and one with none (to find where each button is),
/// as raw RGB with the key colour outside the rounded corners. Also the arrow pointer, raw RGBA.
/// tools/media_screens.py puts them under the buddy's screen. modes.json says the sizes.
@MainActor
func modes(out: String, width: Int, pixels: CGFloat) {
  try! FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
  let pad: CGFloat = 12
  let ptW = CGFloat(width) / pixels
  let material = NSColor(srgbRed: 0.165, green: 0.165, blue: 0.17, alpha: 1)   // the dark popover, as in popover()
  var size = CGSize.zero
  let ids = ["none"] + ModeGrid.modes.map(\.0)
  for id in ids {
    let grid = ModeGrid(mode: id, pick: { _ in })
      .frame(width: ptW - 2 * pad)
      .environment(\.colorScheme, .dark)
    let r = ImageRenderer(content: grid)
    r.scale = pixels
    let cg = r.cgImage!
    let gridSize = CGSize(width: CGFloat(cg.width) / pixels, height: CGFloat(cg.height) / pixels)
    size = CGSize(width: ptW, height: (gridSize.height + 2 * pad).rounded())
    let rep = picture(size, corner: 11, pixels: pixels) {
      let rect = NSRect(origin: .zero, size: size)
      material.setFill()
      rect.fill()
      let edge = NSBezierPath(roundedRect: rect.insetBy(dx: 0.25, dy: 0.25), xRadius: 11, yRadius: 11)
      NSColor(white: 1, alpha: 0.12).setStroke()
      edge.lineWidth = 0.5
      edge.stroke()
      NSImage(cgImage: cg, size: gridSize).draw(in: NSRect(x: pad, y: size.height - pad - gridSize.height,
                                                           width: gridSize.width, height: gridSize.height))
    }
    writeRaw(rep, "\(out)/panel-\(id).rgb")
  }
  // the arrow pointer, at the same size as the buttons
  let arrow = NSCursor.arrow
  let cs = arrow.image.size
  let cursor = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int((cs.width * pixels).rounded()),
                                pixelsHigh: Int((cs.height * pixels).rounded()), bitsPerSample: 8, samplesPerPixel: 4,
                                hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  cursor.size = cs
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: cursor)
  arrow.image.draw(in: NSRect(origin: .zero, size: cs))
  NSGraphicsContext.restoreGraphicsState()
  writeRaw(cursor, "\(out)/cursor.rgba", alpha: true)
  let info: [String: Any] = [
    "width": width, "height": Int((size.height * pixels).rounded()), "ids": ids, "key": [255, 0, 255],
    "cursor": ["width": cursor.pixelsWide, "height": cursor.pixelsHigh,
               "hot": [Int((arrow.hotSpot.x * pixels).rounded()), Int((arrow.hotSpot.y * pixels).rounded())]],
  ]
  try! JSONSerialization.data(withJSONObject: info, options: [.sortedKeys]).write(to: URL(fileURLWithPath: out + "/modes.json"))
  print("modes: \(ids.count) panels, \(width)x\(info["height"]!), pointer \(cursor.pixelsWide)x\(cursor.pixelsHigh)")
}

// MARK: - main

@main
enum MediaHarness {
  static func main() {
    let args = CommandLine.arguments
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    switch args.count > 1 ? args[1] : "" {
    case "menubar" where args.count >= 3:
      menubar(out: args[2])
    case "popover" where args.count >= 4:
      popover(scriptPath: args[2], out: args[3], dark: !(args.count > 4 && args[4] == "light"))
    case "live" where args.count >= 5:
      live(out: args[2], size: CGSize(width: Double(args[3])!, height: Double(args[4])!), fps: 30)
    case "modes" where args.count >= 5:
      MainActor.assumeIsolated { modes(out: args[2], width: Int(args[3])!, pixels: CGFloat(Double(args[4])!)) }
    default:
      print("usage: harness menubar <outdir> | harness popover <script.json> <outdir> [light] | harness live <outdir> <width> <height> | harness modes <outdir> <width px> <pixels per point>")
      exit(2)
    }
    exit(0)
  }
}
#endif
