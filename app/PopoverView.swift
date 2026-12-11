// The popover that opens from the menu bar icon: the buddy's head, the session in focus, a picker
// for which session that is, plan usage, and quick controls.
//
// The head always shows the buddy's screen, with the firmware's own faces and animations: mirrored
// from the buddy when one is plugged in, otherwise from the virtual buddy, the same firmware running
// in the bridge (BuddyState.screen). What that screen shows (the modes, and a mode's own control:
// the timer, the message) can be picked either way. The rest depends on the hardware
// (BuddyState.hardware):
//   live   a buddy is plugged in: also the message box at all times, and brightness
//   away   there is a buddy but it is unplugged: one dim line about it
//   none   no buddy has ever been connected: nothing about hardware at all
// FaceHead, a drawn face, stands in only when the bridge has no screen to show (an older bridge).

import ServiceManagement
import SwiftUI

let claudeOrange = Color(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255)
let oledYellow = Color(red: 0xFF / 255, green: 0xD8 / 255, blue: 0x4A / 255)
let oledBlue = Color(red: 0x5E / 255, green: 0xC8 / 255, blue: 0xFF / 255)

/// What's being typed, dragged or pointed at in the popover. A class rather than @State: in this SDK
/// @State is a macro whose plugin ships only with Xcode, and the app builds with the command line tools alone.
final class PopoverForm: ObservableObject {
  @Published var title = ""
  @Published var text = ""
  @Published var brightness: Double = 255
  @Published var loginOn = LoginItem.enabled
  @Published var animateIcon = MenuBarFace.animate
  @Published var notify: [Notifier.Kind: Bool] = [:]   // switched while the popover is open
  @Published var hovered: String?  // the session row under the pointer
  @Published var showArchived = false
}

/// "2:34", or "1h02" from an hour on: the same as on the buddy.
func clockText(_ seconds: Double) -> String {
  let s = max(0, Int(seconds))
  return s >= 3600 ? String(format: "%dh%02d", s / 3600, s / 60 % 60) : String(format: "%d:%02d", s / 60, s % 60)
}

/// "now", "12m", "3h", "2d"
func agoText(_ seconds: Double) -> String {
  let s = max(0, Int(seconds))
  if s < 60 { return "now" }
  return s < 3600 ? "\(s / 60)m" : s < 86400 ? "\(s / 3600)h" : "\(s / 86400)d"
}

/// Tokens the way the buddy writes them: "855k", "4.0M", "12M".
func tokenText(_ n: Double) -> String {
  if n < 500 { return "0" }
  if n < 999_500 { return "\(Int((n / 1000).rounded()))k" }
  return n < 9_950_000 ? String(format: "%.1fM", n / 1_000_000) : "\(Int((n / 1_000_000).rounded()))M"
}

/// "resets Fri 03:00", "resets in 3h 20m", "has reset": the same words as on the buddy.
func resetText(_ limit: BuddyState.Usage.Limit, now: Date) -> String {
  guard limit.resetsAt > 0 else { return "" }
  let mins = Int(((limit.resetsAt / 1000 - now.timeIntervalSince1970) / 60).rounded())
  if mins <= 0 { return "has reset" }
  if mins < 60 { return "resets in \(mins)m" }
  if mins < 24 * 60 { return String(format: "resets in %dh %02dm", mins / 60, mins % 60) }
  let f = DateFormatter()
  f.locale = Locale(identifier: "en_US_POSIX")
  f.dateFormat = "EEE HH:mm"
  return "resets \(f.string(from: Date(timeIntervalSince1970: limit.resetsAt / 1000)))"
}

/// How old the plan figures are: ("as of 21:56", false), or ("3h old", true) once they are stale.
func asOfText(_ usage: BuddyState.Usage, now: Date) -> (String, Bool) {
  guard let plan = usage.plan else { return ("", false) }
  let age = now.timeIntervalSince1970 - plan.at / 1000
  if age * 1000 > usage.staleMs {
    return (age < 48 * 3600 ? "\(Int((age / 3600).rounded()))h old" : "\(Int((age / 86400).rounded()))d old", true)
  }
  let f = DateFormatter()
  f.locale = Locale(identifier: "en_US_POSIX")
  f.dateFormat = "HH:mm"
  return ("as of \(f.string(from: Date(timeIntervalSince1970: plan.at / 1000)))", false)
}

/// SF Symbol for the bridge's action icons (the buddy draws its own 9 x 9 versions).
func actionSymbol(_ icon: String?) -> String {
  switch icon {
  case "run": return "terminal"
  case "edit": return "pencil"
  case "read": return "doc.text"
  case "find": return "magnifyingglass"
  case "web": return "globe"
  case "agent": return "person.2"
  case "todo": return "checklist"
  case "think": return "ellipsis.bubble"
  case "mcp": return "powerplug"
  default: return "sparkles"
  }
}

struct PopoverView: View {
  @ObservedObject var model: BuddyModel
  @ObservedObject var form: PopoverForm
  let stage: FaceStage
  let setAnimateIcon: (Bool) -> Void
  let openPanel: () -> Void
  let openLog: () -> Void
  let quit: () -> Void
  var setNotify: (Notifier.Kind, Bool) -> Void = { _, _ in }

  var body: some View {
    VStack(spacing: 12) {
      if model.state?.hasScreen ?? true {
        BuddyHead(model: model, feed: model.screenFeed)
          .padding(.top, 8)
      } else {
        FaceHead(model: model, stage: stage)
          .padding(.top, 6)
      }
      // elapsed times tick once a second, only while the popover is open
      TimelineView(.periodic(from: .now, by: 1)) { tl in
        VStack(spacing: 10) {
          FocusCard(model: model, now: tl.date)
          if let s = model.state, !s.sessions.isEmpty {
            SessionPicker(model: model, form: form, state: s, now: tl.date)
          } else if let s = model.state, s.hardware != .live, s.simulate == nil, (s.lastHookAt ?? 0) == 0 {
            // without a buddy, hooks are the whole connection: say so while nothing has arrived
            Text("Nothing from Claude Code yet. Sessions show up here once its hooks report to the bridge.")
              .font(.caption).foregroundStyle(.tertiary)
              .frame(maxWidth: .infinity, alignment: .leading)
              .fixedSize(horizontal: false, vertical: true)
          }
          if let u = model.state?.usage?.value {
            UsageCard(usage: u, now: tl.date)
          }
          if let line = model.state?.today?.waitLine, !line.isEmpty {
            Text(line).font(.caption).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.85)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 2)
              .help("Time on the clock while at least one session waited for your answer, with this Mac awake and away mode off. \"Usually\" is the median of your last 50 answers.")
          }
        }
      }
      if let s = model.state {
        Divider()
        controls(s)
      }
      Divider()
      footer
    }
    .padding(16)
    .frame(width: 352)
    .onAppear(perform: sync)
    .onChange(of: model.state?.settings.brightness) { _, _ in syncBrightness() }
  }

  private func sync() {
    form.title = model.state?.settings.message.title ?? ""
    form.text = model.state?.settings.message.text ?? ""
    syncBrightness()
    form.loginOn = LoginItem.enabled
  }

  private func syncBrightness() {
    form.brightness = Double(model.state?.settings.brightness ?? 255)
  }

  // MARK: controls

  private static let faces = [("live", "Live", "dot.radiowaves.left.and.right"), ("sleep", "Sleeping", "moon.zzz"),
                              ("idle", "Idle", "face.smiling"), ("busy", "Working", "sparkles"),
                              ("waiting", "Needs you", "exclamationmark.bubble"), ("done", "Done!", "party.popper")]

  @ViewBuilder private func controls(_ s: BuddyState) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      if s.hasScreen { screenControls(s) }
      switch s.hardware {
      case .live: buddyControls(s)
      case .away:
        // everything that needs the buddy is hidden, its settings kept
        Label(s.awayText, systemImage: "cable.connector")
          .font(.caption).foregroundStyle(.tertiary)
          .help(s.device.enabled == false
            ? "The bridge isn't looking for the buddy. Turn it back on from the right-click menu or the control panel."
            : "Until you plug it in, the screen above is the virtual buddy's, and its brightness control is hidden")
      case .none: EmptyView()
      }
      tryTheFaces(s)
    }
  }

  /// What the screen shows, the buddy's or the virtual buddy's: the modes, the timer while it's
  /// picked or running, and the message box while Message is picked (always, with a buddy).
  @ViewBuilder private func screenControls(_ s: BuddyState) -> some View {
      ModeGrid(mode: s.settings.mode) { model.setMode($0) }

      if s.settings.mode == "timer" || s.settings.timer != nil {
        TimerRow(model: model, timer: s.settings.timer)
      }

      if s.hardware == .live || s.settings.mode == "message" {
        HStack(spacing: 6) {
          TextField("Title", text: $form.title).frame(width: 84)
          TextField("Show a message…", text: $form.text).onSubmit(sendMessage)
          Button(action: sendMessage) { Image(systemName: "paperplane.fill") }
            .help(s.hardware == .live ? "Show this message on the buddy" : "Show this message on the screen")
            .disabled(form.title.isEmpty && form.text.isEmpty)
        }
        .textFieldStyle(.roundedBorder)
      }
  }

  /// What only makes sense with a buddy on the desk: the screen's brightness.
  @ViewBuilder private func buddyControls(_ s: BuddyState) -> some View {
      HStack(spacing: 8) {
        Image(systemName: "sun.min").foregroundStyle(.secondary)
        Slider(value: $form.brightness, in: 0...255) { editing in
          if !editing { model.setBrightness(Int(form.brightness)) }
        }
        Image(systemName: "sun.max").foregroundStyle(.secondary)
      }
      .help("Screen brightness")
  }

  private func tryTheFaces(_ s: BuddyState) -> some View {
      HStack(spacing: 4) {
        Text("Try the faces").font(.caption).foregroundStyle(.secondary)
          .help("Plays each state with three made-up sessions, so you can see what it looks like")
        Spacer(minLength: 4)
        ForEach(Self.faces, id: \.0) { id, name, symbol in
          let on = (s.simulate ?? "live") == id
          Button { model.simulate(id) } label: {
            Image(systemName: symbol)
              .frame(width: 26, height: 20)
              .foregroundStyle(on ? Color.white : Color.primary)
              .background(on ? claudeOrange : Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 6))
          }
          .buttonStyle(.plain)
          .help(name)
        }
      }
  }

  private func sendMessage() {
    model.showMessage(title: form.title, text: form.text)
  }

  private func notify(_ kind: Notifier.Kind) -> Binding<Bool> {
    Binding(get: { form.notify[kind] ?? kind.isOn }, set: { on in
      form.notify[kind] = on
      setNotify(kind, on)
    })
  }

  // MARK: footer

  private var footer: some View {
    HStack(spacing: 12) {
      Circle().fill(deviceColor).frame(width: 7, height: 7)
      Text(deviceLine).font(.caption).foregroundStyle(.secondary).lineLimit(1)
      Spacer()
      Button(action: openPanel) { Image(systemName: "macwindow") }
        .help("Open the control panel in your browser")
      Menu {
        Toggle("Show Prompt Text", isOn: Binding(get: { model.state?.settings.showPrompts ?? true },
                                                 set: { model.setShowPrompts($0) }))
        Divider()
        Toggle("Start at Login", isOn: Binding(get: { form.loginOn }, set: { on in
          try? LoginItem.set(on)
          form.loginOn = LoginItem.enabled
          if LoginItem.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        }))
        Toggle("Animate Menu Bar Icon", isOn: Binding(get: { form.animateIcon }, set: { on in
          form.animateIcon = on
          setAnimateIcon(on)
        }))
        Menu("Notifications") {
          Toggle("When Claude Needs You", isOn: notify(.needsYou))
          Toggle("When a Long Task Finishes", isOn: notify(.done))
          if let s = model.state, s.hardware != .none {
            Divider()
            Toggle("Also While the Buddy Is Plugged In", isOn: notify(.withBuddy))
          }
        }
        Button("Open Log", action: openLog)
        if let s = model.state, s.hardware == .away {
          Divider()
          if s.device.off == "setting" { Button("Look for the Buddy Again") { model.setHardware(true) } }
          Button("Forget This Buddy") { model.forgetBuddy() }
        }
        Divider()
        Button("Quit Blip", action: quit)
      } label: {
        Image(systemName: "gearshape")
      }
      .menuStyle(.borderlessButton)
      .menuIndicator(.hidden)
      .fixedSize()
    }
    .buttonStyle(.borderless)
  }

  /// The status line: the buddy when one is plugged in, otherwise the connection that matters
  /// without one, which is Claude Code's hooks.
  private var deviceLine: String {
    guard let s = model.state else { return "Starting the bridge…" }
    if s.hardware == .live { return "Buddy connected" + (s.device.fw.map { " · firmware \($0)" } ?? "") }
    if s.simulate != nil { return "Demo: made-up sessions" }
    return (s.lastHookAt ?? 0) > 0 || !s.sessions.isEmpty ? "Listening to Claude Code" : "Waiting for Claude Code"
  }

  private var deviceColor: Color {
    guard let s = model.state else { return .gray }
    if s.hardware == .live { return .green }
    return (s.lastHookAt ?? 0) > 0 || !s.sessions.isEmpty ? .green : .gray
  }
}

// MARK: - The session in focus

/// What the buddy is showing in detail: the session's name and state, what it is doing, your prompt,
/// todo progress. The same facts as on the little screen, with room to breathe.
struct FocusCard: View {
  @ObservedObject var model: BuddyModel
  let now: Date

  var body: some View {
    let (symbol, color, title, badge) = headline
    let session = model.state?.focusSession
    HStack(alignment: .top, spacing: 12) {
      Image(systemName: symbol)
        .font(.system(size: 22, weight: .medium))
        .foregroundStyle(color)
        .frame(width: 32, height: 26)
        .contentTransition(.symbolEffect(.replace))
      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(title).font(.headline).lineLimit(1)
            .help(session.map { $0.name == $0.project ? "" : "\($0.name), in \($0.project)" } ?? "")
          if !badge.isEmpty {
            Text(badge)
              .font(.system(size: 9.5, weight: .semibold))
              .padding(.horizontal, 5).padding(.vertical, 1.5)
              .foregroundStyle(color)
              .background(color.opacity(0.15), in: Capsule())
              .fixedSize()
          }
          Spacer(minLength: 0)
          if model.state?.simulate != nil {
            Button("Back to Live") { model.simulate("live") }.controlSize(.small)
          } else if let t = elapsed(session) {
            Text(t).font(.subheadline).monospacedDigit().foregroundStyle(.secondary)
          }
        }
        if let s = session { details(s) } else { Text(emptyText).font(.subheadline).foregroundStyle(.secondary) }
        if let other = otherWaiting {
          Button { model.setFocus(nil) } label: {
            Label("\(other.name) needs you", systemImage: "exclamationmark.bubble.fill")
              .font(.caption.weight(.semibold))
              .foregroundStyle(.orange)
          }
          .buttonStyle(.plain)
          .help("Follow the active session again, to see what it asks for")
        }
      }
    }
  }

  @ViewBuilder private func details(_ s: BuddyState.Session) -> some View {
    let verb = s.verb ?? "", obj = s.obj ?? ""
    if s.status != "idle", !verb.isEmpty {
      HStack(spacing: 5) {
        Image(systemName: actionSymbol(s.icon)).font(.caption).foregroundStyle(.secondary).frame(width: 14)
        (Text(s.status == "waiting" ? verb + "?" : verb).fontWeight(.medium)
          + Text(obj.isEmpty ? "" : "  " + obj).foregroundStyle(.secondary))
          .font(.subheadline.monospaced())
          .lineLimit(s.status == "waiting" ? 3 : 1)
          .truncationMode(.middle)
      }
    } else if s.status == "idle" {
      Text(idleLine(s)).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
    }
    if let p = s.prompt, !p.isEmpty {
      Text("“\(p)”").font(.caption).italic().foregroundStyle(.secondary).lineLimit(2)
    }
    if let t = s.todos, t.total > 0 {
      HStack(spacing: 6) {
        TodoBar(done: t.done, total: t.total, active: s.status == "busy")
        Text("\(t.done)/\(t.total)").font(.caption).monospacedDigit().foregroundStyle(.secondary)
      }
      if !t.task.isEmpty { Text(t.task).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
    }
    if s.status != "idle", let n = s.tools, n > 0 {
      Text(counters(s)).font(.caption).foregroundStyle(.tertiary)
    }
  }

  private func counters(_ s: BuddyState.Session) -> String {
    let n = s.tools ?? 0, f = s.files ?? 0
    var out = "\(n) tool call\(n == 1 ? "" : "s")"
    if f > 0 { out += " · \(f) file\(f == 1 ? "" : "s") changed" }
    if let m = s.mode, m == "plan" { out += " · plan mode" }
    return out
  }

  private func idleLine(_ s: BuddyState.Session) -> String {
    switch s.result {
    case "done": return "Done in \(clockText((s.lastDuration ?? 0) / 1000)) · " + counters(s)
    case "error": return "The last turn hit an error"
    default: return "Nothing running"
    }
  }

  private func elapsed(_ s: BuddyState.Session?) -> String? {
    guard let s, let since = s.since else { return nil }
    let secs = now.timeIntervalSince1970 - since / 1000
    return s.status == "idle" ? (s.result == nil ? nil : agoText(secs) + (secs < 60 ? "" : " ago")) : clockText(secs)
  }

  /// A session that needs you while you look at another one (you picked it by hand).
  private var otherWaiting: BuddyState.Session? {
    guard let s = model.state, let id = s.focus?.id else { return nil }
    return s.sessions.first { $0.status == "waiting" && $0.id != id }
  }

  private var emptyText: String { model.state == nil ? "It runs in the background" : "No Claude sessions" }

  private var headline: (String, Color, String, String) {
    guard let state = model.state else { return ("hourglass", .secondary, "Starting the bridge…", "") }
    let demo = state.simulate != nil
    guard let s = state.focusSession else { return ("moon.zzz.fill", .secondary, "Sleeping", demo ? "DEMO" : "") }
    let tag = demo ? "DEMO · " : ""
    if s.status == "waiting" { return ("exclamationmark.bubble.fill", .orange, s.name, tag + "NEEDS YOU") }
    if model.claudeFace == .done, s.status == "idle" { return ("party.popper.fill", .green, s.name, tag + "DONE") }
    if s.status == "busy" { return ("sparkles", claudeOrange, s.name, tag + "WORKING") }
    if s.result == "error" { return ("exclamationmark.triangle", .secondary, s.name, tag + "ERROR") }
    return ("face.smiling", .secondary, s.name, tag + "IDLE")
  }
}

/// One segment per todo, like the bar on the buddy.
struct TodoBar: View {
  let done: Int
  let total: Int
  let active: Bool

  var body: some View {
    HStack(spacing: 2) {
      ForEach(0..<min(total, 24), id: \.self) { i in
        let scaled = total > 24 ? i * total / 24 : i
        RoundedRectangle(cornerRadius: 1.5)
          .fill(scaled < done ? claudeOrange : (scaled == done && active ? claudeOrange.opacity(0.45) : Color.primary.opacity(0.12)))
          .frame(height: 5)
      }
    }
    .frame(maxWidth: 180)
    .accessibilityLabel("\(done) of \(total) todos done")
  }
}

// MARK: - Which session the buddy shows

/// Click a session to keep the buddy on it (a pin). "Follow" hands the choice back to the bridge:
/// a session that needs you first, else the one you last prompted.
struct SessionPicker: View {
  @ObservedObject var model: BuddyModel
  @ObservedObject var form: PopoverForm
  let state: BuddyState
  let now: Date

  // Past this many rows the list scrolls, so a long one doesn't stretch the popover down the screen
  private let maxRows = 6
  private let rowHeight: CGFloat = 26
  private let rowGap: CGFloat = 3

  /// Sessions quiet for 12 hours go in the archive (the bridge decides): one row, closed until you open it
  private var active: [BuddyState.Session] { state.sessions.filter { !$0.isArchived } }
  private var archived: [BuddyState.Session] { state.sessions.filter(\.isArchived) }
  private var rowCount: Int { active.count + (archived.isEmpty ? 0 : 1 + (form.showArchived ? archived.count : 0)) }

  var body: some View {
    let following = state.focus?.following ?? true
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 6) {
        Text(state.hardware == .live ? "ON THE BUDDY" : "SESSIONS").font(.system(size: 10, weight: .semibold)).foregroundStyle(.secondary)
        if rowCount > maxRows {
          Text("\(active.count)").font(.system(size: 10, weight: .semibold)).foregroundStyle(.tertiary)
            .monospacedDigit()
            .help("\(active.count) session\(active.count == 1 ? "" : "s"): scroll the list to see them all")
        }
        Spacer()
        Button { model.setFocus(nil) } label: {
          Label("Follow", systemImage: "scope")
            .font(.system(size: 10.5, weight: .semibold))
            .padding(.horizontal, 7).padding(.vertical, 2.5)
            .foregroundStyle(following ? Color.white : Color.primary)
            .background(following ? claudeOrange : Color.primary.opacity(0.07), in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help(following
          ? "Following the active session: one that needs you first, else the one you last prompted"
          : "Go back to following the active session")
        .accessibilityAddTraits(following ? .isSelected : [])
      }
      .padding(.bottom, 2)
      ScrollViewReader { proxy in
        ScrollView(.vertical) {
          VStack(spacing: rowGap) {
            ForEach(active) { s in
              row(s, following: following).id(s.id)
            }
            if !archived.isEmpty {
              archiveRow.id("archive")
              if form.showArchived {
                ForEach(archived) { s in
                  row(s, following: following).id(s.id).opacity(0.7)
                }
              }
            }
          }
        }
        .frame(height: listHeight)
        .scrollBounceBehavior(.basedOnSize)
        // the session in focus stays in sight: the list runs oldest first, so a new one starts below the fold
        .onAppear { reveal(state.focus?.id, proxy) }
        .onChange(of: state.focus?.id) { _, id in withAnimation(.easeOut(duration: 0.2)) { reveal(id, proxy) } }
      }
    }
  }

  /// Every row while they fit; past maxRows, maxRows and half of the next, so the cut row says there is more.
  private var listHeight: CGFloat {
    let n = rowCount
    let rows = CGFloat(min(n, maxRows))
    let full = rows * rowHeight + max(0, rows - 1) * rowGap
    return n > maxRows ? full + rowGap + rowHeight / 2 : full
  }

  private func reveal(_ id: String?, _ proxy: ScrollViewProxy) {
    guard let id, rowCount > maxRows else { return }
    proxy.scrollTo(id)
  }

  /// "Archived 3": click to show or hide the sessions that have been quiet for 12 hours
  private var archiveRow: some View {
    let hovered = form.hovered == "archive"
    return Button { withAnimation(.easeOut(duration: 0.15)) { form.showArchived.toggle() } } label: {
      HStack(spacing: 8) {
        Image(systemName: "archivebox").font(.system(size: 10)).foregroundStyle(.secondary).frame(width: 11)
        Text("Archived").foregroundStyle(.secondary)
        Text("\(archived.count)").foregroundStyle(.tertiary).monospacedDigit()
        Spacer(minLength: 4)
        Image(systemName: form.showArchived ? "chevron.up" : "chevron.down")
          .font(.system(size: 9, weight: .semibold)).foregroundStyle(.tertiary)
          .frame(width: 12)
      }
      .font(.callout)
      .padding(.horizontal, 8)
      .frame(height: rowHeight)
      .background(hovered ? Color.primary.opacity(0.06) : Color.clear, in: RoundedRectangle(cornerRadius: 6))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { inside in
      if inside { form.hovered = "archive" } else if form.hovered == "archive" { form.hovered = nil }
    }
    .help("Sessions that have been quiet for 12 hours. One comes back as soon as Claude Code works in it again, or while you keep the details on it.")
    .accessibilityLabel("Archived, \(archived.count) session\(archived.count == 1 ? "" : "s")")
    .accessibilityValue(form.showArchived ? "shown" : "hidden")
  }

  private func row(_ s: BuddyState.Session, following: Bool) -> some View {
    let focused = s.id == state.focus?.id
    let pinned = focused && !following
    let hovered = form.hovered == s.id
    return Button { model.setFocus(pinned ? nil : s.id) } label: {
      HStack(spacing: 8) {
        Image(systemName: s.status == "waiting" ? "exclamationmark.circle.fill" : "circle.fill")
          .font(.system(size: s.status == "waiting" ? 10 : 7))
          .foregroundStyle(color(s))
          .frame(width: 11)
          .opacity(s.status == "waiting" && Int(now.timeIntervalSinceReferenceDate) % 2 == 1 ? 0.35 : 1)  // a slow blink, in step with the 1 s tick
        Text(s.name).fontWeight(focused ? .semibold : .medium).lineLimit(1).layoutPriority(1)
        // a long name (Claude Code's titles can be) still leaves room for what the session is doing
        Text(what(s)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail)
          .frame(minWidth: 64, alignment: .leading)
        Spacer(minLength: 4)
        Text(time(s)).foregroundStyle(.tertiary).monospacedDigit().fixedSize()
        Image(systemName: pinned ? "pin.fill" : focused ? "scope" : "pin")
          .font(.system(size: 10))
          .foregroundStyle(focused ? claudeOrange : Color.secondary)
          .opacity(focused || hovered ? 1 : 0)
          .frame(width: 12)
      }
      .font(.callout)
      .padding(.horizontal, 8)
      .frame(height: rowHeight)
      .background(focused ? claudeOrange.opacity(0.16) : hovered ? Color.primary.opacity(0.06) : Color.clear,
                  in: RoundedRectangle(cornerRadius: 6))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { inside in
      if inside { form.hovered = s.id } else if form.hovered == s.id { form.hovered = nil }
    }
    .help((s.name == s.project ? "" : "\(s.name), in \(s.project)\n") + (state.hardware != .live
      ? (pinned ? "The details above stay on this session. Click to follow the active one again."
                : "Keep the details above on this session")
      : (pinned ? "The buddy stays on this session. Click to follow the active one again."
                : "Keep the buddy on this session")))
    .accessibilityLabel("\(s.name), \(what(s))")
    .accessibilityAddTraits(focused ? .isSelected : [])
  }

  private func what(_ s: BuddyState.Session) -> String {
    switch s.status {
    case "waiting": return "needs you: " + [s.verb ?? "", s.obj ?? ""].filter { !$0.isEmpty }.joined(separator: " ")
    case "busy":
      let parts = [s.verb ?? "", s.obj ?? ""].filter { !$0.isEmpty }
      return parts.isEmpty ? s.detail : parts.joined(separator: " ")
    default: return s.result == "error" ? "error" : s.result == "done" ? "done" : "idle"
    }
  }

  private func time(_ s: BuddyState.Session) -> String {
    let secs = now.timeIntervalSince1970 - (s.since ?? s.updatedAt) / 1000
    return s.status == "idle" ? agoText(secs) : clockText(secs)
  }

  private func color(_ s: BuddyState.Session) -> Color {
    switch s.status {
    case "busy": return claudeOrange
    case "waiting": return .orange
    default: return .secondary
    }
  }
}

// MARK: - What the screen shows

/// The eight modes, two rows of four; the one picked is orange. Also drawn into the README's
/// animation (tools/media_app.swift), so the buttons there are these.
struct ModeGrid: View {
  let mode: String
  let pick: (String) -> Void

  static let modes = [("auto", "Auto", "wand.and.stars"), ("claude", "Claude", "face.smiling"),
                      ("sessions", "Sessions", "list.bullet"), ("clock", "Clock", "clock"),
                      ("message", "Message", "text.bubble"), ("stats", "Today", "chart.bar.fill"),
                      ("usage", "Usage", "gauge.with.dots.needle.33percent"), ("timer", "Timer", "timer")]
  static let help = [
    "auto": "Claude while it works, the clock when it's quiet",
    "claude": "Always the session in focus",
    "sessions": "Every session at a glance",
    "clock": "Big clock; sessions as dots in the corner",
    "message": "Your own text",
    "stats": "Today: prompts, tool calls, time worked, hour by hour",
    "usage": "How much of your plan is left, and the last seven days",
    "timer": "A countdown; pick how long below",
  ]

  var body: some View {
    VStack(spacing: 4) {
      ForEach([0, 4], id: \.self) { first in
        HStack(spacing: 4) {
          ForEach(Self.modes[first..<first + 4], id: \.0) { id, name, symbol in
            let on = mode == id
            Button { pick(id) } label: {
              HStack(spacing: 5) {
                Image(systemName: symbol).font(.system(size: 11.5, weight: .medium)).frame(width: 15)
                Text(name).font(.system(size: 11, weight: on ? .semibold : .regular)).lineLimit(1)
              }
              .frame(maxWidth: .infinity, minHeight: 26)
              .foregroundStyle(on ? Color.white : Color.primary)
              .background(on ? claudeOrange : Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 7))
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(Self.help[id] ?? name)
            .accessibilityLabel(name)
            .accessibilityAddTraits(on ? .isSelected : [])
          }
        }
      }
    }
  }
}

// MARK: - Timer

/// Shown while the buddy is in Timer mode: start a countdown, see what's left, stop it.
struct TimerRow: View {
  @ObservedObject var model: BuddyModel
  let timer: BuddyState.Countdown?

  var body: some View {
    HStack(spacing: 4) {
      if let t = timer {
        TimelineView(.periodic(from: .now, by: 1)) { tl in
          let left = t.endsAt / 1000 - tl.date.timeIntervalSince1970
          Text(left > 0 ? "\(clockText(left)) left" : "Time's up!")
            .font(.caption).monospacedDigit().foregroundStyle(.secondary)
        }
      } else {
        Text("Count down").font(.caption).foregroundStyle(.secondary)
      }
      Spacer(minLength: 4)
      ForEach([5, 15, 25, 50], id: \.self) { minutes in
        Button { model.startTimer(minutes: minutes) } label: {
          Text("\(minutes)m")
            .font(.caption.weight(.medium))
            .frame(width: 34, height: 20)
            .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .help("Start a \(minutes) minute countdown on the screen")
      }
      if timer != nil {
        Button { model.startTimer(minutes: 0) } label: {
          Image(systemName: "stop.fill")
            .font(.system(size: 9))
            .frame(width: 26, height: 20)
            .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .help("Stop the timer")
      }
    }
  }
}

// MARK: - Usage

/// What's left of the plan (a fuel gauge with a mark for an even pace) and output tokens per day.
/// The same picture as the buddy's Usage screen.
struct UsageCard: View {
  let usage: BuddyState.Usage
  let now: Date

  var body: some View {
    let (asOf, stale) = asOfText(usage, now: now)
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        Text("PLAN USAGE").font(.system(size: 10, weight: .semibold)).foregroundStyle(.secondary)
        Spacer()
        if !asOf.isEmpty {
          Label(asOf, systemImage: stale ? "exclamationmark.arrow.circlepath" : "clock")
            .font(.system(size: 10))
            .foregroundStyle(stale ? AnyShapeStyle(Color.orange) : AnyShapeStyle(.tertiary))
            .help(asOfHelp(stale: stale))
        }
      }
      HStack(alignment: .top, spacing: 14) {
        plan(stale: stale).frame(maxWidth: .infinity, alignment: .leading)
        week
      }
    }
    .padding(.horizontal, 2)
  }

  private func asOfHelp(stale: Bool) -> String {
    let r = usage.refresh
    if let error = r?.error, r?.on == true {
      return "When Claude Code last fetched these figures. Asking it for fresh ones failed: \(error)."
    }
    if r?.on == true {
      return stale
        ? "These figures are old. The bridge asks Claude Code for fresh ones every 10 minutes while it works, and every hour otherwise."
        : "When Claude Code last fetched these figures. The bridge asks it for fresh ones every 10 minutes while it works; Claude Code fetches them as /usage does."
    }
    return (stale ? "These figures are old. " : "When Claude Code last fetched these figures. ")
      + "Claude Code fetches them rarely: around when a session starts, and when you open /usage. To have the bridge ask for them every 10 minutes, turn on Keep the plan figures fresh in the control panel."
  }

  // MARK: plan

  @ViewBuilder private func plan(stale: Bool) -> some View {
    if let first = usage.plan?.limits.first {
      let rest = usage.plan!.limits.dropFirst()
      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
          Text(first.expired ? "Reset" : "\(Int(first.left.rounded()))%")
            .font(.system(size: 22, weight: .bold, design: .rounded)).monospacedDigit()
            .foregroundStyle(first.low && !first.expired ? Color.orange : Color.primary)
          Text(first.expired ? "waiting for new figures" : leftCaption(first)).font(.callout).foregroundStyle(.secondary).lineLimit(1)
        }
        Gauge(left: first.expired ? 0 : first.left, pace: pace(first), faded: stale || first.expired, low: first.low)
          .frame(height: 7)
          .help(gaugeHelp(first))
        Text(([first.expired ? "\(first.name): the limit has reset" : resetText(first, now: now)] + rest.map { "\($0.label) \($0.expired ? "–" : "\(Int($0.left.rounded()))%")" })
              .filter { !$0.isEmpty }.joined(separator: "  ·  "))
          .font(.caption).foregroundStyle(.secondary).lineLimit(1)
          .help(usage.plan!.limits.map { "\($0.name): \(Int($0.left.rounded()))% left, \(resetText($0, now: now))" }.joined(separator: "\n"))
      }
    } else {
      VStack(alignment: .leading, spacing: 3) {
        Text("No plan figures yet").font(.callout.weight(.medium))
        Text(usage.refresh?.on == true && usage.refresh?.error == nil
             ? "Asking Claude Code for them."
             : "Claude Code hasn't fetched its usage; open /usage there once.")
          .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  private func leftCaption(_ l: BuddyState.Usage.Limit) -> String {
    switch l.label {
    case "week": return "left this week"
    case "5h": return "left this session"
    default: return "left: \(l.label)"
    }
  }

  /// How far through its window the limit is, 0...1.
  private func pace(_ l: BuddyState.Usage.Limit) -> Double? {
    guard l.windowSec > 0, l.resetsAt > 0, !l.expired else { return nil }
    let k = 1 - (l.resetsAt / 1000 - now.timeIntervalSince1970) / l.windowSec
    return (0...1).contains(k) ? k : nil
  }

  private func gaugeHelp(_ l: BuddyState.Usage.Limit) -> String {
    var text = "\(l.name): \(String(format: "%.1f", l.used))% used."
    if let p = pace(l) {
      let even = 100 * (1 - p)
      text += " The mark is where an even pace would be now (\(Int(even.rounded()))% left): you are \(l.left >= even ? "ahead of" : "behind") it."
    }
    return text
  }

  // MARK: the week

  private var week: some View {
    let top = max(1, usage.days.map(\.out).max() ?? 1)
    let today = usage.days.last?.out ?? 0
    return VStack(alignment: .trailing, spacing: 3) {
      HStack(alignment: .bottom, spacing: 3) {
        ForEach(Array(usage.days.enumerated()), id: \.offset) { i, d in
          let inWeek = usage.weekStart <= 0 || dayEnd(d.day) * 1000 > usage.weekStart
          VStack(spacing: 2) {
            RoundedRectangle(cornerRadius: 1.5)
              .fill(inWeek ? AnyShapeStyle(claudeOrange) : AnyShapeStyle(Color.primary.opacity(0.22)))
              .frame(width: 11, height: d.out > 0 ? max(2, 30 * d.out / top) : 1)
              .frame(height: 30, alignment: .bottom)
            Text(weekday(d.day))
              .font(.system(size: 8.5, weight: i == usage.days.count - 1 ? .bold : .regular))
              .foregroundStyle(i == usage.days.count - 1 ? AnyShapeStyle(.primary) : AnyShapeStyle(.tertiary))
          }
          .help(dayHelp(d, inWeek: inWeek))
        }
      }
      Text("\(tokenText(today)) output tokens today").font(.system(size: 10)).foregroundStyle(.secondary)
        .help("The bars count output tokens: what Claude wrote each day (text, thinking, tool calls), from your local transcripts. Orange days count toward this week's limit; grey days were before it reset.")
    }
  }

  private func parse(_ day: String) -> Date? {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd"
    return f.date(from: day)
  }

  private func dayEnd(_ day: String) -> Double {
    (parse(day).map { Calendar.current.date(byAdding: .day, value: 1, to: $0) ?? $0 } ?? .distantFuture).timeIntervalSince1970
  }

  private func weekday(_ day: String) -> String {
    guard let d = parse(day) else { return "?" }
    return String(Calendar.current.veryShortWeekdaySymbols[Calendar.current.component(.weekday, from: d) - 1])
  }

  private func dayHelp(_ d: BuddyState.Usage.Day, inWeek: Bool) -> String {
    let f = DateFormatter()
    f.dateFormat = "EEE d MMM"
    var text = "\(parse(d.day).map(f.string(from:)) ?? d.day): \(tokenText(d.out)) output tokens in \(d.messages) replies"
    let models = d.models.sorted { $0.value > $1.value }.map { "\($0.key) \(tokenText($0.value))" }
    if !models.isEmpty { text += "\n" + models.joined(separator: ", ") }
    if d.messages > 0 {
      text += "\nAlso read: \(tokenText(d.input + d.cacheWrite)) new input, \(tokenText(d.cacheRead)) from cache"
    }
    if !inWeek { text += "\nBefore this week's limit reset" }
    return text
  }
}

/// A fuel gauge: full means everything is left. The notch is where an even pace would be by now.
struct Gauge: View {
  let left: Double      // percent
  let pace: Double?     // 0...1 of the window gone
  let faded: Bool       // old figures
  let low: Bool

  var body: some View {
    GeometryReader { geo in
      let w = geo.size.width
      ZStack(alignment: .leading) {
        Capsule().fill(Color.primary.opacity(0.12))
        Capsule().fill(low ? Color.orange : claudeOrange)
          .opacity(faded ? 0.4 : 1)
          .frame(width: max(left > 0 ? 3 : 0, w * min(100, max(0, left)) / 100))
        if let p = pace {
          Rectangle().fill(Color.primary)
            .frame(width: 1.5, height: geo.size.height + 5)
            .offset(x: w * (1 - p) - 0.75, y: 0)
        }
      }
    }
  }
}

// MARK: - The head

/// The printed buddy, front view: dark head, orange ears and antenna, the real screen in the window.
/// The Nano's LED is hidden inside the case, so its mood shows here as a glow and in the antenna ball.
///
/// Nothing in here redraws on a timer. The glow and the antenna are Core Animation layers (MoodLayer),
/// which the window server animates by itself, and the screen redraws only when a new frame arrives.
/// Drawing the glow in SwiftUI 30 times a second used to cost several percent of a core.
struct BuddyHead: View {
  @ObservedObject var model: BuddyModel
  let feed: ScreenFeed

  private let headSize = CGSize(width: 292, height: 204)

  var body: some View {
    let mood = Mood(face: model.face, doneUntil: model.doneUntil,
                    still: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    ZStack {
      ears
      MoodLayer(part: .antenna, mood: mood)
        .frame(width: 17, height: 31)
        .offset(x: 64, y: -headSize.height / 2 - 14)
      MoodLayer(part: .head, mood: mood)
        .frame(width: headSize.width, height: headSize.height)
      head
    }
    .frame(width: 320, height: 236)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("The buddy's screen")
  }

  private var ears: some View {
    HStack(spacing: headSize.width - 12) {
      ForEach(0..<2) { _ in
        RoundedRectangle(cornerRadius: 9)
          .fill(LinearGradient(colors: [claudeOrange, claudeOrange.opacity(0.8)], startPoint: .top, endPoint: .bottom))
          .frame(width: 22, height: 84)
      }
    }
    .offset(y: 4)
  }

  private var head: some View {
    VStack(spacing: 12) {
      ScreenWindow(model: model, feed: feed)
      VStack(spacing: 4) {
        ForEach(0..<3) { _ in Capsule().fill(Color.black.opacity(0.45)).frame(width: 30, height: 3) }
      }
    }
    .padding(.top, 22)
    .frame(width: headSize.width, height: headSize.height, alignment: .top)
    .background(
      headShape.fill(LinearGradient(colors: [Color(white: 0.25), Color(red: 0.13, green: 0.14, blue: 0.16)],
                                    startPoint: .top, endPoint: .bottom))
        .overlay(headShape.strokeBorder(Color.white.opacity(0.09), lineWidth: 1))
        .shadow(color: .black.opacity(0.25), radius: 4, y: 2)
    )
  }
}

/// The head's outline; `scale` 1 is the head that holds the real screen.
func headOutline(scale k: CGFloat = 1) -> UnevenRoundedRectangle {
  UnevenRoundedRectangle(topLeadingRadius: 52 * k, bottomLeadingRadius: 18 * k,
                         bottomTrailingRadius: 18 * k, topTrailingRadius: 52 * k)
}
let headShape = headOutline()

/// The buddy's screen in its window. The only view that follows the live feed.
struct ScreenWindow: View {
  @ObservedObject var model: BuddyModel
  @ObservedObject var feed: ScreenFeed

  private let screenSize = CGSize(width: 256, height: 128)  // 2 points per OLED pixel

  var body: some View {
    ZStack {
      RoundedRectangle(cornerRadius: 8).fill(Color.black)
      OLEDView(frame: feed.frame)
        .frame(width: screenSize.width, height: screenSize.height)
      if feed.frame == nil { placeholder }
    }
    .frame(width: screenSize.width + 14, height: screenSize.height + 14)
    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.white.opacity(0.06)))
  }

  /// Shown until the first frame arrives: while the bridge starts, and for a moment after the popover opens.
  @ViewBuilder private var placeholder: some View {
    let s = model.state
    VStack(spacing: 8) {
      Image(systemName: s == nil ? "hourglass" : "arrow.down.circle")
        .font(.system(size: 22))
      Text(placeholderText).multilineTextAlignment(.center)
    }
    .font(.system(size: 11, design: .monospaced))
    .foregroundStyle(oledBlue.opacity(0.85))
    .padding(.horizontal, 16)
  }

  private var placeholderText: String {
    guard let s = model.state else { return "starting the bridge…" }
    if let fw = s.device.fw, fw.compare("0.2.0", options: .numeric) == .orderedAscending {
      return "update the buddy to see its screen here:\nmake upload"
    }
    return "waiting for the screen…"
  }
}

/// The LED's mood (the firmware's ledUpdate): a colour, how its brightness moves, and a little body
/// language for the antenna.
struct Mood: Equatable {
  enum Light: Equatable {
    case off
    case steady(Double)
    case breathe(low: Double, high: Double, period: Double)
    case blink(period: Double)
    case fade(until: Date)   // full now, dark at `until`
  }
  enum Gesture: Equatable { case none, bob, wiggle, hop }

  var color = NSColor(claudeOrange)
  var light = Light.off
  var gesture = Gesture.none

  init(face: Face, doneUntil: Date?, still: Bool) {
    switch face {
    case .idle:
      light = still ? .steady(0.2) : .breathe(low: 0.12, high: 0.30, period: 4)
    case .busy:
      light = still ? .steady(0.7) : .breathe(low: 0.35, high: 1, period: 1.5)
      gesture = still ? .none : .bob
    case .attention:
      color = .systemOrange
      light = still ? .steady(1) : .blink(period: 0.5)
      gesture = still ? .none : .wiggle
    case .done:
      color = .systemGreen
      if let until = doneUntil, until > Date() {
        light = still ? .steady(0.6) : .fade(until: until)
        // hop only when the turn has just ended, not when the popover opens late in the celebration
        gesture = !still && until.timeIntervalSinceNow > doneDuration - 0.5 ? .hop : .none
      }
    case .sleep, .offline:
      break
    }
  }
}

/// The glow around the head, or the antenna with its glowing ball, as Core Animation layers.
struct MoodLayer: NSViewRepresentable {
  enum Part { case head, antenna }
  let part: Part
  let mood: Mood
  var scale: CGFloat = 1   // of the head it belongs to

  func makeNSView(context: Context) -> MoodLayerView { MoodLayerView(part: part, scale: scale) }
  func updateNSView(_ view: MoodLayerView, context: Context) { view.show(mood) }
}

final class MoodLayerView: NSView {
  private let part: MoodLayer.Part
  private let scale: CGFloat
  private let body = CALayer()    // everything; the antenna's gestures move it
  private let light = CAShapeLayer()   // the part whose opacity is the LED
  private let stick = CALayer(), ball = CALayer()
  private var shown: Mood?
  private var laidOut = CGSize.zero

  init(part: MoodLayer.Part, scale: CGFloat = 1) {
    self.part = part
    self.scale = scale
    super.init(frame: .zero)
    wantsLayer = true
    layer?.masksToBounds = false
    layer?.addSublayer(body)
    if part == .antenna {
      let orange = NSColor(claudeOrange)
      stick.backgroundColor = orange.withAlphaComponent(0.9).cgColor
      ball.backgroundColor = orange.cgColor
      body.addSublayer(stick)
      body.addSublayer(ball)
    }
    body.addSublayer(light)
    light.shadowOffset = .zero
    light.opacity = 0
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  override func layout() {
    super.layout()
    guard bounds.size != laidOut else { return }
    laidOut = bounds.size
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    body.frame = bounds
    switch part {
    case .head:
      // the head's outline, filled, for its shadow: the head itself is drawn on top
      // (layers count y from the bottom, SwiftUI from the top)
      let flip = CGAffineTransform(translationX: 0, y: bounds.height).scaledBy(x: 1, y: -1)
      let outline = headOutline(scale: scale).path(in: bounds).applying(flip).cgPath
      light.frame = bounds
      light.path = outline
      light.shadowPath = outline
      light.shadowRadius = 22 * max(scale, 0.75)
      light.shadowOpacity = 0.85
    case .antenna:
      let d = bounds.width
      let w = (5 * scale).rounded(.up)
      stick.frame = CGRect(x: (d - w) / 2, y: 0, width: w, height: bounds.height - d + 2)
      ball.frame = CGRect(x: 0, y: bounds.height - d, width: d, height: d)
      ball.cornerRadius = d / 2
      light.frame = ball.frame
      light.path = CGPath(ellipseIn: CGRect(x: 0, y: 0, width: d, height: d), transform: nil)
      light.shadowPath = light.path
      light.shadowRadius = 8 * max(scale, 0.75)
      light.shadowOpacity = 1
    }
    CATransaction.commit()
  }

  func show(_ mood: Mood) {
    guard mood != shown else { return }
    shown = mood
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    light.shadowColor = mood.color.cgColor
    light.fillColor = mood.color.cgColor
    light.removeAllAnimations()
    body.removeAllAnimations()

    switch mood.light {
    case .off:
      light.opacity = 0
    case .steady(let level):
      light.opacity = Float(level)
    case .breathe(let low, let high, let period):
      light.opacity = Float(low)
      let a = CABasicAnimation(keyPath: "opacity")
      a.fromValue = low; a.toValue = high
      a.duration = period / 2
      a.autoreverses = true
      a.repeatCount = .infinity
      a.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
      light.add(a, forKey: "light")
    case .blink(let period):
      light.opacity = 1
      let a = CAKeyframeAnimation(keyPath: "opacity")
      a.values = [1.0, 0.15]
      a.keyTimes = [0, 0.5]
      a.calculationMode = .discrete
      a.duration = period
      a.repeatCount = .infinity
      light.add(a, forKey: "light")
    case .fade(let until):
      light.opacity = 0
      let left = max(0.05, until.timeIntervalSinceNow)
      let a = CABasicAnimation(keyPath: "opacity")
      a.fromValue = min(1, left / doneDuration); a.toValue = 0
      a.duration = left
      light.add(a, forKey: "light")
    }

    if part == .antenna {
      switch mood.gesture {
      case .none:
        break
      case .bob:      // rises and settles with the light
        let a = CABasicAnimation(keyPath: "transform.translation.y")
        a.fromValue = 0; a.toValue = 2 * scale
        a.duration = 0.75
        a.autoreverses = true
        a.repeatCount = .infinity
        a.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        body.add(a, forKey: "gesture")
      case .wiggle:   // a short shake every 1.6 s
        let a = CAKeyframeAnimation(keyPath: "transform.translation.x")
        let swings: [Double] = [0, 2.5, 0, -2.5, 0, 2.5, 0, -2.5, 0, 2.5, 0, -2.5, 0].map { $0 * Double(scale) }
        a.values = swings + [0]
        a.keyTimes = swings.indices.map { NSNumber(value: Double($0) * 0.025 / 1.6) } + [1]
        a.duration = 1.6
        a.repeatCount = .infinity
        body.add(a, forKey: "gesture")
      case .hop:      // three little jumps
        let a = CAKeyframeAnimation(keyPath: "transform.translation.y")
        a.values = [0, 9, 0, 9, 0, 9, 0].map { $0 * Double(scale) }
        a.keyTimes = (0...6).map { NSNumber(value: Double($0) / 6) }
        a.timingFunctions = (0..<6).map { CAMediaTimingFunction(name: $0 % 2 == 0 ? .easeOut : .easeIn) }
        a.duration = 1.2
        body.add(a, forKey: "gesture")
      }
    }
    CATransaction.commit()
  }
}

// MARK: - The OLED

/// Draws a frame the way the panel looks: square pixels with hairline gaps, a little glow, glass on top.
struct OLEDView: View {
  let frame: ScreenFrame?

  var body: some View {
    ZStack {
      Color(white: 0.03)
      if let f = frame {
        let level = 0.35 + 0.65 * f.contrast  // the panel's brightness setting
        // Bloom: the same pixels again, blurred. As a view modifier the blur is done by the window
        // server; as a filter inside the canvas it was the most expensive thing in the popover.
        pixels(f).blur(radius: 3.2).opacity(0.7 * level)
        pixels(f).opacity(level)
      }
      LinearGradient(colors: [.white.opacity(0.07), .clear], startPoint: .topLeading, endPoint: UnitPoint(x: 0.7, y: 1))
    }
  }

  private func pixels(_ f: ScreenFrame) -> some View {
    Canvas { ctx, size in
      ctx.scaleBy(x: size.width / 128, y: size.height / 64)
      ctx.fill(f.yellow, with: .color(oledYellow))
      ctx.fill(f.blue, with: .color(oledBlue))
    }
  }
}
