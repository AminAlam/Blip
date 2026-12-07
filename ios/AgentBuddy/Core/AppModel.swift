// The app's state: the paired Macs, everything they report, and what you can do about it.

import CryptoKit
import Foundation
import Observation

/// Something shown in a list, with the Mac it came from.
struct Item<T: Identifiable & Hashable>: Identifiable, Hashable where T.ID == String {
  let link: MacLink
  let value: T
  var id: String { "\(link.id)/\(value.id)" }

  static func == (a: Item, b: Item) -> Bool { a.link === b.link && a.value == b.value }
  func hash(into h: inout Hasher) { h.combine(id) }
}

@MainActor
@Observable
final class AppModel {
  private(set) var links: [MacLink] = []
  /// A pairing in progress (scanned, not yet confirmed by the Mac).
  private(set) var pairingLink: MacLink?
  var pairingError: String?
  /// The Mac just paired: shown once, with the code to compare against the Mac's.
  var justPaired: MacLink?
  var deviceName = "iPhone"
  private(set) var pushToken: (token: String, env: String)?

  var prefs: Prefs { didSet { prefs.save(); onPrefs?(prefs) } }
  /// Called when the settings change (the app sets the notification buttons from them).
  var onPrefs: ((Prefs) -> Void)?

  private let store: SecretStore
  private var active = false
  /// Called with each Mac's push key, so the notification extension can read notifications.
  var onPushKeys: (([String: SymmetricKey]) -> Void)?
  /// Called after each new pairing (the app asks for notifications then).
  var onPaired: (() -> Void)?

  init(store: SecretStore) {
    self.store = store
    prefs = Prefs.load()
    links = store.load().compactMap(makeLink)
  }

  private func makeLink(_ p: Pairing) -> MacLink? {
    guard let key = try? p.deviceKey() else { return nil }
    let link = MacLink(pairing: p, key: key)
    link.deviceName = deviceName
    link.push = pushToken
    return link
  }

  // ---------------------------------------------------------------- lifecycle

  /// The app came to the front: connect to every Mac.
  func activate() {
    active = true
    for l in links { l.deviceName = deviceName; l.open() }
  }

  /// The app went to the background: let go (iOS would suspend the sockets anyway).
  func deactivate() {
    active = false
    for l in links { l.close() }
  }

  // ---------------------------------------------------------------- pairing

  func pair(with text: String, preferEnclave: Bool = true) {
    pairingError = nil
    let link: PairingLink
    do { link = try PairingLink(text) } catch {
      pairingError = error.localizedDescription
      return
    }
    let id = E2E.roomId(link.roomSecret)
    if links.contains(where: { $0.id == id }) {
      pairingError = "This phone is already paired with \(link.name)."
      return
    }
    do {
      let k = try Pairing.newKey(preferEnclave: preferEnclave)
      let p = Pairing(id: id, name: link.name, relay: link.relay.absoluteString, roomSecret: Base64URL.encode(link.roomSecret),
                      macKey: Base64URL.encode(link.macKey.x963Representation), keyBlob: k.blob.base64EncodedString(),
                      secureEnclave: k.enclave, addedAt: Date())
      let ml = MacLink(pairing: p, key: k.key, psk: link.psk)
      ml.deviceName = deviceName
      ml.push = pushToken
      ml.onPaired = { [weak self] done in self?.paired(done) }
      pairingLink?.close()
      pairingLink = ml
      ml.open()
    } catch {
      pairingError = "Couldn't make a key for this Mac: \(error.localizedDescription)"
    }
  }

  // ---------------------------------------------------------------- demo

  var isDemo: Bool { links.contains { $0.isDemo } }

  func startDemo() {
    guard !isDemo else { return }
    links.append(MacLink.demo())
  }

  func stopDemo() { links.removeAll { $0.isDemo } }

  /// Pull to refresh: ask every Mac for its state again.
  func refresh() async {
    for l in links where l.phase == .ready { _ = try? await l.ask(["t": "get"]) }
    for l in links where l.phase != .ready { l.close(); if active { l.open() } }
  }

  func cancelPairing() {
    pairingLink?.close()
    pairingLink = nil
  }

  private func paired(_ link: MacLink) {
    pairingLink = nil
    stopDemo()
    links.append(link)
    justPaired = link
    save()
    onPaired?()
    if !active { link.close() }
  }

  /// Forgets a Mac on this phone. (On the Mac, remove the phone too: Blip → Phones.)
  func forget(_ link: MacLink) {
    link.close()
    links.removeAll { $0 === link }
    save()
  }

  private func save() {
    store.save(links.filter { !$0.isDemo }.map(\.pairing))
    publishPushKeys()
  }

  func publishPushKeys() {
    var keys: [String: SymmetricKey] = [:]
    for l in links where !l.isDemo {
      if let me = try? l.pairing.deviceKey(), let mac = l.pairing.macPublicKey, let k = try? E2E.pushKey(me: me, mac: mac) {
        keys[l.id] = k
      }
    }
    onPushKeys?(keys)
  }

  func setPushToken(_ token: String?, env: String) {
    pushToken = token.map { ($0, env) }
    for l in links { Task { await l.updatePush(token, env: env) } }
  }

  // ---------------------------------------------------------------- notifications

  /// Opens a sealed push (from the notification's userInfo "x"): which Mac sent it, and what it says.
  func openPush(_ blob: String) -> (MacLink, [String: Any])? {
    for l in links where !l.isDemo {
      guard let me = try? l.pairing.deviceKey(), let mac = l.pairing.macPublicKey,
            let key = try? E2E.pushKey(me: me, mac: mac), let plain = try? E2E.openPush(key, blob),
            let j = try? JSONSerialization.jsonObject(with: plain) as? [String: Any] else { continue }
      return (l, j)
    }
    return nil
  }

  /// Allow or Deny from a notification's button: connect if need be, answer, let go again.
  func answer(request id: String, on link: MacLink, allow: Bool) async -> Bool {
    let wasIdle = link.phase == .idle || link.phase == .macAway
    link.open()
    defer { if wasIdle && !active { link.close() } }
    guard await link.ready(within: 20) else { return false }
    var body: [String: Any] = ["t": "decide", "id": id, "behavior": allow ? "allow" : "deny"]
    if !allow { body["message"] = "Denied from the phone." }
    return (try? await link.ask(body)) != nil
  }

  // ---------------------------------------------------------------- what to show

  var requests: [Item<Request>] {
    links.flatMap { l in (l.state?.requests ?? []).map { Item(link: l, value: $0) } }
      .sorted { $0.value.at < $1.value.at }
  }

  var sessions: [Item<Session>] {
    links.flatMap { l in (l.state?.sessions ?? []).map { Item(link: l, value: $0) } }
  }

  /// Without the ones quiet for 12 hours, which the bridge puts in the archive.
  var activeSessions: [Item<Session>] { sessions.filter { !$0.value.isArchived } }

  /// Waiting first, then working, then idle (most recent first).
  var sortedSessions: [Item<Session>] {
    func rank(_ s: Session) -> Int { s.isWaiting ? 0 : s.isBusy ? 1 : 2 }
    return sessions.sorted {
      let a = rank($0.value), b = rank($1.value)
      return a != b ? a < b : ($0.value.updatedAt ?? $0.value.since) > ($1.value.updatedAt ?? $1.value.since)
    }
  }

  func requests(for session: Item<Session>) -> [Item<Request>] {
    requests.filter { $0.link === session.link && $0.value.session == session.value.id }
  }

  func link(id: String) -> MacLink? { links.first { $0.id == id } }

  var anyConnected: Bool { links.contains { $0.phase == .ready } }
}

/// Small settings, kept in UserDefaults.
struct Prefs: Codable, Equatable {
  var faceIDForRisky = true
  var faceIDForAll = false
  var faceIDForMessages = false

  static let key = "prefs"
  static func load() -> Prefs {
    guard let d = UserDefaults.standard.data(forKey: key), let p = try? JSONDecoder().decode(Prefs.self, from: d) else { return Prefs() }
    return p
  }
  func save() { UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: Prefs.key) }
}
