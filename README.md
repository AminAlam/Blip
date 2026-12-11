<h1 align="center">Blip</h1>

<p align="center">
  <b>Know which Claude Code session needs you. Answer it from your phone.</b>
</p>

<p align="center">
  <a href="https://aminalam.github.io/Blip/">Try it in your browser</a> &nbsp;·&nbsp;
  <a href="#install">Install</a> &nbsp;·&nbsp;
  <a href="#security">Security</a> &nbsp;·&nbsp;
  <a href="#compared">Compared</a> &nbsp;·&nbsp;
  <a href="#the-robot">The robot</a>
</p>

<p align="center">
  <img src="docs/media/hero.webp" width="420" alt="A Claude Code session asks which cache to use while nobody is at the desk, and the phone shows the question at once. Nobody looks. The robot checks its watch, drums its fingers and sighs, and at 15 minutes the phone gets one reminder. The answer comes from the phone, and the robot cheers: finally!">
</p>
<p align="center"><sub>The real Mac app and phone app, with made-up sessions, a drawn lock screen and a clock in a hurry.<br>Conversations on the phone are off until you turn them on.</sub></p>

You leave three Claude Code sessions running and go for lunch. Two of them work. The third asked you
a question eleven seconds after you left.

Blip is a small robot in your Mac's menu bar that watches your sessions: the ones you already run in
the terminal, VS Code and the desktop app, started the way you always start them. When one asks a
question, finishes a plan or needs permission, your phone buzzes and you answer there. Messages are
end-to-end encrypted, and go through a small relay on your own Cloudflare account.

If you keep Claude waiting, [Blip takes it personally](#the-robot).

## Install

**Give this to your coding agent:**

```text
Install Blip for me: git clone https://github.com/AminAlam/Blip and follow its INSTALL.md step by step, asking me where it says to.
```

**Or do it yourself:**

```bash
git clone https://github.com/AminAlam/Blip ~/blip && cd ~/blip
./install.sh --phone     # or ./install.sh, to leave the phone for later
```

It installs the menu bar app, then asks before it touches your Claude Code settings or your Cloudflare
account. Add `--dry-run` to see everything first. Then, on your phone:

1. Scan the first code, and add Blip to your Home Screen. It's a web app, so there is no app store.
2. Open it there, and scan the second code.
3. Check that both screens show the same six digits, and say yes on the computer.
4. Turn on notifications when Blip offers them.

Sessions that were already open need a restart before Blip can hear them.

**You need** macOS 14 or newer with the Xcode command line tools, Node 22.12 or newer, and a Cloudflare
account (the free plan is enough). Without the phone, Node 20 will do and there is no account. Linux has
no menu bar app, and nobody has tried the phone or the robot there yet. To update later:
`./install.sh --update`.

## From your phone

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/phone-answer-dark.png">
    <img src="docs/media/phone-answer.png" width="560" alt="Two phone screens: a question with two answers, and a plan to approve">
  </picture>
</p>

- **Answer** questions, approve plans, and allow or deny a command, with the real command on screen.
- **Steer:** send a message to any session, or stop it.
- **See who's waiting:** every session in one list, the ones that need you first. If you miss one for 15
  minutes, Blip reminds you. Once.
- **Leave properly:** away mode says no to whatever comes up, tells Claude to carry on with what it
  can, and keeps a list of what it turned down.

Two switches on your computer add more. Both are off until you turn them on.

- **See Conversations:** read along live, see what changed in `git`, send pictures, search, and catch
  up on what happened while you were out.
- **Browse the project:** with that switch, its files, read-only: code, Markdown and pictures. Files that
  may hold secrets, like `.env` and keys, stay on the computer.
- **Start Sessions:** start a new session or pick up an old one, in a folder you already use.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/phone-work-dark.png">
    <img src="docs/media/phone-work.png" width="560" alt="Two phone screens: a conversation with the code that changed, and starting a new session">
  </picture>
</p>

## On your Mac

The menu bar shows the face. Click it for every session, what each one is doing, how much of your plan is
left, and a number nobody asked for: *Claude waited for you 14 min today.*

<p align="center">
  <img src="docs/media/popover-live.png" width="300" alt="The menu bar popover: the robot's screen, the session in focus, all sessions, and how much of the plan is left">
</p>

## The robot

Blip has feelings about being kept waiting.

<p align="center">
  <img src="docs/media/impatient.webp" width="420" alt="Blip kept waiting: at 2 minutes it checks its watch, at 5 it drums its fingers, at 15 it sighs, at 30 a spider moves in, at 2 hours it is a skeleton. Then you answer.">
</p>

It would also like a body. That's optional: a 3D-printed head with a tiny screen that clips onto your monitor,
about €50 in parts, with no soldering and no screws. It runs the same firmware as the one in your menu
bar and on your phone, so you get the face either way. **[Build one](docs/hardware.md)**.

<p align="center">
  <img src="docs/media/robot-moods.webp" width="480" alt="The printed robot clipped on top of a monitor, kept waiting by a question on its screen. It jumps when the question comes, looks at its watch, drums its fingers, sighs and slumps, and collects a cobweb. When the answer comes it hops: finally!">
</p>
<p align="center"><sub>A render, not a photo: the case's printed parts and the real firmware, with half an hour in six seconds.</sub></p>

## Security

A phone that can approve commands is remote control of your computer. So:

- **It's off until you turn it on.** Until then, Blip itself connects to nothing outside your computer.
- **A new phone needs a yes at the computer.** Until you give it, the phone gets nothing.
- **You see the real command**, in full, before you can allow it. Risky ones ask twice.
- **You can lock it** with Face ID or a fingerprint. Your computer then checks every approval.
- **The relay can't read your messages, but it serves the phone app.** Whoever controls your Cloudflare
  account could change that app. Use two-factor login there, and the lock.
- **It can't protect you from a program running as you.** That can already read and change your files.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/how-it-works-dark.svg">
    <img src="docs/media/how-it-works.svg" width="480" alt="Your computer, your own relay and your phone: only the computer and the phone have the keys. The relay sees when they connect, how much they send and where to send notifications. It can't see your sessions, commands, code, prompts or answers. It also serves the phone app.">
  </picture>
</p>

What it doesn't protect against, and the protocol: [docs/05-phone.md](docs/05-phone.md#security).
Nobody independent has audited it yet.

## Compared

Claude Code has [Remote Control](https://code.claude.com/docs/en/remote-control) built in. It's quicker to
set up, and it stores the transcript on Anthropic's servers, under their data policy. If that suits you, use
it. Blip is for you if you'd rather use your own relay, if your account can't use Remote Control, or if you
want the robot. We understand if it's the robot.

| | Blip | Remote Control | [Happy](https://github.com/slopus/happy) | [HAPI](https://github.com/tiann/hapi) | [Coucou](https://github.com/Louis-CFM/coucou) |
|---|---|---|---|---|---|
| Sessions you started as usual | Yes | Yes, with `/rc` or a setting | No, it starts them | No, it starts them | Yes |
| What's between computer and phone | Your relay, encrypted | Anthropic's servers | Their relay or yours, encrypted | Your hub, or a relay | iPhone: your iCloud, encrypted. Android: your Wi-Fi |
| Without a claude.ai login | Yes, with an API key or gateway | No | Yes, in its newer apps | Not stated | Not stated |
| Allow button on iPhone notifications | **No**, tap to open | Not stated | Not stated | Yes, in a paid app | Yes |
| Agents besides Claude Code | **No** | No | Yes | Yes | Yes |
| Phone setup | Deploy a relay, scan two codes | One command | Install, scan a code | Two commands, scan a code | TestFlight, or an Android APK |
| License | AGPL-3.0 | Part of a paid plan | MIT | AGPL-3.0 | MIT |

<sub>From each project's own pages, 11 December 2026. Something wrong or out of date? Please open an issue.</sub>

## Questions

**Can I use it at work?** Yes, and it's free there too.

**How long does a request wait for me?** Up to 12 hours, while your computer is awake and online. The
longest wait we have timed so far is 70 minutes. You can also answer at the computer at any time; the first
answer wins. If Blip restarts, the phone lets go and you answer at the computer.

**Why Cloudflare?** Your phone and your computer need somewhere to meet, and notifications need a server
to send them. The relay is one small Worker on your own account. For now it runs only there.

**Does it work without a claude.ai login?** Yes, with an API key or through an LLM gateway. Both were tested
against a stand-in for the API. Bedrock, Vertex and Foundry haven't been tried.

**iPhone or Android?** It's built for both. On an iPhone, notifications need iOS 16.4. Android hasn't had a
proper test on a real phone yet, so tell us how it goes.

**Windows?** Not supported. Nobody has tried it in WSL.

**What does it change on my computer?** It adds hooks to `~/.claude/settings.json`, after a backup.
`./uninstall.sh` removes the app and the hooks, and `--purge` its settings and pairings too. The relay
stays on your Cloudflare account; the uninstaller says how to delete it.

**Can a Claude Code update break it?** Parts of it, yes. Blip reads a few of Claude Code's files that
aren't documented.

## More

| | |
|---|---|
| [INSTALL.md](INSTALL.md) | Installing step by step, troubleshooting, updating, uninstalling |
| [docs/05-phone.md](docs/05-phone.md) | The phone: what it can do, its limits, security, the protocol |
| [relay/README.md](relay/README.md) | The relay on Cloudflare: deploying by hand, notifications, costs |
| [docs/02-bridge.md](docs/02-bridge.md) | How it works: the bridge, hooks, the menu bar app, the API |
| [docs/hardware.md](docs/hardware.md) | Building the robot: parts, wiring, flashing, printing, assembly |
| [docs/04-screens.md](docs/04-screens.md) | Every face and screen, and when Blip loses its patience |
| [AGENTS.md](AGENTS.md) | Working on the code, for agents and people |

## License

[AGPL-3.0](LICENSE): free and open source. Use it, change it, share it. If you give people a changed
version, or run one for them as a service, share its source too. Parts from other projects keep their own
licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Blip is an unofficial fan project. Anthropic didn't make it and doesn't endorse it. Claude and Claude Code are
trademarks of Anthropic.
