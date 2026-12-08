// The web app's icons (relay/app/icons), drawn like the iPhone app's icon (ios/Tools/Shots.swift
// AppIcon): the buddy's head, white on the buddy's orange.
//
//   swiftc -O -o build/web_icons tools/web_icons.swift && build/web_icons relay/app/icons
//
//   apple-touch-icon.png   180, square (iOS rounds the corners itself)
//   icon-192.png, -512     rounded corners, for browsers and Android
//   icon-maskable-512.png  square, the head inside the middle 80% (Android crops it to its shape)
//   badge-96.png           white on clear: Android's small status bar icon

import AppKit
import CoreGraphics

let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "relay/app/icons"
try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)

func rgb(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> CGColor { CGColor(srgbRed: r, green: g, blue: b, alpha: 1) }

// The head on the 18-unit grid of Face.swift, `scale` of the icon's width, centred a little low
func head(_ c: CGContext, size: CGFloat, scale: CGFloat, ink: CGColor?) {
  let k = size / 18 * scale
  c.saveGState()
  // CoreGraphics counts y from the bottom: flip, so the numbers read as in SwiftUI
  c.translateBy(x: 0, y: size)
  c.scaleBy(x: 1, y: -1)
  c.translateBy(x: size * 0.5 - 9 * k, y: size * 0.53 - 10.2 * k)
  c.scaleBy(x: k, y: k)
  c.setFillColor(.white)
  c.setStrokeColor(.white)
  c.setLineWidth(1.1)
  c.setLineCap(.round)
  c.move(to: CGPoint(x: 12.2, y: 4.6))
  c.addLine(to: CGPoint(x: 12.2, y: 2.3))
  c.strokePath()
  c.fillEllipse(in: CGRect(x: 12.2 - 1.45, y: 1.6 - 1.45, width: 2.9, height: 2.9))
  c.addPath(CGPath(roundedRect: CGRect(x: 1.7, y: 4.4, width: 14.6, height: 12.4), cornerWidth: 4.2, cornerHeight: 4.2, transform: nil))
  c.fillPath()
  // the eyes and the smile: orange on the icon, cut out of the badge
  if let ink { c.setFillColor(ink); c.setStrokeColor(ink) } else { c.setBlendMode(.clear) }
  for cx in [6.4, 11.6] as [CGFloat] {
    c.addPath(CGPath(roundedRect: CGRect(x: cx - 1.15, y: 9.7 - 1.6, width: 2.3, height: 3.2), cornerWidth: 1.15, cornerHeight: 1.15, transform: nil))
    c.fillPath()
  }
  c.setLineWidth(1.15)
  c.move(to: CGPoint(x: 6.9, y: 13))
  c.addCurve(to: CGPoint(x: 11.1, y: 13), control1: CGPoint(x: 7.9, y: 14.6), control2: CGPoint(x: 10.1, y: 14.6))
  c.strokePath()
  c.restoreGState()
}

func icon(_ name: String, _ px: Int, corner: CGFloat = 0, scale: CGFloat = 0.72, badge: Bool = false) {
  let size = CGFloat(px)
  let c = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0,
                    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  c.setShouldAntialias(true)
  c.interpolationQuality = .high
  if !badge {
    let rect = CGRect(x: 0, y: 0, width: size, height: size)
    if corner > 0 { c.addPath(CGPath(roundedRect: rect, cornerWidth: corner * size, cornerHeight: corner * size, transform: nil)); c.clip() }
    // top left light, bottom right deep, as on the iPhone
    let g = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: [rgb(0.98, 0.60, 0.27), rgb(0.90, 0.40, 0.16)] as CFArray, locations: [0, 1])!
    c.drawLinearGradient(g, start: CGPoint(x: 0, y: size), end: CGPoint(x: size * 0.4, y: 0), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    c.resetClip()
  }
  head(c, size: size, scale: scale, ink: badge ? nil : rgb(0.88, 0.40, 0.16))
  let rep = NSBitmapImageRep(cgImage: c.makeImage()!)
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(out)/\(name)"))
  print("\(out)/\(name)")
}

icon("apple-touch-icon.png", 180)
icon("icon-192.png", 192, corner: 0.225)
icon("icon-512.png", 512, corner: 0.225)
icon("icon-maskable-512.png", 512, scale: 0.55)
icon("badge-96.png", 96, scale: 0.92, badge: true)
