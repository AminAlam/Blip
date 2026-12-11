// Phone access: the menu bar's side of remote control (bridge/remote.js, docs/05-phone.md).
// A submenu to turn it on, set the relay, pair a phone and remove one, and the window that shows
// the pairing QR code. The code is good for ten minutes and one phone; closing the window cancels it.

import AppKit
import CoreImage.CIFilterBuiltins
import SwiftUI

final class PhoneAccess: NSObject {
  private let model: BuddyModel
  private var window: NSWindow?
  private var pairing: PairingInfo?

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

  @objc private func toggle(_ sender: NSMenuItem) {
    let on = !((sender.representedObject as? Bool) ?? false)
    guard on else { Task { _ = await model.remote(["enabled": false]) }; return }
    guard confirmOn() else { return }
    if model.state?.remote?.value?.relay?.isEmpty != false {
      guard let relay = askRelay(current: "") else { return }
      Task { _ = await model.remote(["enabled": true, "relay": relay]) }
    } else {
      Task { _ = await model.remote(["enabled": true]) }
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
    Task { _ = await model.remote([key: on]) }
  }

  private static let warnings: [String: (String, String)] = [
    "conversations": ("Show your conversations on your phones?",
      "Paired phones will see what you and Claude write, the commands Claude runs and what they print, and the code changes in each session's folder. Keys and passwords are hidden before anything leaves this Mac, and it all stays end-to-end encrypted: the relay can't read it."),
    "startSessions": ("Let your phones start sessions?",
      "A paired phone can start a new Claude Code session, or pick up an old one, in a folder Claude Code has worked in before. Never with permissions skipped: Claude still asks before it edits or runs anything, unless you choose Accept Edits. A phone with a passkey has to use it first."),
  ]

  @objc private func recheck() {
    Task { _ = await model.remote([:], path: "api/remote/check") }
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
    Task { _ = await model.remote(["relay": relay]) }
  }

  private func askRelay(current: String) -> String? {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = "The relay's address"
    alert.informativeText = "Your Cloudflare relay (see relay/README.md), for example wss://agent-buddy-relay.you.workers.dev. It only ever carries encrypted messages."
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
      Task { _ = await model.remote(["remove": p.id], path: "api/remote/devices") }
    }
  }

  @objc private func openDocs() {
    NSWorkspace.shared.open(URL(string: "https://github.com/AminAlam/Blip/blob/main/docs/05-phone.md")!)
  }

  @objc private func pairPhone() {
    Task { @MainActor in
      guard let j = await model.remote([:], path: "api/remote/pair"), let link = j["link"] as? String,
            let expires = j["expiresAt"] as? Double else {
        NSApp.activate(ignoringOtherApps: true)
        NSAlert(error: NSError(domain: "ClaudeBuddy", code: 1, userInfo: [NSLocalizedDescriptionKey: "The bridge couldn't make a pairing code. Is phone access on, with a relay?"])).runModal()
        return
      }
      show(PairingInfo(link: link, expires: Date(timeIntervalSince1970: expires / 1000),
                       phonesBefore: model.state?.remote?.value?.phones.count ?? 0,
                       appURL: PairingInfo.appURL(relay: model.state?.remote?.value?.relay)))
    }
  }

  private func show(_ info: PairingInfo) {
    pairing = info
    window?.close()
    let view = PairingView(info: info, model: model) { [weak self] in self?.window?.close() }
    let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 670), styleMask: [.titled, .closable], backing: .buffered, defer: false)
    w.title = "Pair a Phone"
    w.contentView = NSHostingView(rootView: view)
    w.isReleasedWhenClosed = false
    w.level = .floating
    w.center()
    w.delegate = self
    window = w
    NSApp.activate(ignoringOtherApps: true)
    w.makeKeyAndOrderFront(nil)
  }
}

extension PhoneAccess: NSWindowDelegate {
  func windowWillClose(_ notification: Notification) {
    // a code nobody scanned shouldn't stay valid
    if let p = pairing, (model.state?.remote?.value?.phones.count ?? 0) <= p.phonesBefore {
      Task { _ = await model.remote(["close": true], path: "api/remote/pair") }
    }
    pairing = nil
  }
}

struct PairingInfo {
  let link: String
  let expires: Date
  let phonesBefore: Int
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

struct PairingView: View {
  let info: PairingInfo
  @ObservedObject var model: BuddyModel
  let close: () -> Void

  private var paired: BuddyState.Remote.Phone? {
    guard let phones = model.state?.remote?.value?.phones, phones.count > info.phonesBefore else { return nil }
    return phones.last
  }

  var body: some View {
    VStack(spacing: 18) {
      if let p = paired {
        Image(systemName: "checkmark.circle.fill").font(.system(size: 64)).foregroundStyle(.green)
        Text("Paired with \(p.name)").font(.title2.weight(.semibold))
        if p.code != nil {
          Text(p.spacedCode).font(.system(size: 34, weight: .semibold, design: .rounded)).monospacedDigit()
          Text("Your phone shows the same code. If it doesn't, someone else paired: remove this phone.")
            .font(.callout).multilineTextAlignment(.center).foregroundStyle(.secondary)
        }
        Text("It can now see your sessions and answer Claude. Remove it any time from Phone Access.")
          .multilineTextAlignment(.center).foregroundStyle(.secondary)
        Button("Done", action: close).keyboardShortcut(.defaultAction)
      } else {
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
        Text("Anyone with this code can pair. Show it only to your own phone. The Agent Buddy iPhone app scans it too.")
          .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
      }
    }
    .padding(28)
    .frame(width: 400)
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
