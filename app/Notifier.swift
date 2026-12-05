// Notifications from the menu bar: when a session needs you (a permission prompt, a question, a plan
// to review), and if you like, when a long task finishes. A buddy on the desk already says so with
// its face, so by default they come only while no buddy is plugged in.
//
// A "needs you" notification waits a few seconds: a prompt you answer at once (you were looking at
// it) never shows up. It goes away by itself once the session stops waiting. Nothing is posted while
// the popover is open, or while you try the faces.

import AppKit
import Combine
import UserNotifications

/// Where notifications go: Notification Center, or a list in tools/notifier_test.swift.
protocol NotificationSink {
  func add(id: String, title: String, subtitle: String, body: String, thread: String)
  func remove(ids: [String])
}

struct SystemNotifications: NotificationSink {
  func add(id: String, title: String, subtitle: String, body: String, thread: String) {
    let c = UNMutableNotificationContent()
    c.title = title
    c.subtitle = subtitle
    c.body = body
    c.sound = .default
    c.threadIdentifier = thread
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: c, trigger: nil)) { error in
      if let error { appLog("notifications: \(error.localizedDescription)") }
    }
  }
  func remove(ids: [String]) { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids) }
}

final class Notifier: NSObject, UNUserNotificationCenterDelegate {
  enum Kind: String, CaseIterable {
    case needsYou = "notifyNeedsYou"     // a session waits for you
    case done = "notifyDone"             // a long task finished
    case withBuddy = "notifyWithBuddy"   // ... even while a buddy is plugged in

    var defaultOn: Bool { self == .needsYou }
    var isOn: Bool { UserDefaults.standard.object(forKey: rawValue) as? Bool ?? defaultOn }
  }

  static let longTask: Double = 60_000 // ms: a turn at least this long counts as a long task

  private let states: AnyPublisher<BuddyState?, Never>
  private let current: () -> BuddyState?
  private let isLooking: () -> Bool    // the popover is open
  private let open: () -> Void         // a notification was clicked
  private let sink: NotificationSink
  private let grace: TimeInterval      // a prompt answered within this never notifies
  private var last: [String: (status: String, since: Double)] = [:]
  private var pending: [String: DispatchWorkItem] = [:]
  private var shown = Set<String>()    // identifiers of notifications still on screen
  private var primed = false           // the first state only tells us where things stand
  private var subscription: AnyCancellable?
  var authorization: UNAuthorizationStatus = .notDetermined

  init(states: AnyPublisher<BuddyState?, Never>, current: @escaping () -> BuddyState?,
       isLooking: @escaping () -> Bool, open: @escaping () -> Void,
       sink: NotificationSink = SystemNotifications(), grace: TimeInterval = 8) {
    self.states = states
    self.current = current
    self.isLooking = isLooking
    self.open = open
    self.sink = sink
    self.grace = grace
  }

  convenience init(model: BuddyModel, isLooking: @escaping () -> Bool, open: @escaping () -> Void) {
    self.init(states: model.$state.eraseToAnyPublisher(), current: { [weak model] in model?.state },
              isLooking: isLooking, open: open)
  }

  /// Follow the sessions. `start()` also takes over Notification Center; a test calls only this.
  func watch() {
    subscription = states.receive(on: RunLoop.main).sink { [weak self] s in self?.update(s) }
  }

  func start() {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    // "needs you" notifications from a previous run describe a state that has moved on
    center.getDeliveredNotifications { list in
      let old = list.map(\.request.identifier).filter { $0.hasPrefix("need.") }
      if !old.isEmpty { center.removeDeliveredNotifications(withIdentifiers: old) }
    }
    refreshAuthorization(ask: Kind.needsYou.isOn || Kind.done.isOn)
    watch()
  }

  // MARK: settings

  func set(_ kind: Kind, _ on: Bool) {
    UserDefaults.standard.set(on, forKey: kind.rawValue)
    guard on else { return }
    if authorization == .denied { openSystemSettings() } else { refreshAuthorization(ask: true) }
  }

  /// Ask macOS once (it shows its own prompt), and remember the answer for the menu.
  func refreshAuthorization(ask: Bool = false) {
    let center = UNUserNotificationCenter.current()
    center.getNotificationSettings { settings in
      DispatchQueue.main.async {
        if settings.authorizationStatus != self.authorization {
          self.authorization = settings.authorizationStatus
          appLog("notifications: \(Self.describe(settings.authorizationStatus))")
        }
        guard ask, settings.authorizationStatus == .notDetermined else { return }
        center.requestAuthorization(options: [.alert, .sound]) { _, error in
          if let error { appLog("notifications: can't ask for permission (\(error.localizedDescription))") }
          DispatchQueue.main.async { self.refreshAuthorization() }
        }
      }
    }
  }

  private static func describe(_ s: UNAuthorizationStatus) -> String {
    switch s {
    case .authorized, .provisional: return "allowed"
    case .denied: return "turned off in System Settings"
    default: return "not asked yet"
    }
  }

  @objc func openSystemSettings() {
    let id = Bundle.main.bundleIdentifier ?? ""
    if let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(id)") {
      NSWorkspace.shared.open(url)
    }
  }

  /// Notifications ▸ in the menu bar's menu. The buddy line only once there has been a buddy.
  func menuItem(hardware: BuddyState.Hardware) -> NSMenuItem {
    refreshAuthorization()   // for next time: the menu is built now
    let menu = NSMenu()
    menu.addItem(toggle("When Claude Needs You", .needsYou))
    menu.addItem(toggle("When a Long Task Finishes", .done))
    if hardware != .none {
      menu.addItem(.separator())
      menu.addItem(toggle("Also While the Buddy Is Plugged In", .withBuddy))
    }
    if authorization == .denied {
      menu.addItem(.separator())
      let fix = NSMenuItem(title: "Turned Off in System Settings…", action: #selector(openSystemSettings), keyEquivalent: "")
      fix.target = self
      menu.addItem(fix)
    }
    let item = NSMenuItem(title: "Notifications", action: nil, keyEquivalent: "")
    item.submenu = menu
    return item
  }

  private func toggle(_ title: String, _ kind: Kind) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: #selector(toggled(_:)), keyEquivalent: "")
    item.target = self
    item.representedObject = kind.rawValue
    item.state = kind.isOn ? .on : .off
    return item
  }

  @objc private func toggled(_ sender: NSMenuItem) {
    guard let raw = sender.representedObject as? String, let kind = Kind(rawValue: raw) else { return }
    set(kind, !kind.isOn)
  }

  // MARK: watching the sessions

  private func update(_ state: BuddyState?) {
    // no bridge, or the demo sessions: start over once the real ones are back
    guard let s = state, s.simulate == nil else {
      primed = false
      last = [:]
      for id in Array(pending.keys) { cancel(id) }
      return
    }
    let ids = Set(s.sessions.map(\.id))
    for id in Array(last.keys) where !ids.contains(id) {   // the session ended
      last[id] = nil
      cancel(id)
      remove("need.\(id)")
    }
    for x in s.sessions {
      let before = last[x.id]
      let since = x.since ?? 0
      last[x.id] = (x.status, since)
      if x.status != "waiting" { cancel(x.id); remove("need.\(x.id)") }
      if x.status != "idle" { remove("done.\(x.id)") }    // working again: that news is old
      guard primed else { continue }
      if x.status == "waiting", before?.status != "waiting" || before?.since != since {
        schedule(x.id, since: since)
      }
      if x.status == "idle", let b = before, b.status != "idle", x.result == "done" || x.result == "error",
         (x.lastDuration ?? 0) >= Self.longTask, allowed(.done, s) {
        post("done.\(x.id)", title: x.name, subtitle: Self.clip(x.prompt ?? "", 90), body: Self.doneText(x), thread: x.id)
      }
    }
    primed = true
  }

  private func schedule(_ id: String, since: Double) {
    cancel(id)
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.pending[id] = nil
      guard let s = self.current(), let x = s.sessions.first(where: { $0.id == id }),
            x.status == "waiting", (x.since ?? 0) == since, self.allowed(.needsYou, s) else { return }
      self.post("need.\(id)", title: x.name, subtitle: "", body: Self.needText(x), thread: id)
    }
    pending[id] = work
    DispatchQueue.main.asyncAfter(deadline: .now() + grace, execute: work)
  }

  private func cancel(_ id: String) {
    pending.removeValue(forKey: id)?.cancel()
  }

  private func allowed(_ kind: Kind, _ s: BuddyState) -> Bool {
    kind.isOn && (Kind.withBuddy.isOn || s.hardware != .live) && s.simulate == nil && !isLooking()
      && (authorization == .authorized || authorization == .provisional)
  }

  private func post(_ id: String, title: String, subtitle: String, body: String, thread: String) {
    sink.add(id: id, title: Self.clip(title, 60), subtitle: subtitle, body: body, thread: thread)
    shown.insert(id)
  }

  private func remove(_ id: String) {
    guard shown.remove(id) != nil else { return }
    sink.remove(ids: [id])
  }

  // MARK: the words

  /// "Asks to run npm test", "Asks: Which database?", "The plan is ready for you to review".
  static func needText(_ x: BuddyState.Session) -> String {
    let verb = x.verb ?? "", obj = clip(x.obj ?? "", 160)
    switch verb {
    case "Answer": return obj.isEmpty ? "Claude has a question for you" : "Asks: \(obj)"
    case "Plan" where obj.hasPrefix("the plan"): return "The plan is ready for you to review"
    case "Allow": return obj.isEmpty ? "Claude needs your permission" : obj   // Claude Code's own words
    case "Agent": return obj.isEmpty ? "Asks to start an agent" : "Asks to start an agent: \(obj)"
    case "Skill": return obj.isEmpty ? "Asks to use a skill" : "Asks to use the \(obj) skill"
    case "Tool": return obj.isEmpty ? "Asks to use a tool" : "Asks to use \(obj)"
    case "", "Thinking": return "Claude needs you"
    default: return obj.isEmpty ? "Asks to \(verb.lowercased())" : "Asks to \(verb.lowercased()) \(obj)"
    }
  }

  /// "Done in 4 min", "Stopped with an error after 2 min".
  static func doneText(_ x: BuddyState.Session) -> String {
    let d = duration((x.lastDuration ?? 0) / 1000)
    return x.result == "error" ? "Stopped with an error after \(d)" : "Done in \(d)"
  }

  static func duration(_ seconds: Double) -> String {
    let s = Int(seconds.rounded())
    if s < 60 { return "\(s) s" }
    if s < 3600 { return "\(Int((Double(s) / 60).rounded())) min" }
    return "\(s / 3600) h \(String(format: "%02d", s / 60 % 60)) min"
  }

  static func clip(_ s: String, _ max: Int) -> String {
    let t = s.split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces)
    return t.count > max ? String(t.prefix(max - 1)) + "…" : t
  }

  // MARK: UNUserNotificationCenterDelegate

  // the app counts as frontmost for a while after its popover was open: show them anyway
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                              withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.banner, .sound, .list])
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler done: @escaping () -> Void) {
    DispatchQueue.main.async {
      if response.actionIdentifier == UNNotificationDefaultActionIdentifier { self.open() }
      done()
    }
  }
}
