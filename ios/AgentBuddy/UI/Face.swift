// The buddy's face, drawn the way the menu bar draws it (app/MenuBarFace.swift): a rounded head
// with an antenna, two eyes, a mouth. One face per session, and a big one for the whole fleet.

import SwiftUI

enum Mood: Equatable {
  case idle, busy, waiting, done, sleep, offline

  init(_ s: Session) {
    if s.isWaiting { self = .waiting } else if s.isBusy { self = .busy } else if s.isArchived { self = .sleep }
    else if s.result == "done" { self = .done } else { self = .idle }
  }
}

struct BuddyFace: View {
  let mood: Mood
  var size: CGFloat = 40
  /// Blinks, glances and moving dots; off for small faces in long lists.
  var animated = true

  @Environment(\.colorScheme) private var scheme
  @Environment(\.accessibilityReduceMotion) private var still

  var body: some View {
    TimelineView(.animation(minimumInterval: 0.1, paused: !animated || still)) { tl in
      Canvas { gc, sz in draw(&gc, sz, t: animated && !still ? tl.date.timeIntervalSinceReferenceDate : 0) }
    }
    .frame(width: size, height: size)
    .accessibilityLabel(label)
  }

  private var label: String {
    switch mood {
    case .idle: "idle"
    case .busy: "working"
    case .waiting: "needs you"
    case .done: "done"
    case .sleep: "asleep"
    case .offline: "offline"
    }
  }

  private var ink: Color {
    switch mood {
    case .waiting: Theme.orange
    case .done: Theme.green
    case .offline: .gray
    default: Theme.ink(scheme)
    }
  }

  private func draw(_ gc: inout GraphicsContext, _ sz: CGSize, t: Double) {
    let k = min(sz.width, sz.height) / 18
    gc.scaleBy(x: k, y: k)
    let c = ink
    let filled = mood == .waiting

    // antenna, a little right of centre like the printed one; its ball bobs while working
    let bob = mood == .busy ? sin(t * 5) * 0.4 : 0
    var ant = Path()
    ant.move(to: CGPoint(x: 12.2, y: 4.4))
    ant.addLine(to: CGPoint(x: 12.2, y: 2.4 + bob))
    gc.stroke(ant, with: .color(c), lineWidth: 1.1)
    let r = mood == .waiting ? 1.6 : 1.35
    gc.fill(Path(ellipseIn: CGRect(x: 12.2 - r, y: 1.7 + bob - r, width: 2 * r, height: 2 * r)), with: .color(c))

    // head
    let head = Path(roundedRect: CGRect(x: 1.7, y: 4.4, width: 14.6, height: 12.4), cornerRadius: 4.2, style: .continuous)
    if filled {
      gc.fill(head, with: .color(c))
    } else {
      gc.fill(head, with: .color(c.opacity(scheme == .dark ? 0.10 : 0.07)))
      gc.stroke(head, with: .color(c.opacity(mood == .offline ? 0.6 : 1)),
                style: StrokeStyle(lineWidth: 1.25, dash: mood == .offline ? [1.7, 1.3] : []))
    }
    let face: Color = filled ? (scheme == .dark ? Color(white: 0.1) : .white) : c

    // eyes
    let blink = mood == .idle && t > 0 && t.truncatingRemainder(dividingBy: 4.2) < 0.14
    let glance = mood == .busy && t > 0 ? sin(t * 1.3) * 0.7 : 0
    for cx in [6.4, 11.6] {
      let cy = 9.7
      switch mood {
      case .sleep:
        var l = Path()
        l.move(to: CGPoint(x: cx - 1.4, y: cy + 0.7))
        l.addQuadCurve(to: CGPoint(x: cx + 1.4, y: cy + 0.7), control: CGPoint(x: cx, y: cy + 1.8))
        gc.stroke(l, with: .color(face), style: StrokeStyle(lineWidth: 1.1, lineCap: .round))
      case .done:
        var l = Path()
        l.move(to: CGPoint(x: cx - 1.5, y: cy + 1.0))
        l.addLine(to: CGPoint(x: cx, y: cy - 0.7))
        l.addLine(to: CGPoint(x: cx + 1.5, y: cy + 1.0))
        gc.stroke(l, with: .color(face), style: StrokeStyle(lineWidth: 1.2, lineCap: .round, lineJoin: .round))
      case .waiting:
        gc.fill(Path(ellipseIn: CGRect(x: cx - 1.5, y: cy - 1.9, width: 3, height: 3.8)), with: .color(face))
      case .offline:
        gc.fill(Path(ellipseIn: CGRect(x: cx - 0.9, y: cy - 0.9, width: 1.8, height: 1.8)), with: .color(face))
      case .idle, .busy:
        let h = blink ? 0.5 : 3.0
        gc.fill(Path(roundedRect: CGRect(x: cx + glance - 1.1, y: cy - h / 2, width: 2.2, height: h), cornerRadius: min(1.1, h / 2)),
                with: .color(face))
      }
    }

    // mouth
    switch mood {
    case .idle, .done:
      let w = mood == .done ? 2.6 : 1.8, depth = mood == .done ? 2.4 : 1.4
      var m = Path()
      m.move(to: CGPoint(x: 9 - w, y: 13))
      m.addCurve(to: CGPoint(x: 9 + w, y: 13), control1: CGPoint(x: 9 - w / 2, y: 13 + depth), control2: CGPoint(x: 9 + w / 2, y: 13 + depth))
      gc.stroke(m, with: .color(face), style: StrokeStyle(lineWidth: 1.1, lineCap: .round))
    case .busy:
      let active = t > 0 ? Int(t * 3) % 3 : 1
      for (i, x) in [6.9, 9.0, 11.1].enumerated() {
        let r = i == active ? 0.85 : 0.5
        gc.fill(Path(ellipseIn: CGRect(x: x - r, y: 13.6 - r, width: 2 * r, height: 2 * r)), with: .color(face))
      }
    case .waiting:
      gc.fill(Path(ellipseIn: CGRect(x: 8.1, y: 12.6, width: 1.8, height: 2.1)), with: .color(face))
    case .sleep, .offline:
      break
    }

    // asleep: a "z" drifting up out of the head
    if mood == .sleep {
      let p = t > 0 ? (t / 2.4).truncatingRemainder(dividingBy: 1) : 0.4
      gc.opacity = sin(.pi * p)
      gc.draw(Text("z").font(.system(size: 4, weight: .bold, design: .rounded)).foregroundStyle(c),
              at: CGPoint(x: 15.6 + p * 1.2, y: 3.6 - p * 2.6))
    }
  }
}
