# Blip

**A little face that shows what Claude Code is doing.** Use it in your Mac's menu bar or, if you
build one, on a tiny robot head on top of your monitor.

<p align="center">
  <img src="docs/media/buddy-modes.gif" width="607" alt="The buddy's screen: Claude edits theme.css, another session needs you, the turn finishes and the buddy celebrates. Then the menu bar app's buttons switch the screen to the sessions, today's numbers, plan usage, the clock and a timer">
</p>
<p align="center"><sub>Pick what the screen shows from the menu bar or your phone: what Claude is doing, every session, today, your plan, a clock or a timer.</sub></p>

<p align="center"><b>Give this to your coding agent</b> (Claude Code, or any agent that can run commands):</p>

```text
Install Blip for me: git clone https://github.com/AminAlam/Blip and follow its INSTALL.md step by step, asking me where it says to.
```

<p align="center">
  <img src="docs/media/popover.gif" width="396" alt="The menu bar popover: the buddy's screen, the session in focus, all sessions, and how much of the plan is left">
  <img src="docs/media/case-turntable.gif" width="320" alt="The buddy: the 3D-printed head turning on its monitor clip">
</p>
<p align="center"><sub>In the menu bar, no hardware needed &nbsp;·&nbsp; On your desk, if you build one</sub></p>

## What it does

Blip watches your Claude Code sessions in the terminal, VS Code or the desktop app, and
shows you at a glance:

- **What Claude is doing:** asleep, thinking, working, *needs you*, or done. The face acts it out.
- **What it's working on:** the tool and file ("Edit theme.css"), your prompt, todo progress, the
  turn timer, and how many tools and files the turn touched.
- **Who needs you:** when a session waits for your approval, the face flashes and names it, even if
  you're following another session. Without a buddy on the desk, the menu bar app also sends a
  notification, unless you answer within a few seconds.
- **Every session at once:** follow the active one automatically, or pin the one you care about.
  Sessions left open but quiet for 12 hours move to an archive, out of the way, and come back as
  soon as you use them again.
- **How much of your plan is left:** the limit closest to running out, when it resets, and a chart
  of the last seven days.
- **Away mode:** when nobody will answer for a while, Claude doesn't wait. Each approval, question
  and plan gets a "no" with a note to carry on with what it can do without you, and a session that
  ends its turn is asked once to keep going. Turn it on from the menu bar, the control panel or your
  phone, and see what happened when you're back.
- **From your phone (early, optional):** approve commands, answer Claude's questions, send
  messages and pictures to your sessions and stop them, from anywhere, with notifications when a
  session needs you or a long task finishes. Turn on more on the Mac, and the phone also shows each
  conversation live, what changed in `git`, a summary of what happened while you were away, and
  starts new sessions. The buddy's screen sits at the top, its own firmware running in the phone,
  and you can switch what it shows (the buddy on your desk follows).
  The app is a web app you add to your Home Screen, on an iPhone or an Android phone, and it can
  lock with Face ID or a fingerprint. The messages are end-to-end encrypted and go through a relay
  that you run for free on Cloudflare, which also serves the app. See
  [docs/05-phone.md](docs/05-phone.md).

There are four pieces. Only the first is required:

| Piece | What it is | Runs on |
|---|---|---|
| **Bridge** | A small Node program. Claude Code's hooks report to it. It keeps track of your sessions and serves a control panel at http://127.0.0.1:7337. | macOS, Linux, Windows (WSL) |
| **Menu bar app** | The animated face in your menu bar, with a popover that shows the buddy's screen and the details. It runs the bridge for you. **No hardware needed:** without a buddy, the bridge runs the buddy's firmware itself. | macOS 14+ |
| **The buddy** | A desk gadget: an Arduino Nano ESP32, a 0.96" yellow/blue OLED, and a 3D-printed head that clips onto your monitor. About €50 in parts, with no soldering and no screws. | USB, on the computer that runs the bridge. Tested on macOS; Linux and WSL not tried yet |
| **Phone app** (early) | A web app for your Home Screen, served by the small relay it talks through. Off until you turn it on in the menu bar. (There's also a native iPhone app, Agent Buddy, that you build with Xcode.) | iPhone (iOS 16.4+ for notifications) and Android; the relay runs on Cloudflare's free plan |

<p align="center">
  <img src="docs/media/menubar.gif" width="300" alt="The menu bar icon going from asleep to working to needs you to done">
</p>

## Install

The easiest way is to paste the sentence above into your coding agent. It follows
[INSTALL.md](INSTALL.md), asks which setup you want, and asks before it changes your Claude Code
settings.

To do it yourself:

```bash
git clone https://github.com/AminAlam/Blip ~/blip
cd ~/blip
./install.sh            # macOS: the menu bar app. Linux: the bridge as a service.
```

Then start a new Claude Code session; the face follows it.

- `./install.sh --dry-run` shows everything it would do, including the exact change to
  `~/.claude/settings.json`.
- `./install.sh --help` lists the options (`--bridge-only`, `--no-hooks`, `--no-hardware`, …).
- `./uninstall.sh` removes it all again (`--purge` also deletes its settings).

**Needs:** Claude Code, and Node 20+ on macOS or Linux (on Windows: inside WSL). For the menu bar
app also macOS 14 or newer and the Xcode command line tools (`xcode-select --install`). The
installer checks for them and says how to get anything missing.

### Pick your setup

| Setup | Command | What you get |
|---|---|---|
| **Menu bar only** (most people) | `./install.sh` | The face in the menu bar, the popover with the buddy's screen and its animations (and what it shows: Claude, clock, usage, timer…), the control panel. No hardware controls anywhere until a buddy is plugged in. |
| **Menu bar and the buddy** | `./install.sh`, then plug the buddy in once it is built and flashed | All of the above. When the buddy is plugged in, the popover mirrors it and shows the controls for it. |
| **The buddy without the Mac app** (Linux, WSL, or a Mac without the menu bar icon) | `./install.sh --bridge-only` | The bridge runs as a background service, and you control the buddy from the web control panel. |

### What the installer changes

- It adds a few **hooks** to `~/.claude/settings.json`, after showing you the change and making a
  backup. Each hook sends Claude Code's event to the bridge on `127.0.0.1`, in the background, and
  never slows Claude down.
  - One more hook lets the phone answer permission prompts. Claude Code shows its own dialog at the
    same time, and the first answer wins.
  - While phone access is off, the bridge answers that hook at once, with "no opinion".
- On macOS it installs **Blip.app** in `~/Applications` with a login item. With
  `--bridge-only` it sets up a **launchd agent** (macOS) or a **systemd user service** (Linux).
  Without systemd, it starts the bridge in the background instead.
- It never uses `sudo`.

Every file it writes, and where, is listed in
[INSTALL.md](INSTALL.md#what-the-installer-puts-where).

## Build the buddy

<p align="center">
  <img src="docs/media/case-assembly.gif" width="640" alt="The case assembling itself: display, frame, Nano, clip, cover, ears and antenna">
</p>

| You need | About |
|---|---|
| Arduino Nano ESP32 **with headers** (ABX00083) | €22 / $19 |
| Midas MDOB128064WV-YBI 0.96" OLED (yellow/blue, SSD1306, I²C) | €14 |
| 4 female-to-female jumper wires, a USB-C data cable | a few € |
| ~60 g of PLA in two colours (any FDM printer with a 0.4 mm nozzle) | €1–2 |

The full guide is **[docs/hardware.md](docs/hardware.md)**. It covers:

1. the parts list and where to buy, and whether a generic 0.96" OLED fits;
2. wiring;
3. flashing the firmware on macOS, Linux or Windows;
4. printing (the files to print are in [`case/print/`](case/print), with a ready-made Bambu Studio project);
5. assembly.

Print the fit tests first: four short plates (about 20 minutes each) check every snap fit on your printer.

The buddy has no buttons. You pick its screen from the menu bar or the control panel:

- **Auto** (the default): the session in focus while Claude works or waits, the clock otherwise.
- **Claude:** always the session in focus.
- **Sessions:** all sessions at a glance.
- **Clock**, with the buddy peeking up now and then.
- **Today:** your prompts, tool calls and working time.
- **Usage:** how much of your plan is left.
- **Timer** and **Message**.

In every mode except Message, the yellow strip lights up when a session needs you.

The design of every screen is in [docs/04-screens.md](docs/04-screens.md).

## How it works

```
Claude Code ──hooks──▶ bridge (127.0.0.1:7337) ──▶ menu bar app (macOS)
 (CLI, VS Code,          │  sessions, focus,    ──▶ control panel (any browser)
  desktop app)           │  usage, today        ──▶ the buddy (USB serial, JSON lines)
                         │                         or, without one, the virtual buddy: its firmware, in WebAssembly
                         ├─ reads Claude Code's local files for plan usage and the week's chart
                         └─ only if you turn it on: ◀──end-to-end encrypted──▶ your relay ◀──▶ the phone app
```

- **Everything stays on your machine.** The bridge listens on `127.0.0.1` only and makes no network
  calls of its own. Requests from web pages are refused.
- **Phone access** is the one exception, and it is off until you turn it on. With it on, the bridge
  connects to your own relay. Everything it sends is end-to-end encrypted to the phones you paired,
  so the relay can't read it. Conversations and starting sessions are two more switches, each off
  until you turn it on.
- **Plan usage** comes from the usage figures Claude Code caches on disk. Claude Code refreshes
  them rarely (around when a session starts), so every 10 minutes while it works the bridge asks it
  to. It runs `claude` in the background, which fetches them as `/usage` does: no prompt, no
  tokens. You can turn this off in the control panel. The cache is undocumented, so a Claude Code
  update could change it; the buddy then just says it has no plan data.
- **The week's chart** counts output tokens in your local session transcripts, and each session is
  called by the name Claude Code gives it there: only those, never your messages.
- **No buddy?** The bridge runs the buddy's firmware itself, compiled to WebAssembly, and the popover
  and the control panel show its screen: the same faces and animations as on the desk.
- **The buddy** counts as one only after its firmware answers the bridge's hello, so other Arduino
  boards on your desk are left alone. You can switch USB scanning off entirely (`--no-hardware`,
  or Settings in the control panel).

## Documentation

| | |
|---|---|
| [INSTALL.md](INSTALL.md) | Installing, step by step (what your agent follows), troubleshooting, uninstalling |
| [docs/hardware.md](docs/hardware.md) | Building the buddy: parts, wiring, flashing, printing, assembly |
| [docs/02-bridge.md](docs/02-bridge.md) | The bridge, the menu bar app, the control panel, hooks, usage, the wire protocol, running as a service |
| [docs/04-screens.md](docs/04-screens.md) | The screen design, state by state |
| [docs/03-case.md](docs/03-case.md) | The case design: mechanisms, the model checks, every parameter |
| [docs/01-wiring.md](docs/01-wiring.md) | The hardware test: a separate firmware that checks the wiring and the display |
| [docs/05-phone.md](docs/05-phone.md) | Phone access: the phone app, what it can do, setup, security, the protocol |
| [relay/README.md](relay/README.md) | Deploying the relay (and with it the web app) on Cloudflare, push notifications, costs |
| [ios/README.md](ios/README.md) | Building the optional native iPhone app with Xcode |
| [AGENTS.md](AGENTS.md) | For agents (and people) working on the code: layout, builds, tests, rules |

## Working on it

```bash
make bridge        # run the bridge by hand (quit the menu bar app first: one port, one owner)
make app           # build and install the menu bar app
make upload        # flash the buddy (arduino-cli)
make screens       # draw every screen with the firmware compiled for the Mac: no buddy needed
make wasm          # rebuild the virtual buddy (bridge/buddy.wasm) after changing the firmware
make case          # render the case, export STLs and the Bambu Studio projects (OpenSCAD)
make media         # rebuild the animations in this README
```

The layout, the requirements of each piece and the house rules are in [AGENTS.md](AGENTS.md).

## License and credits

[PolyForm Noncommercial 1.0.0](LICENSE). Blip is free for personal use, hobby projects,
research and study, and for nonprofits, schools and universities, public research organizations and
government. **Commercial use**, including use at work in a company, needs a separate license: ask by
opening an issue at https://github.com/AminAlam/Blip. Because it rules out commercial use, the
license is source-available rather than open source.

The virtual buddy (`bridge/buddy.wasm`) also contains U8g2, its fonts, ArduinoJson and parts of the
WASI C library, which keep their own licenses: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). This is an unofficial fan project. It is not affiliated with, endorsed by or
supported by Anthropic. Claude and Claude Code are trademarks of Anthropic.
