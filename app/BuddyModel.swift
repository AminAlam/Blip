// The app's view of the bridge: state from GET /api/events, the live screen from GET /api/screen
// (only while the popover is open), and the POSTs behind every control.

import AppKit
import Combine
import CryptoKit
import SwiftUI

/// The bridge's address; BUDDY_PORT moves it, as it does for the bridge itself.
let bridgeURL = URL(string: "http://127.0.0.1:\(Int(ProcessInfo.processInfo.environment["BUDDY_PORT"] ?? "") ?? 7337)")!

// MARK: - Bridge state

/// GET /api/state. Everything the bridge added after 0.2 is optional, so the app also runs against an older bridge.
struct BuddyState: Decodable, Equatable {
  struct Message: Decodable, Equatable { let title: String; let text: String }
  struct Countdown: Decodable, Equatable { let endsAt: Double; let total: Int; let label: String }
  struct Settings: Decodable, Equatable {
    let mode: String; let brightness: Int; let led: Int; let message: Message
    let showPrompts: Bool?
    let timer: Countdown?
  }
  struct Device: Decodable, Equatable {
    let connected: Bool
    let fw: String?
    let verified: Bool?   // it answered the handshake: it is a buddy (bridges before 0.4 only had `connected`)
    let seen: Bool?       // a buddy has been connected to this Mac before
    let enabled: Bool?    // the bridge looks for one at all
    let off: String?      // why it doesn't: "setting" (you switched it off), "env", "no-serialport"
    let lastFw: String?
  }
  /// What there is to show about the hardware. Everything that only makes sense with a buddy on the
  /// desk (what it shows, message, timer, brightness) appears only when `live`. Its screen doesn't
  /// need one: see `screen`.
  enum Hardware: Equatable {
    case none        // no buddy has ever been connected: no hardware UI at all
    case away        // there is one, but it isn't answering: one dim line
    case live        // plugged in and verified
  }
  struct Heartbeat: Decodable, Equatable { let total: Int; let running: Int; let waiting: Int; let msg: String }
  struct Todos: Decodable, Equatable { let done: Int; let total: Int; let task: String }
  struct Session: Decodable, Equatable, Identifiable {
    let id: String
    let project: String
    let label: String?      // Claude Code's name for the session; until it has one, the project (or "project #2")
    let status: String      // idle | busy | waiting
    let detail: String
    let updatedAt: Double
    let verb: String?       // what it is doing ("Edit"), or asking for while waiting
    let obj: String?        // ... to what ("server.js")
    let icon: String?       // run edit read find web agent todo think mcp
    let prompt: String?     // your last prompt ("" when hidden)
    let since: Double?      // when the current status began, ms
    let tools: Int?         // this turn
    let files: Int?
    let todos: Todos?
    let result: String?     // how the last turn ended: done | error
    let lastDuration: Double?
    let mode: String?       // permission mode
    let focused: Bool?
    let archived: Bool?     // quiet for 12 hours: under "Archived", out of the way (nil from an older bridge)

    var name: String { label ?? project }
    var isArchived: Bool { archived == true }
  }
  /// Which session the buddy shows in detail.
  struct Focus: Decodable, Equatable {
    let id: String?
    let following: Bool     // true: the bridge follows the active session; false: you picked `id`
    let pinned: String?
  }
  struct Today: Decodable, Equatable {
    let prompts: Int; let tools: Int; let workMs: Double; let hours: [Int]
    let waitLine: String?   // "Claude waited for you 14 min today." (nil from an older bridge)
  }
  /// Plan limits from Claude Code's own cache, and output tokens per day from the transcripts.
  struct Usage: Decodable, Equatable {
    struct Limit: Decodable, Equatable {
      let key: String
      let label: String       // "week", "5h", "Fable"
      let name: String        // "This week, all models"
      let used: Double        // percent
      let left: Double
      let resetsAt: Double    // ms, 0 = unknown
      let windowSec: Double   // how long the limit's window is, 0 = unknown
      let active: Bool
      let expired: Bool       // it has reset since the figures were fetched: `used` is history
      let low: Bool
    }
    struct Share: Decodable, Equatable { let name: String; let percent: Double }
    struct Plan: Decodable, Equatable { let at: Double; let limits: [Limit]; let breakdown: [Share] }
    struct Day: Decodable, Equatable {
      let day: String         // "2026-12-04", local
      let out: Double         // output tokens: what the bars show
      let input: Double; let cacheWrite: Double; let cacheRead: Double
      let messages: Int
      let models: [String: Double]
    }
    let plan: Plan?
    let weekStart: Double     // when the plan's current week began, ms (0 = unknown)
    let staleMs: Double
    let days: [Day]           // oldest first, today last
    /// Asking Claude Code for fresh figures (bridge/plan-refresh.js); nil from an older bridge.
    struct Refresh: Decodable, Equatable { let on: Bool; let error: String? }
    let refresh: Refresh?
  }
  /// Decodes to nil instead of failing the whole state when a newer bridge changes the shape.
  struct Lossy<T: Decodable & Equatable>: Decodable, Equatable {
    let value: T?
    init(from decoder: Decoder) { value = try? T(from: decoder) }
  }
  let settings: Settings
  let device: Device
  let simulate: String?
  let simulateStage: String?   // ... and how far it has got while "waiting"
  let heartbeat: Heartbeat
  let focus: Focus?
  let sessions: [Session]
  let today: Today?
  let usage: Lossy<Usage>?
  /// Phone access (bridge/remote.js): nil from an older bridge.
  struct Remote: Decodable, Equatable {
    struct Phone: Decodable, Equatable {
      let id: String
      let name: String
      let online: Bool
      /// Six digits the phone shows too: if they differ, someone else paired.
      let code: String?
      /// The phone's lock: the Mac wants its passkey for every approval and every new session.
      let passkey: Bool?
      var spacedCode: String { spaced(code ?? "") }
    }
    struct Pairing: Decodable, Equatable { let expiresAt: Double }
    /// A phone that scanned the code and waits for a yes here. Until then it gets nothing.
    struct Pending: Decodable, Equatable {
      let id: String
      let name: String
      let code: String      // six digits: the phone shows the same ones, or it isn't this phone
      let expiresAt: Double
    }
    let enabled: Bool
    let online: Bool
    let error: String?
    let relay: String?
    let phones: [Phone]
    let pairing: Pairing?
    /// At most one (nil from an older bridge, which paired a phone without asking).
    let pending: [Pending]?
    let waiting: Int
    /// The switches for what phones may do beyond approvals (nil from an older bridge).
    let conversations: Bool?
    let startSessions: Bool?
    let keepAwake: Bool?
    /// Whether the relay serves the web app this bridge expects; if not, conversations and new
    /// sessions are held back.
    struct Check: Decodable, Equatable { let ok: Bool; let error: String?; let changed: [String]? }
    let check: Check?
    /// Did Claude Code's last approval come with the phone's hook? false: it didn't, so a phone
    /// couldn't answer it (nil: no approval since the bridge started, or an older bridge).
    let approvalHook: Bool?
  }
  let remote: Lossy<Remote>?
  /// Away mode (bridge/away.js): Claude gets a "no" and a note instead of waiting for you. nil from an older bridge.
  struct Away: Decodable, Equatable {
    struct Entry: Decodable, Equatable { let at: Double; let label: String; let kind: String; let what: String }
    let on: Bool
    let since: Double
    /// Did the last turn end through away mode's Stop hook? false: through the older async one (nil: not known yet).
    let hook: Bool?
    let log: [Entry]
  }
  let away: Lossy<Away>?
  let lastHookAt: Double?   // when Claude Code last reported anything, ms (0 = not since the bridge started)
  let doneAt: Double?
  /// Whose screen GET /api/screen streams: "buddy", or "virtual" (the firmware running in the bridge,
  /// when no buddy is plugged in), or nil (a bridge without the virtual buddy, and no buddy).
  let screen: String?

  var hardware: Hardware {
    if device.verified ?? device.connected { return .live }
    guard let seen = device.seen else { return .away }  // an older bridge: it always expected a buddy
    return seen ? .away : .none
  }
  /// There is a buddy's screen to show, real or virtual: the popover shows it in the printed head.
  var hasScreen: Bool { hardware == .live || screen != nil }
  /// Why the buddy is away, for the one line that says so.
  var awayText: String { device.enabled == false ? "Buddy switched off" : "Buddy unplugged" }

  var focusSession: Session? {
    guard let id = focus?.id else { return sessions.first { !$0.isArchived } }
    return sessions.first { $0.id == id }
  }
}

/// What Claude is up to, as a face: picked the same way as currentFace() in the firmware. It
/// follows Claude whether or not there is a buddy on the desk.
/// "123 456"
func spaced(_ code: String) -> String {
  code.count == 6 ? "\(code.prefix(3)) \(code.suffix(3))" : code
}

enum Face: Equatable {
  case offline   // the bridge isn't answering
  case sleep, idle, busy, attention, done
}

let doneDuration: TimeInterval = 3.5  // matches the firmware's celebration

// MARK: - One frame of the buddy's screen

struct ScreenFrame {
  /// Lit pixels as little squares in pixel units (128 x 64), split by the panel's two color zones.
  let yellow: Path   // rows 0-15
  let blue: Path     // rows 16-63
  let contrast: Double // 0...1, the panel's brightness setting

  static let gap: CGFloat = 0.14  // dark gap between pixels, in pixels

  /// `fb` is U8g2's buffer: 8 pages of 128 bytes, each byte a column of 8 pixels, LSB on top.
  init?(base64 fb: String, contrast c: Int) {
    guard let bytes = Data(base64Encoded: fb), bytes.count == 1024 else { return nil }
    var yellow = Path(), blue = Path()
    let side = 1 - Self.gap
    bytes.withUnsafeBytes { (buf: UnsafeRawBufferPointer) in
      for y in 0..<64 {
        for x in 0..<128 where buf[(y >> 3) * 128 + x] >> (y & 7) & 1 == 1 {
          let r = CGRect(x: CGFloat(x) + Self.gap / 2, y: CGFloat(y) + Self.gap / 2, width: side, height: side)
          if y < 16 { yellow.addRect(r) } else { blue.addRect(r) }
        }
      }
    }
    self.yellow = yellow
    self.blue = blue
    self.contrast = Double(max(0, min(255, c))) / 255
  }
}

/// The live screen, kept apart from BuddyModel so 20 frames a second only redraw the screen view.
final class ScreenFeed: ObservableObject {
  @Published fileprivate(set) var frame: ScreenFrame?
  @Published fileprivate(set) var lastFrameAt: Date?
}

// MARK: - Server-sent events

/// Reads an SSE endpoint forever (reconnecting), handing each `data:` line to `onData` on the main thread.
final class EventStream {
  private var task: Task<Void, Never>?
  private static let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 60  // the bridge pings every 15 s
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    return URLSession(configuration: config)
  }()

  func start(_ path: String, onData: @escaping (Data) -> Void, onConnected: @escaping (Bool) -> Void) {
    stop()
    let url = bridgeURL.appendingPathComponent(path)
    task = Task.detached(priority: .userInitiated) {
      while !Task.isCancelled {
        do {
          let (bytes, response) = try await Self.session.bytes(from: url)
          guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
          await MainActor.run { onConnected(true) }
          for try await line in bytes.lines where line.hasPrefix("data: ") {
            let data = Data(line.dropFirst(6).utf8)
            await MainActor.run { onData(data) }
          }
        } catch {}
        if Task.isCancelled { break }
        await MainActor.run { onConnected(false) }
        try? await Task.sleep(nanoseconds: 2_000_000_000)
      }
    }
  }

  func stop() {
    task?.cancel()
    task = nil
  }
}

// MARK: - Model

final class BuddyModel: ObservableObject {
  @Published private(set) var state: BuddyState?
  @Published private(set) var reachable = false
  @Published private(set) var face: Face = .offline
  /// When the request that has waited longest came: the icon gets impatient too (nil: nobody waits)
  @Published private(set) var waitingSince: Date?
  let screenFeed = ScreenFeed()

  /// Called when the bridge stops answering, so the app can (re)start it.
  var onUnreachable: (() -> Void)?

  private let events = EventStream()
  private let screen = EventStream()
  private var doneTimer: Timer?
  private var wantScreen = false     // the popover is open
  private var screenRunning = false

  func start() {
    events.start("api/events", onData: { [weak self] data in
      guard let self, let s = try? JSONDecoder().decode(BuddyState.self, from: data) else { return }
      // the bridge reports every hook event; most change nothing we show, and publishing redraws the popover
      guard s != self.state else { return }
      self.state = s
      self.refreshFace()
      self.syncScreen()
    }, onConnected: { [weak self] ok in
      guard let self else { return }
      self.reachable = ok
      if !ok {
        self.state = nil
        self.refreshFace()
        self.syncScreen()
        self.onUnreachable?()
      }
    })
  }

  /// The live screen streams only while someone looks at it (the bridge then asks the buddy, or the
  /// virtual buddy, for frames), and only when there is a screen to look at.
  func watchScreen(_ on: Bool) {
    wantScreen = on
    syncScreen()
  }

  private func syncScreen() {
    let on = wantScreen && state?.hasScreen == true
    guard on != screenRunning else { return }
    screenRunning = on
    guard on else {
      screen.stop()
      screenFeed.frame = nil
      return
    }
    let feed = screenFeed
    screen.start("api/screen", onData: { data in
      guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
      if let fb = obj["fb"] as? String, let f = ScreenFrame(base64: fb, contrast: obj["c"] as? Int ?? 255) {
        feed.frame = f
        feed.lastFrameAt = Date()
      } else {
        feed.frame = nil  // {"fb": null}: buddy unplugged
      }
    }, onConnected: { ok in
      if !ok { feed.frame = nil }
    })
  }

  // MARK: face

  var doneUntil: Date? {
    guard let at = state?.doneAt, at > 0 else { return nil }
    return Date(timeIntervalSince1970: at / 1000 + doneDuration)
  }

  private func refreshFace() {
    let now = computeFace()
    let since = state.flatMap { s in s.sessions.filter { $0.status == "waiting" }.compactMap(\.since).min() }
      .map { Date(timeIntervalSince1970: $0 / 1000) }
    if since != waitingSince { waitingSince = since }
    if now != face { face = now }
    doneTimer?.invalidate()
    if let until = doneUntil, until > Date() {
      // the celebration ends on its own: look again then
      let t = Timer(fire: until.addingTimeInterval(0.05), interval: 0, repeats: false) { [weak self] _ in
        self?.refreshFace()
      }
      RunLoop.main.add(t, forMode: .common)
      doneTimer = t
    }
  }

  private func computeFace() -> Face { claudeFace }

  /// What Claude is up to. `.offline` only while the bridge isn't answering.
  var claudeFace: Face {
    guard let s = state else { return .offline }
    let hb = s.heartbeat
    if hb.waiting > 0 { return .attention }
    if let until = doneUntil, until > Date() { return .done }
    if hb.running > 0 { return .busy }
    if hb.total == 0 { return .sleep }
    return .idle
  }

  // MARK: actions

  func setMode(_ mode: String) { post("api/mode", ["mode": mode]) }
  func setBrightness(_ value: Int) { post("api/settings", ["brightness": value]) }
  /// stage: how far Blip's patience has run out while "waiting" (bridge/patience.js, STAGES)
  func simulate(_ state: String, stage: String? = nil) {
    post("api/simulate", ["state": state].merging(stage.map { ["stage": $0] } ?? [:]) { $1 })
  }
  func showMessage(title: String, text: String) { post("api/message", ["title": title, "text": text]) }
  /// Pick the session the buddy shows; nil goes back to following the active one.
  func setAway(_ on: Bool) { post("api/away", ["on": on]) }
  func setFocus(_ session: String?) { post("api/focus", ["session": session ?? NSNull()]) }
  func setShowPrompts(_ on: Bool) { post("api/settings", ["showPrompts": on]) }
  /// Start a countdown on the buddy; 0 minutes stops it.
  func startTimer(minutes: Int) { post("api/timer", ["minutes": minutes]) }
  /// Forget that there ever was a buddy: the app goes back to its look without hardware.
  func forgetBuddy() { post("api/device", ["forget": true]) }
  /// Look for the buddy on USB, or stop looking (and let go of the serial port).
  func setHardware(_ on: Bool) { post("api/device", ["enabled": on]) }

  /// Why the bridge didn't do it, in words for an alert.
  struct RemoteError: Error { let why: String }

  /// Whether what answers on the bridge's port has the local key, asked without showing it: while the
  /// bridge is down, any program on this Mac can listen there (bridge/control.js, proves). Throws when
  /// nothing answers.
  private func proves(_ key: String) async throws -> Bool {
    let nonce = (0..<32).map { _ in String(format: "%02x", UInt8.random(in: .min ... .max)) }.joined()
    var question = URLComponents(url: bridgeURL.appendingPathComponent("api/remote/proof"), resolvingAgainstBaseURL: false)!
    question.queryItems = [URLQueryItem(name: "nonce", value: nonce)]
    let (data, res) = try await Self.proofs.data(from: question.url!)
    guard (res as? HTTPURLResponse)?.statusCode == 200,
          let hex = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["proof"] as? String, hex.utf8.count == 64 else { return false }
    let digits = hex.compactMap(\.hexDigitValue)
    guard digits.count == 64 else { return false }
    let proof = stride(from: 0, to: 64, by: 2).map { UInt8(digits[$0] * 16 + digits[$0 + 1]) }
    // compares in constant time
    return HMAC<SHA256>.isValidAuthenticationCode(proof, authenticating: Data("blip-proof:\(nonce)".utf8), using: SymmetricKey(data: Data(key.utf8)))
  }

  private static let proofs: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForResource = 3
    return URLSession(configuration: config)
  }()

  /// Phone access: POST to /api/remote (or one of its paths), and the bridge's answer. It takes these
  /// only with the local key, read again each time: the bridge may have made a new one. And each time,
  /// what answers has to prove that it's the bridge first: it may have gone since, and something else come.
  func remote(_ body: [String: Any], path: String = "api/remote") async -> Result<[String: Any], RemoteError> {
    guard let key = (try? String(contentsOf: controlKeyFile, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines), !key.isEmpty else {
      return .failure(RemoteError(why: "Blip's key for changing phone access is missing. Quit Blip and open it again: its bridge makes a new one when it starts. (The file: \(controlKeyFile.path))"))
    }
    do {
      guard try await proves(key) else {
        return .failure(RemoteError(why: "Something other than your Blip seems to answer on port \(bridgeURL.port ?? 0): it couldn't prove that it has your Blip's key. So it wasn't sent the key, and nothing was changed.\n\nAnother program, maybe another user's, may have taken the port while Blip was off. Or it's a Blip bridge from an earlier version, or one you run by hand with its settings elsewhere. Stop what's there, then quit Blip and open it again."))
      }
    } catch {
      return .failure(RemoteError(why: "The bridge isn't answering."))
    }
    var req = URLRequest(url: bridgeURL.appendingPathComponent(path))
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.setValue(key, forHTTPHeaderField: "X-Blip-Key")
    req.httpBody = try? JSONSerialization.data(withJSONObject: body)
    guard let (data, res) = try? await URLSession.shared.data(for: req) else { return .failure(RemoteError(why: "The bridge isn't answering.")) }
    let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    switch (res as? HTTPURLResponse)?.statusCode {
    case 200: return .success(answer ?? [:])
    case 403: return .failure(RemoteError(why: "The bridge didn't take this app's key. If you run a bridge by hand on this port, change phone access from its folder instead: node bridge/pair.js."))
    default: return .failure(RemoteError(why: answer?["error"] as? String ?? "The bridge couldn't do that."))
    }
  }

  private func post(_ path: String, _ body: [String: Any]) {
    var req = URLRequest(url: bridgeURL.appendingPathComponent(path))
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = try? JSONSerialization.data(withJSONObject: body)
    URLSession.shared.dataTask(with: req).resume()  // the result arrives as a state event
  }
}
