// Pretend sessions on a pretend Mac: what the app looks like before you pair, and what App Review
// sees (it can't pair a Mac).

import Foundation

enum Demo {
  static func state(now: Date = Date()) -> MacState {
    let t = now.timeIntervalSince1970 * 1000
    let min = 60_000.0
    func session(_ id: String, _ label: String, _ project: String, _ status: String, since: Double, surface: String,
                 verb: String? = nil, obj: String? = nil, icon: String? = nil, prompt: String? = nil,
                 todos: Todos? = nil, result: String? = nil, last: Double? = nil, tools: Int = 0, files: Int = 0,
                 archived: Bool = false) -> Session {
      Session(id: id, project: project, label: label, status: status, detail: nil, verb: verb, obj: obj, icon: icon,
              prompt: prompt, startedAt: t - 90 * min, updatedAt: t - since / 2, since: t - since, tools: tools, files: files,
              todos: todos, result: result, lastDuration: last, mode: "default", inbox: true, surface: surface,
              archived: archived ? true : nil)
    }
    return MacState(
      mac: "Demo Mac",
      now: t,
      sessions: [
        session("api", "Rate limits for the public API", "website", "waiting", since: 1 * min, surface: "vscode",
                verb: "Run", obj: "npm run migrate -- --env staging", icon: "run", prompt: "add rate limiting to the public endpoints",
                todos: Todos(done: 2, total: 5, task: "Writing the migration"), tools: 14, files: 3),
        session("oled", "Faster screen redraw", "buddy-firmware", "busy", since: 6 * min, surface: "terminal",
                verb: "Edit", obj: "display.cpp", icon: "edit", prompt: "only redraw the parts of the screen that changed",
                todos: Todos(done: 3, total: 4, task: "Measuring the frame time"), tools: 31, files: 2),
        session("cache", "Pick a cache", "website", "waiting", since: 2 * min, surface: "desktop",
                verb: "Answer", obj: "Which cache should the sessions use?", icon: "think", prompt: "sessions are slow, add a cache"),
        session("notes", "Release notes for 0.4", "docs", "idle", since: 14 * min, surface: "terminal",
                prompt: "write the release notes for 0.4", result: "done", last: 9 * min),
        session("redirect", "Fix the login redirect", "website", "idle", since: 26 * 60 * min, surface: "vscode",
                prompt: "the login page sends you back to /home", result: "done", last: 4 * min, archived: true),
        session("deps", "Update the dependencies", "buddy-firmware", "idle", since: 50 * 60 * min, surface: "terminal",
                prompt: "update everything that's out of date", result: "done", last: 11 * min, archived: true),
      ],
      requests: [
        Request(id: "r1", session: "api", label: "Rate limits for the public API", at: t - 1 * min, expiresAt: t + 9 * min,
                canAlways: true, tool: "Bash", kind: "permission", title: "Run a command", risky: false,
                command: "npm run migrate -- --env staging", description: "Apply the new rate_limits table on staging",
                always: [AlwaysRule(i: 0, text: "Allow Bash(npm run migrate:*) in this project, for you")]),
        Request(id: "r2", session: "cache", label: "Pick a cache", at: t - 2 * min, expiresAt: t + 8 * min,
                canAlways: false, tool: "AskUserQuestion", kind: "question", title: "Claude has a question",
                questions: [Question(question: "Which cache should the sessions use?", header: "Cache", multiSelect: false,
                                     options: [Option(label: "Redis", description: "Shared by every server; one more thing to run"),
                                               Option(label: "In memory", description: "Fastest, but each server has its own"),
                                               Option(label: "SQLite", description: "On disk, no new service")])]),
      ],
      today: Today(prompts: 23, tools: 412, workMs: 3.2 * 60 * min,
                   waitLine: "Claude waited for you 14 min today. You usually answer in 40 s."),
      usage: [UsageLimit(label: "5h", name: "This session", used: 38, resetsAt: t + 140 * min),
              UsageLimit(label: "week", name: "This week, all models", used: 61, resetsAt: t + 3 * 24 * 60 * min)]
    )
  }
}
