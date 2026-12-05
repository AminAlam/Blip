// The menu bar app's notifications (app/Notifier.swift), without Notification Center: bridge states
// go in, and what would be posted or taken away comes out.
//
//   swiftc -parse-as-library -D HARNESS -target "$(uname -m)-apple-macos14.0" \
//     -o build/notifier_test app/*.swift tools/notifier_test.swift && build/notifier_test

import AppKit
import Combine
import UserNotifications

final class Recorder: NotificationSink {
  var added: [(id: String, title: String, subtitle: String, body: String)] = []
  var removed: [String] = []
  func add(id: String, title: String, subtitle: String, body: String, thread: String) { added.append((id, title, subtitle, body)) }
  func remove(ids: [String]) { removed += ids }
  func clear() { added = []; removed = [] }
}

func session(_ id: String, _ status: String, since: Double, verb: String = "", obj: String = "",
             result: String? = nil, duration: Double? = nil, prompt: String = "", label: String? = nil) -> [String: Any] {
  var s: [String: Any] = ["id": id, "project": "web", "status": status, "detail": "", "updatedAt": since, "since": since,
                          "verb": verb, "obj": obj, "prompt": prompt]
  if let result { s["result"] = result }
  if let duration { s["lastDuration"] = duration }
  if let label { s["label"] = label }
  return s
}

func state(_ sessions: [[String: Any]], buddy: Bool = false, simulate: String? = nil) -> BuddyState {
  var o: [String: Any] = [
    "settings": ["mode": "auto", "brightness": 255, "led": 128, "message": ["title": "", "text": ""]],
    "device": ["connected": buddy, "verified": buddy, "seen": buddy],
    "heartbeat": ["total": sessions.count, "running": 0, "waiting": 0, "msg": ""],
    "sessions": sessions,
  ]
  if let simulate { o["simulate"] = simulate }
  return try! JSONDecoder().decode(BuddyState.self, from: JSONSerialization.data(withJSONObject: o))
}

func settings(needsYou: Bool = true, done: Bool = false, withBuddy: Bool = false) {
  UserDefaults.standard.setVolatileDomain([Notifier.Kind.needsYou.rawValue: needsYou, Notifier.Kind.done.rawValue: done,
                                           Notifier.Kind.withBuddy.rawValue: withBuddy], forName: UserDefaults.argumentDomain)
}

func wait(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

var failures = 0
func check(_ name: String, _ ok: Bool) {
  print(ok ? "ok    \(name)" : "FAIL  \(name)")
  if !ok { failures += 1 }
}

@main
struct NotifierTest {
  static func main() {
    let states = PassthroughSubject<BuddyState?, Never>()
    var current: BuddyState?
    var looking = false
    let sink = Recorder()
    let n = Notifier(states: states.eraseToAnyPublisher(), current: { current }, isLooking: { looking }, open: {},
                     sink: sink, grace: 0.3)
    n.authorization = .authorized
    n.watch()
    func send(_ s: BuddyState?) { current = s; states.send(s); wait(0.05) }
    settings()

    // starting up: a session already waiting is old news
    send(state([session("a", "waiting", since: 1, verb: "Run", obj: "ls")]))
    wait(0.4)
    check("app start: a session already waiting doesn't notify", sink.added.isEmpty)

    send(state([session("a", "busy", since: 2)]))
    send(state([session("a", "waiting", since: 3, verb: "Run", obj: "npm test", label: "Fix the login bug")]))
    check("not before the grace period", sink.added.isEmpty)
    wait(0.4)
    check("a permission prompt notifies after the grace period", sink.added.count == 1 && sink.added.first?.id == "need.a")
    check("  titled with the session's name", sink.added.first?.title == "Fix the login bug")
    check("  says what it asks", sink.added.first?.body == "Asks to run npm test")
    send(state([session("a", "busy", since: 4)]))
    check("  taken away once answered", sink.removed == ["need.a"])

    sink.clear()
    send(state([session("a", "waiting", since: 5, verb: "Edit", obj: "server.js")]))
    send(state([session("a", "busy", since: 6)]))
    wait(0.4)
    check("answered within the grace period: nothing", sink.added.isEmpty && sink.removed.isEmpty)

    send(state([session("a", "waiting", since: 7, verb: "Edit", obj: "server.js")]))
    send(state([session("a", "waiting", since: 7, verb: "Allow", obj: "Claude needs your permission to use Edit")]))
    wait(0.4)
    check("the same prompt reported twice notifies once", sink.added.count == 1)
    sink.clear()

    send(state([session("a", "busy", since: 8)], buddy: true))
    send(state([session("a", "waiting", since: 9, verb: "Run", obj: "ls")], buddy: true))
    wait(0.4)
    check("buddy plugged in: nothing", sink.added.isEmpty)
    settings(withBuddy: true)
    send(state([session("a", "busy", since: 10)], buddy: true))
    send(state([session("a", "waiting", since: 11, verb: "Run", obj: "ls")], buddy: true))
    wait(0.4)
    check("  unless asked for even with the buddy", sink.added.count == 1)
    settings()
    sink.clear()

    looking = true
    send(state([session("a", "busy", since: 12)]))
    send(state([session("a", "waiting", since: 13, verb: "Run", obj: "ls")]))
    wait(0.4)
    check("popover open: nothing", sink.added.isEmpty)
    looking = false

    settings(needsYou: false)
    send(state([session("a", "busy", since: 14)]))
    send(state([session("a", "waiting", since: 15, verb: "Run", obj: "ls")]))
    wait(0.4)
    check("switched off: nothing", sink.added.isEmpty)
    settings()

    n.authorization = .denied
    send(state([session("a", "busy", since: 16)]))
    send(state([session("a", "waiting", since: 17, verb: "Run", obj: "ls")]))
    wait(0.4)
    check("turned off in System Settings: nothing", sink.added.isEmpty)
    n.authorization = .authorized

    // finished tasks
    send(state([session("a", "busy", since: 18, prompt: "make the tests pass")]))
    send(state([session("a", "idle", since: 19, result: "done", duration: 125_000, prompt: "make the tests pass")]))
    check("a long task finished: nothing while that is switched off", sink.added.isEmpty)
    settings(done: true)
    send(state([session("a", "busy", since: 20, prompt: "make the tests pass")]))
    send(state([session("a", "idle", since: 21, result: "done", duration: 125_000, prompt: "make the tests pass")]))
    check("  switched on: notifies at once", sink.added.count == 1 && sink.added.first?.id == "done.a")
    check("  how long it took", sink.added.first?.body == "Done in 2 min")
    check("  your prompt, as the subtitle", sink.added.first?.subtitle == "make the tests pass")
    sink.removed = []
    send(state([session("a", "busy", since: 22)]))
    check("  taken away when the session works again", sink.removed == ["done.a"])
    sink.clear()
    send(state([session("a", "idle", since: 23, result: "done", duration: 20_000)]))
    check("  a short one: nothing", sink.added.isEmpty)
    send(state([session("a", "busy", since: 24)]))
    send(state([session("a", "idle", since: 25, result: "error", duration: 90_000)]))
    check("  an error says so", sink.added.first?.body == "Stopped with an error after 2 min")
    send(state([session("a", "busy", since: 26)]))
    send(state([session("a", "idle", since: 27, result: nil, duration: 300_000)]))
    check("  interrupted (no result): nothing", sink.added.count == 1)
    settings()
    sink.clear()

    // trying the faces
    send(state([session("demo-website", "waiting", since: 28, verb: "Run", obj: "ls")], simulate: "waiting"))
    wait(0.4)
    send(state([session("a", "waiting", since: 29, verb: "Run", obj: "ls")]))
    wait(0.4)
    check("demo sessions, and the way back from them: nothing", sink.added.isEmpty)

    // a session that ends while it waits
    send(state([session("a", "busy", since: 30)]))
    send(state([session("a", "waiting", since: 31, verb: "Run", obj: "ls")]))
    wait(0.4)
    send(state([]))
    check("a session that ends takes its notification with it", sink.added.count == 1 && sink.removed == ["need.a"])
    sink.clear()

    // the bridge goes away and comes back
    send(nil)
    send(state([session("b", "waiting", since: 32, verb: "Run", obj: "ls")]))
    wait(0.4)
    check("bridge back: what it finds waiting is old news", sink.added.isEmpty)

    // the words
    func need(_ verb: String, _ obj: String) -> String {
      Notifier.needText(state([session("x", "waiting", since: 0, verb: verb, obj: obj)]).sessions[0])
    }
    check("words: a question", need("Answer", "Which database?") == "Asks: Which database?")
    check("words: a plan", need("Plan", "the plan is ready for you") == "The plan is ready for you to review")
    check("words: Claude Code's own", need("Allow", "Claude needs your permission to use Bash") == "Claude needs your permission to use Bash")
    check("words: an agent", need("Agent", "review the diff") == "Asks to start an agent: review the diff")
    check("words: an MCP tool", need("Tool", "github: create_issue") == "Asks to use github: create_issue")
    check("words: a fetch", need("Fetch", "example.com") == "Asks to fetch example.com")
    check("words: nothing known", need("", "") == "Claude needs you")
    check("durations", Notifier.duration(42) == "42 s" && Notifier.duration(150) == "3 min" && Notifier.duration(3900) == "1 h 05 min")
    check("long lines are cut", Notifier.clip(String(repeating: "x", count: 100), 10).count == 10)

    print(failures == 0 ? "all passed" : "\(failures) FAILED")
    exit(failures == 0 ? 0 : 1)
  }
}
