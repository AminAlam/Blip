// Finds the Node.js that runs the bridge.
//
// An app started from Finder or at login doesn't get your shell's PATH, so a node installed with
// nvm, fnm, asdf, Volta or mise is invisible to it. The first Node 20 or newer of these wins:
//   1. BUDDY_NODE in the app's environment (for testing)
//   2. the path that install.sh or `make app` recorded in ~/Library/Application Support/Claude Buddy/node-path
//      (scripts/find-node.sh chose it: your shell's node, as a path that works without the shell)
//   3. `node` in your login shell, asked at most once per launch: for a node that has moved since
//   4. the usual places: Volta, fnm, nvm, asdf, mise (newest version first), Homebrew, /usr/local, /usr/bin
//
// scripts/find-node.sh does the same for the installer; keep the two in step.

import Foundation

enum NodeFinder {
  struct Found: Equatable {
    let path: String
    let version: String
    let source: String   // which of the four, for the log
  }

  static let minimumMajor = 20

  static func find(home: URL, recorded: URL, env: [String: String]) -> Found? {
    if let p = env["BUDDY_NODE"], !p.isEmpty { return accept(p, "BUDDY_NODE") }
    if let text = try? String(contentsOf: recorded, encoding: .utf8) {
      let p = text.trimmingCharacters(in: .whitespacesAndNewlines)
      if !p.isEmpty, let found = accept(p, "recorded in \(recorded.lastPathComponent)") { return found }
    }
    if let found = loginShell(env: env) { return found }
    for p in usualPlaces(home: home, env: env) {
      if let found = accept(p, "found in a usual place") { return found }
    }
    return nil
  }

  /// A link that outlives upgrades (Homebrew, /usr/local, the system). Anything else is a version
  /// manager's shim or per-shell link: the real binary behind it is used instead.
  static func isStable(_ path: String) -> Bool {
    ["/opt/homebrew/", "/usr/local/", "/home/linuxbrew/.linuxbrew/", "/usr/bin/", "/bin/", "/opt/local/bin/"]
      .contains { path.hasPrefix($0) }
  }

  /// The node at `path`, if it runs and is new enough; as a path that works without a shell.
  static func accept(_ path: String, _ source: String) -> Found? {
    guard FileManager.default.isExecutableFile(atPath: path),
          let out = run(path, ["-p", "process.versions.node + '\\n' + process.execPath"], timeout: 5)
    else { return nil }
    let lines = out.split(separator: "\n").map(String.init)
    guard lines.count >= 2, let major = Int(lines[0].split(separator: ".").first ?? ""), major >= minimumMajor
    else { return nil }
    let real = lines[1]
    let usable = isStable(path) || !FileManager.default.isExecutableFile(atPath: real) ? path : real
    return Found(path: usable, version: lines[0], source: source)
  }

  /// Asks the login shell, interactive too (nvm and fnm are set up in ~/.zshrc), given 10 s.
  /// Its startup files may print things; only lines that start with "/" count.
  static func loginShell(env: [String: String]) -> Found? {
    let shell = env["SHELL"].flatMap { $0.isEmpty ? nil : $0 }
      ?? getpwuid(getuid()).map { String(cString: $0.pointee.pw_shell) }
      ?? "/bin/zsh"
    guard let out = run(shell, ["-l", "-i", "-c", "command -v node; node -p process.execPath"], timeout: 10)
    else { return nil }
    let paths = out.split(separator: "\n").map(String.init).filter { $0.hasPrefix("/") }.suffix(2)
    guard let called = paths.first else { return nil }
    let candidate = isStable(called) || paths.count < 2 ? called : paths.last!
    return accept(candidate, "your login shell (\(shell))")
  }

  static func usualPlaces(home: URL, env: [String: String]) -> [String] {
    let h = home.path
    let dataHome = env["XDG_DATA_HOME"] ?? "\(h)/.local/share"
    var places = ["\(h)/.volta/bin/node"]
    places += [env["FNM_DIR"] ?? "\(h)/.fnm", "\(h)/Library/Application Support/fnm", "\(dataHome)/fnm"]
      .map { "\($0)/aliases/default/bin/node" }
    places += newest(in: env["NVM_DIR"].map { "\($0)/versions/node" } ?? "\(h)/.nvm/versions/node")
    places += newest(in: "\(h)/.asdf/installs/nodejs")
    places += newest(in: "\(dataHome)/mise/installs/node")
    places += ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
    return places
  }

  /// <dir>/<version>/bin/node for each installed version, newest first ("v22.11.0" or "22.11.0").
  static func newest(in dir: String) -> [String] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: dir)) ?? []
    func key(_ name: String) -> [Int] {
      name.drop { $0 == "v" }.split(separator: ".").map { Int($0) ?? 0 }
    }
    return names
      .sorted { key($0).lexicographicallyPrecedes(key($1)) }
      .reversed()
      .map { "\(dir)/\($0)/bin/node" }
  }

  /// Runs a program and returns its output, or nil if it failed or took longer than `timeout`.
  /// Output goes to a file, not a pipe: something a shell's startup files left running in the
  /// background can't hold us up.
  static func run(_ path: String, _ args: [String], timeout: TimeInterval) -> String? {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("claude-buddy-\(UUID().uuidString)")
    guard FileManager.default.createFile(atPath: tmp.path, contents: nil),
          let out = try? FileHandle(forWritingTo: tmp) else { return nil }
    defer {
      try? out.close()
      try? FileManager.default.removeItem(at: tmp)
    }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: path)
    p.arguments = args
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    let done = DispatchSemaphore(value: 0)
    p.terminationHandler = { _ in done.signal() }
    do { try p.run() } catch { return nil }
    if done.wait(timeout: .now() + timeout) == .timedOut {
      p.terminate()
      return nil
    }
    guard p.terminationStatus == 0 else { return nil }
    return try? String(contentsOf: tmp, encoding: .utf8)
  }
}
