# Installing Blip

Paste this into Claude Code, or any coding agent that can run commands on your machine:

```text
Install Blip for me: git clone https://github.com/AminAlam/Blip and follow its INSTALL.md step by step, asking me where it says to.
```

To do it yourself instead:

```bash
git clone https://github.com/AminAlam/Blip ~/blip && cd ~/blip
./install.sh --phone          # macOS: the menu bar app. Linux: the bridge as a service. And your phone.
```

Leave out `--phone` for Blip on this computer alone. The same command adds the phone later.

The installer checks what it needs and tells you how to get anything missing. It shows the change
to `~/.claude/settings.json` and asks before making it, and it asks before it puts anything on your
Cloudflare account. `./install.sh --help` lists the options.

The rest of this page is a runbook: an agent follows it from top to bottom, and a person can too.

---

## Rules for the agent doing this

- Work from the root of the clone, and use `install.sh` and `uninstall.sh`. Don't rebuild their
  steps by hand. If a step fails, stop, show the user the output, and look it up in
  [Troubleshooting](#troubleshooting).
- **Never use `sudo`.** Nothing here needs it. If a prerequisite can only be installed with sudo
  (for example `apt install curl`), show the user the command and let them run it.
- **Never edit `~/.claude/settings.json` yourself.** Only `bridge/install-hooks.js` changes it (the
  installer runs it), and only after the user has said yes in [step 4](#4-ask-before-connecting-claude-code-the-hooks).
- Where this page says **Ask**, ask the user and wait for the answer. Don't guess.
- **Pairing a phone is the user's.** Don't scan, confirm or approve one for them, and don't answer
  the pairing question through the bridge's API. Whoever pairs can answer Claude on this computer.
- Without the phone, what Claude Code does stays on this machine: the bridge listens on `127.0.0.1`
  only and connects to nobody. (The install fetches the bridge's npm package from the npm registry,
  and the bridge has Claude Code refresh your plan figures: [step 4](#4-ask-before-connecting-claude-code-the-hooks).)
  With the phone, [step 7](#7-the-phone-only-if-the-user-wants-it) says what goes where.

## What works where

| | macOS 14 or newer | Linux | Windows |
|---|---|---|---|
| Bridge and web control panel | yes | yes | not supported |
| Phone | yes | should work, not tried with a real phone yet | not supported |
| Menu bar app | yes | no | no |
| Buddy hardware (USB) | yes | should work, not tried yet | not supported |

- **macOS** is where all of it was built and is used every day.
- **Linux**: the installer and the bridge have been run on Debian and Ubuntu (in containers), with
  and without systemd. The buddy hardware on Linux has not been tried yet.
- **Windows** isn't supported. The hook that Claude Code runs is a POSIX shell line, the installer is
  a bash script, and the background service is launchd or systemd. All of that could work inside WSL,
  with Claude Code in the same Linux distribution as the bridge, but nobody has tried it.

## 1. Ask which setup

**Ask** the user two things. First, which of these they want. On Linux only the third exists: tell
them so instead of asking.

| Setup | What they get | Flags |
|---|---|---|
| **Menu bar only** (macOS) | A small face in the menu bar that acts out what Claude Code is doing, a popover with the buddy's screen (its firmware, running in the bridge), the session, its progress and plan usage, and a web control panel. No hardware. | `--menubar` |
| **Menu bar and the buddy** (macOS) | The same, plus the desk gadget: an Arduino Nano ESP32 with a small OLED screen in a 3D-printed head. | `--menubar`, then [step 9](#9-the-buddy-hardware-only-with-a-buddy) |
| **Bridge only** (Linux, or a Mac without the menu bar app) | The bridge as a background service and the web control panel, for the buddy or for the panel alone. | `--bridge-only` |

Second, whether they want it **on their phone** too: see every session there, get a notification when
one needs them, and answer it. It needs a Cloudflare account (the free plan is enough; they can make
one on the way) and Node.js 22.12 or newer. If yes, that is [step 7](#7-the-phone-only-if-the-user-wants-it), once the rest
works. It can also be added any time later.

Two optional settings:

- `--no-hardware`: the bridge never looks at USB ports. Without a buddy it makes little difference
  either way: without the flag, the bridge checks the USB list every 2 seconds, and the only thing
  it ever sends to an Arduino Nano ESP32 that isn't a buddy is a short hello (up to three times in
  three seconds, each time it is plugged in). Add it when the user doesn't want the bridge to touch
  USB at all, or when a Nano ESP32 is plugged in that this bridge shouldn't drive (another
  project, or a buddy that another bridge already drives).
  The control panel (Settings) can switch the hardware back on.
- Another port (bridge only; the menu bar app always uses 7337). Only when 7337 is taken: the dry
  run in step 3 stops with an error that says what is listening there and prints the command to
  use instead (port 7338, and `--no-hardware` when it is another Blip bridge, which then
  has any buddy that is plugged in). Tell the user. From then on, start every command on this page
  with `export BUDDY_PORT=7338;` (once is enough if your shell keeps variables between commands):
  the installer, the checks below, the hooks and `uninstall.sh` all follow it.

## 2. Get the code

If the current directory is already a clone (it has `install.sh` and `INSTALL.md`), skip this step.
Otherwise:

```bash
git clone https://github.com/AminAlam/Blip ~/blip
cd ~/blip
```

Any folder will do: the installer copies what runs out of the clone. Keep the clone, because
`uninstall.sh` lives in it (or clone it again later to uninstall).

## 3. Check what's needed (dry run)

Run the installer with the user's setup and `--dry-run`. It checks the prerequisites and prints
every step it would take, including the exact change it would make to `~/.claude/settings.json`
(shown so the user can decide in step 4). It changes nothing.

```bash
./install.sh --menubar --dry-run        # or --bridge-only; plus any setting from step 1
```

Add `--phone` when the user wants their phone too: the dry run then also checks for the newer
Node.js, and lists the phone's steps. It contacts nobody, Cloudflare included.

Expected: a `==> Checking what's needed` section with only `ok` lines, and at the end
`Dry run finished: nothing was changed. To install: ./install.sh … --hooks   (or --no-hooks)`,
with exit code 0. (If the hooks are in place already, the last line has no `--hooks`.)

If it stops at `==> Looking for an earlier install` with an error about port 7337, something else
has the port: see "Another port" in [step 1](#1-ask-which-setup) and the error's own advice. If
the program listening there is one the user started by hand (`make bridge`, `npm start`), **Ask**
whether to stop it instead; never stop anything you didn't start.

A line starting with `NO` is something missing, and the lines under it say how to get it, with
the tools this machine already has:

| Missing | Needed for | Fix (the dry run prints the right one for this machine) |
|---|---|---|
| Node.js 20 or newer (for the phone, 22.12 or newer), with npm | everything | `brew install node`, or `nvm install --lts`, `fnm install --lts`, `volta install node@lts`, `asdf install nodejs latest`, `mise use -g node@lts`. Already there, but too old: the same commands get a newer one. Then open a new shell. A node the installer can't find: `BUDDY_NODE=/path/to/node ./install.sh …` |
| `swiftc` | the menu bar app | `xcode-select --install`. A dialog opens; the user has to click Install and wait a few minutes. Xcode itself is not needed. |
| macOS 14 | the menu bar app | Use `--bridge-only` instead. |
| `curl` | the hooks | Ships with macOS. Linux: the package manager, e.g. `sudo apt install curl` (the user runs it). |

Fix what is missing, then run the dry run again until it passes.

## 4. Ask before connecting Claude Code (the hooks)

The hooks connect Claude Code to the bridge: on each event (a session starts, a prompt is
sent, a tool runs, Claude finishes) Claude Code runs a one-line `curl` that posts the event to the
bridge on 127.0.0.1. Without them nothing reports. They go into `~/.claude/settings.json`, the
user's own Claude Code settings, used by the terminal CLI, the VS Code extension and the desktop
app alike. So the user decides.

What the user is agreeing to, in short:

- **What the hooks send**: Claude Code hands each hook the event as JSON: the session id and its
  folder, the prompt, a tool's name and input (a command, a file path, an edit) and, after a tool
  ran, its result. The hook passes that to the bridge's port on 127.0.0.1, and nowhere else.
- **Nine run in the background. Claude Code waits for the other two**:
  - **Permission requests.** Next to the background hook, a second one asks the bridge whether a
    paired phone answers ([phone access](docs/05-phone.md)). With no phone paired, the bridge answers
    at once with no opinion, and nothing changes. With one, Claude Code's own dialog still shows, and
    the first answer wins. In [away mode](docs/02-bridge.md#away-mode) the bridge says no at once, with
    a note to Claude to carry on without the user.
  - **Claude stopping.** The bridge answers at once, and the hook gives up after 2 seconds if it
    doesn't. In away mode it can have Claude carry on, once per turn, with a note that is fixed in
    `settings.json`. It can't allow anything.
  - Phone access and away mode are off until the user turns them on.
- **What the bridge keeps**: in memory, per open session, the folder name, Claude Code's name for
  the session, a one-line summary of what it is doing, counts, and the prompt (up to 500
  characters; **Show Prompt Text** off hides it everywhere). It ignores tool results. On disk it keeps its settings and today's counts
  (`state.json`), and the usage page's token totals per day, model and project (`usage.json`).
- **What else it reads**: the plan figures Claude Code caches in `~/.claude.json` (that one value
  only), and from the transcripts under `~/.claude/projects` the token counts and each session's
  name (its title records). Never credentials, and never message text, unless the user turns on
  conversations for their phone ([step 7](#7-the-phone-only-if-the-user-wants-it)). It writes to none of them. Details:
  [docs/02-bridge.md](docs/02-bridge.md#usage) and [Session names](docs/02-bridge.md#session-names).
- **What it runs**: Claude Code refreshes those plan figures rarely (around when a session
  starts). So every 10 minutes while Claude Code works, and hourly otherwise, the bridge runs
  `claude -p` in the background to fetch them, as `/usage` does. It sends no prompt and uses no
  tokens; hooks are off for that run and no session is saved. **Keep the plan figures fresh** in
  the control panel turns it off. [How fresh the figures are](docs/02-bridge.md#how-fresh-the-figures-are).

In the dry run's output, find the section `==> Connecting Claude Code (hooks)`.

- If it says `already in ~/.claude/settings.json; nothing to change`, there is nothing to ask:
  use `--hooks` (it changes nothing).
- Otherwise, show the user that section (the short summary and the diff under it) and the
  points above. **Ask**: "To connect Claude Code, the installer adds 11 hooks on 10 events to
  `~/.claude/settings.json`. They send each event to the bridge on `127.0.0.1:7337`. Nine run in the
  background. Claude Code waits for two: one lets a paired phone or away mode answer permission
  requests, the other lets away mode have Claude carry on when it stops. Both are off until you turn
  them on. The rest of the file stays as it is, and it is backed up first (if there is no file yet, it
  is created). Shall I add them?" (With another port, say that port.)
  - Yes: install with `--hooks`.
  - No: install with `--no-hooks`. The app or bridge still installs; nothing reports until
    `./install.sh --hooks` is run later.

## 5. Install

The command from the dry run's last line, with the user's answer from step 4 (`--hooks` or
`--no-hooks`), and without `--phone`: that comes in step 7. For example:

```bash
./install.sh --menubar --hooks                    # menu bar
./install.sh --bridge-only --no-hardware --hooks  # bridge only, no buddy
```

The menu bar app is compiled on the spot: about a minute. The bridge alone takes seconds. The
output is a series of `==> …` steps, then `Blip is installed.`, a summary (what runs, the
control panel's address, the hardware, the hooks, the phone, where the log is, how to
uninstall) and a line about starting a new Claude Code session. Exit code 0. Anything else: stop, show the user, see
[Troubleshooting](#troubleshooting).

Running it again is safe: it updates what is there and keeps the user's settings.

## 6. Verify

Run these and compare with the expected output. They use `BUDDY_PORT` if it is exported (step 1),
and 7337 otherwise.

```bash
curl -s http://127.0.0.1:${BUDDY_PORT:-7337}/api/state | head -c 80; echo
```

Expected: JSON that starts with `{"settings":{"mode":`.

```bash
"$(scripts/find-node.sh)" bridge/install-hooks.js --check
```

Expected, if the hooks were added:
`Blip hooks: installed for all 10 events, reporting to http://127.0.0.1:7337/hook` (exit 0;
with another port, that port).
Without them: `Blip hooks: not installed in …` (exit 1). If it says
`installed, reporting to port 7338, not 7337`, `BUDDY_PORT` isn't set in this shell.

Then, for the setup:

| Setup | Command | Expected |
|---|---|---|
| Menu bar | `pgrep -x ClaudeBuddy` | a process number |
| Bridge only, macOS | `launchctl print gui/$(id -u)/local.claude-buddy.bridge \| grep -m1 'state ='` | `state = running` |
| Bridge only, Linux | `systemctl --user is-active claude-buddy-bridge` | `active` (without systemd: see [Troubleshooting](#troubleshooting)) |
| The user's buddy is plugged in (not with `--no-hardware`) | `curl -s http://127.0.0.1:${BUDDY_PORT:-7337}/api/state \| grep -o '"verified":[a-z]*'` | `"verified":true` |

A last check of the path from Claude Code to the bridge, with a made-up session that starts and
ends again:

```bash
B=http://127.0.0.1:${BUDDY_PORT:-7337}
hook() { printf '{"session_id":"install-check","hook_event_name":"%s","cwd":"/tmp/install-check"}' "$1" |
  curl -s -X POST -H 'Content-Type: application/json' --data-binary @- $B/hook >/dev/null; }
hook SessionStart; curl -s $B/api/state | grep -o '"label":"install-check"'; hook SessionEnd
```

Expected: `"label":"install-check"`. (For a moment the menu bar face and the buddy show a session
called install-check.)

## 7. The phone (only if the user wants it)

Skip this step if they said no in step 1. `./install.sh --phone` adds it later.

The phone and this computer reach each other through a **relay**: a small program that runs on the
user's own Cloudflare account (the free plan is enough), passes their messages along, and serves the
phone app, a web app. The messages are end-to-end encrypted, so the relay can't read them.
[docs/05-phone.md](docs/05-phone.md#security) says what it does see.

**Ask** the user these, and wait for all the answers:

1. "May I deploy Blip's relay to your Cloudflare account, as a Worker called `blip-relay`? If the
   account has a Worker with that name already, from Blip on another computer, this updates it. If you
   aren't logged in to Cloudflare's command-line tool, your browser opens and you allow it there; you
   can make an account on the same page. I also download that tool, wrangler (about 270 MB), into the
   Blip folder."
   If they have a relay already, from another computer, they don't need another: ask for its address.
2. "Should your phone show the conversations: your prompts, Claude's replies, the commands' output and
   the code changes? They go to your phone encrypted, with the keys and passwords Blip recognises
   hidden. It's off unless you want it."
3. "Should your phone be able to start Claude Code sessions on this computer, in folders Claude Code
   has already worked in? It's off unless you want it."

Without a yes to the first, stop here: the rest of Blip works without the phone. The answers are the
options of one command:

| Answer | Option |
|---|---|
| Yes, deploy the relay | `--deploy` |
| Here is my relay's address | `--relay https://…` in place of `--deploy` |
| Yes to conversations | `--conversations` |
| Yes to starting sessions | `--start-sessions` |

```bash
./install.sh --phone --deploy        # plus --conversations, --start-sessions, if they said yes
```

It keeps the setup from step 5. Before you run it:

- **Tell the user that their browser is about to open** and that they have two minutes to allow
  wrangler there. (They only see it when they aren't logged in yet.)
- **Give the command 10 minutes**: the download, the login and a new address each take a while.
- **If this computer has no browser in front of the user** (you reach it over SSH, or it has no
  desktop), have them run the command in a terminal of their own, without `--deploy` if they like: it
  asks the same questions, and shows a code to log in with from any device. Or they set
  `CLOUDFLARE_API_TOKEN` to a token that can deploy Workers, and no login is needed.

Expected: `==> Blip on your phone: the relay`, `ok   deployed: https://blip-relay.<their name>.workers.dev`,
`ok   phone access is on`, `ok   the bridge is connected to the relay`, `Blip is installed.`, and
`==> Pairing your phone` with what is left for the user. Exit code 0. When it stops earlier it says
why. What was done by then stays done: a relay that was deployed is on the user's Cloudflare account,
for example, while phone access isn't on yet. Run the same command again once that is fixed, and it
carries on from there.

| It says | What to do |
|---|---|
| `You're not logged in to Cloudflare` | The user didn't allow wrangler within two minutes, or said no. **Ask** whether to try again |
| `Say which account gets the relay` | Their login has several Cloudflare accounts, listed above it. **Ask** which, and run it again with `CLOUDFLARE_ACCOUNT_ID=<its number>` in front |
| `This Cloudflare account has no workers.dev name yet` | The user opens the link it prints and picks a name, once: it becomes part of the relay's address. Then run it again |
| `The relay is deployed, but not ready yet` | A new address can take a few minutes. Wait, then run it again |
| `NO   Node.js 22.12 or newer, for your phone` | The same fixes as in [step 3](#3-check-whats-needed-dry-run) |

To check it:

```bash
curl -s http://127.0.0.1:${BUDDY_PORT:-7337}/api/remote | grep -o '"online":true\|"check":{"ok":true'
```

Expected: both `"online":true` and `"check":{"ok":true` (the relay serves the phone app this version
expects).

**Pairing is the user's part**: it takes their phone, and their yes on this computer. Tell them:

- **In a terminal, in the clone**: run `./install.sh --phone` again (with `BUDDY_PORT` in front, if it isn't 7337).
  Everything else is done, so it goes straight to pairing. On a Mac with the menu bar app there is
  also **Blip → Phone Access → Pair a Phone…** (click Blip with the right button).
- Open the relay's address on the phone first, **add it to the Home Screen**, and open Blip from there:
  on an iPhone, the pairing belongs to the app on the Home Screen, not to Safari.
- Then scan the pairing code with Blip, check that both show the same six digits, and say yes on the
  computer.
- Turn on notifications when Blip offers them. [docs/05-phone.md](docs/05-phone.md#set-it-up) has the
  details.

Sessions that were open before the hooks went in can't be answered from the phone: start them again.

## 8. Tell the user what to expect

- **Start a new Claude Code session.** Hooks load when a session starts, so sessions that are
  already open, this one included if you are Claude Code, show up but won't report what they do.
- **Menu bar**: a tiny head with an antenna near the right end of the menu bar: the buddy's head.
  With no Claude Code session open its eyes are shut, with a "z". In a new session it wakes up:
  scanning eyes and typing dots while Claude works, orange and wide-eyed when Claude needs them,
  happy `^ ^` eyes when a turn is done. Click it for details, right-click for a menu. On a Mac with
  a notch, a full menu bar can hide it: quit an app or two.
- **Bridge only**: nothing in the menu bar. The control panel is where to look (and the buddy,
  once there is one).
- **Control panel**: http://127.0.0.1:7337, or the port from step 1 (offer to open it:
  `open http://127.0.0.1:${BUDDY_PORT:-7337}` on macOS, `xdg-open …` on Linux).
- **Phone**: if they set it up, it shows the same sessions, and a notification when one needs them.
  If not: `./install.sh --phone`, any time.
- **Update** with `./install.sh --update` in the clone, and **uninstall** with `./uninstall.sh`.

## 9. The buddy hardware (only with a buddy)

Everything about the hardware is in [docs/hardware.md](docs/hardware.md): the parts list, wiring,
[flashing](docs/hardware.md#step-2-flash-the-firmware) (with the details for Linux and Windows, both untested),
printing the case and assembly. If the user is still building it, the software is ready: the
bridge picks the buddy up whenever it is first plugged in.

Once it is wired and plugged in with a USB-C data cable, flash the firmware from the clone:

```bash
# once: arduino-cli (macOS: brew install arduino-cli), the ESP32 board package (about 6 GB) and two libraries
arduino-cli core update-index
arduino-cli core install esp32:esp32
arduino-cli lib install U8g2 ArduinoJson

make ports         # should list "Arduino Nano ESP32"
make upload        # compiles firmware/buddy and flashes it
```

- Apple Silicon without Rosetta 2: `brew install dfu-util` once; the Makefile routes around
  Arduino's Intel-only tools by itself.
- Linux: if `make upload` doesn't find the board, name the port that `make ports` shows:
  `make upload PORT=/dev/ttyACM0`. Permission errors: see
  [docs/hardware.md](docs/hardware.md#flash-it-macos-and-linux) (udev rules; for the serial port,
  the `dialout` group: `sudo usermod -aG dialout $USER`, then log out and in; the user runs that).
- If the upload fails or no port shows up: double-tap the Nano's RESET button (the LED pulses
  green), then `make upload` again.

After flashing, the buddy shows "Blip 0.4.2", then "waiting for bridge...". The bridge can
keep running while you flash; within a few seconds it asks the buddy who it is and starts driving
it:

```bash
curl -s http://127.0.0.1:${BUDDY_PORT:-7337}/api/state | grep -o '"verified":[a-z]*'    # "verified":true
```

On the Mac, the popover now mirrors the buddy itself, and shows its controls.

## Troubleshooting

| What you see | Why | What to do |
|---|---|---|
| `NO   Node.js 20 or newer` | No node, or only an old one, or one the installer can't see | Follow the lines printed under it, open a new shell, run again. Installed but not found: `BUDDY_NODE=/path/to/node ./install.sh …` |
| `NO   swiftc, from Apple's Command Line Tools` | The Command Line Tools aren't installed | `xcode-select --install`; the user clicks Install; run again when it has finished |
| `The menu bar app is installed … runs its own bridge` | `--bridge-only` on a Mac that has the app | Keep the app (`./install.sh --menubar`), or remove it first: `./uninstall.sh --keep-hooks`, then `./install.sh --bridge-only` |
| `A Blip bridge that this installer didn't set up answers on port 7337` | A bridge run by hand (`make bridge`, `npm start`), or someone else's: another account, another home folder's install | `Listening there:` under it shows the program (also `lsof -nP -iTCP:7337 -sTCP:LISTEN`). Only if the user says they started it: they stop it (Ctrl-C in its terminal), then run again. Otherwise leave it alone and use the command the error prints (another port, `--no-hardware`) |
| `A Blip bridge service (local.claude-buddy.bridge) is already loaded, but from …` | Another home folder on this account has a bridge-only install | Uninstall that one with its own `uninstall.sh`, or keep using it |
| `HOME is …, but this account's home folder is …` | `HOME` points at another folder, as in a test install | The menu bar app goes with the account, so it can only be installed from the real home folder. In another one: `--bridge-only`, on another port |
| `Something else answers on 127.0.0.1:7337, so the bridge just installed can't` | Another program, or another user's Blip, took the port while this one was starting | `Listening there:` shows it, when it's the user's own. Stop it and run `./install.sh` again, or use the other port the error prints |
| `The bridge on port 7337 isn't this install's` | The bridge that answers there couldn't prove that it has this Blip's key, so it wasn't sent any | As for the row above |
| `Something other than Blip is using 127.0.0.1:7337` | Another program has the port | `Listening there:` under it shows which (also `lsof -nP -iTCP:7337 -sTCP:LISTEN`). The user stops it, or use the bridge alone on another port: the command the error prints (the hooks follow the port) |
| `The bridge isn't answering` | It failed to start | Its log: macOS `tail -n 50 ~/Library/Logs/Claude\ Buddy.log`; Linux `journalctl --user -u claude-buddy-bridge -n 50` (without systemd: `tail -n 50 ~/.local/share/claude-buddy/bridge.log`). Then run `./install.sh` again |
| `npm ci failed` | No network, or the registry refused | Not fatal: the bridge runs without hardware support (`serialport` is optional). Run `./install.sh` again when online |
| No face in the menu bar | The app isn't running, or the menu bar is full | `pgrep -x ClaudeBuddy`; start it with `open ~/Applications/Blip.app`. On a notched Mac, quit some menu bar apps |
| Start at Login "needs approval" | macOS asks the user about login items | System Settings > General > Login Items: allow Blip |
| The face sleeps while Claude works | The session started before the hooks, or there are no hooks | Start a new session. Check the hooks ([step 6](#6-verify)) |
| The bridge stopped starting after a Node upgrade | The node it was set up with is gone (for example `nvm uninstall`) | Run `./install.sh` again. The menu bar app also looks for another node by itself |
| `no systemd user session` (Linux) | A system without systemd | The bridge then runs until logout. To keep it running: enable systemd, run `./install.sh` again |
| `the relay serves another version of the phone app` | The relay and Blip on this computer are from different versions | `./install.sh --update` brings both to the newest. Until then conversations and starting sessions are held back on the phone |
| The phone stopped working after a Node change | Phone access needs Node 22 or newer, and the bridge now runs on an older one | Install a newer Node, then `./install.sh --phone` |
| `This Cloudflare account has no Worker called …`, or `That made a second relay` | Wrangler is logged in to another Cloudflare account than the one with the relay | If it made one, delete it with the command it prints. Then `cd relay && npx wrangler logout && npx wrangler login` with the right account, and run it again |
| `git pull didn't work` | Changes in the clone are in the way, for example a contact address in `relay/wrangler.toml` | `git stash`, `./install.sh --update`, `git stash pop`, then `./install.sh --update` once more if `relay/wrangler.toml` was among them |
| The service stops when you log out (Linux over SSH) | User services stop with the last session | `loginctl enable-linger $USER` |
| Linux: the buddy isn't found | No permission for the serial port | `dialout` group, see [step 9](#9-the-buddy-hardware-only-with-a-buddy) |
| `Can't read ~/.claude/settings.json` | It isn't valid JSON | Fix the file (or restore a backup: `~/.claude/settings.json.claude-buddy-backup-*`), run again |

## Uninstall

First the dry run, to show the user what goes. Then **one** of the two others: `--purge` does
everything the plain one does, and more.

```bash
./uninstall.sh --dry-run    # what it would remove
./uninstall.sh              # removes the app and its login item, the service, the bridge's copy and our hooks
./uninstall.sh --purge      # the same, and deletes Blip's own settings, phone pairings, usage history and log
```

The relay is on the user's Cloudflare account, so it stays. If no other computer uses it, they delete
the Worker in the Cloudflare dashboard, or with the command that `uninstall.sh` prints at the end.

Expected: a section per part, each `ok`, then `ok   nothing answers on 127.0.0.1:7337 any more`
(or the port from step 1) and `Blip is uninstalled.`, exit 0. To check:
`curl -s -m 2 http://127.0.0.1:${BUDDY_PORT:-7337}/ >/dev/null; echo $?` prints `7` (nothing
listens). It finds the port of an installed service by itself. It removes only our hooks (after a backup)
and leaves the rest of `~/.claude/settings.json` alone; if the installer created that file, an
empty `{}` stays, which Claude Code reads as no settings. The backups
(`~/.claude/settings.json.claude-buddy-backup-<time>`) are kept: delete them when you no longer
need them. Without `--purge` Blip's settings and usage history stay, so a reinstall picks
up where it left off. The clone itself (with `bridge/node_modules`) is yours to delete. To switch setups: `./uninstall.sh --keep-hooks`, then `./install.sh` with the other one.
(From the bridge alone to the menu bar app, `./install.sh --menubar` switches by itself.)

## Updating

```bash
./install.sh --update
```

It runs `git pull`, then updates the relay if there is one and it changed, then Blip on this
computer, with the setup (and port) it was installed with. The relay goes first because the two have
to match: while they don't, Blip holds conversations and new sessions back on the phone. If the relay
can't be updated, it stops there, and everything keeps working as it was.

It asks before it deploys the relay. An agent **asks** the user, and adds `--deploy` for a yes; without
it, and without a terminal, the command stops at that point and says so. With Blip on several
computers that share a relay, update all of them, one after the other.

Hooks that are in place stay as they are; if a new version changed them, it shows the change and asks,
as in [step 4](#4-ask-before-connecting-claude-code-the-hooks) (`--hooks` says yes; until then the old
ones keep working). If the user said no to hooks, an update doesn't ask again. With a buddy, flash it again too (`make upload`, see
[step 9](#9-the-buddy-hardware-only-with-a-buddy)), in case the firmware changed.

A relay deployed before December 2026 is called `agent-buddy-relay`, and stays that: its address is
where the phones are paired. The installer sees that from the address and keeps the name.
[relay/README.md](relay/README.md#updating) says what to do by hand.

## What the installer puts where

| | macOS | Linux |
|---|---|---|
| The bridge (a copy of `bridge/`), its settings (`state.json`) and usage history (`usage.json`) | `~/Library/Application Support/Claude Buddy/` | `~/.local/share/claude-buddy/` |
| Which node runs it | `node-path` in the folder above (menu bar app), or the service file (bridge only) | in the service file |
| The menu bar app | `~/Applications/Blip.app`, and a login item | |
| The bridge as a service | `~/Library/LaunchAgents/local.claude-buddy.bridge.plist` | `~/.config/systemd/user/claude-buddy-bridge.service` |
| Phone access: the pairings and the keys (`remote.json`), a log of what phones did (`remote-log.jsonl`), the key for changing phone access on this computer (`control.key`), where the relay is (`relay.json`) | the same folder as `state.json` | the same |
| The relay | a Worker, `blip-relay`, on your Cloudflare account | the same |
| wrangler, which deploys it | `relay/node_modules` in the clone; its login is in `~/Library/Preferences/.wrangler` | its login is in `~/.config/.wrangler` |
| Log | `~/Library/Logs/Claude Buddy.log` | `journalctl --user -u claude-buddy-bridge`; without systemd, `~/.local/share/claude-buddy/bridge.log` |
| Hooks | `~/.claude/settings.json`, backed up first to `settings.json.claude-buddy-backup-<time>` | the same |
| The bridge's npm package | `bridge/node_modules` in the clone (and npm's own cache, `~/.npm`) | the same |

On this computer, nothing outside your home folder, and nothing that needs `sudo`. To take back
wrangler's access to your Cloudflare account: `cd relay && npx wrangler logout`. The relay keeps
running, and the next update asks you to log in again.

Blip used to be called Claude Buddy. The folders, the log and the services above keep that name,
so an earlier install carries on where it is. The app itself is now `Blip.app`: installing it
removes `~/Applications/Claude Buddy.app` and its login item.
