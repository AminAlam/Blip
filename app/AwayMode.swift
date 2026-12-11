// Away mode, the menu bar's side (bridge/away.js): one switch, and what Claude was told while you
// were away. While it's on, the bridge answers Claude's approvals, questions and plans with a "no"
// and a note to carry on without you, and asks each session, once a turn, to keep going with what
// it can do on its own. The second part needs away mode's Stop hook: turning it on offers to
// install it when it's missing.

import AppKit

final class AwayMode: NSObject {
  private let model: BuddyModel
  private let phone: PhoneAccess

  init(model: BuddyModel, phone: PhoneAccess) {
    self.model = model
    self.phone = phone
  }

  /// The switch, and the list of what happened, from the bridge's last state (none from an older bridge).
  func menuItems(_ away: BuddyState.Away?) -> [NSMenuItem] {
    guard let away else { return [] }
    let toggle = NSMenuItem(title: away.on ? "Away Mode (since \(Self.time(away.since)))" : "Away Mode",
                            action: #selector(flip), keyEquivalent: "")
    toggle.target = self
    toggle.state = away.on ? .on : .off
    toggle.toolTip = "Claude doesn't wait for you: it gets a \"no\" to each approval, with a note to carry on with what it can do without you."
    var items = [toggle]
    if !away.log.isEmpty {
      let sub = NSMenu()
      for e in away.log {
        let what = e.kind == "nudge" ? "asked to keep going" : e.kind == "plan" ? "plan kept for later"
          : e.kind == "question" ? "question: answered by itself or left" : "declined: \(e.what)"
        let line = "\(Self.time(e.at))  \(e.label.count > 40 ? e.label.prefix(39) + "…" : e.label): \(what)"
        let item = NSMenuItem(title: line.count > 90 ? line.prefix(89) + "…" : line, action: nil, keyEquivalent: "")
        item.isEnabled = false
        sub.addItem(item)
      }
      let item = NSMenuItem(title: away.on ? "Claude Carried On \(away.log.count) Time\(away.log.count == 1 ? "" : "s")"
                                           : "While You Were Away (\(away.log.count))", action: nil, keyEquivalent: "")
      item.submenu = sub
      items.append(item)
    }
    return items
  }

  private static func time(_ ms: Double) -> String {
    let f = DateFormatter()
    f.timeStyle = .short
    f.dateStyle = Calendar.current.isDateInToday(Date(timeIntervalSince1970: ms / 1000)) ? .none : .short
    return f.string(from: Date(timeIntervalSince1970: ms / 1000))
  }

  @objc private func flip() {
    let on = model.state?.away?.value?.on != true
    guard on else { model.setAway(false); return }
    // without its Stop hook, away mode still answers approvals, but sessions simply stop at the end of a turn
    let stale = model.state?.away?.value?.hook == false
    guard phone.awayHookInstalled() == false || (phone.awayHookInstalled() == nil && stale) else { model.setAway(true); return }
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = "Install away mode's hook?"
    alert.informativeText = "So that sessions keep going when they finish a turn while you're away, Blip changes its Stop hook in Claude Code's settings (~/.claude/settings.json) to one Claude Code waits for. The file is backed up first, and only Blip's own hooks change.\n\nWithout it, away mode still answers Claude's approvals for you. Sessions open now keep the hooks they started with."
    alert.addButton(withTitle: "Install and Turn On")
    alert.addButton(withTitle: "Turn On Without It")
    alert.addButton(withTitle: "Cancel")
    switch alert.runModal() {
    case .alertFirstButtonReturn:
      phone.runInstaller { [weak self] ok, out in
        self?.model.setAway(true)
        guard !ok else { return }
        NSApp.activate(ignoringOtherApps: true)
        let failed = NSAlert()
        failed.alertStyle = .warning
        failed.messageText = "The hook wasn't installed"
        failed.informativeText = (out.isEmpty ? "Blip couldn't run its installer (no Node.js found)." : out)
          + "\n\nAway mode is on, and answers approvals; sessions stop at the end of a turn as before."
        failed.runModal()
      }
    case .alertSecondButtonReturn:
      model.setAway(true)
    default:
      break
    }
  }
}
