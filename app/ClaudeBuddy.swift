// Blip — menu bar app
//
// Lives in the menu bar (no Dock icon). It runs the Node bridge as a child process and shows what
// Claude is up to as an animated face in the menu bar (MenuBarFace.swift). Click it for the popover:
// the session in focus, the session picker, plan usage (PopoverView.swift); right-click for a plain
// menu. Everything else is in the web control panel (http://127.0.0.1:7337).
//
// The buddy hardware is optional. The app is complete without it: the popover shows the buddy's
// screen either way (without one, the bridge runs the buddy's firmware itself: bridge/virtual.js),
// and when a buddy is plugged in, it also shows the controls for it (see BuddyState.hardware).
//
// Build + install: make app   (see app/build.sh)
// CLI: "Blip.app/Contents/MacOS/ClaudeBuddy" --login on|off|status

import AppKit
import Combine
import ServiceManagement
import SwiftUI

let home = FileManager.default.homeDirectoryForCurrentUser
// The folder and the log keep the project's old name, Claude Buddy, as do the bundle id and the
// executable: existing installs carry on without a move.
let supportDir = home.appendingPathComponent("Library/Application Support/Claude Buddy")
let bridgeDir = supportDir.appendingPathComponent("bridge")
/// The bridge's settings. BUDDY_STATE_FILE moves it, as it does for the bridge (to try the app against a test bridge).
let stateFile = ProcessInfo.processInfo.environment["BUDDY_STATE_FILE"].map { URL(fileURLWithPath: $0) } ?? supportDir.appendingPathComponent("state.json")
/// The local key, which the bridge writes next to them: changes to phone access need it (bridge/control.js).
let controlKeyFile = stateFile.deletingLastPathComponent().appendingPathComponent("control.key")
/// The node to run the bridge with, as install.sh or `make app` found it (see NodeFinder.swift).
let nodePathFile = supportDir.appendingPathComponent("node-path")
let logURL = home.appendingPathComponent("Library/Logs/Claude Buddy.log")
/// Where "Build a Blip…" leads: the project's page, from Info.plist. No address, no menu item.
let projectURL = (Bundle.main.object(forInfoDictionaryKey: "BuddyProjectURL") as? String).flatMap { $0.isEmpty ? nil : URL(string: $0) }

// MARK: - The bridge child process

final class Bridge {
  private var process: Process?
  private var lastStart = Date.distantPast
  private var quitting = false
  private var node: NodeFinder.Found?   // found once per launch, looked for again if it disappears
  private var finding = false
  private var saidNoNode = false

  /// Called whenever the bridge doesn't answer: start it if nothing answers on the port.
  /// (If you run `make bridge` by hand, the app just uses that one.)
  func ensureRunning(reachable: Bool) {
    guard !quitting, !reachable, process == nil, !finding, Date().timeIntervalSince(lastStart) > 5 else { return }
    lastStart = Date()
    if let node, FileManager.default.isExecutableFile(atPath: node.path) { return start(node) }
    // finding node may ask your login shell, which can take a few seconds: off the main thread
    finding = true
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let found = NodeFinder.find(home: home, recorded: nodePathFile, env: ProcessInfo.processInfo.environment)
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.finding = false
        self.node = found
        guard let found else {
          if !self.saidNoNode {
            self.log("can't start the bridge: no Node.js \(NodeFinder.minimumMajor) or newer found. "
                     + "Install one, then run ./install.sh (or make app) again; see INSTALL.md")
          }
          self.saidNoNode = true
          return
        }
        self.saidNoNode = false
        self.log("node \(found.version): \(found.path) (\(found.source))")
        if !self.quitting && self.process == nil { self.start(found) }
      }
    }
  }

  private func start(_ node: NodeFinder.Found) {
    lastStart = Date()
    let server = bridgeDir.appendingPathComponent("server.js")
    guard FileManager.default.fileExists(atPath: server.path) else {
      log("can't start the bridge: \(server.path) is missing; run ./install.sh (or make app) again")
      return
    }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: node.path)
    p.arguments = [server.path]
    p.currentDirectoryURL = bridgeDir
    var env = ProcessInfo.processInfo.environment
    env["BUDDY_STATE_FILE"] = stateFile.path
    let nodeDir = (node.path as NSString).deletingLastPathComponent
    env["PATH"] = [nodeDir, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].joined(separator: ":")
    p.environment = env
    if let out = logHandle() {
      p.standardOutput = out
      p.standardError = out
    }
    p.terminationHandler = { [weak self] _ in
      DispatchQueue.main.async { self?.process = nil }
    }
    do {
      try p.run()
      process = p
    } catch {
      log("can't start the bridge: \(error.localizedDescription)")
    }
  }

  func stop() {
    quitting = true
    guard let p = process, p.isRunning else { return }
    p.terminate()
    let deadline = Date().addingTimeInterval(2)
    while p.isRunning && Date() < deadline { usleep(50_000) }
  }

  private func logHandle() -> FileHandle? {
    let fm = FileManager.default
    try? fm.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    if let size = (try? fm.attributesOfItem(atPath: logURL.path))?[.size] as? Int, size > 5_000_000 {
      try? fm.removeItem(at: logURL)  // keep the log small
    }
    if !fm.fileExists(atPath: logURL.path) { fm.createFile(atPath: logURL.path, contents: nil) }
    let h = try? FileHandle(forWritingTo: logURL)
    h?.seekToEndOfFile()
    return h
  }

  private func log(_ s: String) { appLog(s) }
}

/// A line in ~/Library/Logs/Claude Buddy.log (next to the bridge's output).
func appLog(_ s: String) {
  guard let h = try? FileHandle(forWritingTo: logURL) else { return }
  h.seekToEndOfFile()
  h.write("\(Date()) [app] \(s)\n".data(using: .utf8)!)
  try? h.close()
}

// MARK: - App

#if !HARNESS
@main
#endif
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, NSPopoverDelegate {
  static var shared: AppDelegate?

  static func main() {
    let args = CommandLine.arguments
    if let i = args.firstIndex(of: "--login") {
      exit(LoginItem.cli(i + 1 < args.count ? args[i + 1] : "status"))
    }
    let app = NSApplication.shared
    let delegate = AppDelegate()
    shared = delegate
    app.delegate = delegate
    app.setActivationPolicy(.accessory)  // menu bar only, no Dock icon
    app.run()
  }

  private let bridge = Bridge()
  let model = BuddyModel()
  private lazy var phone = PhoneAccess(model: model)
  private lazy var away = AwayMode(model: model, phone: phone)
  private lazy var notifier = Notifier(model: model,
                                       isLooking: { [weak self] in self?.popover.isShown ?? false },
                                       open: { [weak self] in self?.showPopover() })
  private var statusItem: NSStatusItem!
  private var icon: MenuBarFace!
  private var fullScreen: FullScreenWatcher!
  private var lastTip = ""
  private var lastHardware: BuddyState.Hardware?
  private let menu = NSMenu()
  private let popover = NSPopover()
  private var subscriptions = Set<AnyCancellable>()
  private var state: BuddyState? { model.state }

  func applicationDidFinishLaunching(_ notification: Notification) {
    // one copy only
    let me = Bundle.main.bundleIdentifier ?? ""
    if NSRunningApplication.runningApplications(withBundleIdentifier: me).count > 1 {
      NSApp.terminate(nil)
      return
    }
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    let button = statusItem.button!
    button.action = #selector(statusItemClicked)
    button.target = self
    button.sendAction(on: [.leftMouseUp, .rightMouseUp])
    icon = MenuBarFace(button: button)
    menu.delegate = self

    // While an app is full screen nobody can see the icon: pause it and save the CPU.
    fullScreen = FullScreenWatcher { [weak self] on in
      guard let self else { return }
      appLog(on ? "an app is full screen: menu bar icon paused" : "full screen ended: menu bar icon live again")
      self.icon.paused = on
      if !on { self.updateIcon(self.model.face) }
    }
    icon.paused = fullScreen.isFullScreen

    popover.behavior = .transient
    popover.animates = true
    popover.delegate = self

    model.onUnreachable = { [weak self] in self?.bridge.ensureRunning(reachable: false) }
    model.$face.combineLatest(model.$state)
      .receive(on: RunLoop.main)
      .sink { [weak self] face, _ in self?.updateIcon(face) }
      .store(in: &subscriptions)
    model.start()
    notifier.start()
    phone.checkHooks()
    phone.watchForPhones()
  }

  func applicationWillTerminate(_ notification: Notification) {
    bridge.stop()
  }

  // MARK: status item: click for the popover, right-click (or control-click) for the menu

  @objc private func statusItemClicked() {
    let event = NSApp.currentEvent
    if event?.type == .rightMouseUp || event?.modifierFlags.contains(.control) == true {
      popover.performClose(nil)
      statusItem.menu = menu        // attach just long enough to pop it up under the icon
      statusItem.button?.performClick(nil)
      statusItem.menu = nil
    } else if popover.isShown {
      popover.performClose(nil)
    } else {
      showPopover()
    }
  }

  /// Also what a click on a notification does.
  private func showPopover() {
    guard !popover.isShown, let button = statusItem.button else { return }
    popover.contentViewController = makePopoverContent()
    NSApp.activate(ignoringOtherApps: true)  // so the message field can take typing
    popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
  }

  /// Built fresh for each opening and dropped on close: a hidden SwiftUI view would keep animating.
  private func makePopoverContent() -> NSViewController {
    let content = NSHostingController(rootView: PopoverView(
      model: model,
      form: PopoverForm(),
      stage: FaceStage(),
      setAnimateIcon: { [weak self] on in self?.setAnimateIcon(on) },
      openPanel: { [weak self] in self?.popover.performClose(nil); self?.openPanel() },
      openLog: { [weak self] in self?.openLog() },
      quit: { [weak self] in self?.quit() },
      setNotify: { [weak self] kind, on in self?.notifier.set(kind, on) }))
    content.sizingOptions = .preferredContentSize
    return content
  }

  func popoverWillShow(_ notification: Notification) {
    model.watchScreen(true)
    icon.holdStill = true   // the popover's head is the animated one now
  }
  func popoverDidClose(_ notification: Notification) {
    model.watchScreen(false)
    icon.holdStill = false
    popover.contentViewController = nil
  }

  private func updateIcon(_ face: Face) {
    icon.show(face, waitingSince: model.waitingSince)
    if let hw = state?.hardware, hw != lastHardware {   // one line in the log per change
      lastHardware = hw
      appLog(hw == .live ? "buddy connected: showing its screen and controls"
             : hw == .away ? "buddy away: its controls are hidden" : "no buddy: running as a menu bar app only")
    }
    let tip = tipText()
    // every change to the status item redraws it: only when the text changes, never in full screen
    guard !fullScreen.isFullScreen, tip != lastTip else { return }
    lastTip = tip
    statusItem.button?.toolTip = tip
    statusItem.button?.setAccessibilityLabel(tip)
  }

  /// The icon's tooltip: what Claude is up to. The buddy is mentioned only if there is one to miss.
  func tipText() -> String {
    guard let s = state else { return "Blip: starting the bridge…" }
    let hb = s.heartbeat
    let buddy = s.hardware == .away ? " (\(s.awayText.lowercased()))" : ""
    switch model.claudeFace {
    case .attention: return "Claude needs you: \(hb.msg)" + buddy
    case .busy: return "Claude is working: \(hb.msg)" + buddy
    case .done: return "Claude is done" + buddy
    case .idle: return "Blip: idle" + buddy
    case .sleep, .offline: return "Blip: no Claude sessions" + buddy
    }
  }

  // MARK: menu

  func menuNeedsUpdate(_ menu: NSMenu) {
    menu.removeAllItems()

    // status lines
    let hardware = state?.hardware ?? .none
    if let s = state {
      switch hardware {
      case .live: menu.addItem(info("Buddy connected\(s.device.fw.map { " · firmware \($0)" } ?? "")"))
      case .away: menu.addItem(info(s.awayText))
      case .none: break   // no buddy, nothing to say about one
      }
      let hb = s.heartbeat
      let claude: String
      if s.simulate != nil { claude = "Demo mode: \(hb.msg)" }
      else if hb.total == 0 { claude = "Claude: no sessions" }
      else if hb.waiting == 0, hb.running > 0, let f = s.focusSession, f.status == "busy" {
        claude = "Claude: \(f.name): \([f.verb ?? "", f.obj ?? ""].filter { !$0.isEmpty }.joined(separator: " "))"
      }
      else if hb.waiting > 0 { claude = "Claude needs you: \(hb.msg)" }
      else if hb.running > 0 { claude = "Claude: \(hb.msg)" }
      else { claude = "Claude: \(hb.total) session\(hb.total == 1 ? "" : "s"), idle" }
      menu.addItem(info(claude))
      // what's left of the plan, as Claude Code last fetched it
      if let u = s.usage?.value, let plan = u.plan, let first = plan.limits.first {
        let now = Date()
        let (asOf, _) = asOfText(u, now: now)
        let left = first.expired ? "has reset" : "\(Int(first.left.rounded()))% left"
        let scope = first.label == "week" ? "this week" : first.label == "5h" ? "this session" : first.label
        let item = info("Plan: \(left) \(first.expired ? "" : scope + " ")(\(asOf))")
        item.toolTip = plan.limits.map { "\($0.name): \(Int($0.left.rounded()))% left, \(resetText($0, now: now))" }.joined(separator: "\n")
          + "\nToday: \(tokenText(u.days.last?.out ?? 0)) output tokens"
        menu.addItem(item)
      }
    } else {
      menu.addItem(info("Starting the bridge…"))
    }
    if let s = state {
      let items = away.menuItems(s.away?.value)
      if !items.isEmpty { menu.addItem(.separator()) }
      items.forEach(menu.addItem)
    }

    // what the screen shows, the buddy's or the virtual buddy's; brightness only with a buddy
    if let s = state, s.hasScreen {
      menu.addItem(.separator())
      menu.addItem(.sectionHeader(title: hardware == .live ? "Show on the Buddy" : "Show on the Screen"))
      let modes = [("Auto", "auto"), ("Claude", "claude"), ("Sessions", "sessions"), ("Clock", "clock"),
                   ("Message", "message"), ("Today", "stats"), ("Usage", "usage"), ("Timer", "timer")]
      for (title, mode) in modes {
        let item = NSMenuItem(title: title, action: #selector(setMode(_:)), keyEquivalent: "")
        item.target = self
        item.representedObject = mode
        item.state = state?.settings.mode == mode ? .on : .off
        menu.addItem(item)
      }
      if hardware == .live || s.settings.mode == "message" {
        menu.addItem(action("Send a Message…", #selector(sendMessage)))
      }

      let timer = NSMenu()
      for minutes in [5, 15, 25, 50] {
        let item = NSMenuItem(title: "\(minutes) Minutes", action: #selector(startTimer(_:)), keyEquivalent: "")
        item.target = self
        item.tag = minutes
        timer.addItem(item)
      }
      if state?.settings.timer != nil {
        timer.addItem(.separator())
        let stop = NSMenuItem(title: "Stop the Timer", action: #selector(startTimer(_:)), keyEquivalent: "")
        stop.target = self
        stop.tag = 0
        timer.addItem(stop)
      }
      let timerItem = NSMenuItem(title: "Start a Timer", action: nil, keyEquivalent: "")
      timerItem.submenu = timer
      menu.addItem(timerItem)

      if hardware == .live {
        let brightness = NSMenu()
        let levels = [("Dim", 16), ("Low", 64), ("Medium", 128), ("High", 200), ("Max", 255)]
        let current = state?.settings.brightness ?? 255
        let nearest = levels.min { abs($0.1 - current) < abs($1.1 - current) }?.1
        for (title, value) in levels {
          let item = NSMenuItem(title: title, action: #selector(setBrightness(_:)), keyEquivalent: "")
          item.target = self
          item.tag = value
          item.state = value == nearest ? .on : .off
          brightness.addItem(item)
        }
        let brightnessItem = NSMenuItem(title: "Screen Brightness", action: nil, keyEquivalent: "")
        brightnessItem.submenu = brightness
        menu.addItem(brightnessItem)
      }
    }

    // which session is shown in detail: on the buddy if there is one, and in the popover either way
    if let s = state, !s.sessions.isEmpty {
      menu.addItem(.separator())
      menu.addItem(.sectionHeader(title: hardware == .live ? "Session on the Buddy" : "Session in Focus"))
      let following = s.focus?.following ?? true
      let follow = NSMenuItem(title: "Follow the Active Session", action: #selector(setFocus(_:)), keyEquivalent: "")
      follow.target = self
      follow.state = following ? .on : .off
      menu.addItem(follow)
      // a long list keeps the menu short: past nine sessions, the rest go in a submenu, and the ones
      // quiet for 12 hours in another
      let active = s.sessions.filter { !$0.isArchived }, archived = s.sessions.filter(\.isArchived)
      let shown = active.count > 9 ? 8 : 9
      for session in active.prefix(shown) {
        menu.addItem(sessionItem(session, s, following))
      }
      if active.count > shown {
        let more = NSMenu()
        for session in active.dropFirst(shown) { more.addItem(sessionItem(session, s, following)) }
        let moreItem = NSMenuItem(title: "\(active.count - shown) More", action: nil, keyEquivalent: "")
        moreItem.submenu = more
        menu.addItem(moreItem)
      }
      if !archived.isEmpty {
        let box = NSMenu()
        for session in archived { box.addItem(sessionItem(session, s, following)) }
        let boxItem = NSMenuItem(title: "\(archived.count) Archived", action: nil, keyEquivalent: "")
        boxItem.toolTip = "Quiet for 12 hours. Pick one to keep the buddy on it, which brings it back."
        boxItem.submenu = box
        menu.addItem(boxItem)
      }
    }

    menu.addItem(.separator())
    let faces = NSMenu()
    let sims = [("Live", "live"), ("Sleeping", "sleep"), ("Idle", "idle"), ("Working", "busy"),
                ("Needs You", "waiting"), ("Done!", "done")]
    for (title, sim) in sims {
      let item = NSMenuItem(title: title, action: #selector(simulate(_:)), keyEquivalent: "")
      item.target = self
      item.representedObject = sim
      item.state = (state?.simulate ?? "live") == sim ? .on : .off
      faces.addItem(item)
    }
    // the same, skipping ahead: how Blip runs out of patience when nobody answers
    faces.addItem(.separator())
    for (title, stage) in [("Kept Waiting 2 Minutes", "watch"), ("5 Minutes", "drum"), ("15 Minutes", "sigh"),
                           ("Half an Hour", "web"), ("Two Hours", "bones")] {
      let item = NSMenuItem(title: title, action: #selector(simulateWait(_:)), keyEquivalent: "")
      item.target = self
      item.representedObject = stage
      item.state = state?.simulateStage == stage ? .on : .off
      faces.addItem(item)
    }
    let answer = NSMenuItem(title: "Answered at Last", action: #selector(simulate(_:)), keyEquivalent: "")
    answer.target = self
    answer.representedObject = "answered"
    faces.addItem(answer)
    let facesItem = NSMenuItem(title: "Try the Faces", action: nil, keyEquivalent: "")
    facesItem.submenu = faces
    menu.addItem(facesItem)
    if let s = state, let item = phone.menuItem(s.remote?.value) { menu.addItem(item) }

    // app
    menu.addItem(.separator())
    menu.addItem(action("Open Control Panel", #selector(openPanel), key: "o"))
    let login = action("Start at Login", #selector(toggleLogin))
    login.state = LoginItem.enabled ? .on : .off
    if LoginItem.status == .requiresApproval { login.title = "Start at Login (approve in System Settings)" }
    menu.addItem(login)
    let animate = action("Animate Menu Bar Icon", #selector(toggleAnimateIcon))
    animate.state = MenuBarFace.animate ? .on : .off
    menu.addItem(animate)
    menu.addItem(notifier.menuItem(hardware: hardware))
    menu.addItem(action("Open Log", #selector(openLog)))
    // the hardware, quietly: one line, and only what applies
    switch hardware {
    case .none:
      if state != nil, projectURL != nil { menu.addItem(action("Build a Blip…", #selector(openProject))) }
    case .away:
      if state?.device.off == "setting" { menu.addItem(action("Look for the Buddy Again", #selector(lookForBuddy))) }
      menu.addItem(action("Forget This Buddy", #selector(forgetBuddy)))
    case .live:
      break
    }
    menu.addItem(.separator())
    menu.addItem(action("Quit Blip", #selector(quit), key: "q"))
  }

  private func info(_ title: String) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
    item.isEnabled = false
    return item
  }

  private func action(_ title: String, _ sel: Selector, key: String = "") -> NSMenuItem {
    let item = NSMenuItem(title: title, action: sel, keyEquivalent: key)
    item.target = self
    return item
  }

  /// A session in the menu: pick it to keep the buddy on it. The title is capped, as Claude Code's can run long.
  private func sessionItem(_ session: BuddyState.Session, _ s: BuddyState, _ following: Bool) -> NSMenuItem {
    let what = session.status == "waiting" ? "needs you" : session.status == "busy" ? "working" : "idle"
    let name = session.name.count > 48 ? session.name.prefix(47) + "…" : session.name
    let item = NSMenuItem(title: "\(name) (\(what))", action: #selector(setFocus(_:)), keyEquivalent: "")
    item.target = self
    item.representedObject = session.id
    item.state = !following && session.id == s.focus?.id ? .on : .off
    return item
  }

  @objc private func setMode(_ sender: NSMenuItem) {
    if let mode = sender.representedObject as? String { model.setMode(mode) }
  }

  @objc private func setFocus(_ sender: NSMenuItem) {
    model.setFocus(sender.representedObject as? String)  // nil: follow
  }

  @objc private func startTimer(_ sender: NSMenuItem) {
    model.startTimer(minutes: sender.tag)
  }

  @objc private func setBrightness(_ sender: NSMenuItem) {
    model.setBrightness(sender.tag)
  }

  @objc private func simulate(_ sender: NSMenuItem) {
    if let sim = sender.representedObject as? String { model.simulate(sim) }
  }

  @objc private func simulateWait(_ sender: NSMenuItem) {
    if let stage = sender.representedObject as? String { model.simulate("waiting", stage: stage) }
  }

  @objc private func sendMessage() {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = state?.hardware == .live ? "Show a message on the buddy" : "Show a message on the screen"
    alert.informativeText = "The title goes in the yellow strip, the text in the blue area."
    let title = NSTextField(string: state?.settings.message.title ?? "")
    title.placeholderString = "Title"
    let text = NSTextField(string: state?.settings.message.text ?? "")
    text.placeholderString = "Message"
    let stack = NSStackView(views: [title, text])
    stack.orientation = .vertical
    stack.spacing = 8
    stack.frame = NSRect(x: 0, y: 0, width: 300, height: 52)
    title.frame.size.width = 300
    text.frame.size.width = 300
    alert.accessoryView = stack
    alert.addButton(withTitle: "Show")
    alert.addButton(withTitle: "Cancel")
    alert.window.initialFirstResponder = text
    if alert.runModal() == .alertFirstButtonReturn {
      model.showMessage(title: title.stringValue, text: text.stringValue)
    }
  }

  @objc private func openPanel() { NSWorkspace.shared.open(bridgeURL) }

  @objc private func openProject() { if let url = projectURL { NSWorkspace.shared.open(url) } }

  /// Back to the look without hardware. Nothing is lost: plug the buddy in and it is recognized again.
  @objc private func forgetBuddy() { model.forgetBuddy() }

  @objc private func lookForBuddy() { model.setHardware(true) }

  @objc private func openLog() { NSWorkspace.shared.open(logURL) }

  @objc private func toggleLogin() {
    do {
      try LoginItem.set(!LoginItem.enabled)
    } catch {
      NSApp.activate(ignoringOtherApps: true)
      let alert = NSAlert(error: error)
      alert.messageText = "Couldn't change Start at Login"
      alert.runModal()
    }
    if LoginItem.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
  }

  @objc private func toggleAnimateIcon() { setAnimateIcon(!MenuBarFace.animate) }

  private func setAnimateIcon(_ on: Bool) {
    MenuBarFace.animate = on
    icon.refresh()
  }

  @objc private func quit() { NSApp.terminate(nil) }
}
