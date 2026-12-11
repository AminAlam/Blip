// What a Mac's bridge sends: its sessions, the requests waiting for an answer, today's numbers.
// The fields follow bridge/server.js (publicSession) and bridge/remote.js (publicRequest); anything
// a newer or older bridge leaves out is optional here.

import Foundation

struct MacState: Decodable, Equatable {
  var mac: String
  var now: Double
  var sessions: [Session]
  var requests: [Request]
  var today: Today?
  var usage: [UsageLimit]?
}

struct Session: Decodable, Identifiable, Hashable {
  let id: String
  var project: String
  var label: String
  var status: String            // idle | busy | waiting
  var detail: String?
  var verb: String?
  var obj: String?
  var icon: String?
  var prompt: String?
  var startedAt: Double
  var updatedAt: Double?
  var since: Double
  var tools: Int?
  var files: Int?
  var todos: Todos?
  var result: String?           // done | error, how the last turn ended
  var lastDuration: Double?
  var mode: String?
  var inbox: Bool?
  var surface: String?          // terminal | vscode | desktop | jetbrains
  var archived: Bool? = nil     // quiet for 12 hours: under "Archived" (nil from an older bridge)

  var isWaiting: Bool { status == "waiting" }
  var isArchived: Bool { archived == true }
  var isBusy: Bool { status == "busy" }
  var action: String {
    let v = verb ?? "", o = obj ?? ""
    if v.isEmpty { return detail ?? "" }
    return o.isEmpty ? v : "\(v) \(o)"
  }
}

struct Todos: Decodable, Hashable {
  var done: Int
  var total: Int
  var task: String?
}

struct Request: Decodable, Identifiable, Hashable {
  let id: String
  var session: String
  var label: String
  var at: Double
  var expiresAt: Double
  var canAlways: Bool?
  var tool: String
  var kind: String              // permission | question | plan
  var title: String
  var risky: Bool?
  var command: String?
  var description: String?
  var file: String?
  var preview: String?
  var plan: String?
  var questions: [Question]?
  /// "Don't ask again": Claude Code's suggested rules, in words. Only the ones sent back apply.
  var always: [AlwaysRule]?
  /// Something is shown only in part; for the command itself, the phone can't allow it.
  var cut: Bool?
  var commandCut: Bool?
  /// The text had invisible characters (now spelled out, ⟨U+202E⟩).
  var hidden: Bool?
  /// The preview's full length, in characters, when it was cut.
  var length: Int?

  var isRisky: Bool { risky ?? false }
}

struct AlwaysRule: Decodable, Hashable {
  let i: Int
  let text: String
}

struct Question: Decodable, Hashable {
  var question: String
  var header: String?
  var multiSelect: Bool?
  var options: [Option]
}

struct Option: Decodable, Hashable {
  var label: String
  var description: String?
}

struct Today: Decodable, Equatable {
  var prompts: Int
  var tools: Int
  var workMs: Double
  var waitLine: String?         // "Claude waited for you 14 min today." (the bridge writes it)
}

struct UsageLimit: Decodable, Hashable {
  var label: String?
  var name: String?
  var used: Double?             // percent
  var resetsAt: Double?
}

struct Ack: Decodable {
  var n: Int?
  var ok: Bool
  var error: String?
}
