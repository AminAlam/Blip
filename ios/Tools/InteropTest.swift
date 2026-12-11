// The app's own Core (E2E, MacLink, AppModel), compiled for the Mac, against a real bridge and relay.
// relay/test/e2e.test.mjs runs it with --swift: it passes a fresh pairing link and the bridge's
// address, says no to the first pairing and yes to the second (its link comes on standard input), and
// checks the prompt that arrives in its stand-in inbox.
//
//   swiftc -parse-as-library ios/AgentBuddy/Core/*.swift ios/Tools/InteropTest.swift -o build/ios/interop

import Foundation

@main
struct InteropTest {
  static var failures = 0

  static func ok(_ cond: Bool, _ what: String) {
    print("\(cond ? "ok  " : "FAIL") swift: \(what)")
    if !cond { failures += 1 }
  }

  @MainActor
  static func wait(_ what: String, _ seconds: Double = 10, _ cond: () -> Bool) async throws {
    let end = Date().addingTimeInterval(seconds)
    while Date() < end {
      if cond() { return }
      try await Task.sleep(for: .milliseconds(50))
    }
    throw NSError(domain: "interop", code: 1, userInfo: [NSLocalizedDescriptionKey: "timed out waiting for \(what)"])
  }

  static func hold(_ bridge: String, _ body: [String: Any]) -> Task<[String: Any], Never> {
    Task.detached {
      var req = URLRequest(url: URL(string: "\(bridge)/hook/permission")!)
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try? JSONSerialization.data(withJSONObject: body)
      req.timeoutInterval = 60
      guard let (data, _) = try? await URLSession.shared.data(for: req),
            let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
      return j
    }
  }

  static func decision(_ j: [String: Any]) -> [String: Any]? {
    (j["hookSpecificOutput"] as? [String: Any])?["decision"] as? [String: Any]
  }

  @MainActor
  static func main() async {
    let args = CommandLine.arguments
    guard args.count == 3 else { print("usage: interop <pairing link> <bridge url>"); exit(2) }
    let (linkText, bridge) = (args[1], args[2])
    let model = AppModel(store: MemoryStore())
    model.deviceName = "Swift iPhone"
    do {
      model.activate()
      model.pair(with: linkText)
      ok(model.pairingError == nil, "the link parses")

      // scanned: it waits for a yes at the Mac, with nothing but six digits to show. This time: no
      try await wait("the Mac to ask", 15) { model.pairingLink?.phase == .waiting }
      let first = model.pairingLink!
      ok(model.links.isEmpty && first.state == nil && first.isWaiting && first.waitUntil! > Date(), "it waits for a yes, and isn't paired yet")
      do { try await first.ask(["t": "get"]); ok(false, "it asks for nothing meanwhile") } catch { ok(true, "it asks for nothing meanwhile") }
      print("WAITING \(E2E.deviceId(try first.pairing.deviceKey().publicKey)) \(first.pairCode)")
      fflush(stdout)
      try await wait("the no") { if case .failed = first.phase { return true } else { return false } }
      if case let .failed(why) = first.phase { ok(why.contains("turned this phone down") && model.links.isEmpty, "a no at the Mac: \(why)") }

      // a new code, and a yes
      print("AGAIN")
      fflush(stdout)
      guard let second = readLine(), second.hasPrefix("LINK ") else { ok(false, "a second link"); exit(1) }
      model.pair(with: String(second.dropFirst(5)))
      try await wait("the Mac to ask again", 15) { model.pairingLink?.phase == .waiting }
      let waiting = model.pairingLink!
      print("WAITING \(E2E.deviceId(try waiting.pairing.deviceKey().publicKey)) \(waiting.pairCode)")
      fflush(stdout)
      try await wait("pairing", 15) { model.links.count == 1 }
      ok(model.justPaired === waiting && model.pairingLink == nil && !waiting.isWaiting, "a yes at the Mac pairs it")
      let link = model.links[0]
      ok(link.phase == .ready, "paired and ready (key in the Secure Enclave: \(link.pairing.secureEnclave))")
      try await wait("state") { link.state?.sessions.contains { $0.id == "s1" } == true }
      ok(true, "state arrives and decodes, \(link.state?.sessions.count ?? 0) session(s)")

      // approve
      let h1 = hold(bridge, ["hook_event_name": "PermissionRequest", "session_id": "s1", "tool_name": "Bash",
                             "tool_input": ["command": "swift build", "description": "Build"]])
      try await wait("the request") { link.state?.requests.contains { $0.command == "swift build" } == true }
      let r1 = link.state!.requests.first { $0.command == "swift build" }!
      try await link.allow(r1)
      let d1 = decision(await h1.value)
      ok(d1?["behavior"] as? String == "allow", "allow reaches the hook")

      // a question
      let h2 = hold(bridge, ["hook_event_name": "PermissionRequest", "session_id": "s1", "tool_name": "AskUserQuestion",
                             "tool_input": ["questions": [["question": "Tabs or spaces?", "header": "Style", "multiSelect": false,
                                                           "options": [["label": "Tabs"], ["label": "Spaces"]]]]]])
      try await wait("the question") { link.state?.requests.contains { $0.kind == "question" } == true }
      let r2 = link.state!.requests.first { $0.kind == "question" }!
      ok(r2.questions?.first?.options.map(\.label) == ["Tabs", "Spaces"], "the question's options decode")
      try await link.answer(r2, ["Tabs or spaces?": "Spaces"])
      let d2 = decision(await h2.value)
      let answers = (d2?["updatedInput"] as? [String: Any])?["answers"] as? [String: String]
      ok(answers?["Tabs or spaces?"] == "Spaces", "the answer reaches the hook")

      // deny
      let h3 = hold(bridge, ["hook_event_name": "PermissionRequest", "session_id": "s1", "tool_name": "Bash", "tool_input": ["command": "sudo reboot"]])
      try await wait("the risky request") { link.state?.requests.contains { $0.command == "sudo reboot" } == true }
      let r3 = link.state!.requests.first { $0.command == "sudo reboot" }!
      ok(r3.isRisky, "sudo is flagged risky")
      try await link.deny(r3, message: "no")
      let d3 = decision(await h3.value)
      ok(d3?["behavior"] as? String == "deny" && d3?["message"] as? String == "no", "deny reaches the hook")

      // "don't ask again": the rules arrive in words, and only the ones sent back apply
      let h4 = hold(bridge, ["hook_event_name": "PermissionRequest", "session_id": "s1", "tool_name": "Bash", "tool_input": ["command": "swift test"],
                             "permission_suggestions": [["type": "addRules", "rules": [["toolName": "Bash", "ruleContent": "swift test"]], "behavior": "allow", "destination": "localSettings"]]])
      try await wait("the request with a rule") { link.state?.requests.contains { $0.command == "swift test" } == true }
      let r4 = link.state!.requests.first { $0.command == "swift test" }!
      ok(r4.always?.first?.text == "Allow Bash(swift test) in this project, for you", "the rule is spelled out: \(r4.always?.first?.text ?? "none")")
      try await link.allow(r4, always: (r4.always ?? []).map(\.i))
      let d4 = decision(await h4.value)
      ok((d4?["updatedPermissions"] as? [[String: Any]])?.count == 1, "the rule the phone showed is applied")

      // a command too long to show
      let h5 = hold(bridge, ["hook_event_name": "PermissionRequest", "session_id": "s1", "tool_name": "Bash", "tool_input": ["command": String(repeating: "y", count: 21000)]])
      try await wait("the long request") { link.state?.requests.contains { $0.commandCut == true } == true }
      let r5 = link.state!.requests.first { $0.commandCut == true }!
      do { try await link.allow(r5); ok(false, "a cut command can't be allowed") } catch { ok(true, "a cut command can't be allowed: \(error.localizedDescription)") }
      try await link.deny(r5)
      _ = await h5.value

      // a message
      try await link.send("hello from swift", to: "s1")
      ok(true, "the prompt is acknowledged")
      do {
        try await link.send("hi", to: "no-such-session")
        ok(false, "a session without an inbox refuses")
      } catch {
        ok(error.localizedDescription.contains("inbox"), "a session without an inbox refuses: \(error.localizedDescription)")
      }

      // background and back: a new handshake with the stored key
      model.deactivate()
      ok(link.phase == .idle, "closed in the background")
      model.activate()
      try await wait("reconnect") { link.phase == .ready }
      ok(true, "reconnects with its own key")
      let before = link.receivedAt
      try await link.ask(["t": "get"])
      try await wait("fresh state") { link.receivedAt > before }
      ok(true, "asks for and gets fresh state")

      // the push key matches the bridge's (e2e.js pushKey): the test seals a blob for this phone
      print("DEVICE \(E2E.deviceId(try link.pairing.deviceKey().publicKey)) \(link.pairCode)")
      fflush(stdout)
      if let line = readLine(), line.hasPrefix("PUSH ") {
        let key = try E2E.pushKey(me: try link.pairing.deviceKey(), mac: link.pairing.macPublicKey!)
        let plain = try E2E.openPush(key, String(line.dropFirst(5)))
        let j = try JSONSerialization.jsonObject(with: plain) as? [String: Any]
        ok(j?["body"] as? String == "a session needs you" && j?["id"] as? String == "r1" && j?["quick"] as? Bool == true
           && (j?["exp"] as? Double ?? 0) > Date().timeIntervalSince1970 * 1000, "opens a push the bridge sealed, with its request inside")
      }
    } catch {
      ok(false, error.localizedDescription)
    }
    model.deactivate()
    exit(failures == 0 ? 0 : 1)
  }
}
