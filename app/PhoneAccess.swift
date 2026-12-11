// Phone access: the menu bar's side of remote control (bridge/remote.js, docs/05-phone.md).
// A submenu to turn it on, set the relay, pair a phone and remove one, and the pairing window.
// The window shows the QR code (good for ten minutes and one phone), then asks about the phone that
// scanned it: "Pair this phone?", with the six digits the phone shows too. Nobody is paired without a
// yes. Closing the window cancels the code, and is a no to a phone that waits. The question also
// comes up by itself for a code shown elsewhere (node bridge/pair.js).

import AppKit
import Combine
import CoreImage.CIFilterBuiltins
import SwiftUI

final class PhoneAccess: NSObject {
  private let model: BuddyModel
  private var window: NSWindow?
  private var flow: PairingFlow?
  private var answered = Set<String>()   // phones this window has said yes or no to
  private var watching: AnyCancellable?

  init(model: BuddyModel) {
    self.model = model
  }

  /// The submenu, from the bridge's last state (nil: an older bridge without remote control).
  func menuItem(_ r: BuddyState.Remote?) -> NSMenuItem? {
    guard let r else { return nil }
    let menu = NSMenu()
    let status: String
    if !r.enabled {
      status = "Off"
    } else if r.online {
      let online = r.phones.filter(\.online).count
      status = r.phones.isEmpty ? "On · no phone paired yet" : "On · \(r.phones.count) phone\(r.phones.count == 1 ? "" : "s"), \(online) connected"
    } else {
      status = r.relay?.isEmpty == false ? "On · \(r.error?.isEmpty == false ? r.error! : "can't reach the relay")" : "On · no relay set"
    }
    menu.addItem(info(status))
    if r.waiting > 0 { menu.addItem(info("\(r.waiting) request\(r.waiting == 1 ? "" : "s") waiting on the phone")) }
    if r.enabled {
      recheckHooksIfChanged()
      if hooksReady == false || (hooksReady == nil && r.approvalHook == false) {
        menu.addItem(info("Approvals can't reach phones yet"))
        menu.addItem(action("Let Phones Answer Approvals…", #selector(installHooks)))
      } else if r.approvalHook == false {
        // installed, but the session that asked started before: it keeps the hooks it began with
        menu.addItem(info("Start older sessions again to answer them from phones"))
      }
      if hooksReady == true && longWaits == false {
        menu.addItem(info("Requests wait ten minutes on phones"))
        menu.addItem(action("Let Them Wait Up to 12 Hours…", #selector(installHooks)))
      }
    }
    menu.addItem(.separator())
    menu.addItem(action(r.enabled ? "Turn Off Phone Access" : "Turn On Phone Access", #selector(toggle(_:)), r.enabled))
    let pair = action("Pair a Phone…", #selector(pairPhone))
    pair.isEnabled = r.enabled
    menu.addItem(pair)
    menu.addItem(action("Relay Address…", #selector(setRelay(_:)), r.relay ?? ""))
    if r.conversations != nil {
      menu.addItem(.separator())
      menu.addItem(.sectionHeader(title: "What Phones Can Do"))
      menu.addItem(switchItem("See Conversations", key: "conversations", on: r.conversations == true))
      menu.addItem(switchItem("Start Sessions", key: "startSessions", on: r.startSessions == true))
      menu.addItem(switchItem("Keep This Mac Awake While Claude Works", key: "keepAwake", on: r.keepAwake == true))
      if r.enabled, r.online, let c = r.check, !c.ok, r.conversations == true || r.startSessions == true {
        menu.addItem(info("Held back: the relay isn't serving the expected app"))
        menu.addItem(action("Check the Relay Again", #selector(recheck)))
      }
    }
    if !r.phones.isEmpty {
      menu.addItem(.separator())
      menu.addItem(.sectionHeader(title: "Phones"))
      for p in r.phones {
        let item = NSMenuItem(title: "\(p.name)\(p.online ? " (connected)" : "")", action: nil, keyEquivalent: "")
        let sub = NSMenu()
        if p.code != nil { sub.addItem(info("Code \(p.spacedCode)")) }
        if let pk = p.passkey { sub.addItem(info(pk ? "Locked with a passkey" : "No passkey")) }
        sub.addItem(action("Remove \(p.name)…", #selector(remove(_:)), p))
        item.submenu = sub
        menu.addItem(item)
      }
    }
    menu.addItem(.separator())
    menu.addItem(action("How Phone Access Works", #selector(openDocs)))
    let item = NSMenuItem(title: r.enabled ? "Phone Access (On)" : "Phone Access", action: nil, keyEquivalent: "")
    item.submenu = menu
    return item
  }

  private func info(_ title: String) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
    item.isEnabled = false
    return item
  }

  private func switchItem(_ title: String, key: String, on: Bool) -> NSMenuItem {
    let item = action(title, #selector(flip(_:)), key)
    item.state = on ? .on : .off
    return item
  }

  private func action(_ title: String, _ sel: Selector, _ object: Any? = nil) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: sel, keyEquivalent: "")
    item.target = self
    item.representedObject = object
    return item
  }

  // ---------------------------------------------------------------- actions

  /// A change to phone access. Says why when the bridge turns it down.
  @MainActor @discardableResult
  private func change(_ body: [String: Any], path: String = "api/remote", failed title: String = "That didn't work") async -> [String: Any]? {
    switch await model.remote(body, path: path) {
    case let .success(answer):
      return answer
    case let .failure(error):
      appLog("phone access: \(error.why)")
      NSApp.activate(ignoringOtherApps: true)
      let alert = NSAlert()
      alert.alertStyle = .warning
      alert.messageText = title
      alert.informativeText = error.why
      alert.runModal()
      return nil
    }
  }

  @objc private func toggle(_ sender: NSMenuItem) {
    let on = !((sender.representedObject as? Bool) ?? false)
    guard on else { Task { await change(["enabled": false]) }; return }
    guard confirmOn() else { return }
    if model.state?.remote?.value?.relay?.isEmpty != false {
      guard let relay = askRelay(current: "") else { return }
      Task { await change(["enabled": true, "relay": relay], failed: "Phone access is still off") }
    } else {
      Task { await change(["enabled": true], failed: "Phone access is still off") }
    }
  }

  private func confirmOn() -> Bool {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = "Let your phone answer Claude?"
    alert.informativeText = "A paired phone can approve commands, answer Claude's questions and send messages to your sessions. Everything between them and this Mac is end-to-end encrypted. You can turn it off here at any time."
    alert.addButton(withTitle: "Turn On")
    alert.addButton(withTitle: "Cancel")
    return alert.runModal() == .alertFirstButtonReturn
  }

  // One of the switches: what phones can see and do. Turning the first two on asks first.
  @objc private func flip(_ sender: NSMenuItem) {
    guard let key = sender.representedObject as? String else { return }
    let on = sender.state != .on
    if on, let (title, text) = Self.warnings[key] {
      NSApp.activate(ignoringOtherApps: true)
      let alert = NSAlert()
      alert.messageText = title
      alert.informativeText = text
      alert.addButton(withTitle: "Turn On")
      alert.addButton(withTitle: "Cancel")
      guard alert.runModal() == .alertFirstButtonReturn else { return }
    }
    Task { await change([key: on]) }
  }

  private static let warnings: [String: (String, String)] = [
    "conversations": ("Show your conversations on your phones?",
      "Paired phones will see what you and Claude write, the commands Claude runs and what they print, the code changes in each session's folder, and the files in it (not .env files, keys and the like: those stay here). Keys and passwords are hidden before anything leaves this Mac, and it all stays end-to-end encrypted: the relay can't read it."),
    "startSessions": ("Let your phones start sessions?",
      "A paired phone can start a new Claude Code session, or pick up an old one, in a folder Claude Code has worked in before. Never with permissions skipped: Claude still asks before it edits or runs anything, unless you choose Accept Edits. A phone with a passkey has to use it first."),
  ]

  @objc private func recheck() {
    Task { await change([:], path: "api/remote/check") }
  }

  // ---------------------------------------------------------------- the approval hook
  // A phone answers Claude Code's approvals through one of Blip's hooks (an HTTP hook on
  // PermissionRequest, bridge/install-hooks.js). Hooks installed by an older version lack it, and
  // then approvals never reach a phone. The app asks install-hooks.js (--check, which only reads)
  // when it starts and after installing; the bridge also notices a request that came without it.

  /// What `install-hooks.js --check` said: true, installed with the approval hook (nil: not known yet).
  private var hooksReady: Bool?
  /// And with away mode's Stop hook (the check's exit 3, or 5: the rest works).
  private(set) var awayHookReady: Bool?
  /// And does the approval hook give phones 12 hours, rather than an earlier version's ten minutes
  /// (the check's exit 4, or 5)?
  private var longWaits: Bool?
  /// settings.json's modification date when that was asked: changed since, it's asked again.
  private var hooksCheckedFor: Date?
  private var checkingHooks = false

  private static func settingsDate() -> Date? {
    let file = home.appendingPathComponent(".claude/settings.json").path
    return (try? FileManager.default.attributesOfItem(atPath: file))?[.modificationDate] as? Date
  }

  /// At start, off the main thread.
  func checkHooks() {
    guard !checkingHooks else { return }
    checkingHooks = true
    let date = Self.settingsDate()
    DispatchQueue.global(qos: .utility).async { [weak self] in
      let result = Self.installer(["--check"])
      DispatchQueue.main.async {
        guard let self else { return }
        self.checkingHooks = false
        self.hooksCheckedFor = date
        // no node, or no installer: say nothing rather than offer what can't work
        if let result { self.heard(result) }
      }
    }
  }

  /// When the menu opens: asked again only if settings.json changed since (the installer ran, or
  /// someone edited it), so the menu is right the first time it shows: about 50 ms, rarely (measured).
  private func recheckHooksIfChanged() {
    guard !checkingHooks else { return }
    let date = Self.settingsDate()
    guard date != hooksCheckedFor else { return }
    hooksCheckedFor = date
    if let result = Self.installer(["--check"]) { heard(result) }
  }

  private func heard(_ check: (status: Int32, out: String)) {
    hooksReady = [0, 3, 4, 5].contains(check.status)
    awayHookReady = check.status == 0 || check.status == 4
    longWaits = check.status == 0 || check.status == 3
  }

  /// For away mode: is its Stop hook installed (asked again if settings.json changed)?
  func awayHookInstalled() -> Bool? {
    recheckHooksIfChanged()
    return awayHookReady
  }

  /// Installs Blip's hooks (all of them: one installer) and says how it went, in the background.
  func runInstaller(_ done: @escaping (_ ok: Bool, _ out: String) -> Void) {
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let result = Self.installer([])
      let check = Self.installer(["--check"])
      let date = Self.settingsDate()
      DispatchQueue.main.async {
        guard let self else { return }
        if let check { self.heard(check); self.hooksCheckedFor = date }
        appLog("hooks: \(result?.out.trimmingCharacters(in: .whitespacesAndNewlines) ?? "couldn't run the installer")")
        done(result?.status == 0 && check?.status == 0, result?.out ?? "")
      }
    }
  }

  @objc private func installHooks() {
    NSApp.activate(ignoringOtherApps: true)
    let update = hooksReady == true   // it's there, from an earlier version
    let alert = NSAlert()
    alert.messageText = update ? "Let requests wait up to 12 hours on your phones?" : "Let your phones answer Claude's approvals?"
    alert.informativeText = update
      ? "Blip's approval hook in Claude Code's settings (~/.claude/settings.json) is from an earlier version: a phone has ten minutes to answer, and after that only your Mac can. Blip replaces it with one that waits up to 12 hours. Your Mac still shows its own dialog, and the first answer wins. The file is backed up first, and only Blip's own hooks change."
      : "Blip adds its approval hook to Claude Code's settings (~/.claude/settings.json), so Claude Code sends each approval to Blip too and a paired phone can answer it. Your Mac still shows its own dialog, and the first answer wins. The file is backed up first, and only Blip's own hooks change.\n\nSessions open now keep the hooks they started with: start them again to answer them from a phone."
    alert.addButton(withTitle: "Install")
    alert.addButton(withTitle: "Cancel")
    guard alert.runModal() == .alertFirstButtonReturn else { return }
    runInstaller { ok, out in
        NSApp.activate(ignoringOtherApps: true)
        let done = NSAlert()
        if ok {
          done.messageText = update ? "Requests can wait up to 12 hours" : "Phones can answer approvals"
          done.informativeText = update ? "If a session that's open now still gives phones ten minutes, start it again." : "Claude Code sessions you start from now on send their approvals to your phones too. Sessions open now keep their old hooks until you start them again."
        } else {
          done.alertStyle = .warning
          done.messageText = "The hook wasn't installed"
          done.informativeText = (out.isEmpty ? "Blip couldn't run its installer (no Node.js found)." : out)
            + "\n\nFrom the Blip folder, node bridge/install-hooks.js installs it."
        }
        done.runModal()
    }
  }

  /// Runs the bridge's install-hooks.js (the only code that edits Claude Code's settings) with the
  /// node the bridge runs on. Its exit status and what it printed; nil if it couldn't run at all.
  private static func installer(_ args: [String]) -> (status: Int32, out: String)? {
    let script = bridgeDir.appendingPathComponent("install-hooks.js")
    guard FileManager.default.fileExists(atPath: script.path),
          let node = NodeFinder.find(home: home, recorded: nodePathFile, env: ProcessInfo.processInfo.environment) else { return nil }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: node.path)
    p.arguments = [script.path] + args
    p.currentDirectoryURL = bridgeDir
    p.standardInput = FileHandle.nullDevice
    let pipe = Pipe()
    p.standardOutput = pipe
    p.standardError = pipe
    do { try p.run() } catch { return nil }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()   // the installer prints a few lines, then exits
    p.waitUntilExit()
    return (p.terminationStatus, String(decoding: data, as: UTF8.self))
  }

  @objc private func setRelay(_ sender: NSMenuItem) {
    guard let relay = askRelay(current: sender.representedObject as? String ?? "") else { return }
    Task { await change(["relay": relay], failed: "The relay's address didn't change") }
  }

  private func askRelay(current: String) -> String? {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = "The relay's address"
    alert.informativeText = "Your Cloudflare relay (see relay/README.md), for example https://blip-relay.you.workers.dev. It only ever carries encrypted messages."
    let field = NSTextField(string: current)
    field.placeholderString = "wss://…"
    field.frame = NSRect(x: 0, y: 0, width: 320, height: 24)
    alert.accessoryView = field
    alert.addButton(withTitle: "Save")
    alert.addButton(withTitle: "Cancel")
    alert.window.initialFirstResponder = field
    guard alert.runModal() == .alertFirstButtonReturn else { return nil }
    let v = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    return v.isEmpty ? nil : v
  }

  @objc private func remove(_ sender: NSMenuItem) {
    guard let p = sender.representedObject as? BuddyState.Remote.Phone else { return }
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = "Remove \(p.name)?"
    alert.informativeText = "It won't be able to see your sessions or answer Claude any more. To use it again, pair it again."
    alert.addButton(withTitle: "Remove")
    alert.addButton(withTitle: "Cancel")
    if alert.runModal() == .alertFirstButtonReturn {
      Task { await change(["remove": p.id], path: "api/remote/devices", failed: "\(p.name) wasn't removed") }
    }
  }

  @objc private func openDocs() {
    NSWorkspace.shared.open(URL(string: "https://github.com/AminAlam/Blip/blob/main/docs/05-phone.md")!)
  }

  // ---------------------------------------------------------------- pairing

  @objc private func pairPhone() {
    // a phone is waiting for an answer: that comes first
    if let window, case .ask = flow?.step { NSApp.activate(ignoringOtherApps: true); window.makeKeyAndOrderFront(nil); return }
    Task { @MainActor in
      guard let j = await change([:], path: "api/remote/pair", failed: "No pairing code"), let link = j["link"] as? String,
            let expires = j["expiresAt"] as? Double else { return }
      let remote = model.state?.remote?.value
      show(.code(PairingInfo(link: link, expires: Date(timeIntervalSince1970: expires / 1000),
                             phonesBefore: Set(remote?.phones.map(\.id) ?? []), appURL: PairingInfo.appURL(relay: remote?.relay))))
      NSApp.activate(ignoringOtherApps: true)
      window?.makeKeyAndOrderFront(nil)
    }
  }

  /// From the app's start: a phone that scanned a code waits for a yes, wherever the code was shown.
  func watchForPhones() {
    watching = model.$state.receive(on: RunLoop.main).sink { [weak self] s in
      guard let self, let r = s?.remote?.value else { return }
      MainActor.assumeIsolated { self.heard(r) }
    }
  }

  @MainActor
  private func heard(_ r: BuddyState.Remote) {
    if let p = r.pending?.first {
      guard !answered.contains(p.id), flow?.asked?.id != p.id else { return }
      let byItself = window == nil
      show(.ask(p))
      flow?.byItself = byItself
      // over the other windows, without taking the keyboard: you may be typing in the terminal that asks too
      window?.orderFrontRegardless()
      return
    }
    switch flow?.step {
    case let .ask(p) where !answered.contains(p.id):
      // settled without this window: in a terminal, or nobody answered in time
      if flow?.byItself == true { answered.insert(p.id); window?.close() }
      else { flow?.step = r.phones.contains { $0.id == p.id } ? .paired(p.name) : .missed(p.name) }
    case let .code(info):
      // an older bridge pairs without asking
      if r.pending == nil, let new = r.phones.first(where: { !info.phonesBefore.contains($0.id) }) { flow?.step = .paired(new.name) }
    default:
      break
    }
  }

  @MainActor
  private func answer(_ p: BuddyState.Remote.Pending, yes: Bool) {
    guard !answered.contains(p.id) else { return }
    answered.insert(p.id)
    guard yes else {
      window?.close()
      Task { await change(["remove": p.id], path: "api/remote/devices", failed: "\(p.name) wasn't turned down") }
      return
    }
    flow?.busy = true
    Task { @MainActor in
      let ok = await change(["approve": p.id], path: "api/remote/devices", failed: "\(p.name) wasn't paired") != nil
      flow?.busy = false
      if ok { flow?.step = .paired(p.name) } else { window?.close() }
    }
  }

  @MainActor
  private func show(_ step: PairingFlow.Step) {
    if let flow { flow.step = step; return }
    let f = PairingFlow(step)
    flow = f
    let content = NSHostingController(rootView: PairingView(flow: f, answer: { [weak self] p, yes in self?.answer(p, yes: yes) },
                                                            again: { [weak self] in self?.pairPhone() }, close: { [weak self] in self?.window?.close() }))
    content.sizingOptions = .preferredContentSize
    let w = NSWindow(contentViewController: content)
    w.styleMask = [.titled, .closable]
    w.title = "Pair a Phone"
    w.isReleasedWhenClosed = false
    w.level = .floating
    w.layoutIfNeeded()
    w.center()
    w.delegate = self
    window = w
  }
}

extension PhoneAccess: NSWindowDelegate {
  func windowWillClose(_ notification: Notification) {
    switch flow?.step {
    case .code:
      // a code nobody scanned shouldn't stay valid
      Task { _ = await model.remote(["close": true], path: "api/remote/pair") }
    case let .ask(p) where !answered.contains(p.id):
      // closed without an answer: no
      answered.insert(p.id)
      Task { _ = await model.remote(["remove": p.id], path: "api/remote/devices") }
    default:
      break
    }
    flow = nil
    window = nil
  }
}

struct PairingInfo: Equatable {
  let link: String
  let expires: Date
  let phonesBefore: Set<String>
  /// The web app, which the relay serves at its own address: https://<relay host>
  var appURL: String? = nil

  static func appURL(relay: String?) -> String? {
    guard let relay, var c = URLComponents(string: relay), let host = c.host, !host.isEmpty else { return nil }
    switch c.scheme {
    case "wss": c.scheme = "https"
    case "ws": c.scheme = "http"
    default: return nil
    }
    c.path = "/"
    c.query = nil
    c.fragment = nil
    return c.string
  }
}

/// What the pairing window shows.
final class PairingFlow: ObservableObject {
  enum Step: Equatable {
    case code(PairingInfo)                    // the QR code, until a phone scans it
    case ask(BuddyState.Remote.Pending)       // one did: yes or no?
    case paired(String)
    case missed(String)                       // nobody said yes in time
  }
  @Published var step: Step
  @Published var busy = false
  /// The question came up by itself, for a code shown elsewhere.
  var byItself = false
  let stage = FaceStage()

  init(_ step: Step) { self.step = step }

  var asked: BuddyState.Remote.Pending? { if case let .ask(p) = step { return p } else { return nil } }
}

struct PairingView: View {
  @ObservedObject var flow: PairingFlow
  let answer: (BuddyState.Remote.Pending, Bool) -> Void
  let again: () -> Void
  let close: () -> Void

  var body: some View {
    VStack(spacing: 18) {
      switch flow.step {
      case let .code(info): code(info)
      case let .ask(p): ask(p)
      case let .paired(name): paired(name)
      case let .missed(name): missed(name)
      }
    }
    .padding(28)
    .frame(width: 400)
    .fixedSize(horizontal: false, vertical: true)
    .onDisappear { flow.stage.stop() }
  }

  private func face(_ f: Face) -> some View {
    FaceWindow(stage: flow.stage).frame(width: 118, height: 62)
      .onAppear { flow.stage.show(f) }
      .accessibilityHidden(true)
  }

  private func text(_ s: String) -> some View {
    Text(s).multilineTextAlignment(.center).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
  }

  // MARK: the question

  @ViewBuilder private func ask(_ p: BuddyState.Remote.Pending) -> some View {
    face(.attention)
    VStack(spacing: 6) {
      Text("Pair this phone?").font(.title2.weight(.semibold))
      Text("“\(p.name)”").font(.headline).foregroundStyle(.secondary).lineLimit(2).multilineTextAlignment(.center)
    }
    Text(spaced(p.code)).font(.system(size: 44, weight: .semibold, design: .rounded)).monospacedDigit()
      .textSelection(.enabled)
      .padding(.vertical, 12).frame(maxWidth: .infinity)
      .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
      .accessibilityLabel(p.code.map(String.init).joined(separator: " "))
    text("Your phone shows six digits too. The same ones? Then it’s yours. Different ones, or none at all? Then it’s a stranger, and Blip doesn’t let strangers in.")
    text("Once paired, it sees your sessions and can answer Claude.").font(.callout)
    // neither button answers to Return: a yes should be meant
    HStack(spacing: 12) {
      Button { answer(p, false) } label: { Text("Don’t Pair").frame(maxWidth: .infinity) }
        .keyboardShortcut(.cancelAction)
      Button { answer(p, true) } label: { Text("Pair").frame(maxWidth: .infinity) }
        .buttonStyle(.borderedProminent)
    }
    .controlSize(.large)
    .disabled(flow.busy)
    TimelineView(.periodic(from: .now, by: 1)) { ctx in
      let left = max(0, Int(p.expiresAt / 1000 - ctx.date.timeIntervalSince1970))
      Text("No answer in \(left / 60):\(String(format: "%02d", left % 60)) is a no.").font(.caption).monospacedDigit().foregroundStyle(.tertiary)
    }
  }

  @ViewBuilder private func paired(_ name: String) -> some View {
    face(.done)
    Text("Paired with \(name)").font(.title2.weight(.semibold)).multilineTextAlignment(.center)
    text("It can now see your sessions and answer Claude. Remove it any time from Phone Access.")
    Button("Done", action: close).keyboardShortcut(.defaultAction).controlSize(.large)
  }

  @ViewBuilder private func missed(_ name: String) -> some View {
    face(.sleep)
    Text("\(name) wasn’t paired").font(.title2.weight(.semibold)).multilineTextAlignment(.center)
    text("Nobody here said yes, so the answer was no. A new code starts over.")
    HStack(spacing: 12) {
      Button("Close", action: close).keyboardShortcut(.cancelAction)
      Button("New Code", action: again).keyboardShortcut(.defaultAction)
    }
    .controlSize(.large)
  }

  // MARK: the code

  @ViewBuilder private func code(_ info: PairingInfo) -> some View {
    Text("Scan from Blip on your phone").font(.title2.weight(.semibold))
    if let app = info.appURL {
      // the web app first: the phone's camera opens it, then it scans the code below
      HStack(spacing: 14) {
        if let qr = Self.qr(app) {
          Image(nsImage: qr).interpolation(.none).resizable().frame(width: 76, height: 76)
            .padding(6).background(.white, in: RoundedRectangle(cornerRadius: 8))
        }
        VStack(alignment: .leading, spacing: 4) {
          Text("No Blip on your phone yet?").font(.callout.weight(.semibold))
          Text("Scan this with the camera, add Blip to the Home Screen, and open it from there.")
            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
          Text(app).font(.caption.monospaced()).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
        }
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
      Text("Then tap Scan the code in Blip, and scan this:").font(.callout).foregroundStyle(.secondary)
    }
    if let qr = Self.qr(info.link) {
      Image(nsImage: qr).interpolation(.none).resizable().frame(width: 240, height: 240)
        .padding(14).background(.white, in: RoundedRectangle(cornerRadius: 16))
    }
    TimelineView(.periodic(from: .now, by: 1)) { ctx in
      let left = Int(info.expires.timeIntervalSince(ctx.date))
      Text(left > 0 ? "Works once, for \(left / 60):\(String(format: "%02d", left % 60))" : "This code has expired. Close and make a new one.")
        .font(.callout).monospacedDigit().foregroundStyle(left > 0 ? Color.secondary : Color.red)
    }
    HStack {
      Button("Copy Link") {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(info.link, forType: .string)
      }
      Button("Cancel", action: close)
    }
    Text("Next, Blip asks you here before it lets the phone in. The Agent Buddy iPhone app scans this code too.")
      .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
  }

  static func qr(_ text: String) -> NSImage? {
    let f = CIFilter.qrCodeGenerator()
    f.message = Data(text.utf8)
    f.correctionLevel = "M"
    guard let out = f.outputImage else { return nil }
    let scaled = out.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
    let rep = NSCIImageRep(ciImage: scaled)
    let img = NSImage(size: rep.size)
    img.addRepresentation(rep)
    return img
  }
}
