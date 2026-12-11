// The connection to one Mac, through its relay room.
//
//   phone --wss--> relay room <--wss-- the Mac's bridge
//
// The relay tells us when the Mac is there ({"from": "relay", "t": "mac", "on": true}); then we
// shake hands (E2E.Handshake) and everything after that is sealed. When the Mac comes back after a
// restart it has forgotten our keys, so we shake hands again. Requests carry a number `n`; the
// bridge answers each with an ack of the same number.
//
// Pairing: the first handshake uses the QR code's secret. Then this phone waits ({"t": "pending"},
// phase `waiting`) until someone at the Mac compares the six digits and says yes; until that the Mac
// sends nothing and refuses everything. The first state is the yes (onPaired). Should the connection
// drop meanwhile, it comes back with its key alone. The web app's link.js does the same.

import CryptoKit
import Foundation
import Observation

@MainActor
@Observable
final class MacLink: Identifiable {
  enum Phase: Equatable {
    case idle               // not connected (the app is in the background)
    case connecting         // reaching the relay
    case macAway            // the relay is there, the Mac isn't (asleep, offline, bridge stopped)
    case handshaking
    case waiting            // paired once someone at the Mac says yes
    case ready
    case failed(String)     // won't retry by itself
    case removed            // the Mac doesn't know this phone any more
  }

  enum LinkError: Error, LocalizedError {
    case notConnected, timeout, refused(String)
    var errorDescription: String? {
      switch self {
      case .notConnected: "Not connected to this Mac right now."
      case .timeout: "The Mac didn't answer in time."
      case let .refused(why): why
      }
    }
  }

  nonisolated let id: String
  private(set) var pairing: Pairing
  private(set) var phase: Phase = .idle
  private(set) var state: MacState?
  private(set) var receivedAt = Date.distantPast
  /// The Mac's clock minus ours, in ms: timestamps in `state` are the Mac's.
  private(set) var clockOffset: Double = 0
  var name: String { state?.mac ?? pairing.name }

  var deviceName = "iPhone"
  var push: (token: String, env: String)?
  /// Called once, when someone at the Mac has said yes; the link then belongs to the app.
  var onPaired: ((MacLink) -> Void)?
  /// Called whenever new state arrives.
  var onState: ((MacLink) -> Void)?

  /// A pretend Mac with pretend sessions (Demo.swift): for a first look, and for App Review.
  private(set) var isDemo = false

  private let key: AgreementKey

  /// The six digits the Mac shows next to this phone (Phone Access → Phones): if they differ,
  /// someone else paired. Empty for the demo.
  var pairCode: String {
    guard !isDemo, let mac = pairing.macPublicKey else { return "" }
    return E2E.pairCode(device: key.publicKey, mac: mac)
  }
  private var psk: Data?
  private var task: URLSessionWebSocketTask?
  private var handshake: E2E.Handshake?
  private var channel: E2E.Channel?
  private var nextN = 1
  private var waiting: [Int: CheckedContinuation<Ack, Error>] = [:]
  private var pinger: Task<Void, Never>?
  private var retry: Task<Void, Never>?
  private var backoff: Double = 1
  private var wanted = false
  /// While pairing: the Mac waits for that yes until then (our clock).
  private(set) var waitUntil: Date?
  private var waitTimer: Task<Void, Never>?

  private static let saidNo = "Your Mac turned this phone down. To try again, make a new code there."
  private static let notPaired = "This phone wasn't paired. To try again, make a new code on your Mac."
  private static let noAnswer = "Nobody at your Mac said yes in time. Make a new code there and try again."

  init(pairing: Pairing, key: AgreementKey, psk: Data? = nil) {
    id = pairing.id
    self.pairing = pairing
    self.key = key
    self.psk = psk
  }

  var isPairing: Bool { psk != nil }
  /// The Mac has checked the pairing secret, and waits for a yes.
  var isWaiting: Bool { isPairing && waitUntil != nil }
  var macTime: Date { Date().addingTimeInterval(clockOffset / 1000) }

  // ---------------------------------------------------------------- connection

  func open() {
    wanted = true
    if isDemo { phase = .ready; return }
    guard task == nil, phase != .removed else { return }
    if case .failed = phase, !isPairing { phase = .idle }
    guard let secret = Base64URL.decode(pairing.roomSecret),
          var url = URL(string: pairing.relay.trimmingCharacters(in: CharacterSet(charactersIn: "/"))) else {
      phase = .failed("This pairing is damaged. Pair again.")
      return
    }
    url.append(path: "v1/rooms/\(E2E.roomId(secret))/ws")
    var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
    parts.queryItems = [URLQueryItem(name: "role", value: "phone"), URLQueryItem(name: "id", value: E2E.deviceId(key.publicKey))]
    // auth.<token>: the relay lets only this phone use its id (E2E.phoneToken)
    guard let mac = pairing.macPublicKey, let token = try? E2E.phoneToken(me: key, mac: mac) else {
      phase = .failed("This pairing is damaged. Pair again.")
      return
    }
    let t = URLSession.shared.webSocketTask(with: parts.url!, protocols: ["agentbuddy.v1", "key.\(pairing.roomSecret)", "auth.\(token)"])
    task = t
    phase = .connecting
    t.resume()
    receive(t)
    pinger = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(25))
        guard let self, self.task === t else { return }
        t.send(.string("ping")) { _ in }
      }
    }
  }

  func close() {
    if isDemo { return }
    wanted = false
    retry?.cancel()
    retry = nil
    waitTimer?.cancel()
    drop()
    if phase != .removed, !isFailed { phase = .idle }
  }

  private var isFailed: Bool { if case .failed = phase { return true } else { return false } }

  private func drop() {
    pinger?.cancel()
    pinger = nil
    task?.cancel(with: .goingAway, reason: nil)
    task = nil
    channel = nil
    handshake = nil
    for (_, c) in waiting { c.resume(throwing: LinkError.notConnected) }
    waiting.removeAll()
  }

  private func receive(_ t: URLSessionWebSocketTask) {
    t.receive { [weak self] result in
      Task { @MainActor in
        guard let self, self.task === t else { return }
        switch result {
        case let .success(.string(text)):
          self.onText(text)
          self.receive(t)
        case .success:
          self.receive(t)
        case let .failure(error):
          self.lost(error)
        }
      }
    }
  }

  private func lost(_ error: Error) {
    drop()
    guard wanted, phase != .removed, !isFailed else { return }
    // while it waits for a yes it keeps trying: a phone sleeps while you walk to the Mac
    if isPairing, !isWaiting { phase = .failed("Couldn't reach the relay: \(error.localizedDescription)"); return }
    phase = .connecting
    let wait = backoff
    backoff = min(backoff * 2, 30)
    retry = Task { [weak self] in
      try? await Task.sleep(for: .seconds(wait))
      guard !Task.isCancelled, let self, self.wanted else { return }
      self.open()
    }
  }

  private func sendFrame(_ obj: [String: Any]) {
    guard let task, let data = try? JSONSerialization.data(withJSONObject: obj),
          let text = String(data: data, encoding: .utf8) else { return }
    task.send(.string(text)) { _ in }
  }

  private func startHandshake() {
    guard let mac = pairing.macPublicKey else { phase = .failed("This pairing is damaged. Pair again."); return }
    channel = nil
    let hs = E2E.Handshake(me: key, mac: mac, pair: isPairing && !isWaiting)
    handshake = hs
    phase = .handshaking
    sendFrame(["to": "mac", "d": hs.hello])
  }

  // ---------------------------------------------------------------- what arrives

  private func onText(_ text: String) {
    guard text != "pong", let data = text.data(using: .utf8),
          let f = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
    if f["from"] as? String == "relay" {
      switch f["t"] as? String {
      case "mac":
        if f["on"] as? Bool == true { startHandshake() } else { channel = nil; phase = .macAway }
      case "offline":
        if f["to"] as? String == "mac" { channel = nil; phase = .macAway }
      default: break
      }
      return
    }
    guard f["from"] as? String == "mac", let d = f["d"] as? [String: Any] else { return }
    switch d["t"] as? String {
    case "hs2":
      guard let hs = handshake else { return }
      do {
        let (ch, welcomeData) = try hs.finish(d, psk: hs.pair ? psk : nil)
        channel = ch
        handshake = nil
        backoff = 1
        if let w = try? JSONSerialization.jsonObject(with: welcomeData) as? [String: Any], let n = w["mac"] as? String {
          pairing.name = n
        }
        var hello: [String: Any] = ["t": "hello", "name": deviceName]
        if let push { hello["push"] = ["token": push.token, "env": push.env] }
        sendSealed(hello)
        if !isPairing { phase = .ready }   // else once the Mac says so (onMessage)
      } catch {
        phase = .failed("The Mac's answer didn't check out (\(error.localizedDescription)). Pair again.")
        drop()
      }
    case "x":
      guard var ch = channel else { return }
      do {
        let plain = try ch.unwrap(d)
        channel = ch
        onMessage(plain)
      } catch {
        startHandshake()  // out of step: start over
      }
    case "err":
      switch d["code"] as? String {
      case "rehandshake":
        startHandshake()
      case "unknown-device", "removed":
        phase = isWaiting ? .failed(d["code"] as? String == "removed" ? Self.saidNo : Self.notPaired)
          : isPairing ? .failed("The Mac didn't accept this pairing code. Make a new one.") : .removed
        drop()
      case "pairing-closed":
        phase = .failed(isWaiting ? Self.noAnswer : "This pairing code was already used or has expired. Make a new one on your Mac.")
        drop()
      default:
        break
      }
    default:
      break
    }
  }

  private func onMessage(_ data: Data) {
    guard let head = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
    switch head["t"] as? String {
    case "state":
      do {
        let s = try JSONDecoder().decode(MacState.self, from: data)
        clockOffset = s.now - Date().timeIntervalSince1970 * 1000
        receivedAt = Date()
        if s != state { state = s }
        if psk != nil {
          // the first state after pairing: someone at the Mac said yes
          psk = nil  // used once
          waitUntil = nil
          waitTimer?.cancel()
          phase = .ready
          onPaired?(self)
          onPaired = nil
        }
        onState?(self)
      } catch {
        print("state: \(error)")
      }
    case "pending" where isPairing:
      let left = min(max(((head["expiresAt"] as? Double ?? 0) - (head["now"] as? Double ?? 0)) / 1000, 0), 600)
      waitUntil = Date().addingTimeInterval(left)
      phase = .waiting
      waitTimer?.cancel()
      // the Mac says when it's over; this is for when it can't
      waitTimer = Task { [weak self] in
        try? await Task.sleep(for: .seconds(left + 3))
        guard !Task.isCancelled, let self, self.isWaiting else { return }
        self.phase = .failed(Self.noAnswer)
        self.drop()
      }
    case "ack":
      if let ack = try? JSONDecoder().decode(Ack.self, from: data), let n = ack.n, let c = waiting.removeValue(forKey: n) {
        if ack.ok { c.resume(returning: ack) } else { c.resume(throwing: LinkError.refused(ack.error ?? "The Mac said no.")) }
      }
    default:
      break
    }
  }

  // ---------------------------------------------------------------- requests

  private func sendSealed(_ obj: [String: Any]) {
    guard var ch = channel, let json = try? JSONSerialization.data(withJSONObject: obj),
          let frame = try? ch.wrap(json) else { return }
    channel = ch
    sendFrame(["to": "mac", "d": frame])
  }

  /// Sends one request and waits for the Mac's ack.
  @discardableResult
  func ask(_ body: [String: Any], timeout: Double = 12) async throws -> Ack {
    if isDemo { return try await demoAnswer(body) }
    guard phase == .ready, channel != nil else { throw LinkError.notConnected }
    let n = nextN
    nextN += 1
    var b = body
    b["n"] = n
    return try await withCheckedThrowingContinuation { cont in
      waiting[n] = cont
      sendSealed(b)
      Task { [weak self] in
        try? await Task.sleep(for: .seconds(timeout))
        if let c = self?.waiting.removeValue(forKey: n) { c.resume(throwing: LinkError.timeout) }
      }
    }
  }

  /// Waits until the link is ready (or gives up), for answering from a notification.
  func ready(within seconds: Double) async -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while Date() < end {
      if phase == .ready { return true }
      if phase == .removed || isFailed { return false }
      try? await Task.sleep(for: .milliseconds(100))
    }
    return phase == .ready
  }

  /// Allow; `always` names the "don't ask again" rules (Request.always) the phone showed.
  func allow(_ r: Request, always: [Int] = []) async throws {
    var b: [String: Any] = ["t": "decide", "id": r.id, "behavior": "allow"]
    if !always.isEmpty { b["always"] = always }
    try await ask(b)
  }

  func deny(_ r: Request, message: String? = nil, interrupt: Bool = false) async throws {
    var b: [String: Any] = ["t": "decide", "id": r.id, "behavior": "deny", "interrupt": interrupt]
    if let message, !message.isEmpty { b["message"] = message }
    try await ask(b)
  }

  func answer(_ r: Request, _ answers: [String: Any]) async throws {
    try await ask(["t": "decide", "id": r.id, "behavior": "allow", "answers": answers])
  }

  func send(_ text: String, to session: String) async throws {
    try await ask(["t": "prompt", "session": session, "text": text])
  }

  func updatePush(_ token: String?, env: String) async {
    push = token.map { ($0, env) }
    _ = try? await ask(["t": "push", "token": token ?? "", "env": env])
  }

  func rename(_ name: String) { pairing.name = name }

  // ---------------------------------------------------------------- demo

  static func demo() -> MacLink {
    let p = Pairing(id: "demo", name: "Demo Mac", relay: "wss://demo.invalid", roomSecret: "", macKey: "",
                    keyBlob: "", secureEnclave: false, addedAt: Date())
    let l = MacLink(pairing: p, key: P256.KeyAgreement.PrivateKey())
    l.isDemo = true
    l.phase = .ready
    l.state = Demo.state()
    return l
  }

  /// Sets what the screen shows, for the demo and the screenshot harness.
  func show(_ s: MacState, phase: Phase = .ready) {
    state = s
    self.phase = phase
    clockOffset = s.now - Date().timeIntervalSince1970 * 1000
  }

  private func demoAnswer(_ body: [String: Any]) async throws -> Ack {
    try await Task.sleep(for: .milliseconds(350))
    guard var s = state else { throw LinkError.notConnected }
    switch body["t"] as? String {
    case "decide":
      guard let id = body["id"] as? String, let r = s.requests.first(where: { $0.id == id }) else {
        throw LinkError.refused("this request was already answered")
      }
      s.requests.removeAll { $0.id == id }
      if let i = s.sessions.firstIndex(where: { $0.id == r.session }), !s.requests.contains(where: { $0.session == r.session }) {
        s.sessions[i].status = body["behavior"] as? String == "allow" ? "busy" : "idle"
        s.sessions[i].verb = body["behavior"] as? String == "allow" ? "Thinking" : nil
        s.sessions[i].obj = nil
      }
    case "prompt":
      if let i = s.sessions.firstIndex(where: { $0.id == body["session"] as? String }) {
        s.sessions[i].status = "busy"
        s.sessions[i].archived = nil   // a prompt brings it back from the archive
        s.sessions[i].prompt = body["text"] as? String
        s.sessions[i].since = s.now
        s.sessions[i].verb = "Thinking"
        s.sessions[i].obj = nil
      }
    default:
      break
    }
    state = s
    return Ack(n: body["n"] as? Int, ok: true, error: nil)
  }
}
