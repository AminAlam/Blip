// The popover's head when the bridge has no buddy's screen to show, real or virtual (an older bridge,
// or one whose virtual buddy couldn't be loaded): the same printed head, smaller, with a face in its
// window instead of the OLED. The face is the menu bar icon's, drawn large: same poses, from
// the same FaceActor, so the icon and the popover always act alike. It follows Claude (model.face).
//
// Cheap on purpose: the glow and the antenna are Core Animation layers (MoodLayer), and the face is
// redrawn only when its pose changes, which is a few times a second at most.

import SwiftUI

/// Steps the face through its poses while it is on screen. Publishes only when the pose changes.
final class FaceStage: ObservableObject {
  @Published private(set) var pose = FaceActor.Pose()
  private var actor = FaceActor()
  private var timer: Timer?

  deinit { timer?.invalidate() }

  func show(_ face: Face, waitingSince: Date? = nil) {
    actor.waitingSince = waitingSince
    _ = actor.show(face)
    tick()
    guard timer == nil else { return }
    let t = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in self?.tick() }
    t.tolerance = 0.03
    RunLoop.main.add(t, forMode: .common)
    timer = t
  }

  func stop() {
    timer?.invalidate()
    timer = nil
  }

  private func tick() {
    let p = actor.pose(at: Date(), still: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, lively: true)
    if p != pose { pose = p }
  }
}

struct FaceHead: View {
  @ObservedObject var model: BuddyModel
  let stage: FaceStage

  static let scale: CGFloat = 0.64  // of the head that holds the real screen
  private let headSize = CGSize(width: 188, height: 124)
  private let windowSize = CGSize(width: 162, height: 82)

  var body: some View {
    let mood = Mood(face: model.face, doneUntil: model.doneUntil,
                    still: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    ZStack {
      ears
      MoodLayer(part: .antenna, mood: mood, scale: Self.scale)
        .frame(width: 11, height: 20)
        .offset(x: 41, y: -headSize.height / 2 - 9)
      MoodLayer(part: .head, mood: mood, scale: Self.scale)
        .frame(width: headSize.width, height: headSize.height)
      head
    }
    .frame(width: 320, height: 152)
    .onChange(of: model.face, initial: true) { _, face in stage.show(face, waitingSince: model.waitingSince) }
    .onChange(of: model.waitingSince) { _, since in stage.show(model.face, waitingSince: since) }
    .onDisappear { stage.stop() }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(label)
  }

  private var label: String {
    switch model.face {
    case .offline: return "The bridge isn't answering"
    case .sleep: return "No Claude sessions"
    case .idle: return "Claude is idle"
    case .busy: return "Claude is working"
    case .attention: return "Claude needs you"
    case .done: return "Claude is done"
    }
  }

  private var ears: some View {
    HStack(spacing: headSize.width - 8) {
      ForEach(0..<2) { _ in
        RoundedRectangle(cornerRadius: 6)
          .fill(LinearGradient(colors: [claudeOrange, claudeOrange.opacity(0.8)], startPoint: .top, endPoint: .bottom))
          .frame(width: 14, height: 54)
      }
    }
    .offset(y: 3)
  }

  private var head: some View {
    let shape = headOutline(scale: Self.scale)
    return VStack(spacing: 8) {
      FaceWindow(stage: stage)
        .frame(width: windowSize.width, height: windowSize.height)
      VStack(spacing: 3) {
        ForEach(0..<3) { _ in Capsule().fill(Color.black.opacity(0.45)).frame(width: 20, height: 2) }
      }
    }
    .padding(.top, 13)
    .frame(width: headSize.width, height: headSize.height, alignment: .top)
    .background(
      shape.fill(LinearGradient(colors: [Color(white: 0.25), Color(red: 0.13, green: 0.14, blue: 0.16)],
                                startPoint: .top, endPoint: .bottom))
        .overlay(shape.strokeBorder(Color.white.opacity(0.09), lineWidth: 1))
        .shadow(color: .black.opacity(0.25), radius: 4, y: 2)
    )
  }
}

/// The face in the head's window, drawn the way the OLED would: lit shapes on black, a little bloom.
/// The only view that follows the stage.
struct FaceWindow: View {
  @ObservedObject var stage: FaceStage

  var body: some View {
    let pose = stage.pose
    ZStack {
      RoundedRectangle(cornerRadius: 7).fill(Color(white: 0.03))
      // bloom: the same shapes again, blurred by the window server (see OLEDView)
      features(pose).blur(radius: 3).opacity(0.65)
      features(pose)
      RoundedRectangle(cornerRadius: 7)
        .fill(LinearGradient(colors: [.white.opacity(0.07), .clear], startPoint: .topLeading, endPoint: UnitPoint(x: 0.7, y: 1)))
    }
    .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Color.white.opacity(0.06)))
    .opacity(pose.dashed ? 0.5 : 1)   // the bridge isn't answering
  }

  /// The icon's geometry (18 x 18 units, head centred on x = 9), scaled up to fill the window.
  private func features(_ p: FaceActor.Pose) -> some View {
    Canvas { ctx, size in
      let u = size.height / 10.6
      ctx.translateBy(x: size.width / 2 - 9 * u, y: size.height / 2 - 11.5 * u)
      ctx.scaleBy(x: u, y: u)
      let ink = GraphicsContext.Shading.color(oledBlue)
      let line = StrokeStyle(lineWidth: 1.15, lineCap: .round, lineJoin: .round)

      if p.web {
        let c = CGPoint(x: 1.4, y: 6.6)
        var web = Path()
        for end in [CGPoint(x: 7.6, y: 6.8), CGPoint(x: 5.4, y: 10.2), CGPoint(x: 1.6, y: 12.6)] {
          web.move(to: c)
          web.addLine(to: end)
        }
        for r: CGFloat in [1.7, 3.2, 4.7] {
          web.move(to: CGPoint(x: c.x + r, y: c.y + 0.1))
          web.addCurve(to: CGPoint(x: c.x + 0.1, y: c.y + r), control1: CGPoint(x: c.x + r * 0.62, y: c.y + r * 0.5),
                       control2: CGPoint(x: c.x + r * 0.5, y: c.y + r * 0.62))
        }
        ctx.stroke(web, with: ink, style: StrokeStyle(lineWidth: 0.25))
      }

      for cx: CGFloat in [6.4, 11.6] {
        let cy: CGFloat = 9.7
        switch p.eyes {
        case .half:
          var e = Path()
          e.move(to: CGPoint(x: cx - 1.8, y: cy - 0.3))
          e.addLine(to: CGPoint(x: cx + 1.8, y: cy - 0.3))
          e.addCurve(to: CGPoint(x: cx - 1.8, y: cy - 0.3), control1: CGPoint(x: cx + 1.5, y: cy + 2.8),
                     control2: CGPoint(x: cx - 1.5, y: cy + 2.8))
          ctx.fill(e, with: ink)
        case .socket:
          ctx.stroke(Path(ellipseIn: CGRect(x: cx - 1.9, y: cy - 1.9, width: 3.8, height: 3.8)), with: ink, style: line)
        case let .open(h, dx):
          let r = min(1.1, h / 2)
          ctx.fill(Path(roundedRect: CGRect(x: cx + dx - 1.1, y: cy - h / 2, width: 2.2, height: h), cornerRadius: r), with: ink)
        case .wide:
          ctx.fill(Path(ellipseIn: CGRect(x: cx - 1.5, y: cy - 1.9, width: 3, height: 3.8)), with: ink)
        case .dots:
          ctx.fill(Path(ellipseIn: CGRect(x: cx - 0.9, y: cy - 0.9, width: 1.8, height: 1.8)), with: ink)
        case .closed:
          var l = Path()
          l.move(to: CGPoint(x: cx - 1.4, y: cy + 0.7))
          l.addCurve(to: CGPoint(x: cx + 1.4, y: cy + 0.7), control1: CGPoint(x: cx - 0.6, y: cy + 1.5),
                     control2: CGPoint(x: cx + 0.6, y: cy + 1.5))
          ctx.stroke(l, with: ink, style: line)
        case .happy:
          var l = Path()
          l.move(to: CGPoint(x: cx - 1.5, y: cy + 1.0))
          l.addLine(to: CGPoint(x: cx, y: cy - 0.7))
          l.addLine(to: CGPoint(x: cx + 1.5, y: cy + 1.0))
          ctx.stroke(l, with: ink, style: line)
        }
      }

      switch p.mouth {
      case .none: break
      case .smile, .grin:
        let w: CGFloat = p.mouth == .grin ? 2.6 : 1.8, depth: CGFloat = p.mouth == .grin ? 2.4 : 1.4
        var m = Path()
        m.move(to: CGPoint(x: 9 - w, y: 13.0))
        m.addCurve(to: CGPoint(x: 9 + w, y: 13.0), control1: CGPoint(x: 9 - w / 2, y: 13 + depth),
                   control2: CGPoint(x: 9 + w / 2, y: 13 + depth))
        ctx.stroke(m, with: ink, style: line)
      case let .dots(active):
        for (i, x) in [6.9, 9.0, 11.1].enumerated() {
          let r: CGFloat = i == active ? 0.85 : 0.5
          ctx.fill(Path(ellipseIn: CGRect(x: x - r, y: 13.6 - r, width: 2 * r, height: 2 * r)), with: ink)
        }
      case .oh:
        ctx.fill(Path(ellipseIn: CGRect(x: 8.1, y: 12.6, width: 1.8, height: 2.1)), with: ink)
      case .flat:
        ctx.fill(Path(roundedRect: CGRect(x: 7, y: 13.4, width: 4, height: 0.9), cornerRadius: 0.45), with: ink)
      case .teeth:
        for x: CGFloat in [5.9, 7.7, 9.5, 11.3] { ctx.fill(Path(CGRect(x: x - 0.3, y: 13.2, width: 1.2, height: 2)), with: ink) }
      }

      // needs you: a "!" beside the face, in the panel's yellow, hopping in step with the icon's flash
      if p.orange {
        let x: CGFloat = 16.3, dy: CGFloat = p.filled ? -0.7 : 0
        let alarm = GraphicsContext.Shading.color(oledYellow)
        ctx.fill(Path(roundedRect: CGRect(x: x - 0.6, y: 8.0 + dy, width: 1.2, height: 4.0), cornerRadius: 0.6), with: alarm)
        ctx.fill(Path(ellipseIn: CGRect(x: x - 0.7, y: 13.0 + dy, width: 1.4, height: 1.4)), with: alarm)
      }

      // asleep: a "z" drifting up and away
      if let z = p.z {
        let s: CGFloat = 1.6 + 0.9 * z, x = 14.4 + 2.2 * z, y = 10.4 - 2.6 * z
        var zz = Path()
        zz.move(to: CGPoint(x: x, y: y - s))
        zz.addLine(to: CGPoint(x: x + s, y: y - s))
        zz.addLine(to: CGPoint(x: x, y: y))
        zz.addLine(to: CGPoint(x: x + s, y: y))
        ctx.opacity = sin(.pi * z)
        ctx.stroke(zz, with: ink, style: StrokeStyle(lineWidth: 0.8, lineCap: .round, lineJoin: .round))
        ctx.opacity = 1
      }

      // done: sparkles on both sides, taking turns
      if p.eyes == .happy {
        let star = GraphicsContext.Shading.color(oledYellow)
        for (c, s) in [(CGPoint(x: 2.2, y: 8.6), p.sparkle), (CGPoint(x: 16.0, y: 13.2), 2.2 - p.sparkle)] where s > 0.2 {
          var path = Path()
          for i in 0..<8 {
            let a = CGFloat(i) * .pi / 4 - .pi / 2, r = i % 2 == 0 ? s : s * 0.4
            let pt = CGPoint(x: c.x + r * cos(a), y: c.y + r * sin(a))
            if i == 0 { path.move(to: pt) } else { path.addLine(to: pt) }
          }
          path.closeSubpath()
          ctx.fill(path, with: star)
        }
      }
    }
  }
}
