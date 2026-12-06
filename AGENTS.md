# Working on Blip

For agents (and people) changing this repository. To install Blip for a user, follow
[INSTALL.md](INSTALL.md) instead.

Blip shows what Claude Code sessions are doing. Claude Code hooks post every event to a
small Node **bridge** on 127.0.0.1:7337. The bridge keeps track of the sessions and serves a web
control panel. It feeds the optional **macOS menu bar app** and the optional **buddy**, an Arduino
Nano ESP32 with an OLED in a printed head. When the user turns on phone access, it also serves
**Agent Buddy**, the iPhone app. The bridge reaches the app through a **relay** on Cloudflare that
the user runs, and the messages between them are end-to-end encrypted. The README explains the pieces; `docs/` has the build
guide (`hardware.md`) and the design notes, one file per piece.

## Layout

| Path | What | Language |
|---|---|---|
| `bridge/` | The bridge: `server.js` (hooks, sessions, HTTP API, serial link to the buddy), `usage.js` (plan usage and token counts, read-only), `plan-refresh.js` (asks Claude Code for fresh plan figures: `claude -p` with one `get_usage` request), `virtual.js` + `buddy.wasm` (the virtual buddy: the firmware, compiled to WebAssembly, whose screen shows when no buddy is plugged in), `public/index.html` (control panel), `install-hooks.js` (the only code that edits `~/.claude/settings.json`), `claude-sessions.js` (Claude Code's own list of open sessions, read-only), `remote.js` (phone access: the relay link, pairing, held permission requests, the session inboxes), `e2e.js` (its crypto, matched by the app's `E2E.swift`) | Node 20+ (phone access needs 22+, for the built-in WebSocket), ES modules, one optional dependency (`serialport`) |
| `app/` | The menu bar app: `ClaudeBuddy.swift` (app, menu, runs the bridge), `NodeFinder.swift` (which node runs the bridge), `BuddyModel.swift` (state from the bridge), `MenuBarFace.swift`, `FaceHead.swift`, `PopoverView.swift`, `LoginItem.swift`, `PhoneAccess.swift` (the Phone Access menu and the pairing window), `Notifier.swift` (notifications when a session needs you); `build.sh` | Swift, built with `swiftc` alone (no Xcode project) |
| `relay/` | The relay: `src/index.js` (a Worker, one Durable Object per Mac, push notifications), `wrangler.toml`; `test/e2e.test.mjs` (bridge, relay and a scripted phone, end to end) | JavaScript (Cloudflare Workers), wrangler |
| `ios/` | Agent Buddy: `AgentBuddy/Core` (crypto, pairing, the link to each Mac), `AgentBuddy/UI` (SwiftUI), `AgentBuddy/App` (iOS only), `NotificationService/`, `Config/`; `Tools/check.sh` (compiles Core and UI for macOS, renders the screens, builds the interop test) | Swift, SwiftUI, iOS 17; Xcode 16 for the app itself |
| `firmware/buddy/` | The buddy's firmware: the screens and the JSON line protocol | Arduino C++ (ESP32-S3, U8g2, ArduinoJson) |
| `firmware/sim/` | The same firmware compiled for the Mac, to draw screens without hardware (`sim.cpp`, `build.sh`), and to WebAssembly for the virtual buddy (`virtual.cpp`, `wasm.sh` → `bridge/buddy.wasm`) | C++ |
| `firmware/hw_test/` | Wiring smoke test | Arduino C++ |
| `case/` | The printed head: `buddy_case.scad`, `render.sh`, `check.sh` (collision checks), `bambu_project.py`, `export.sh`; `case/print/` is the committed printable set | OpenSCAD, Python |
| `tools/` | Screenshots and media: `screens.py` (simulator), `shot.py` (the real buddy, via the bridge), `make_media.sh` (the README's animations in `docs/media`); `notifier_test.swift` (the app's notification rules) | Python, sh, Swift |
| `scripts/` | `find-node.sh` (picks the node for the installer and `make app`), `lib.sh` (paths shared by the two scripts below) | sh, bash |
| `install.sh`, `uninstall.sh` | The installer and uninstaller (macOS and Linux) | bash 3.2 compatible |
| `docs/` | `01-wiring.md`, `02-bridge.md` (bridge, app, API, protocol), `03-case.md`, `04-screens.md`, `05-phone.md` (phone access: design, security, protocol), `hardware.md` (build your own); `phone-control-plan.md` (how phone access was chosen, and what's next) | |

`build/` holds everything generated (app bundle, firmware builds, renders, screenshots) and is not
committed.

## Build and run each piece

| Piece | Command | Needs |
|---|---|---|
| Bridge, by hand | `make bridge` (installs `node_modules` the first time), or `cd bridge && npm start` | Node 20+. Quit the menu bar app first, or use another port (below) |
| Menu bar app, compile only | `app/build.sh --no-install` → `build/app/Blip.app` | Command Line Tools (`swiftc`) |
| Menu bar app, install | `make app`: compiles, installs `~/Applications/Blip.app`, copies `bridge/` to `~/Library/Application Support/Claude Buddy/bridge`, records the node in `node-path` there, turns on Start at Login, restarts the app | the same, plus Node |
| Firmware | `make` (compile), `make upload` (compile and flash), `make monitor`, `make ports` | `arduino-cli`, the `esp32:esp32` core, U8g2, ArduinoJson; a Nano on USB to flash |
| Screens, without hardware | `make screens` → `build/sim/screens/*.png` and `sheet.png` | a C++ compiler, Python 3, the U8g2 and ArduinoJson sources (`ARDUINO_LIBS` if not in `~/Documents/Arduino/libraries`) |
| Virtual buddy | `make wasm` → `bridge/buddy.wasm` (committed) | the WASI SDK (`make wasm-sdk` puts it in `build/toolchain`), the U8g2 and ArduinoJson sources |
| Case | `make case` (preview PNGs, STLs and Bambu Studio projects in `build/case`, then `case/export.sh`, which copies a default build to `case/print/`, the committed printable set); `case/check.sh` (collisions) | OpenSCAD (`brew install --cask openscad@snapshot`), Python 3; Bambu Studio in `/Applications` for the `.3mf` projects |
| Installer | `./install.sh --dry-run`; tests in a throwaway home, below | bash, curl, Node |
| Relay | `cd relay && npm install`, then `npm test` (end to end, on spare ports), `npm run dev` (local relay on 8787); `npx wrangler deploy` only with the user's Cloudflare login and their yes | Node 22+, wrangler (in `relay/node_modules`) |
| iPhone app | `ios/Tools/check.sh` → `build/ios/shots/*.png` and `build/ios/interop`; the app itself: open `ios/AgentBuddy.xcodeproj` in Xcode | Command Line Tools for the check; Xcode 16 and an Apple team for the app |

The menu bar app runs a **copy** of the bridge (macOS keeps background apps out of `~/Documents`).
After changing anything in `bridge/`, `make app` again updates that copy and restarts the app.

## Run a second bridge for testing

The user's own bridge (the menu bar app's, or a service) usually owns port 7337, and their buddy
owns the serial port. Leave both alone: run yours on another port, with the hardware off and a
state file of its own.

```bash
cd bridge
BUDDY_PORT=7338 BUDDY_DEVICE=off BUDDY_STATE_FILE=/tmp/buddy-test/state.json node server.js
```

| Variable | Effect |
|---|---|
| `BUDDY_PORT` | HTTP port (default 7337). `install-hooks.js`, `install.sh` and the app read it too |
| `BUDDY_DEVICE=off` | never list or open a serial port |
| `BUDDY_STATE_FILE` | settings file; `usage.json` goes next to it (default: `bridge/.state.json`, with `bridge/.usage.json`) |
| `BUDDY_SERIAL` | use this serial port instead of looking for the Nano's USB ID |
| `BUDDY_USAGE_REFRESH=off` | never run `claude` to refresh the plan figures (the relay test sets it) |
| `BUDDY_CLAUDE` | the `claude` that `plan-refresh.js` runs, instead of looking for it |
| `BUDDY_NODE` | the node for `install.sh`, `app/build.sh` and the app (default: `scripts/find-node.sh`) |
| `BUDDY_PROJECT_URL` | `app/build.sh` only: where the app's *Build a Blip…* menu item leads (default: `BuddyProjectURL` in `app/Info.plist`, the build guide on GitHub; empty, no menu item) |

Feed it events the way the hooks do, and read the result:

```bash
hook() { printf '{"session_id":"t1","hook_event_name":"%s","cwd":"/tmp/demo","tool_name":"Bash","tool_input":{"command":"npm test"}}' "$1" |
  curl -s -X POST -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:7338/hook >/dev/null; }
hook SessionStart; hook UserPromptSubmit; hook PreToolUse
curl -s http://127.0.0.1:7338/api/state | head -c 400; echo
curl -s -X POST -d '{"state":"waiting"}' http://127.0.0.1:7338/api/simulate   # Try the faces
```

The whole API is in [docs/02-bridge.md](docs/02-bridge.md#wire-protocol-bridge--buddy). The bridge
checks `Host` and `Origin`: use `127.0.0.1:<port>` or `localhost:<port>`.

To see the app against your test bridge: `BUDDY_PORT=7338 "build/app/Blip.app/Contents/MacOS/ClaudeBuddy"`.
It quits at once if the installed app is running (one copy per bundle id), so only do this when the
user agrees to quit theirs.

## Test the installer without touching the real setup

```bash
H=$(mktemp -d)
HOME=$H BUDDY_PORT=7338 ./install.sh --bridge-only --hooks --no-hardware
curl -s http://127.0.0.1:7338/api/state | head -c 80; echo
HOME=$H BUDDY_PORT=7338 node bridge/install-hooks.js --check
HOME=$H BUDDY_PORT=7338 ./uninstall.sh --purge
```

- launchd labels belong to the user, not to `$HOME`: the throwaway install registers
  `local.claude-buddy.bridge` for real until the uninstall. While the user has a real
  `--bridge-only` install (`launchctl print gui/$(id -u)/local.claude-buddy.bridge` says whether),
  `install.sh` refuses, and `uninstall.sh` leaves another home folder's agent alone.
- The plist and the systemd unit set `HOME` to the install's home, so the test bridge reads the
  throwaway home's `~/.claude.json` and transcripts (none), not the real ones.
- `--menubar` can't be sandboxed this way: it replaces the user's real app.
- Dry runs must write nothing: `sandbox-exec -p '(version 1)(allow default)(deny file-write* (subpath "'$HOME'"))' ./install.sh --dry-run`
  should end normally.
- Linux: the `node:20` Docker image (no systemd) covers the background path; a systemd container
  covers the service. The bridge-only flow is the same there.
- `/bin/bash` on macOS is 3.2: no associative arrays, no `mapfile`, no `${var,,}`. Check with
  `/bin/bash -n install.sh`.
- `scripts/find-node.sh` and `app/NodeFinder.swift` make the same choice in two languages: change
  them together.

## Verify before you say it works

- **Bridge**: `node --check bridge/server.js`, run it on 7338 with `BUDDY_DEVICE=off`, send hook
  events, read `/api/state`. Then `make app` if the user wants their app to run the change.
- **App**: `app/build.sh --no-install` compiles without warnings. Look at what changed in the
  running app (the popover, the menu) rather than trusting the compiler. The notification rules
  have a test that needs no app bundle: `swiftc -parse-as-library -D HARNESS -target
  "$(uname -m)-apple-macos14.0" -o build/notifier_test app/*.swift tools/notifier_test.swift &&
  build/notifier_test`.
- **Firmware and screens**: `make` compiles; `make screens` and look at the PNGs.
  `tools/shot.py` screenshots the buddy through the bridge (the virtual one when none is plugged in).
- **The virtual buddy follows the firmware**: after any change to `firmware/buddy/` (or to
  `firmware/sim/Arduino.h`, `U8g2lib.h`, `virtual.cpp`), run `make wasm` and commit the new
  `bridge/buddy.wasm` with the change; otherwise the popover without a buddy shows the old firmware.
  The build is reproducible: an unchanged firmware gives the same bytes. The bridge logs the
  firmware version it runs at start (`virtual buddy running (firmware …)`).
- **Case**: `case/check.sh`; every `fit` and `clearance` line must be empty or touching.
- **Installer**: dry run, the throwaway home above, idempotency (run it twice: no second backup of
  `settings.json`, same result), uninstall leaves nothing but `state.json` and `usage.json` (and
  `remote.json` and `remote-log.jsonl`, if phone access was used).
- **Phone access** (`bridge/remote.js`, `bridge/e2e.js`, `relay/`, `ios/`):
  - `cd relay && npm test` must pass every check.
  - After touching `ios/`, also run `ios/Tools/check.sh`, then
    `npm test -- --swift ../build/ios/interop`, and look at the screens in `build/ios/shots`.
  - `e2e.js` and `E2E.swift` must agree byte for byte. The interop test is what proves it.
  - Without Xcode the iOS-only files (`ios/AgentBuddy/App`, `ios/NotificationService`) aren't
    compiled. Say so rather than claiming the app builds.
- Claims in the docs about CPU, timing or behaviour come from measurements; measure again when you
  change what they describe.

## Boundaries

- **The old name stays in hidden identifiers.** Blip was called Claude Buddy. Existing installs and
  flashed buddies depend on these, so they keep the old name: the bundle id
  `local.claude-buddy.menubar` and the executable `ClaudeBuddy`, `~/Library/Application Support/Claude Buddy`,
  `~/Library/Logs/Claude Buddy.log`, `local.claude-buddy.bridge`, `claude-buddy-bridge.service`,
  `~/.local/share/claude-buddy`, the `settings.json.claude-buddy-backup-*` files and the firmware's
  `{"hello":"claude-buddy"}`. Renaming any of them needs a migration. Everything people read says Blip.

- **Never edit the user's `~/.claude/settings.json`** except through `bridge/install-hooks.js` (which
  `install.sh` and `uninstall.sh` call), and only with the user's yes. For tests, use
  `HOME=$(mktemp -d)`. `install-hooks.js` backs the file up, touches only our hooks and writes
  nothing when nothing changes; keep it that way.
- **Everything stays local**, with one exception: phone access.
  - The bridge binds 127.0.0.1, rejects other `Host` headers and foreign `Origin`s, makes no network
    calls of its own and sends no telemetry.
  - To refresh the plan figures, `plan-refresh.js` runs `claude -p` with one `get_usage` request,
    and Claude Code makes that call with its own login. Keep that run inert: no prompt, hooks off, no
    session saved, no settings files. Never read Claude Code's credentials to call Anthropic from
    the bridge.
  - With phone access, the bridge connects to the user's relay, but only after the user turns it on.
  - Everything it sends there is sealed for paired phones (`e2e.js`). The exceptions are the
    handshake's public keys and, for a push, the phone's push token, the kind of request and its
    random ID.
  - Don't add plaintext fields to relay frames. Don't add a default relay that someone else runs.
  - The bridge reads one value out of `~/.claude.json`, and token counts and session names
    (`ai-title`, `custom-title` records) from the transcripts: never message content, never
    credentials, never written. It also reads `~/.claude/sessions/*.json` (never the `.key` files),
    Claude Code's list of open sessions, to show the quiet ones and, for phone access, to find each
    session's inbox. See [Security](docs/02-bridge.md#security).
- **Serial ports**: nothing is written to a port that hasn't answered the hello, apart from the
  hello itself. One port, one owner: don't open the buddy's port while a bridge has it.
- **The user's running setup**: their app and bridge on 7337 and their buddy are in use. Don't stop,
  restart or reinstall them without asking; test on another port.
- **No sudo**, in scripts or in instructions you run.
- **Protocol compatibility**: the first seven heartbeat fields are Anthropic's Hardware Buddy
  format; new fields are optional, so older firmware and older bridges keep working.
- The repository is `https://github.com/AminAlam/Blip`.
