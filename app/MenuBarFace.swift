// The menu bar icon: a tiny version of the buddy's head (antenna and all) that acts out Claude's state.
//   sleeping   eyes shut, a "z" (a still picture: it can last for hours)
//   idle       blinks now and then, glances around, small smile
//   working    eyes scan side to side, typing dots, antenna bobbing
//   needs you  orange, wide eyes, the head flashes; kept waiting, the lids come down (5 min), a
//              cobweb grows in the corner (30 min), and after 2 h it is a skull. The buddy has more
//              stages (firmware, "kept waiting"); these are the ones that read at 18 points
//   done       happy ^ ^ eyes, big smile, a twinkling sparkle
//   offline    dashed outline (the bridge isn't answering)
// It follows Claude, with or without a buddy on the desk.
// With Reduce Motion on, "Animate Menu Bar Icon" off, or while the popover is open (its head is the
// animated one then), each state is a still picture.
//
// It moves in steps, like a flip book: every new image makes AppKit re-render the status item for
// each menu bar (about 20 ms of CPU, whatever the image), so the icon changes at most twice a
// second: about 5% CPU while Claude works, well under 1% when idle, none while asleep.

import AppKit

final class MenuBarFace {
  private weak var button: NSStatusBarButton?
  private var timer: Timer?
  private var actor = FaceActor()
  private var lastKey = ""
  private var cache: [String: NSImage] = [:]  // poses repeat: render each one once

  init(button: NSStatusBarButton) {
    self.button = button
    show(.offline)
  }

  func show(_ f: Face, waitingSince: Date? = nil) {
    let patient = actor.waitingSince == waitingSince
    actor.waitingSince = waitingSince
    guard actor.show(f) || !patient else { return }
    schedule()
    render()
  }

  /// Paused: no timer, no image changes (the face is still tracked, and shown on resume).
  var paused = false {
    didSet {
      guard paused != oldValue else { return }
      lastKey = ""
      schedule()
      render()
    }
  }

  static let animateKey = "animateIcon"
  static var animate: Bool {
    get { UserDefaults.standard.object(forKey: animateKey) as? Bool ?? true }
    set { UserDefaults.standard.set(newValue, forKey: animateKey) }
  }

  /// Hold still: a still picture per state, as with Reduce Motion. Set while the popover is open:
  /// the head in the popover acts out the same thing right under the icon, so animating both would
  /// pay for it twice. The state itself still shows.
  var holdStill = false {
    didSet {
      guard holdStill != oldValue else { return }
      refresh()
    }
  }

  private var reduceMotion: Bool {
    NSWorkspace.shared.accessibilityDisplayShouldReduceMotion || !Self.animate || holdStill
  }

  /// Call after changing `animate`.
  func refresh() {
    lastKey = ""
    schedule()
    render()
  }

  private func schedule() {
    timer?.invalidate()
    timer = nil
    guard !paused, let face = actor.face, face != .offline, face != .sleep else { return }
    // a still picture changes only when Blip's patience does
    guard !reduceMotion || face == .attention else { return }
    // how often to look; the image itself only changes when the pose does
    let interval: TimeInterval = reduceMotion ? 10 : face == .idle ? 0.15 : 0.1
    let t = Timer(timeInterval: interval, repeats: true) { [weak self] _ in self?.render() }
    t.tolerance = interval / 4
    RunLoop.main.add(t, forMode: .common)  // keep animating while a menu is open
    timer = t
  }

  typealias Pose = FaceActor.Pose

  // MARK: drawing (18 x 18 pt, y down)

  private func render() {
    guard !paused else { return }
    let p = actor.pose(at: Date(), still: reduceMotion)
    let key = String(describing: p)
    guard key != lastKey else { return }
    lastKey = key
    if cache[key] == nil { cache[key] = bitmap(image(p)) }
    button?.image = cache[key]
  }

  /// A drawing-handler image runs its drawing code again for every copy AppKit makes of the status
  /// item; a bitmap is just copied. 1x and 2x representations, same template flag.
  private func bitmap(_ vector: NSImage) -> NSImage {
    let out = NSImage(size: vector.size)
    for scale in [1, 2] {
      guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 18 * scale, pixelsHigh: 18 * scale,
                                       bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                       colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { continue }
      rep.size = vector.size
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
      vector.draw(in: NSRect(origin: .zero, size: vector.size))
      NSGraphicsContext.restoreGraphicsState()
      out.addRepresentation(rep)
    }
    out.isTemplate = vector.isTemplate
    return out
  }

  func image(_ p: Pose) -> NSImage {
    let img = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
      let ink: NSColor = p.orange ? .systemOrange : .black
      let alpha: CGFloat = p.dashed ? 0.55 : 1
      ink.withAlphaComponent(alpha).setStroke()
      ink.withAlphaComponent(alpha).setFill()

      // antenna, a little right of center like the printed one
      let ant = NSBezierPath()
      ant.move(to: NSPoint(x: 12.2, y: 4.4))
      ant.line(to: NSPoint(x: 12.2, y: 2.4 + p.ballDy))
      ant.lineWidth = 1.1
      ant.stroke()
      let r = 1.35 * p.ball
      NSBezierPath(ovalIn: NSRect(x: 12.2 - r, y: 1.7 + p.ballDy - r, width: 2 * r, height: 2 * r)).fill()

      // head
      let head = NSBezierPath(roundedRect: NSRect(x: 1.7, y: 4.4, width: 14.6, height: 12.4), xRadius: 4.2, yRadius: 4.2)
      if p.filled {
        head.fill()
        NSGraphicsContext.current?.compositingOperation = .destinationOut  // the face becomes holes
      } else {
        head.lineWidth = 1.3
        if p.dashed { head.setLineDash([1.7, 1.3], count: 2, phase: 0) }
        head.stroke()
      }

      // a cobweb in the top left corner: the head's own edge holds it, so a thread and two rings do
      if p.web {
        let web = NSBezierPath()
        web.move(to: NSPoint(x: 3, y: 5.7))
        web.line(to: NSPoint(x: 6.2, y: 8.7))
        for r: CGFloat in [3.2, 5.6] {
          web.move(to: NSPoint(x: 2.4 + r, y: 4.8))
          web.curve(to: NSPoint(x: 2.2, y: 5 + r), controlPoint1: NSPoint(x: 2.4 + r * 0.72, y: 5 + r * 0.42),
                    controlPoint2: NSPoint(x: 2.4 + r * 0.42, y: 5 + r * 0.72))
        }
        web.lineWidth = 0.75
        web.stroke()
      }

      // eyes
      for cx: CGFloat in [6.4, 11.6] {
        let cy: CGFloat = 9.7
        switch p.eyes {
        case .half:                        // the lower half of a wide eye, under a straight lid
          let e = NSBezierPath()
          e.move(to: NSPoint(x: cx - 1.8, y: cy - 0.3))
          e.line(to: NSPoint(x: cx + 1.8, y: cy - 0.3))
          e.curve(to: NSPoint(x: cx - 1.8, y: cy - 0.3), controlPoint1: NSPoint(x: cx + 1.5, y: cy + 2.8),
                  controlPoint2: NSPoint(x: cx - 1.5, y: cy + 2.8))
          e.close()
          e.fill()
        case .socket:
          NSBezierPath(ovalIn: NSRect(x: cx - 2.1, y: cy - 2.1, width: 4.2, height: 4.2)).fill()
        case let .open(h, dx):
          NSBezierPath(roundedRect: NSRect(x: cx + dx - 1.1, y: cy - h / 2, width: 2.2, height: h),
                       xRadius: min(1.1, h / 2), yRadius: min(1.1, h / 2)).fill()
        case .wide:
          NSBezierPath(ovalIn: NSRect(x: cx - 1.5, y: cy - 1.9, width: 3, height: 3.8)).fill()
        case .dots:
          NSBezierPath(ovalIn: NSRect(x: cx - 0.9, y: cy - 0.9, width: 1.8, height: 1.8)).fill()
        case .closed:
          let l = NSBezierPath()
          l.move(to: NSPoint(x: cx - 1.4, y: cy + 0.7))
          l.curve(to: NSPoint(x: cx + 1.4, y: cy + 0.7), controlPoint1: NSPoint(x: cx - 0.6, y: cy + 1.5),
                  controlPoint2: NSPoint(x: cx + 0.6, y: cy + 1.5))
          l.lineWidth = 1.1
          l.lineCapStyle = .round
          l.stroke()
        case .happy:
          let l = NSBezierPath()
          l.move(to: NSPoint(x: cx - 1.5, y: cy + 1.0))
          l.line(to: NSPoint(x: cx, y: cy - 0.7))
          l.line(to: NSPoint(x: cx + 1.5, y: cy + 1.0))
          l.lineWidth = 1.2
          l.lineCapStyle = .round
          l.lineJoinStyle = .round
          l.stroke()
        }
      }

      // mouth
      switch p.mouth {
      case .none: break
      case .smile, .grin:
        let w: CGFloat = p.mouth == .grin ? 2.6 : 1.8, depth: CGFloat = p.mouth == .grin ? 2.4 : 1.4
        let m = NSBezierPath()
        m.move(to: NSPoint(x: 9 - w, y: 13.0))
        m.curve(to: NSPoint(x: 9 + w, y: 13.0), controlPoint1: NSPoint(x: 9 - w / 2, y: 13 + depth),
                controlPoint2: NSPoint(x: 9 + w / 2, y: 13 + depth))
        m.lineWidth = 1.1
        m.lineCapStyle = .round
        m.stroke()
      case let .dots(active):
        for (i, x) in [6.9, 9.0, 11.1].enumerated() {
          let r: CGFloat = i == active ? 0.85 : 0.5
          NSBezierPath(ovalIn: NSRect(x: x - r, y: 13.6 - r, width: 2 * r, height: 2 * r)).fill()
        }
      case .oh:
        NSBezierPath(ovalIn: NSRect(x: 8.1, y: 12.6, width: 1.8, height: 2.1)).fill()
      case .flat:
        NSBezierPath(roundedRect: NSRect(x: 7, y: 13.4, width: 4, height: 1.1), xRadius: 0.5, yRadius: 0.5).fill()
      case .teeth:
        for x: CGFloat in [5.9, 7.7, 9.5, 11.3] { NSBezierPath(rect: NSRect(x: x - 0.1, y: 13.4, width: 0.9, height: 2.2)).fill() }
      }
      NSGraphicsContext.current?.compositingOperation = .sourceOver

      // sleep: a "z" drifting up out of the head
      if let z = p.z {
        let a = sin(.pi * z)
        ink.withAlphaComponent(a).setStroke()
        let s: CGFloat = 1.8 + 0.3 * z, x = 9.6 + 1.4 * z, y = 8.6 - 1.4 * z  // stays inside the head
        let zz = NSBezierPath()
        zz.move(to: NSPoint(x: x, y: y - s))
        zz.line(to: NSPoint(x: x + s, y: y - s))
        zz.line(to: NSPoint(x: x, y: y))
        zz.line(to: NSPoint(x: x + s, y: y))
        zz.lineWidth = 0.9
        zz.lineJoinStyle = .round
        zz.stroke()
      }

      // done: a four-point sparkle above the left of the head
      if p.sparkle > 0.2 {
        let s = p.sparkle, c = NSPoint(x: 3.6, y: 2.4)
        let star = NSBezierPath()
        star.move(to: NSPoint(x: c.x, y: c.y - s))
        star.line(to: NSPoint(x: c.x + s * 0.28, y: c.y - s * 0.28))
        star.line(to: NSPoint(x: c.x + s, y: c.y))
        star.line(to: NSPoint(x: c.x + s * 0.28, y: c.y + s * 0.28))
        star.line(to: NSPoint(x: c.x, y: c.y + s))
        star.line(to: NSPoint(x: c.x - s * 0.28, y: c.y + s * 0.28))
        star.line(to: NSPoint(x: c.x - s, y: c.y))
        star.line(to: NSPoint(x: c.x - s * 0.28, y: c.y - s * 0.28))
        star.close()
        star.fill()
      }
      return true
    }
    img.isTemplate = !p.orange  // template icons follow the menu bar's light/dark look
    return img
  }
}

// MARK: - Poses

/// The face's body language: which pose it strikes at a given moment. Shared by the menu bar icon
/// and the big face in the popover (FaceHead), so the two always act alike.
struct FaceActor {
  private(set) var face: Face?
  /// When the request that has waited longest came (nil: nobody waits)
  var waitingSince: Date?
  private var since = Date()
  private var blinkAt = Date().addingTimeInterval(2.5)
  private var glanceAt = Date().addingTimeInterval(5)
  private var glanceUntil = Date.distantPast
  private var glanceDir: CGFloat = 0
  private var blinkUntil = Date.distantPast

  /// Returns false when that is the face already.
  mutating func show(_ f: Face) -> Bool {
    guard f != face else { return false }
    face = f
    since = Date()
    return true
  }

  enum Eyes: Equatable { case open(h: CGFloat, dx: CGFloat), closed, happy, wide, dots, half, socket }
  enum Mouth: Equatable { case none, smile, grin, dots(Int), oh, flat, teeth }

  struct Pose: Equatable {
    var eyes: Eyes = .open(h: 3.4, dx: 0)
    var mouth: Mouth = .smile
    var ball: CGFloat = 1         // antenna ball scale
    var ballDy: CGFloat = 0
    var filled = false            // head drawn solid with the face cut out
    var dashed = false
    var orange = false
    var z: CGFloat? = nil         // sleep: 0...1 along its drift
    var sparkle: CGFloat = 0      // done: sparkle size
    var web = false               // kept waiting: a cobweb in the corner
  }

  /// The pose at `now`. `still`: one picture per state. `lively`: also the slow extras that
  /// are worth it only where the face is big and seen for a short while (the popover).
  mutating func pose(at now: Date, still: Bool, lively: Bool = false) -> Pose {
    let t = now.timeIntervalSince(since)
    var p = Pose()
    switch face ?? .offline {
    case .offline:
      p.dashed = true
      p.eyes = .dots
      p.mouth = .none
    case .sleep:
      p.eyes = .closed
      p.mouth = .none
      p.z = lively && !still ? [0.25, 0.4, 0.55, 0.7, 0.85, 0.0][Int(t / 0.6) % 6] : 0.5
    case .idle:
      var dx: CGFloat = 0
      if !still {
        if now >= glanceAt {
          glanceDir = [-1.2, 1.2, -0.8, 0.8].randomElement()!
          glanceUntil = now.addingTimeInterval(1.1)
          glanceAt = now.addingTimeInterval(.random(in: 10...18))
        }
        if now < glanceUntil { dx = glanceDir }
        if now >= blinkAt {
          blinkUntil = now.addingTimeInterval(0.15)
          blinkAt = now.addingTimeInterval(.random(in: 4...8))
        }
      }
      p.eyes = .open(h: !still && now < blinkUntil ? 0.8 : 3.4, dx: dx)
    case .busy:
      let step = still ? 1 : Int(t / 0.5)
      p.eyes = .open(h: 3.2, dx: [-1.3, 0, 1.3, 0][step % 4])
      p.mouth = .dots(step % 3)
      p.ballDy = step % 2 == 0 ? 0 : -0.6
    case .attention:
      p.orange = true
      p.eyes = .wide
      p.mouth = .oh
      p.filled = !still && Int(t / 0.6) % 2 == 0
      p.ball = 1.25
      // as on the buddy (WAIT_FROM in the firmware)
      switch waitingSince.map({ now.timeIntervalSince($0) }) ?? 0 {
      case ..<300: break
      case ..<7200:
        p.eyes = .half
        p.mouth = .flat
        p.web = now.timeIntervalSince(waitingSince!) >= 1800
      default:
        p.eyes = .socket
        p.mouth = .teeth
      }
    case .done:
      p.eyes = .happy
      p.mouth = .grin
      let step = still ? 0 : Int(t / 0.5) % 4
      p.sparkle = [2.2, 1.2, 2.2, 0][step]
      p.ball = [1.35, 1.1, 1.35, 1][step]
    }
    return p
  }
}

// MARK: - Full screen

/// Tells whether the frontmost app is full screen, which is when macOS hides the menu bar.
/// (macOS 27 no longer reports a status item's own visibility through its window's occlusionState.)
/// Two signals: the system presentation options, and a frontmost-app window exactly the size of a
/// display (Chrome's full-screen video, for one). Checked on app and space switches, and every 2 s.
final class FullScreenWatcher {
  private(set) var isFullScreen = false
  private let onChange: (Bool) -> Void
  private var observers: [NSObjectProtocol] = []
  private var options: NSKeyValueObservation?
  private var timer: Timer?

  init(onChange: @escaping (Bool) -> Void) {
    self.onChange = onChange
    let center = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
      observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        self?.check()
        // the full-screen window settles after the space animation: look once more
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { self?.check() }
      })
    }
    options = NSApp.observe(\.currentSystemPresentationOptions) { [weak self] _, _ in
      DispatchQueue.main.async { self?.check() }
    }
    let t = Timer(timeInterval: 2, repeats: true) { [weak self] _ in self?.check() }
    t.tolerance = 0.5
    RunLoop.main.add(t, forMode: .common)
    timer = t
    isFullScreen = Self.frontmostIsFullScreen()
  }

  func check() {
    let now = Self.frontmostIsFullScreen()
    guard now != isFullScreen else { return }
    isFullScreen = now
    onChange(now)
  }

  static func frontmostIsFullScreen() -> Bool {
    let options = NSApp.currentSystemPresentationOptions
    if !options.isDisjoint(with: [.fullScreen, .autoHideMenuBar, .hideMenuBar]) { return true }
    guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier,
          pid != ProcessInfo.processInfo.processIdentifier,
          let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]]
    else { return false }
    let screens = NSScreen.screens.map(\.frame.size)
    return windows.contains { w in
      guard (w[kCGWindowOwnerPID as String] as? pid_t) == pid,
            (w[kCGWindowLayer as String] as? Int) == 0,
            let b = w[kCGWindowBounds as String] as? NSDictionary,
            let r = CGRect(dictionaryRepresentation: b as CFDictionary)
      else { return false }
      // a maximized window stops below the menu bar; only a full-screen one covers the whole display
      return screens.contains { abs($0.width - r.width) < 1 && abs($0.height - r.height) < 1 }
    }
  }
}
