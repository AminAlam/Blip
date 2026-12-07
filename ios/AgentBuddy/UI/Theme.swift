// Colours, type and small shared pieces. Warm and calm, like the buddy on the desk: one orange for
// "needs you", green for "done", everything else quiet.

import SwiftUI

enum Theme {
  static let orange = Color(red: 0.96, green: 0.52, blue: 0.22)
  static let green = Color(red: 0.30, green: 0.74, blue: 0.45)
  static let red = Color(red: 0.90, green: 0.29, blue: 0.25)
  static let blue = Color(red: 0.36, green: 0.58, blue: 0.95)

  static func ink(_ scheme: ColorScheme) -> Color { scheme == .dark ? .white : Color(white: 0.08) }
}

/// Backgrounds that work without an asset catalog (tests, the Mac harness).
struct Surface {
  static func page(_ s: ColorScheme) -> Color { s == .dark ? Color(red: 0.07, green: 0.066, blue: 0.062) : Color(red: 0.965, green: 0.955, blue: 0.94) }
  static func card(_ s: ColorScheme) -> Color { s == .dark ? Color(red: 0.12, green: 0.115, blue: 0.11) : .white }
  static func sunken(_ s: ColorScheme) -> Color { s == .dark ? Color(red: 0.045, green: 0.043, blue: 0.04) : Color(red: 0.93, green: 0.92, blue: 0.905) }
  static func line(_ s: ColorScheme) -> Color { s == .dark ? Color.white.opacity(0.08) : Color.black.opacity(0.07) }
}

struct Card<Content: View>: View {
  @Environment(\.colorScheme) private var scheme
  var accent: Color? = nil
  @ViewBuilder var content: Content

  var body: some View {
    content
      .padding(16)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Surface.card(scheme), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
      .overlay {
        RoundedRectangle(cornerRadius: 22, style: .continuous)
          .strokeBorder(accent?.opacity(0.55) ?? Surface.line(scheme), lineWidth: accent == nil ? 1 : 1.5)
      }
      .shadow(color: .black.opacity(scheme == .dark ? 0 : 0.04), radius: 10, y: 4)
  }
}

struct SectionTitle: View {
  let text: String
  var count: Int? = nil
  var body: some View {
    HStack(spacing: 6) {
      Text(text.uppercased()).font(.caption.weight(.semibold)).tracking(0.8).foregroundStyle(.secondary)
      if let count, count > 0 {
        Text("\(count)").font(.caption2.weight(.bold)).monospacedDigit()
          .padding(.horizontal, 6).padding(.vertical, 1.5)
          .background(.secondary.opacity(0.15), in: Capsule())
          .foregroundStyle(.secondary)
      }
      Spacer()
    }
    .padding(.horizontal, 4)
  }
}

/// Where a session runs, as a small symbol.
struct SurfaceBadge: View {
  let surface: String?
  var body: some View {
    if let (symbol, name) = Self.info(surface) {
      Label(name, systemImage: symbol)
        .labelStyle(.titleAndIcon)
        .font(.caption2.weight(.medium))
        .foregroundStyle(.secondary)
    }
  }

  static func info(_ s: String?) -> (String, String)? {
    switch s {
    case "vscode": ("chevron.left.forwardslash.chevron.right", "VS Code")
    case "desktop": ("macwindow", "Desktop")
    case "jetbrains": ("hammer", "JetBrains")
    case "terminal": ("terminal", "Terminal")
    default: nil
    }
  }
}

/// A block of real command text: monospaced, selectable, scrolls sideways.
/// Code or a command. Lines wrap, so nothing hides off to the side; a long one shows its first
/// lines and a button for the rest (`expanded` lets the card know when all of it was on screen).
struct CodeBlock: View {
  @Environment(\.colorScheme) private var scheme
  let text: String
  var lines: Int = 6
  var tint: Color? = nil
  var expanded: Binding<Bool>? = nil
  @State private var open = false

  /// More than fits in `lines` (counting about 44 characters to a wrapped line).
  static func isLong(_ text: String, lines: Int) -> Bool {
    text.split(separator: "\n", omittingEmptySubsequences: false).count > lines || text.count > lines * 44
  }

  private var isOpen: Bool { expanded?.wrappedValue ?? open }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(text)
        .font(.system(.footnote, design: .monospaced))
        .foregroundStyle(tint ?? Theme.ink(scheme))
        .lineLimit(isOpen ? nil : lines)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
      if Self.isLong(text, lines: lines) {
        Button(isOpen ? "Show less" : "Show all of it") {
          if let expanded { expanded.wrappedValue.toggle() } else { open.toggle() }
        }
        .font(.caption.weight(.semibold))
        .buttonStyle(.borderless)
        .tint(Theme.orange)
        .padding(.horizontal, 12)
        .padding(.bottom, 10)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Surface.sunken(scheme), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
  }
}

/// "3 min", "1 h 4 min": how long something has been going.
func elapsed(_ ms: Double) -> String {
  let s = max(0, Int(ms / 1000))
  if s < 60 { return "\(s) s" }
  let m = s / 60
  if m < 60 { return "\(m) min" }
  if m >= 48 * 60 { return "\(m / 1440) days" }
  if m >= 24 * 60 { return "\(m / 60) h" }
  return m % 60 == 0 ? "\(m / 60) h" : "\(m / 60) h \(m % 60) min"
}

extension View {
  func inlineTitle() -> some View {
    #if os(iOS)
    navigationBarTitleDisplayMode(.inline)
    #else
    self
    #endif
  }
}
