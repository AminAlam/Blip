# Working on Blip

For agents (and people) changing this repository. To install Blip for a user, follow
[INSTALL.md](INSTALL.md) instead.

Blip shows what Claude Code sessions are doing. Claude Code hooks post every event to a
small Node **bridge** on 127.0.0.1:7337. The bridge keeps track of the sessions and serves a web
control panel. It feeds the optional **macOS menu bar app** and the optional **buddy**, an Arduino
Nano ESP32 with an OLED in a printed head. When the user turns on phone access, it also serves
the **phone app**: a web app that the relay serves (`relay/app`), for iPhone and Android, and the
optional native iPhone app, **Agent Buddy**. The bridge reaches them through a **relay** on
Cloudflare that the user runs, and the messages between them are end-to-end encrypted. The README explains the pieces; `docs/` has the build
guide (`hardware.md`) and the design notes, one file per piece.

## Layout

| Path | What | Language |
|---|---|---|
| `bridge/` | The bridge: `server.js` (hooks, sessions, HTTP API, serial link to the buddy), `usage.js` (plan usage and token counts, read-only), `away.js` (away mode: the answers Claude gets while you're away), `waits.js` (how long a request waits for a phone: the installer's hook timeout and the bridge's hold), `patience.js` (what each session is asking you, since when, and the waiting meter), `plan-refresh.js` (asks Claude Code for fresh plan figures: `claude -p` with one `get_usage` request), `virtual.js` + `buddy.wasm` (the virtual buddy: the firmware, compiled to WebAssembly, whose screen shows when no buddy is plugged in), `public/index.html` (control panel), `install-hooks.js` (the only code that edits `~/.claude/settings.json`), `claude-sessions.js` (Claude Code's own list of open sessions, read-only), `control.js` (the local key that changes to phone access need), `pair.js` (pairing from a terminal), `qr.js` (its QR codes), `write-file.js` (settings and pairings are written whole or not at all), `remote.js` (phone access: the relay link, pairing, held permission requests, the session inboxes, conversations, starting and stopping sessions), `e2e.js` (its crypto, matched by the app's `E2E.swift`), `conversation.js` (a session's conversation from its transcript, with secrets hidden; search, the summary since you left), `workspace.js` (`git` changes, pictures from the phone, `claude --bg` to start, resume and stop sessions, keep-awake), `files.js` (a session's project files for phones, read-only: folders, text, pictures made smaller with `sips`, locks on what may hold secrets), `passkey.js` (checks the phone's WebAuthn signatures), `relay-check.js` + `web-app.json` (is the relay serving the web app this bridge expects) | Node 20+ (phone access needs 22+, for the built-in WebSocket), ES modules, one optional dependency (`serialport`) |
| `app/` | The menu bar app: `ClaudeBuddy.swift` (app, menu, runs the bridge), `NodeFinder.swift` (which node runs the bridge), `BuddyModel.swift` (state from the bridge), `MenuBarFace.swift`, `FaceHead.swift`, `PopoverView.swift`, `LoginItem.swift`, `PhoneAccess.swift` (the Phone Access menu and the pairing window), `AwayMode.swift` (the Away Mode switch), `Notifier.swift` (notifications when a session needs you); `build.sh` | Swift, built with `swiftc` alone (no Xcode project) |
| `relay/` | The relay: `src/index.js` (a Worker, one Durable Object per Mac, push notifications, serves the web app with its security headers, `Keys`: the relay's Web Push key pair), `src/webpush.js` (Web Push: RFC 8291 encryption and the VAPID signature), `wrangler.toml`; `hash-app.mjs` (writes `bridge/web-app.json`); `test/e2e.test.mjs` (bridge, relay, a scripted phone and the web app's core, end to end), `test/shots.mjs` (the web app's screens in Chromium) | JavaScript (Cloudflare Workers), wrangler |
| `relay/app/` | The web app, the main phone app: `index.html`, `app.js` (the screens, plain DOM), `chat.js` (a conversation on screen: Markdown to elements, tool cards), `app.css`, `sw.js` (the service worker: notifications, answering from them, the share target, starting offline), `core/buddy.js` + `buddy.wasm` (the buddy's firmware running in the page, a copy of `bridge/buddy.wasm`), `core/e2e.js` (the phone's crypto in WebCrypto, matched by `bridge/e2e.js`), `core/link.js` (the link to each Mac), `core/store.js` (IndexedDB: the Macs, non-extractable keys, settings), `core/demo.js`; `icons/` (from `tools/web_icons.swift`), `vendor/jsQR.js` (the QR reader, Apache-2.0) | Plain JavaScript, no build step; classic scripts on one `Blip` global, so the page, the service worker and the Node test all load them |
| `ios/` | Agent Buddy: `AgentBuddy/Core` (crypto, pairing, the link to each Mac), `AgentBuddy/UI` (SwiftUI), `AgentBuddy/App` (iOS only), `NotificationService/`, `Config/`; `Tools/check.sh` (compiles Core and UI for macOS, renders the screens, builds the interop test) | Swift, SwiftUI, iOS 17; Xcode 16 for the app itself |
| `firmware/buddy/` | The buddy's firmware: the screens and the JSON line protocol | Arduino C++ (ESP32-S3, U8g2, ArduinoJson) |
| `firmware/sim/` | The same firmware compiled for the Mac, to draw screens without hardware (`sim.cpp`, `build.sh`), and to WebAssembly for the virtual buddy (`virtual.cpp`, `wasm.sh` → `bridge/buddy.wasm`) | C++ |
| `firmware/hw_test/` | Wiring smoke test | Arduino C++ |
| `case/` | The printed head: `buddy_case.scad`, `render.sh`, `check.sh` (collision checks), `bambu_project.py`, `export.sh`; `case/print/` is the committed printable set | OpenSCAD, Python |
| `site/` | The public page you can play with: `index.html`, `site.js` (Blip on the page, the slider), `demo/story.js` (the pretend sessions, loaded inside the phone app), `build.mjs` (puts it together with `relay/app` in `build/site`). `.github/workflows/site.yml` publishes it once the owner turns Pages on | Plain JavaScript; Node for the build |
| `tools/` | Screenshots and media: `screens.py` (simulator), `shot.py` (the real buddy, via the bridge), `patience.py` (Blip kept waiting, stage by stage, as GIFs in `build/fun`), `make_media.sh` (the README's animations in `docs/media`), `media_robot.py` (the printed robot's renders: the case's STLs and the firmware's frames, drawn with three.js in a browser by `media_robot.mjs` and `media_robot_scene.js`; three.js is fetched into `build/`); `notifier_test.swift` (the app's notification rules); `web_icons.swift` (the web app's icons) | Python, sh, Swift, JavaScript |
| `scripts/` | `find-node.sh` (picks the node for the installer and `make app`), `lib.sh` (paths shared by the two scripts below), `phone.sh` (`install.sh --phone` and `--update`: the relay on Cloudflare, phone access, pairing) and `phone.mjs` (what it needs JSON or the network for) | sh, bash, JavaScript |
| `install.sh`, `uninstall.sh` | The installer and uninstaller (macOS and Linux) | bash 3.2 compatible |
| `docs/` | `01-wiring.md`, `02-bridge.md` (bridge, app, API, protocol), `03-case.md`, `04-screens.md`, `05-phone.md` (phone access: design, security, protocol), `hardware.md` (build your own), `site.md` (the public page, and how to publish it); `phone-control-plan.md` (how phone access was chosen, and what's next) | |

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
| Virtual buddy | `make wasm` → `bridge/buddy.wasm` and its copy `relay/app/buddy.wasm` (both committed) | the WASI SDK (`make wasm-sdk` puts it in `build/toolchain`), the U8g2 and ArduinoJson sources |
| Case | `make case` (preview PNGs, STLs and Bambu Studio projects in `build/case`, then `case/export.sh`, which copies a default build to `case/print/`, the committed printable set); `case/check.sh` (collisions) | OpenSCAD (`brew install --cask openscad@snapshot`), Python 3; Bambu Studio in `/Applications` for the `.3mf` projects |
| Installer | `./install.sh --dry-run` (with `--phone` or `--update` too); tests in a throwaway home, below | bash, curl, Node |
| Relay | `cd relay && npm install`, then `npm test` (end to end, on spare ports), `npm run dev` (local relay on 8787); `./install.sh --phone` deploys it (`npx wrangler deploy` by hand), only with the user's Cloudflare login and their yes | Node 22+, wrangler (in `relay/node_modules`) |
| Web app | Nothing to build: the relay serves `relay/app` as it is. `npm run dev` in `relay/`, then `http://127.0.0.1:8787` in a browser on this machine. `node test/shots.mjs` → `build/web/shots/*.png`. Icons: `swiftc -O -o build/web_icons tools/web_icons.swift && build/web_icons relay/app/icons` | A browser; Chrome or any Chromium over CDP for the shots |
| Public page | `make site` → `build/site`; `make site SERVE=7441` also serves it at `http://localhost:7441/Blip/` | Node 20+; a browser |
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
| `BUDDY_CLAUDE` | the `claude` that `plan-refresh.js` runs, and phone access starts and stops sessions with, instead of looking for it |
| `BUDDY_CAFFEINATE` | the `caffeinate` that keeps the Mac awake while sessions work (default `/usr/bin/caffeinate`; setting it turns keep-awake on outside macOS too, for tests) |
| `BUDDY_REMIND_MS` | how long a request stays unanswered before phones hear of it a second time (default 15 minutes; the relay test sets 3 s) |
| `BUDDY_APPROVE_MS` | how long a scanned phone waits for a yes at the computer; it can only shorten the 5 minutes, for tests |
| `BUDDY_WEB_APP` | the file of web app hashes the bridge checks the relay against (default `bridge/web-app.json`) |
| `BUDDY_NODE` | the node for `install.sh`, `app/build.sh` and the app (default: `scripts/find-node.sh`) |
| `BUDDY_WRANGLER` | the `wrangler` that `install.sh --phone` and `--update` run, in place of the pinned one in `relay/node_modules`: a stand-in, for tests |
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

To see the app against your test bridge: `BUDDY_PORT=7338 BUDDY_STATE_FILE=/tmp/buddy-test/state.json "build/app/Blip.app/Contents/MacOS/ClaudeBuddy"`
(the state file tells it where the local key is).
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
- `--menubar` can't be sandboxed this way: the app's login item and its one running copy belong to the
  account, not to `$HOME`. So `install.sh` and `app/build.sh` refuse when `HOME` isn't the account's
  own home folder, and a dry run says so too. Use `--bridge-only` and a port of your own.
- The user's real bridge can answer on 7337 whatever `HOME` says. The installer asks it one thing, whether
  it is a Blip bridge (`GET /api/state`). It goes on only with a bridge that is this home folder's: one that
  proves it knows the key here, or runs the copy here (`bridge_is_ours` in `scripts/lib.sh`). What is set up, and which
  relay to deploy to, comes from this home folder's files, never from the port; and the key goes only to a
  bridge that has proved it knows it (`proves` in `bridge/control.js`). Keep it that way.
- systemd works like launchd: the user's manager reads the units of the real home folder. With another
  `HOME` the installer leaves it alone and runs the bridge in the background (`has_systemd`).
- The phone part never needs the real Cloudflare: give `install.sh` a stand-in with
  `BUDDY_WRANGLER=/path/to/script`. It has to answer `whoami --json` (`{"loggedIn":true,"email":…,
  "accounts":[{"id":<32 hex digits>,"name":…}]}`, or `{"loggedIn":false}` and exit 1), `login`,
  `deployments list --name <name> --json` (exit 0: the Worker exists; `{"type":"command-failed","code":10007}`
  in `$WRANGLER_OUTPUT_FILE_PATH` and exit 1: it doesn't; anything else: can't tell), and
  `deploy --name <name> --var RELAY_BUILD:<hash>`, which appends
  `{"type":"deploy","targets":["http://127.0.0.1:<port>"]}` to `$WRANGLER_OUTPUT_FILE_PATH`. With a
  `wrangler dev` of `relay/` on that port, started with the same `--var`, the rest is real: the relay
  check, the bridge's connection, the pairing.
- Dry runs must write nothing, and contact nobody: `sandbox-exec -p '(version 1)(allow default)(deny file-write* (subpath "'$HOME'"))' ./install.sh --dry-run`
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
  `bridge/buddy.wasm` and `relay/app/buddy.wasm` with the change; otherwise the popover without a
  buddy, and the phone, show the old firmware. Then `node relay/hash-app.mjs` (below).
  The build is reproducible: an unchanged firmware gives the same bytes. The bridge logs the
  firmware version it runs at start (`virtual buddy running (firmware …)`).
- **The public page** (`site/`) contains the phone app and the firmware: after changing `relay/app/`
  or `buddy.wasm`, run `make site` and answer one question on it. It must not ask any other server for
  anything, register a service worker, or offer to pair.
- **Case**: `case/check.sh`; every `fit` and `clearance` line must be empty or touching.
- **Installer**: dry run, the throwaway home above, idempotency (run it twice: no second backup of
  `settings.json`, same result), uninstall leaves nothing but `state.json` and `usage.json` (and
  `remote.json`, `relay.json` and `remote-log.jsonl`, if phone access was used, with
  `remote-waiting.json` if a request was waiting on a phone). For `--phone` and
  `--update`: a login refused, a deploy that fails, no terminal, an old Node; each has to say what's
  left to do, and leave a Blip that works. And the upgrade people run first: install the last release
  (`git archive` it into a scratch folder) in a throwaway home, turn phone access on against its own
  relay under `wrangler dev`, then run the new `./install.sh --phone --deploy` and `--update --deploy`.
  The old bridge can't prove it has a key, so the order matters: the relay, then the new bridge (which
  makes `control.key` if there was none), and only then the proof. `remote.json` must come out the same.
- **Phone access** (`bridge/remote.js`, `bridge/e2e.js`, `relay/`, `ios/`):
  - `cd relay && npm test` must pass every check.
  - After touching `ios/`, also run `ios/Tools/check.sh`, then
    `npm test -- --swift ../build/ios/interop`, and look at the screens in `build/ios/shots`.
  - After touching `relay/app/`, run `node relay/hash-app.mjs` and commit `bridge/web-app.json`
    with the change: the bridge compares the deployed app with it, and holds back conversations and
    new sessions while they differ (`npm test` fails if it's out of date). Deploy the relay before
    the users' bridges update, or their phones see "held back" until it's deployed.
  - After touching `relay/app/`, also run `node test/shots.mjs` and look at the screens in
    `build/web/shots`. It needs a Chromium: on a machine short of memory, use one elsewhere with
    `--cdp <url> --listen 0.0.0.0 --port <p>`, and forward that port to this machine where the
    browser runs, so the page is `http://localhost:<p>` (WebCrypto and service workers need a
    secure context).
  - After touching `relay/app/app.js`, on a Mac, also run `node test/webkit.mjs`: the app's demo in
    WebKit, the engine iPhones use, checking that a redraw keeps your place (`test/place.js`: scroll,
    focus, an open menu, text being typed, a file scrolled sideways, a folder you come back up to). `shots.mjs` runs the same checks in Chromium.
  - `bridge/e2e.js`, `E2E.swift` and `relay/app/core/e2e.js` must agree byte for byte. The relay
    test (for the web app's core) and the interop test (for the Swift) are what prove it.
  - The web app builds everything on screen from text nodes, never from HTML strings, and loads
    nothing from anywhere but the relay. Keep it that way: the relay's Content-Security-Policy
    (`asset()` in `relay/src/index.js`) allows nothing else.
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
  The relay had a name of its own, `agent-buddy-relay`, and is `blip-relay` since December 2026. The
  Worker's name is in the relay's address, and the phones are paired at that address, so a relay that
  exists keeps the old one: `install.sh` takes the name to deploy to from the address the bridge uses
  (`scripts/phone.mjs worker`), and accepts both names from `/health`. The protocol's own `agentbuddy.v1`,
  `agentbuddy://` and `AgentBuddy/1` are in every paired phone: leave them.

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
    handshake's public keys and, for a push, the phone's push token or Web Push subscription.
  - Don't add plaintext fields to relay frames. Don't add a default relay that someone else runs.
  - The bridge reads one value out of `~/.claude.json`, and token counts and session names
    (`ai-title`, `custom-title` records) from the transcripts, and, while a request is held for a
    phone, whether the transcript has that tool call's result (its ID only); never credentials, and
    it never writes any of them. It also reads `~/.claude/sessions/*.json` (never the `.key` files), Claude
    Code's list of open sessions, to show the quiet ones and, for phone access, to find each
    session's inbox. See [Security](docs/02-bridge.md#security).
  - Message content leaves the Mac only for **conversations on phones**, a switch that is off until
    the user turns it on in the app (or `POST /api/remote {"conversations": true}`). Then
    `conversation.js` reads the transcripts and `workspace.js` runs `git` in a session's folder, for
    paired phones only, sealed, with `redact()` hiding keys and passwords first. Keep every new
    read behind `need('read')` in `remote.js`, and every new kind of item through `redact()`.
  - **The project's files** (`files.js`) are read-only, behind `need('read')` and the reads' rate
    limit. A phone's path stays inside the project folder's real path: no absolute paths, no `..`,
    no link followed out, nothing in `.git`, never the home folder. What may hold secrets (`SECRET`
    in `files.js`, and Blip's own files) is listed with a lock and never read. Text goes through
    `redact()` before the cut. No path from a phone reaches a shell: `sips` runs with `execFile`,
    fixed arguments and its output in a private temporary folder. Keep all of that, and add a name
    to `SECRET` rather than take one out.
  - **Starting sessions from phones** is a second switch, off by default (`startSessions`). The
    bridge starts `claude --bg` only in a folder Claude Code has worked in (`folders()`), with
    `manual`, `acceptEdits` or `plan`, never `bypassPermissions` or `--dangerously-skip-permissions`,
    the prompt after `--`, and logs each one to `remote-log.jsonl`. Keep all three.
  - **Every POST under `/api/remote` needs the local key** (`control.js`), and a phone that scanned a
    code gets nothing before someone at the computer says yes. Keep both. Never put the key on a
    command line: `ps` shows it to every user. Before sending it, ask `GET /api/remote/proof`
    (`proves()` in `control.js`), and talk to `127.0.0.1`, never `localhost`.
  - Both switches also wait for `relay-check.js`: if the relay serves a web app other than the one in
    `bridge/web-app.json`, they're held back.
  - **Away mode** (`away.js`) only ever says no, and keeps a turn going once. Its `Stop` hook's
    note is fixed in `settings.json` by `install-hooks.js`: the bridge answers `away` or nothing.
    Keep it that way, and never let it allow anything.
  - A phone with a passkey (`passkey.js`) signs, for this Mac, every approval, starting or
    resuming a session, and changing its passkey. Anything new of that weight goes through
    `needPasskey()` too.
- **Serial ports**: nothing is written to a port that hasn't answered the hello, apart from the
  hello itself. One port, one owner: don't open the buddy's port while a bridge has it.
- **The user's running setup**: their app and bridge on 7337 and their buddy are in use. Don't stop,
  restart or reinstall them without asking; test on another port.
- **No sudo**, in scripts or in instructions you run.
- **Protocol compatibility**: the first seven heartbeat fields are Anthropic's Hardware Buddy
  format; new fields are optional, so older firmware and older bridges keep working.
- The repository is `https://github.com/AminAlam/Blip`.
