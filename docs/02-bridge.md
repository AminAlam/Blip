# The bridge, the menu bar app and the wire protocol

A small **bridge** program collects what Claude Code is doing (through hooks) and hands it to
whatever is there to show it: the **menu bar app**, the **control panel** in a browser, and the
**buddy** on the desk. The buddy has no buttons: it only shows things, and the bridge decides what.
What its screens look like, and why, is in [04-screens.md](04-screens.md).

Only the bridge is required. The menu bar app is complete without a buddy, and the buddy works
without the menu bar app: see [With or without the buddy](#with-or-without-the-buddy). Without a
buddy, the bridge runs the buddy's firmware itself, and the app and the panel show its screen:
see [The virtual buddy](#the-virtual-buddy).

```
 Claude Code sessions ──hooks──▶ ┌────────────────────┐ ──USB serial──▶ ┌───────────┐
 (terminal, VS Code, desktop)    │ bridge (Node)      │   JSON lines    │  buddy    │
                                 │ 127.0.0.1:7337     │ ◀────────────── │ Nano ESP32│
 you, in a browser ────────────▶ │ control panel      │     acks        └───────────┘
                                 └────────────────────┘
```

## Run it

```bash
./install.sh   # macOS: the menu bar app, which runs the bridge and starts at login; plus the hooks
make upload    # if you have a buddy: flash firmware/buddy (once)
```

(The three setups, with what each needs installed, are in the [README](../README.md#pick-your-setup) and [INSTALL.md](../INSTALL.md).
`make app` builds and installs the menu bar app alone, without the checks and the hooks.)

**Blip** (the menu bar app) lives in `~/Applications`. It starts the bridge in the background,
restarts it if it dies, and turns on Start at Login.

**The menu bar icon** is a tiny buddy head that acts out what Claude is doing:

| Icon | Meaning |
|---|---|
| eyes shut, a "z" | no Claude sessions |
| blinks now and then, glances around, smiles | sessions open, nothing running |
| eyes scan side to side, typing dots | Claude is working |
| orange, wide eyes, flashing | Claude needs you |
| the same, lids half shut | it has been waiting for 5 minutes or more; from 30, with a cobweb in the corner |
| the same, a skull | it has been waiting for two hours. Blip's patience is in [04-screens.md](04-screens.md#kept-waiting) |
| happy ^ ^ eyes, a sparkle | a turn just finished |
| dashed outline | the bridge isn't running |

It moves in steps, about twice a second at most. Each new image costs AppKit around 20 ms to redraw
the status item, so it uses about 5% CPU while Claude works, well under 1% when idle and nothing while
asleep. Turn on Reduce Motion, or turn off **Animate Menu Bar Icon**, for still pictures. It also holds
still while the popover is open.

While the frontmost app is full screen (a YouTube video in Chrome, say), the icon pauses: the menu
bar is hidden, nobody can see the icon, so drawing it would only burn CPU. It catches up when you
leave full screen. (The pause exists to save CPU and nothing more. Whether macOS keeps the menu bar
visible over a full-screen app is a macOS setting and has nothing to do with the buddy.) macOS 27 no
longer tells an app whether its menu bar item is visible, so it notices full screen another way: the
frontmost app has a window exactly the size of a display. It checks on app and space switches, and
every 2 s. Each switch is logged ("menu bar icon paused" / "live again").

The icon follows Claude whether or not there is a buddy: it never waits for hardware.

**Click the icon** for the popover. Its controls depend on the hardware
([three states](#what-the-app-and-the-panel-show)); with a buddy plugged in:
- **The buddy's screen**, inside a drawing of the printed head: mirrored live from the buddy, or,
  without one, from the [virtual buddy](#the-virtual-buddy), the same firmware running in the
  bridge. The faces and animations are the same either way. The Nano's LED is hidden in the case,
  so its mood shows here instead, as a glow around the head and in the antenna ball.
- **The session in focus**: its name, what it is doing right now (`Edit server.js`), your prompt, the
  todo list as a progress bar, and the turn's tool calls and changed files.
- **On the Buddy**: every open session, in the order they were opened, each with what it is doing
  and for how long. Past six the list scrolls (the header gives the count), and the session in
  focus is kept in sight. Click one to **pin** the buddy to it; click it again, or **Follow**, to let the
  buddy follow the active session again. See [Session focus](#session-focus). Sessions quiet for
  12 hours sit under one **Archived** row at the end, closed until you click it; see
  [The archive](#the-archive).
- **Plan usage**: how much of the plan is left (the limit closest to running out, as a number and a
  gauge with a mark for an even pace), when it resets, the other limits, how old the figures are,
  and output tokens for each of the last seven days. Hover a bar for that day's numbers. See
  [Usage](#usage). Under it, how long Claude has [waited for you](#the-waiting-meter) today.
- **What the screen shows** (Auto / Claude / Sessions / Clock / Message / Today / Usage / Timer),
  in two rows of four, with or without a buddy; picking Timer shows a row to start one (5, 15, 25,
  50 minutes) or stop it, and picking Message a box for the message. With a buddy plugged in the
  message box is always there, and so is its screen brightness.
- Try the faces, the control panel, and a gear menu with Show Prompt Text, Start at Login, Animate
  Menu Bar Icon, [Notifications](#notifications), Open Log and Quit.

The popover's content is built when it opens and dropped when it closes, so a closed popover costs
nothing; elapsed times tick once a second while it is open.

An open popover is kept cheap:

- The head's glow and the antenna are Core Animation layers: the app sets one animation when the
  mood changes and the window server plays it, so the app draws nothing in between.
- The mirror's bloom is the same pixels drawn twice with a view-level blur, which the compositor
  does, rather than a blur re-rendered on the CPU for every frame from the buddy.
- The waiting mark blinks with the once-a-second tick that is already there, not with an animation
  of its own.
- The app ignores state messages that change nothing, and only the mirror itself observes the
  frame feed, so a new frame doesn't re-evaluate the whole popover.
- While the popover is open the menu bar icon holds still (one picture per state, as with Reduce
  Motion): the head in the popover is acting out the same thing right under it, and animating both
  would pay for it twice. The icon moves again when the popover closes.

Measured with the real views in an on-screen window, fed by the real bridge and a real buddy, 11
samples of 5 s per state: 2.5–5.4% of a core while Claude works, 3.0–4.7% while it needs you,
2.4–4.5% asleep. What is left is mostly the mirror: decoding and drawing up to 14 frames a second.
The virtual buddy's frames are drawn by the same view at about the same rate (up to 12 a second for
a busy screen).

**Right-click** (or Control-click) for a plain menu with the same controls: the modes and
**Start a Timer** (under *Show on the Buddy*, or *Show on the Screen* without one), **Send a
Message…** when Message is picked or a buddy is plugged in, and **Screen Brightness** with a buddy;
always **Session on the Buddy** (**Session in Focus** without one) (Follow the Active Session, or one of the sessions,
with more than nine, all but the first eight in a *More* submenu; a check mark shows the current choice). The status lines at the top include the plan
(`Plan: 88% left this week (as of 21:56)`); hover it for every limit and today's output tokens.
Further down: **Notifications** ([below](#notifications)), Phone Access, and the app's own settings.

macOS shields `~/Documents` from background apps, so the app runs a **copy** of the bridge from
`~/Library/Application Support/Claude Buddy/bridge`, and keeps its settings in `state.json` there.
**Run `./install.sh` (or `make app`) again after changing anything in `bridge/`** to update that
copy. The log is at `~/Library/Logs/Claude Buddy.log`.

An app started at login doesn't get your shell's `PATH`, so it can't see a node from nvm, fnm,
asdf, Volta or mise by itself. `make app` (and `install.sh`) pick the node your shell uses, with
`scripts/find-node.sh`, and write its path to `node-path` in the same folder; the app runs the
bridge with that one. If it has gone (say, `nvm uninstall`), the app asks your login shell, then
tries the usual places (`app/NodeFinder.swift`), and logs which node it used.

To run the bridge by hand instead (Quit the app first, or the port is taken): `make bridge`, then open
http://127.0.0.1:7337.

The bridge finds the buddy by itself and reconnects after replugging or reflashing; you can flash
while it's running. Only one program can use the serial port at a time, so before `make monitor`
quit Blip, or untick **Look for a Blip on USB** in the control panel.

### Notifications

The app tells you when a session needs you: a permission prompt, a question, or a plan to review.
The notification has the session's name and what it asks ("Asks to run npm test"). Clicking it
opens the popover.

- **It waits 8 seconds first.** A prompt you answer right away (you were looking at it) never shows
  up. The notification goes away by itself once the session stops waiting, or ends.
- **Only without a buddy, by default.** The buddy's face already says so on the desk. **Also While
  the Buddy Is Plugged In** sends them anyway; it shows once there has been a buddy.
- **When a Long Task Finishes** (off by default) tells you when a turn of a minute or more ends:
  your prompt, and "Done in 4 min" or "Stopped with an error after 2 min". It goes away when the
  session starts working again.
- **Never while the popover is open** or while you try the faces. A session that is already waiting
  when the app starts, or when the bridge comes back, doesn't count.
- **The switches** are under Notifications, in the right-click menu and in the popover's gear menu.
  **When Claude Needs You** is on by default. macOS asks once whether Blip may send
  notifications; if they are off in System Settings, the menu has a way there.

The app posts them itself (`app/Notifier.swift`), from the state the bridge already streams to it;
the bridge doesn't change. `tools/notifier_test.swift` feeds it states and checks what it would post.
Claude Code's own notifications, if your editor shows any, are separate.

## With or without the buddy

### How the bridge decides that something is a buddy

Other people own Arduino Nano ESP32s that run other things, so a matching USB ID is only a reason
to ask:

1. Every 2 s while no buddy is connected, the bridge lists the serial ports (about 0.3 ms of CPU)
   and picks one with the Nano ESP32's USB ID (`2341:0070`), or the one named by `BUDDY_SERIAL`.
2. It opens the port and asks `{"cmd":"hello"}`, three times within three seconds. **That question
   is the only thing ever written to a port that hasn't answered.**
3. The buddy's firmware answers `{"hello":"claude-buddy","fw":"0.4.2",…}`. Only then is the port a
   buddy (**verified**): the log says `buddy verified on /dev/cu.usbmodem… (firmware 0.4.2)`, the
   bridge remembers that this machine has one, and the stream starts (time, settings, heartbeat,
   usage).
4. No such answer within 3 s: the port is closed, the log says once
   `… did not answer as a Blip: leaving it alone until it is plugged in again`, and the
   bridge does not open it again until it has disappeared from the list and come back (unplugged,
   reset, reflashed), or you tick the hardware setting off and on.

Nothing that the port says before the hello is logged or acted on.

### Switching the hardware off

| How | Effect |
|---|---|
| `BUDDY_DEVICE=off` in the bridge's environment | never lists or opens a serial port; the `serialport` module isn't even loaded. Can't be overridden from the UI |
| **Look for a Blip on USB** unticked (control panel, Settings), or `POST /api/device {"enabled":false}` | the same, saved in `state.json`; closes the port if a buddy is connected, so `make monitor` or another program can have it |
| `serialport` not installed | the bridge logs one line (`no serial port support …: running without the buddy hardware`) and carries on |

Without a verified buddy nothing is written to a serial port. The bridge still tells the
[virtual buddy](#the-virtual-buddy) what it would tell a buddy, which costs next to nothing: it
runs only when it is written to. The screen mirror's timers (for a buddy, a renewal a second and a
nudge every 40 ms; for the virtual buddy, a renewal a second and its 30 frames a second) run only
while someone is watching the screen.

### What the app and the panel show

One rule: **hardware controls exist only while there is hardware to control.** The state comes
from `device` in `/api/state`. The buddy's screen is not hardware-only: without a buddy it comes
from the virtual buddy (`screen` in `/api/state` says whose it is), so what it shows (the modes,
the timer, a message) can be picked either way.

![The popover without a buddy, with a buddy that is unplugged, and with one connected: the buddy's screen in all three](img/standalone.png)

*Left to right: no buddy, Claude working; a buddy that is unplugged, Claude needs you; a buddy
connected. Without a buddy the screen is the virtual buddy's. Made-up sessions and figures.*

| State | When | Menu bar app | Control panel |
|---|---|---|---|
| **No buddy** | none has ever been verified on this machine (`seen` false) | The face in the menu bar follows Claude; the popover's head shows the virtual buddy's screen. Session in focus, the session list (titled *Sessions*: a click keeps the details on one), plan usage, Try the faces, the gear menu. Nothing mentions a buddy; the right-click menu has one item, *Build a Blip…*, which opens the build guide ([hardware.md](hardware.md) on GitHub; none if the app was built with an empty project address) | The screen (the virtual buddy's), what it shows, the timer, Sessions, Try the faces, Usage, Today, Settings; the message box while Message is picked. No brightness |
| **Buddy away** | one has been seen, but none is verified now (unplugged, or switched off) | The same, plus one dim line about it: *Buddy unplugged* (or *Buddy switched off*). The tooltip adds "(buddy unplugged)". Its settings (mode, message, brightness, timer) are kept. The gear and right-click menus offer **Forget This Buddy**, which goes back to the first row; plugging it in brings it straight back | The same line, with **Forget this buddy** |
| **Buddy connected** | verified | The head mirrors the buddy itself; the list is titled *On the Buddy*; the message box is always there, and brightness appears | Everything |

Hardware-only: screen and LED brightness, and the message box while Message isn't picked.
Everything else works on its own, including the modes (one setting, for the buddy and the virtual
buddy alike) and the session pick: it decides which session the popover and the panel detail, and
the buddy too when there is one.

**Try the faces** stays in all three states. Without a buddy it is how you find out what the menu
bar face and the popover do when Claude needs you, without waiting for it to happen.

Without a buddy the popover's status line (bottom left) reports the other connection that matters:
*Listening to Claude Code* once a hook event has arrived, *Waiting for Claude Code* until then.

Without a buddy, an open popover costs what the mirror costs (above), plus about 1% of a core in
the bridge for the virtual buddy (measured over 10 s: 0.9% while Claude works, 0.4% for the idle
face, nothing while the popover is closed). An idle bridge used 20–30 ms of CPU in 90 s (0.03%),
the same with the hardware switched off and with it on and nothing plugged in.

### The virtual buddy

The buddy's firmware, `firmware/buddy/buddy.ino`, compiled to WebAssembly together with the real
U8g2 and ArduinoJson, runs inside the bridge (`bridge/virtual.js`). The same code draws the same
screens, so the popover and the control panel show the buddy's faces and animations without a
buddy on the desk.

- **The same conversation.** The bridge writes it the same JSON lines it writes the buddy, through a
  pretend serial port, and it answers like the buddy: its hello, acks and the screen mirror's frames.
  Its `millis()` is the time since the bridge started; the time of day comes from the `time` line,
  as on the device.
- **Always told, rarely run.** It is loaded when the bridge starts (about 10 ms, 2.6 MB of memory)
  and told everything from then on, so it is up to date the moment it is needed. It runs only when
  a line arrives, and at 30 frames a second only while someone watches `GET /api/screen` and no
  buddy is plugged in.
- **Taking over.** When the buddy is unplugged, the virtual buddy's first frame follows within one
  frame (34 ms, measured with a stand-in buddy); when a buddy is verified, its own frames take over.
  `screen` in `/api/state` says whose screen it is.
- **If it can't run.** If `bridge/buddy.wasm` is missing or the firmware stops with an error, the
  bridge logs one line and carries on without it, and the popover goes back to a drawn face
  (`app/FaceHead.swift`).
- **Keeping it in step.** `bridge/buddy.wasm` is built from the firmware by `make wasm`
  (`firmware/sim/wasm.sh`, with the [WASI SDK](https://github.com/WebAssembly/wasi-sdk), which
  `make wasm-sdk` fetches into `build/toolchain`) and committed, so installing Blip needs no
  compiler. After changing the firmware, run `make wasm` and commit the new file with the change;
  the build is reproducible. The bridge logs the version it runs: `virtual buddy running (firmware
  0.4.2)`. What the file contains besides our code, and under which licenses, is in
  [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

### Running the bridge as a service

Without the menu bar app, something else has to keep the bridge running. **`./install.sh
--bridge-only` sets this up** (see [INSTALL.md](../INSTALL.md)): a copy of the bridge in
`~/Library/Application Support/Claude Buddy` (macOS) or `~/.local/share/claude-buddy` (Linux) and
a launchd agent or systemd user unit like the ones below. To do it by hand instead: it is one
process with no arguments; `BUDDY_STATE_FILE` says where it keeps its settings (default:
`.state.json` next to `server.js`). Use absolute paths; adjust the paths below (`/path/to`,
`/Users/you`, and where your `node` is).

**macOS (launchd)**: save as `~/Library/LaunchAgents/local.claude-buddy.bridge.plist`, then
`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.claude-buddy.bridge.plist`.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>             <string>local.claude-buddy.bridge</string>
  <key>ProgramArguments</key>  <array><string>/opt/homebrew/bin/node</string><string>/path/to/blip/bridge/server.js</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>BUDDY_STATE_FILE</key><string>/Users/you/Library/Application Support/Claude Buddy/state.json</string></dict>
  <key>RunAtLoad</key>         <true/>
  <key>KeepAlive</key>         <true/>
  <key>StandardOutPath</key>   <string>/Users/you/Library/Logs/Claude Buddy.log</string>
  <key>StandardErrorPath</key> <string>/Users/you/Library/Logs/Claude Buddy.log</string>
</dict>
</plist>
```

Don't run this next to the menu bar app: the app starts its own bridge if none answers, and uses a
running one if it does, but two things restarting the same port is asking for confusion. On macOS a
bridge under `~/Documents` or `~/Desktop` can't be read by a background service; keep the checkout
elsewhere, or copy `bridge/` out as `make app` does.

**Linux (systemd, per user)**: save as `~/.config/systemd/user/claude-buddy-bridge.service`, then
`systemctl --user enable --now claude-buddy-bridge`.

```ini
[Unit]
Description=Blip bridge

[Service]
ExecStart=/usr/bin/node /path/to/blip/bridge/server.js
Environment=BUDDY_STATE_FILE=%h/.local/share/claude-buddy/state.json
Restart=on-failure

[Install]
WantedBy=default.target
```

On Linux the buddy shows up as `/dev/ttyACM0` or similar, and your user needs permission to open
it (usually membership of the `dialout` group). The installer's version of both service files has
been run (the systemd one on Ubuntu 24.04, in a container); the buddy on Linux, and anything on
Windows, has not been tried yet.

Environment variables the bridge reads:

| Variable | Meaning |
|---|---|
| `BUDDY_PORT` | HTTP port, default 7337 (the hook installer and the menu bar app read it too) |
| `BUDDY_STATE_FILE` | where settings are kept; the usage store and the [local key](#security) sit next to it |
| `BUDDY_DEVICE=off` | never look for the hardware |
| `BUDDY_SERIAL` | the buddy's serial port, instead of looking for it by USB ID. It still has to answer the hello |
| `BUDDY_USAGE_REFRESH=off` | never ask Claude Code for fresh plan figures ([How fresh the figures are](#how-fresh-the-figures-are)) |
| `BUDDY_CLAUDE` | the `claude` to ask, instead of looking for it |

## What the buddy can show

| Mode | Yellow strip (top 16 rows) | Blue area |
|---|---|---|
| **Auto** (default) | | the Claude screen while anything works or waits and for a minute after, otherwise the clock |
| **Claude** | the session in focus, a pin if you chose it, a pip per session, the time | the face; while there is something to tell, a small face plus a card: action, object, your prompt or todo, progress |
| **Sessions** | how many sessions | one row per session: state, name, what it's doing, for how long; the focus row is highlighted |
| **Clock** | date, a pip per session | big HH:MM, seconds line; now and then the buddy peeks in |
| **Message** | your title | your text, word-wrapped; scrolls if it's long |
| **Today** (`stats`) | "today" | prompts, tool calls, time Claude worked, time it [waited for you](#the-waiting-meter), and tool calls per hour as 24 bars |
| **Usage** | "usage", and how old the plan figures are | left: the share of the plan that is left, a gauge, when it resets; right: output tokens per day for the last seven days |
| **Timer** | the timer's label | a countdown with a bar that runs down; celebrates at zero, then goes back to the previous mode |

When a session needs you, the yellow strip turns into a lamp on every screen but Message: half of
every 1.4 s it is solid yellow and says who (`api needs you`), and after two minutes for how long.
The design, with pictures and pixel layouts, is in [04-screens.md](04-screens.md).

The faces, with the RGB LED mood for each:

| State | When | Face | LED |
|---|---|---|---|
| sleeping | bridge not running, or no Claude sessions | closed eyes, floating z's, screen dimmed | off |
| idle | a session is open but nothing is running | blinks, looks around, small smile | slow dim orange breathing |
| working | Claude is thinking or running a tool | small face with scanning eyes and typing dots, next to the Now card | orange pulse |
| needs you | Claude waits for a permission decision or an answer | wide eyes, bouncing "!", the Ask card, the strip is a lamp. From two minutes on, [less and less patient](04-screens.md#kept-waiting) | amber blink |
| finally! | you answered, after two minutes or more (3.2 s) | a start, then it jumps with both hands up | green flash, fading |
| done | a turn just finished (about 3.5 s) | happy ^ ^ eyes, smile, sparkles; then a summary card for a minute | green flash, fading |

The face on the Claude screen is the focus session's; the LED, Auto mode and the lamp follow all
sessions together.

**Try the faces** (popover and control panel) plays each state with three made-up sessions
(`website`, `api`, `docs`) without involving Claude, on the buddy if there is one and in the menu
bar either way; the session picker works on them too, without
touching your real choice. Pick **Live** to go back to real sessions. The control panel and the
right-click menu can also skip ahead: waiting for 2, 5, 15 or 30 minutes or two hours, and the answer
at last.

## Session focus

The buddy details one session at a time. The bridge decides which:

- **Follow** (the default): a session that needs you; else the session you last sent a prompt to,
  while it works and for 20 s after it finishes; else the session that most recently started
  working; else it stays put. It does not chase every tool call.
- **Pin**: the session you picked, whatever the others do. The buddy shows a pin before its name.
  Other sessions still show as pips, and the lamp still names whichever one needs you.

Pick in the popover, the right-click menu or the control panel, or `POST /api/focus`. The choice is
saved in `state.json`. When the pinned session ends the buddy follows again. After a bridge restart a
pin waits up to three hours for its session to come back (at once if Claude Code lists it as open).

### Session names

A session is called what Claude Code calls it. Claude Code names each session soon after its first
prompt, and may rename it later; a name you give it (`/rename`, or the desktop app) comes first, as
it does in Claude Code. The names are kept in the session's transcript, as `ai-title` and
`custom-title` records. The bridge reads those two kinds of record, and nothing else, from the
session's transcript (the one the hooks name or, for a session found on Claude Code's list,
`~/.claude/projects/<folder>/<session id>.jsonl`; only one under `~/.claude/projects`): the part
written since it last looked, at most the last MiB, whenever the session reports and every 5 s while it has reported in
the last 10 minutes (a `stat` when nothing changed). Claude Code repeats the latest name every few
turns, so a bridge started in the middle of a session finds it at the end of the file. Until a
session has a name, it goes by its project folder, and a second session there by `project #2`.
The popover shows the folder when you hover a name.

**Show Prompt Text** (gear menu, control panel; on by default) controls whether your prompt text is
sent to the buddy and shown in the popover and the panel. File names and commands always show.

## Usage

The Usage page (on the buddy, in the popover, in the control panel) shows two things, from two
files that Claude Code already keeps on your computer. The bridge only reads them, and now and then
asks Claude Code to refresh the plan figures ([below](#how-fresh-the-figures-are)). It makes no
network call itself, touches no credentials, and changes no Claude Code setting. The code is
`bridge/usage.js` and `bridge/plan-refresh.js`.

### How much of the plan is left

Claude Code keeps a copy of what its `/usage` screen shows in `~/.claude.json`, under
`cachedUsageUtilization`: when it was fetched, and a list of limits (the week, the five-hour
session, a week for one model …), each with a percentage used and a reset time.

**This is an internal cache, not an interface.** Nothing promises its shape, so the bridge treats
it accordingly:

- It looks at the file's modification time every 20 s and reads the file only when that changed.
- It cuts the `cachedUsageUtilization` value out of the text by matching braces and parses only
  that. **The rest of the file, which holds account details, is never parsed, stored, logged, sent
  to the buddy or served by `/api/*`.** The file is never written.
- From that value it copies a fixed list of fields into its own shape (label, percent used, reset
  time, window length, in force or not, severity) and drops everything else. It understands the
  current shape (`limits[]`, any number of them) and the older one (`five_hour`, `seven_day`, …).
  A limit it can't make sense of is skipped; a kind it has never seen is shown under its own name.
- Claude Code rewrites the file often, so a read can land in the middle of a write. If
  the value is missing, cut off or older than what the bridge has, the bridge **keeps the last good
  figures** and tries again at the next change.

### How fresh the figures are

Claude Code fetches the figures rarely: around the time a session starts, and when you open
`/usage`. Busy sessions don't make it fetch again. In one evening's test, with two sessions working
throughout, the figures were fetched once, at 21:56, and were the same more than an hour and a half
later. On another machine, with two VS Code sessions open since the evening before, they were 20
hours old the next afternoon, and had been fetched within a minute of those sessions starting.
Sessions stay open for days in the VS Code extension and the desktop app. So the bridge asks Claude Code for them (`bridge/plan-refresh.js`):

- **How.** It runs `claude -p` in the background and sends one `get_usage` control request, the
  request Claude Code's SDK has for usage. Claude Code fetches the figures with its own login, as
  `/usage` does, rewrites its cache and answers. The bridge then reads the cache as usual. If the
  cache wasn't rewritten, it takes the figures from the answer, through the same whitelist.
- **What runs.** No prompt is sent, so no tokens are used. The headless Claude Code saves no session
  (`--no-session-persistence`) and runs no hooks (`disableAllHooks`; otherwise it would show up as
  a session). It loads no settings files, MCP servers or slash commands, and doesn't update itself.
  A refresh took 1.4 to 1.7 s on an Apple silicon Mac.
- **When.** Figures 10 minutes old are refreshed if Claude Code did anything since they were
  fetched (a hook arrived), or once a limit's reset time has passed. Otherwise they are refreshed
  once an hour, since the plan is shared with claude.ai and other computers. Figures under 10
  minutes old are never refreshed, because Claude Code answers from its cache when that is under 5
  minutes old.
- **When it can't.** The bridge looks for `claude` on its PATH, in `~/.local/bin`,
  `~/.claude/local`, Homebrew's folders and npm's; `BUDDY_CLAUDE` names it outright. If it isn't
  found, or Claude Code doesn't answer within 30 s, the bridge tries again after 10, 20 and 40
  minutes, then every hour. The control panel shows why. A login without plan limits (an API key, a
  cloud provider) is asked again every 6 hours.
- **Turning it off.** Untick **Keep the plan figures fresh** in the control panel
  (`POST /api/settings {"usageRefresh":false}`), or start the bridge with `BUDDY_USAGE_REFRESH=off`.
  The figures are then as fresh as Claude Code's own fetches.

Wherever the figures show:

- every surface shows the age (`as of 21:56`);
- after two hours the figures are marked **stale** (`9h ago`, a hatched gauge on the buddy, an
  orange label on the Mac);
- once a limit's reset time has passed, its percentage is shown as unknown (`--`, "has reset")
  until new figures arrive, since the old number is certainly wrong;
- the bridge logs the fetches Claude Code makes on its own (`usage: plan figures refreshed (fetched
  21:56)`), its own first refresh and any failure. It keeps the last 40 fetch times in
  `usage.json`.

Claude Code also hands its **status line** script a `rate_limits` object (`five_hour` and
`seven_day`) after every reply. The bridge doesn't use it. Using it means registering a status line
command in `~/.claude/settings.json`, and the status line may not run at all in the VS Code
extension or the desktop app.

### What the week looked like

Claude Code writes a transcript of every session to `~/.claude/projects/**/*.jsonl`, subagents
included. Each reply from the model is a line with a `usage` block. The bridge adds those up per
local day, for today and the six days before.

**The bars are output tokens**: what Claude wrote that day (answers, thinking, tool calls). Each
API message is counted once, by its message id (a transcript repeats a message when a reply has
several parts, and a resumed session repeats its history; the largest copy counts). The three
input-side counts are kept next to it and shown in the popover and the control panel, apart: new
input, tokens written to the cache and tokens read from it. They are not in the bars because cache
reads swamp everything: on one busy day, 4.2 million output tokens stood next to 997 million read
from cache.

The bars are **not** plan usage and are not converted into it. How Anthropic weighs token kinds
and models against a plan isn't public, so the percentage comes only from Claude Code's own
figures, and the tokens are only tokens. The connection the screens do draw is a factual one:
days since the weekly limit last reset are drawn solid, earlier days faded.

What is read and kept:

- From a line: the four token counts, the timestamp, the model's family name (`Opus`, `Fable`, …),
  the project folder's name and the message id. **Message content is never kept**, and lines that
  can't be a model reply are skipped before they are even decoded: the scanner searches the raw
  bytes for `"usage"` and `"type":"assistant"` first.
- The totals live in `usage.json` next to `state.json`: seven days of numbers, per model and per
  project, the message ids of those days (so nothing is counted twice after a restart), and for
  each transcript how far it has been read.

Keeping it cheap:

- **Incremental.** For each file the bridge remembers the byte offset it has read to, and reads
  only what was appended. A file that shrank is read again from the start.
- Files not modified inside the seven days are skipped by their modification time.
- The first scan is read a megabyte at a time and yields to the event loop between chunks. On a
  week of real use (96 files, 448 MB): about 0.6 s in total, longest pause 3 ms. After a restart
  only new bytes are read (about 50 ms).
- Then one sweep a minute (a directory listing, a `stat` per file, the new bytes), and `usage.json`
  is written at most every five minutes. With two sessions working, the whole bridge used
  0.1–0.9% of a core (twelve 5 s samples, 0.3% on average).

### Where it shows

| Where | What |
|---|---|
| The buddy, **Usage** mode | the limit closest to running out as "% left", gauge, pace mark, reset, the next limit; seven bars. Not part of Auto: [04-screens.md](04-screens.md#usage-what-is-left-and-the-week) says why |
| Popover | the Plan usage card: the same, plus every limit on one line and a tooltip per day |
| Right-click menu | `Plan: 88% left this week (as of 21:56)` |
| Control panel | every limit with its gauge and whether you are ahead of or behind an even pace, the split by product if Claude Code has it, the seven days with their numbers, output tokens by model and by project, and the input-side counts |

## Connecting Claude Code (hooks)

Claude Code runs [hooks](https://code.claude.com/docs/en/hooks) on events. For every
event but one we register an `async` command hook that sends the event's JSON to the bridge with
`curl`. It never slows Claude down, and it silently does nothing when the bridge isn't running. The
exception is `Stop` ([below](#away-mode)), which Claude Code waits for.

There is one more hook, for [phone access](05-phone.md): an HTTP hook on `PermissionRequest` that
posts to `/hook/permission` and lets the bridge answer.

- **While phone access is off**, or no phone is paired, the bridge answers at once with no decision.
  Claude Code then carries on as if the hook weren't there.
- **While it is on**, the bridge holds the request until a phone answers, for up to 12 hours (a
  minute less: the hook's own limit is 12 hours, and the bridge lets go first). The hook's address
  carries that number, `/hook/permission?wait=43200`, and `bridge/waits.js` has it for both. A hook
  without it, from an earlier version, gets 590 seconds, as it did then. What was measured, and what
  ends a wait early: [How long a request waits](05-phone.md#how-long-a-request-waits).
- **While the relay can't be reached**, the request is held all the same, and reaches the phones when
  the link is back. `claude -p` and other programs are the exception: they have no dialog to fall
  back on, so they get no decision at once, and ten minutes at most when the link is up.
- **Claude Code shows its dialog at the same time.** Whichever answer comes first wins. We measured
  this in the terminal on 2.1.337:
  - The dialog is there at once.
  - An answer from the hook that comes while the dialog is still open is applied: "Allowed by
    PermissionRequest hook".
  - An answer at the desk makes Claude Code close the hook's connection at once. The bridge takes that as
    "answered" and clears the phone's card.
  - The VS Code extension and the desktop app don't close it: there the bridge sees the answer in the
    hooks that follow (`PostToolUse` for the same `tool_use_id`, the turn's `Stop`) or, for a denial,
    in the transcript, where it reads only tool call IDs ([05-phone.md](05-phone.md#what-it-can-and-cant-do)).
- **When the bridge isn't running**, the connection is refused, Claude Code shows no error, and the
  dialog works as usual.

And one for [away mode](#away-mode): `Stop` is a command hook that Claude Code waits for, in place
of the async one. It posts the event to `/hook/stop`, which records it like `/hook` and answers at
once: `away`, or nothing. On `away` the command prints its one fixed answer, written into
`settings.json` by the installer, which keeps the turn going. Whatever answers on the bridge's port
can only make a session go on once a turn, never tell it what to do.

`--check` says when an install is missing this hook (installed before it existed), or has an approval
hook that gives phones ten minutes. Running the installer again puts both right; the menu bar app's
**Phone Access** menu offers to, after asking.

The bridge also notices it: Claude Code runs both hooks for each request, so a `PermissionRequest`
that comes to `/hook` with nothing at `/hook/permission` within 4 seconds means the session lacks
it. That session gets `macOnly: true` with `macWhy: "hook"`, and `remote.approvalHook` in `/api/state` turns `false` (and
`true` again once a request comes with it). A session that was open when the hooks changed
may need starting again (a terminal session on 2.1.339 took them up by itself).

`macOnly` has two more reasons, for a session whose request a phone could answer at first: `macWhy`
is `timeout` when it waited as long as it could, and `restart` when the bridge has started again
since it was asked. Claude Code's connection went with the old bridge, and Claude Code doesn't ask
again: its dialog on the Mac carries on.

`./install.sh` adds them, after showing the change and asking (see
[INSTALL.md, step 4](../INSTALL.md#4-ask-before-connecting-claude-code-the-hooks)), and
`./uninstall.sh` removes them. Both call `bridge/install-hooks.js`, the only code that edits
`~/.claude/settings.json`. To run it by hand, from the root of the clone:

```bash
node bridge/install-hooks.js --dry-run     # print the resulting settings.json; write nothing
node bridge/install-hooks.js               # add the hooks (backs the file up first)
node bridge/install-hooks.js --check       # are they there? (exit 0: yes; the rest below)
node bridge/install-hooks.js --uninstall   # remove only ours
node bridge/install-hooks.js --stop-hook   # also the phone's stop hook ([05-phone.md](05-phone.md#set-it-up)); --no-stop-hook removes it
```

`--check` exits with 0 when they're all there, 1 when they aren't, 3 when only away mode's `Stop`
hook is missing, 4 when the approval hook gives phones less than 12 hours, and 5 for both 3 and 4.

The stop hook, once added, stays through later runs until `--no-stop-hook`.

It uses `BUDDY_PORT` (default 7337) for the address the hooks report to.

`~/.claude/settings.json` is shared by the terminal CLI, the VS Code extension and the desktop app's
Code sessions, so all of them report to the buddy. Start a new session after installing.

How hook events map to the display:

| Hook event | Buddy shows |
|---|---|
| `SessionStart` | session appears (idle), gets a pip |
| `UserPromptSubmit` | working: `Thinking`, with your prompt; the turn timer starts; Follow moves to this session |
| `PreToolUse` | working: a verb and an object (`Run git status`, `Edit server.js`, `Fetch github.com`); counts the tool call and, for edits, the file |
| `PreToolUse` of `TodoWrite` | the todo progress bar and the item in progress (`TaskCreate` / `TaskUpdate` are read too, best effort) |
| `PreToolUse` of `AskUserQuestion` | **needs you**: `Answer?` with the question |
| `PermissionRequest` | **needs you**: `Run?` / `Edit?` … with exactly what it wants to do (fires the moment Claude asks) |
| `PostToolUse` / `PostToolUseFailure` | back to `Thinking` |
| `Notification` `permission_prompt` / `idle_prompt` | needs you / idle |
| `Stop` | **done** celebration, then the summary card (`Done`, duration, tools, files) for a minute (through `/hook/stop`, below) |
| `StopFailure` | summary card with `Error` |
| `SessionEnd` | session removed; if it was pinned, back to Follow |

Everything above comes from these 10 events, which carry `tool_name`, `tool_input` and `prompt`.

`Stop` does **not** fire when you interrupt Claude with Esc. The `idle_prompt` notification (about 60 s
later) or your next prompt clears the "working" face. As a last resort the bridge gives up on a silent
"working" or "needs you" session after 10 minutes, unless Claude Code's list (below) says it is still
busy (a long command, say) or still waiting for you, or a request of its own waits for a phone.

### The waiting meter

Under today's numbers there is one line, in the popover, the control panel and on the phone:
*Claude waited for you 14 min today. You usually answer in 40 s.* The buddy's Today screen has the
first number, as "waiting". It is the one figure here that measures you rather than Claude, so this is exactly
what it counts (`bridge/patience.js`).

**Claude waited for you** is time on the clock, today, during which at least one session was waiting
for an answer from you: a permission, a question, or a plan to approve.

- Two sessions waiting during the same five minutes make five minutes, not ten.
- A session that has finished and sits there for your next prompt is not waiting. Nobody is blocked.
- Time while [away mode](#away-mode) is on doesn't count: you said you were away.
- Time when the bridge isn't running, or the computer sleeps, doesn't count (a minute or more without
  the bridge's own five-second tick counts as sleep).
- Midnight splits a wait between the two days. A restart of the bridge keeps the day's figure.

**You usually answer in** is the median time from a request to your answer, over your last 50 answers,
whatever day they were. It shows once there are five. The median, so that one forgotten evening
doesn't make you a slow person. Requests that were open while away mode was on aren't in it, and
neither is a request in a session that you closed or cleared instead of answering (the first figure
counts it up to then). Unlike the first figure, it is plain time from
request to answer, so it includes a computer asleep in between.

**When is something answered?** Claude Code has a hook for the question and none for the answer, so the
bridge works it out. A request ends at the first of these:

- a phone answers it;
- its tool call finishes; the hook says how long the tool ran, so the time it ran isn't waiting;
- the same agent does something else, the turn ends, or you send a prompt;
- Claude Code's own list of sessions ([below](#sessions-that-are-open-but-quiet)) stops saying
  `waiting`. The bridge reads it every 5 s while anyone waits. This is how a "no" at the computer, and
  a "yes" to a command that runs for an hour, are seen when they happen, not an hour later.

While a request is open the session keeps showing it, even when a tool that ran alongside it
finishes. The figures are right to a few seconds. If no hook has come for 10 minutes, and neither the
list nor a phone says the session still waits, the bridge gives up on the request, and it isn't
counted as an answer.

**Where it lives.** In `state.json`: today's total, and the last 50 answer times in milliseconds. No
session, no command, no time of day. It goes to the buddy, the app and the panel on this computer, and, sealed, to
paired phones.

### Away mode

For when you're away from the Mac and nobody will answer Claude for a while. Turn it on from the
menu bar (**Away Mode**), the control panel, a paired phone (**Away**), or `POST /api/away
{"on":true}`. It is a setting of the bridge, kept in `state.json`, and works with phone access off.
`bridge/away.js` holds what it says.

- **Approvals, questions and plans** that come to `/hook/permission` get a "no" at once, with a note
  that says why and what to do instead:
  - a command or an edit: carry on with any other work toward what you asked, leave this step,
    and say at the end what is waiting for your approval;
  - a question (`AskUserQuestion`): go with an answer if it is clearly safe and easy to change, and
    say which; otherwise carry on without it;
  - a plan (`ExitPlanMode`): don't start on it, keep it, and present it again when you're back.
  The session doesn't show "needs you", and nothing goes to a phone. Requests already waiting on a
  phone when it comes on get the same answer, and their notifications say so.
- **The end of a turn**: the `Stop` hook (above) asks the session once to keep going with what it
  can do on its own toward what you asked, to leave anything that needs you, and, if nothing is
  left, to stop with a short list of what's waiting for you. Only the main thread's turn, and only
  while `stop_hook_active` is false, so a turn is kept going once. Claude Code caps it too.
- **What happened** is kept, in memory, from the moment it comes on until it comes on again: the
  menu's **While You Were Away** list, the panel, and the phone's **What happened** show it.

Measured with Claude Code 2.1.339 (`claude -p`, Sonnet): asked to delete a file and then write
another while away mode was on, the session got the note for the first, went on to the second, got
the note again, was asked to keep going once, and ended with a list of the two steps waiting for
approval. Both answers came back in about 1 ms.

Sessions started with the hooks of an earlier version end their turns through the old async `Stop`
hook: away mode still answers their requests, but they simply stop. `away.hook` in `/api/state`
turns `false` when that happens, and the menu offers to install the hook when you turn it on.

### Sessions that are open but quiet

Hooks only say what a session does. A session that sits waiting for your next prompt sends nothing,
so after the bridge restarts (`make app`, an update, a login) it would be missing until you typed in
it. Claude Code keeps its own list of open sessions, one file per running Claude Code in
`~/.claude/sessions/<pid>.json`, removed when it exits. Every 15 s, and every 5 s while a session
waits for you, the bridge reads it (`claude-sessions.js`):

- **A session on the list that the bridge doesn't know** shows up at once: idle, working if the
  list says it is busy, or waiting for you, for as long as the list says. Its name comes from its transcript, as above, and until the transcript has
  one, from the list if you named the session yourself.
- **A session stays for as long as it is on the list**, however long it is quiet. After 12 quiet
  hours it goes to [the archive](#the-archive). Sessions that aren't on the list (an older Claude
  Code) are forgotten after 3 hours without an event, as before.
- **A quiet session found on the list** counts as quiet since its status last changed (the list
  says when), not since the bridge found it: a restart doesn't bring old sessions back out of the
  archive.
- **A session that leaves the list** without a `SessionEnd` (a window closed, Claude Code killed) goes
  away after two looks in a row, within about 30 s.
- **An answer no hook reports** shows here: the status goes from `waiting` to `busy` or `idle`. See
  [The waiting meter](#the-waiting-meter).
- **Programs that drive Claude Code** (the SDK, `claude -p`, the bridge's own usage refresh) are on the
  list too, as `sdk-…`. They are left out: they come and go, and show up through their hooks if they
  have any.

From each file the bridge takes the session id, folder, process id, status (`busy`, `idle`, `waiting`), when it
started and last changed, its name and where the name came from, the kind of program, and, for
phone access, the inbox socket. It checks that the process is alive and never opens the `.key` files
next to them.

### The archive

An open session can sit quiet for days: a VS Code window you never closed, a desktop app session
from last week. After **12 hours** with no hook event and nothing going on (idle, not working, not
waiting for you), the bridge puts it in the archive (`isArchived` in `server.js`):

- **Left out:** the buddy's session strip and counts (`total` in the heartbeat), the menu bar's
  "N sessions", **Follow**, and stepping through sessions on the buddy.
- **Still listed, out of the way:** in the popover, the panel and the phone, under one
  **Archived** row at the end of the list, closed until you open it, dimmed. In the right-click
  menu, an **N Archived** submenu.
- **Nothing is deleted.** The session's next hook brings it straight back (a prompt from the phone
  too). Picking it keeps it out of the archive for as long as it's the one picked; with **Follow**
  again it goes back.
- `/api/state` and the phone get every session, each with `archived` (`true` or `false`); an older
  app ignores the field and lists them all, as before. The sweep that runs every 30 s pushes the
  state when a session crosses into the archive, so the lists move without waiting for an event.

## Wire protocol (bridge → buddy)

Newline-delimited JSON over USB serial at 115200 baud (the baud rate doesn't matter for native USB). The
status message is a subset of Anthropic's
[Hardware Buddy heartbeat](https://github.com/anthropics/claude-desktop-buddy/blob/main/REFERENCE.md),
so the same parser can later take messages from the Claude desktop app over BLE.

```jsonc
{"total":2,"running":1,"waiting":0,"msg":"website: $ npm test","entries":["19:02 website: $ npm test"],
 "prompts_today":12,"tools_today":87,          // status: on change + every 10 s (30 s silence = offline)
 // ---- ours, from firmware 0.3.0 (all optional; an older buddy ignores them) ----
 "work_today":6120,                             // seconds Claude spent in turns today
 "wait_today":840,                              // from firmware 0.5.0: seconds it waited for you today
 "hours":[0,0,0,0,0,0,0,0,0,14,31,22,3,0,9,40,28,6,0,2,17,33,0,0],   // tool calls per hour of today
 "sess":[["website","b",1,154,"Edit"],          // every session, in the order they were opened (6 at most):
         ["api","i",0,720,""]],                 //   [name, b|w|i (busy, waiting, idle), in focus 0|1, seconds in this state, verb]
 "focus":{"id":"3f9a…","name":"website",        // the session to detail
          "st":"busy","pin":false,              //   busy|waiting|idle; pin: you chose it (false = following)
          "verb":"Edit","obj":"server.js","ic":"edit",   // ic: run edit read find web agent todo think mcp
          "t":154,                              //   seconds: this turn so far, or waiting for you (Blip's patience follows from it), or since it went idle
          "tools":14,"files":3,                 //   this turn
          "todo":[3,7],"task":"Fixing the auth tests",   // todo list: done, total, the item in progress
          "prompt":"make the login tests pass",          // left out when Show Prompt Text is off
          "res":"","dur":0}}                    //   after a turn: "done" | "error", and its length in seconds
{"time":[1765000000, 3600]}                     // epoch seconds, timezone offset in seconds
{"evt":"done","name":"website"}                 // a turn just finished: celebrate (name: which session)
{"evt":"answered","name":"api","waited":2460}   // from firmware 0.5.0: you answered, after this many seconds. "finally!", if it was 120 or more
{"usage":{"as":"as of 21:56","stale":0,         // from firmware 0.4.0: on connect, on change, every 60 s
          "lim":[["week",11.7,12,"resets Fri 03:00",1,"left this week"],   // up to 3 limits, tightest first:
                 ["Fable",3.6,12,"resets Fri 03:00",0,"left: Fable week"]], //   [label, % used (-1 unknown), % of its window gone (-1 unknown),
                                                //    reset text, flags (1 in force, 2 nearly out), caption]
          "days":[0,855,443,274,504,2249,4186], // output tokens per day, in thousands, today last
          "wd":5,"wk":1}}                       // today's weekday (0 = Sunday); how many of the days, from today back, are in the plan's current week (0 = unknown)
{"cmd":"mode","mode":"auto|claude|sessions|clock|message|stats|usage|timer"}
{"cmd":"message","title":"hello","text":"Back in 10 min"}
{"cmd":"timer","left":1500,"total":1500,"label":"focus"}   // seconds; left 0 clears it
{"cmd":"peek"}                                  // clock: play the peek now
{"cmd":"brightness","value":0-255}             // OLED contrast
{"cmd":"led","value":0-255}                    // RGB LED brightness cap
{"cmd":"mirror","fps":20,"ms":3000}            // stream the screen for 3 s (fps 0 = stop)
{"cmd":"hello"}  {"cmd":"status"}
```

The first seven heartbeat fields are Anthropic's and keep their meaning. A heartbeat without `sess`
(an older bridge, or the desktop app one day) still works: the buddy shows `msg` in the strip and the
big face, as firmware 0.2 did. The buddy's line buffer is 4096 bytes, and the bridge keeps a
heartbeat well under that.

`usage` travels on its own line, not in the heartbeat: it changes rarely, and the heartbeat stays
Anthropic-shaped. Anything that needs a calendar (`as`, the reset text, the captions) arrives as
ready-made words, so the firmware holds no date logic for it. An older buddy ignores the line, and
answers `mode: usage` with `ok: false`.

Buddy → bridge: `{"hello":"claude-buddy","fw":"0.5.0","mode":"auto"}` at boot and on `hello`, and
`{"ack":"<cmd>","ok":true,"n":0}` for every command. `status` answers with
`{"ack":"status","ok":true,"data":{"name":…,"fw":…,"mode":…,"sys":{"up":s,"heap":bytes,"frames":n,"ms":t,"worst":ms,"draw":ms}}}`:
frames drawn in the last `t` ms, the longest gap between two frames, and the average time to draw
and send one, since the previous `status`.

**Screen mirror** (firmware 0.2.0+). While `mirror` is active, the buddy sends
`{"fb":"<base64>","c":255}` after drawing a frame. `fb` is U8g2's 1024-byte frame buffer: 8 pages of
128 bytes, each byte a column of 8 pixels with the least significant bit on top. `c` is the panel
contrast. It sends a frame only when the picture changes, plus one a second as a keepalive. `mirror`
is a lease: the bridge renews it every second while someone watches `GET /api/screen` (the menu bar
popover, or the control panel while its tab is visible). If nobody is watching, or the bridge goes
away, the buddy stops sending by itself. The virtual buddy gets the same lease when there is no
buddy, and sends the same frames.

One oddity, measured on macOS 27 with Node 26 and serialport 13: the serial port only hands
over what the buddy sent at the moment the bridge writes to it, so frames arrived in one lump a
second, in step with the lease renewal. While someone is watching, the bridge therefore sends an
empty line every 40 ms, which the buddy ignores. With that, frames arrive evenly at about 14 a second
for a busy screen (the buddy only sends frames that changed).

The bridge's HTTP side, for anything else you want to build on it:

| Endpoint | What |
|---|---|
| `GET /api/state` | settings, `device` (below), `screen` (whose screen `/api/screen` streams: `"buddy"`, `"virtual"`, or `null`), heartbeat, `focus` (`id`, `following`, `pinned`), `sessions` (in the order they were opened: `id`, `label`, `status`, `verb`, `obj`, `icon`, `prompt`, `since`, `tools`, `files`, `todos`, `result`, `lastDuration`, `focused`, `archived`, `macOnly`: what it asks can't be answered from a phone, and `macWhy`: `hook`, `timeout` or `restart`), `today` (`prompts`, `tools`, `workMs`, `hours`, and [the waiting meter](#the-waiting-meter): `waitMs`, `usualMs` (`null` below five answers) and `waitLine`, the line as it is shown, empty on a day without work), `usage` (below), recent activity, `doneAt` (last celebration), `simulate` and `simulateStage` (what Try the faces is playing) |
| `GET /api/events` | the same, as server-sent events on every change |
| `GET /api/screen` | screen frames as server-sent events: `{"fb":…,"c":…}`, from the buddy or, without one, the virtual buddy; `{"fb":null}` when there is neither |
| `GET /api/device` | `device` as below, plus the buddy's answer to `status` (firmware, frame timing; `null` without a buddy) |
| `POST /api/device` | `{"enabled":false}` stops looking for the hardware and lets go of the port, `{"enabled":true}` looks again (409 under `BUDDY_DEVICE=off`); `{"forget":true}` forgets that there was a buddy (409 while one is connected); `{"retry":true}` gives ports that were turned down another chance |
| `POST /api/mode` | `{"mode":"auto"}`: one of the modes above |
| `POST /api/focus` | `{"session":"<id>"}` pins, `{"session":null}` follows, `{"cycle":1}` or `-1` steps through follow → each session → follow |
| `POST /api/timer` | `{"minutes":25,"label":"focus"}` starts a countdown and switches to the timer; `{"minutes":0}` stops it |
| `POST /api/message` | `{"title":…,"text":…}` |
| `POST /api/settings` | any of `{"brightness":0-255,"led":0-255,"showPrompts":true,"usageRefresh":true}`; `usageRefresh` on asks Claude Code at once if the figures are 10 minutes old (409 under `BUDDY_USAGE_REFRESH=off`) |
| `POST /api/simulate` | `{"state":"sleep|idle|busy|waiting|done|peek|live"}`: Try the faces. With `waiting`, how long it has been: `"stage":"fine|watch|drum|sigh|web|bones"` (or 0 to 5), or `"waited":<seconds>`; 42 s without either. `{"state":"answered"}` answers it, with "finally!" after two minutes or more: after as long as it has waited, or as `stage` or `waited` say, or 41 minutes if nothing was waiting. 400 for a stage there isn't |
| `POST /hook` | Claude Code hook events |
| `POST /hook/permission` | Claude Code's `PermissionRequest` HTTP hook (above). Answers `{}` (no decision) unless phone access is on with a phone paired; then it holds the request until a phone answers, for `?wait=<seconds>` less a sixtieth of it (a minute at most), and 590 seconds without `wait`. While away mode is on, a "no" with a note, at once |
| `POST /hook/stop` | away mode's `Stop` hook, a synchronous command (above). Counts as a `Stop` event, and answers `away` while away mode is on and the turn hasn't been kept going already (`stop_hook_active`); otherwise nothing |
| `POST /api/away` | `{"on":true}` or `{"on":false}`: [away mode](#away-mode). `/api/state` has it as `away`: `on`, `since`, `hook` (`false` when the last turn ended through the old async hook, `null` before any) and `log` (the last 20: `at`, `session`, `label`, `kind` (`tool`, `question`, `plan` or `nudge`), `what`) |
| `POST /hook/pretool` | the optional stop hook, a synchronous `PreToolUse` HTTP hook. Counts as a `PreToolUse` event, and answers `{}` unless a phone asked to stop that session in the last 10 minutes: then, once, it refuses the tool call and ends the turn (`continue: false`) |
| `GET /api/remote` | phone access: `enabled`, `relay`, `online`, `error`, `name`, `pairing` (`{"expiresAt":…}` while a code is open), `pending` (the phone that waits for a yes, or empty: `id`, `name`, `code`, its six digits, `at`, `expiresAt`, `online`), `devices` (`id`, `name`, `addedAt`, `lastSeen`, `online`, `push`), `waiting` (requests held for a phone). `/api/state` has a shorter form, as `remote`, with `approvalHook` (`false` when Claude Code's last request came without the phone's hook, `null` before any) |
| `GET /api/remote/proof` | `?nonce=<64 hex characters>`: `{"proof":"<hex>"}`, HMAC-SHA256 with the local key (the 64 characters in `control.key`) over the text `blip-proof:` and the nonce. No key needed; 400 without a well-formed nonce. Ask it, with a new random nonce, before each request that carries the key ([why](05-phone.md#the-local-key)) |
| `POST /api/remote` | with the key (below). Any of `{"enabled":true,"relay":"wss://…","name":"Studio"}`, and the switches `conversations`, `startSessions` and `keepAwake` (true or false). The relay may be given as `https://`; it is stored as `wss://` |
| `POST /api/remote/check` | with the key. `{}` checks again that the relay serves the expected web app; `GET /api/remote` has the result as `check` (`ok`, `error`, `changed`, `at`) |
| `POST /api/remote/pair` | with the key. `{}` opens a pairing code and returns `{"link":"agentbuddy://pair/…","expiresAt":…}` (one phone, 10 minutes); `{"close":true}` cancels it. A phone that scans it shows up in `pending` |
| `POST /api/remote/devices` | with the key. `{"approve":"<id>"}` pairs the phone in `pending`; `{"remove":"<id>"}` turns it down, or forgets a paired phone and disconnects it |

`device` in `/api/state`:

```jsonc
{"enabled":true,        // the bridge looks for a buddy
 "off":null,            // why not: "env" (BUDDY_DEVICE=off), "setting", "no-serialport"
 "verified":true,       // a buddy is plugged in and has answered the hello: show hardware controls
 "connected":true,      // the same (kept for older clients)
 "checking":false,      // a port is open and being asked who it is
 "seen":true,           // a buddy has been verified on this machine before (saved; "forget" clears it)
 "fw":"0.5.0",          // of the connected buddy
 "lastFw":"0.5.0",      // of the last one seen
 "path":"/dev/cu.usbmodem…"}
```

`usage` in `/api/state`:

```jsonc
{"plan":{"at":1796417781000,                    // when Claude Code fetched the figures; plan is null if there are none
         "limits":[{"key":"weekly_all","label":"week","name":"This week, all models","caption":"left this week",
                    "used":11.7,"left":88.3,    // percent
                    "resetsAt":1796954400000,"windowSec":604800,
                    "active":true,              // in force now
                    "severity":"normal",
                    "expired":false,            // its reset time has passed: the figure is unknown
                    "low":false}],              // 10% or less left, or Claude Code flags it
         "breakdown":[{"name":"Claude Code","percent":95}]},   // the week by product, if present
 "weekStart":1796349600000,                     // when the weekly limit last reset (null if unknown)
 "staleMs":7200000,                             // older than this = stale
 "refresh":{"on":true,                           // asking Claude Code for fresh figures (plan-refresh.js)
            "off":null,                         // why not: "env" (BUDDY_USAGE_REFRESH=off), "setting"
            "everyMs":600000,"idleMs":3600000,  // while Claude Code works, and otherwise
            "running":false,"lastTry":1796423700000,"lastOk":1796423701500,
            "error":null,                       // why the last try failed
            "unavailable":false},               // the login has no plan limits
 "metric":"output_tokens",                      // what `out` is, and what the bars show
 "days":[{"day":"2026-12-04","out":4186125,"input":6864,"cacheWrite":15101764,"cacheRead":996621838,
          "messages":3291,"models":{"Opus":3130533,"Fable":971097},"projects":{"website":1234567}}],   // 7, oldest first; models and projects: output tokens
 "scannedAt":1796423776000}                     // the last transcript sweep
```

Settings are kept in `state.json`: mode, message, brightness, LED, the pinned session, Show Prompt
Text, a running timer, today's counters (so a restart doesn't zero the day), `answers` (the last 50
answer times, for [the waiting meter](#the-waiting-meter)), `hardware` (the off
switch), `usageRefresh` (Keep the plan figures fresh) and `buddy` (the firmware and time of the
last verified buddy; this is "seen").

The display font is ASCII-only, so the bridge flattens accents, curly quotes and emoji before sending.

## Security

The bridge listens on `127.0.0.1` only. It rejects requests whose `Host` header isn't
`127.0.0.1:7337` or `localhost:7337` (or the port from `BUDDY_PORT`; this blocks DNS rebinding),
and POSTs that carry another site's `Origin`, so a web page can't drive your buddy. Tool summaries
(commands, file names) only travel from Claude Code to the bridge to the USB cable; nothing leaves
the machine, unless you turn phone access on (below).

Any program, and any other user, on the same computer can reach that port too. So whatever changes
phone access, every `POST` to `/api/remote` and below it, needs the **local key**: the header
`X-Blip-Key`, with what's in `control.key`, next to the state file (`~/Library/Application
Support/Claude Buddy/`, `~/.local/share/claude-buddy/`, or `bridge/` for a bridge run by hand). Only
your user can read that file (mode 0600). The bridge makes it when it's missing, compares in constant
time, and answers 403 without it. Before sending it, ask the bridge to prove that it has the key
(`GET /api/remote/proof`, below; `proves()` in `control.js` does it): while Blip is down, anybody
can listen on its port. Use `127.0.0.1`, not `localhost`, and don't put the key on a command line,
where `ps` shows it to everyone. `node bridge/pair.js --set` and `--remove` do all three.

The key protects phone access, and only from others. A program running as you can read it, as it can
change Blip's own files. Everything else needs no key: any user of the computer can read `GET
/api/state`, `/api/events`, `/api/screen` and the control panel (session names, prompts, commands,
file names), and send the other `POST`s (made-up events, the buddy's screen, away mode).
[What that means for phones](05-phone.md#the-local-key).

The bridge opens a serial port only if it has the Nano ESP32's USB ID (or is named by
`BUDDY_SERIAL`), writes one question to it, and streams to it only after the firmware's answer; see
[With or without the buddy](#with-or-without-the-buddy). `BUDDY_DEVICE=off` rules out even that.

The bridge reads four things of Claude Code's, read-only: one value out of `~/.claude.json` and
the token counts in the transcripts under `~/.claude/projects`, for the Usage page, each
session's name from its transcript ([Session names](#session-names)), and Claude Code's list of open
sessions, `~/.claude/sessions/*.json`, never the `.key` files there
([Sessions that are open but quiet](#sessions-that-are-open-but-quiet)). It does not read credentials,
does not call Anthropic itself, and keeps no account details and no message content. To keep the
plan figures fresh it runs `claude` in the background, which fetches them with its own login as
`/usage` does; see [How fresh the figures are](#how-fresh-the-figures-are).

With phone access on, while a request waits for a phone, the bridge also looks in that session's
transcript for the tool call's result, by its ID alone, to see it answered at the desk
([Connecting Claude Code](#connecting-claude-code-hooks)). Nothing else in those lines is read.

With phone access on, two switches go further, each off until you turn it on: **See Conversations**
reads a session's transcript (and runs `git` in its folder, and reads the files in its project
folder, read-only, never those that may hold secrets) when a paired phone asks, and **Start
Sessions** runs `claude --bg` for one. Neither keeps anything. On a Mac, a big picture a phone asks
for is made smaller by `sips`, in a private temporary folder that is deleted at once.

**Phone access** is the one thing that makes the bridge talk to anything outside the machine. It is
off until you turn it on.

- With it on, the bridge connects to the relay you deployed and gave it.
- Everything it sends there is end-to-end encrypted to phones you paired with a QR code.
- To find each session's inbox, it uses Claude Code's list of open sessions, above.
- It fetches the web app's files from the relay, to check they're the ones in `web-app.json`.
- Its keys and paired phones are in `remote.json`, next to `state.json`, mode 0600.
- A phone that scans the code gets nothing until someone at the computer says yes.
- Everything a phone did is recorded in `remote-log.jsonl`.
- While a request waits on a phone, its ID, session and title (not the command) are in
  `remote-waiting.json` next to it, mode 0600, so that after a restart the bridge can tell the phone
  it isn't waiting any more. The file goes when nothing waits.

The details, and what the relay can and can't see, are in [05-phone.md](05-phone.md#security).
