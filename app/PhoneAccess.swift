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
    menu.addItem(.separator())
    menu.addItem(action(r.enabled ? "Turn Off Phone Access" : "Turn On Phone Access", #selector(toggle(_:)), r.enabled))
    let pair = action("Pair a Phone…", #selector(pairPhone))
    pair.isEnabled = r.enabled
    menu.addItem(pair)
    menu.addItem(action("Relay Address…", #selector(setRelay(_:)), r.relay ?? ""))
    if !r.phones.isEmpty {
      menu.addItem(.separator())
      menu.addItem(.sectionHeader(title: "Phones"))
      for p in r.phones {
        let item = NSMenuItem(title: "\(p.name)\(p.online ? " (connected)" : "")", action: nil, keyEquivalent: "")
        let sub = NSMenu()
        if p.code != nil { sub.addItem(info("Code \(p.spacedCode)")) }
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
    NSWorkspace.shared.open(URL(string: "https://github.com/AminAlam/claude-buddy/blob/main/docs/05-phone.md")!)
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
                       phonesBefore: model.state?.remote?.value?.phones.count ?? 0))
    }
  }

  private func show(_ info: PairingInfo) {
    pairing = info
    window?.close()
    let view = PairingView(info: info, model: model) { [weak self] in self?.window?.close() }
    let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 380, height: 520), styleMask: [.titled, .closable], backing: .buffered, defer: false)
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
        Text("Scan with Agent Buddy").font(.title2.weight(.semibold))
        if let qr = Self.qr(info.link) {
          Image(nsImage: qr).interpolation(.none).resizable().frame(width: 260, height: 260)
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
        Text("Anyone with this code can pair. Show it only to your own phone.")
          .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
      }
    }
    .padding(28)
    .frame(width: 380)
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
