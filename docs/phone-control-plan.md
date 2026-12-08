# Phone control: research and plan

Research from 5 December 2026, and the decisions that followed. What was built from it is described
in [05-phone.md](05-phone.md). Claims come from the Claude Code docs, Apple's and Cloudflare's docs,
and each project's own pages. Each claim is marked *unverified* where nobody has tested it yet.

## Status

**Decided:**
- A native iPhone app first (then, on December 7, a web app instead: below).
- Each user deploys their own relay.
- Claude Code only, for now.
- The working name "Agent Buddy" (then Blip).

**Phase 0, measured on Claude Code 2.1.337 in the terminal, driven through a pty:**
- **A held `PermissionRequest` HTTP hook races the dialog; it doesn't hide it.**
  - The dialog appears at once.
  - A hook answer that comes later, while the dialog is still open, is applied ("Allowed by
    PermissionRequest hook").
  - Answering at the desk makes Claude Code close the hook's connection at once.
  - A bridge that isn't running (connection refused) shows no error, and the dialog works as
    usual.
- **The inbox socket accepts a line from an outside process.**
  - It needs the session's ID and no token.
  - An idle session starts a turn.
  - Claude is told the message came from another Claude session, and treats it as a teammate's
    request.
- **Pushing to APNs from a Worker and the billing of keep-alive pings** weren't measured. Push is
  written against Apple's documented HTTP/2 API, and the pings use the runtime's auto-response.

**Built:**
- the bridge's side (`bridge/remote.js`, `bridge/e2e.js`, the approval hook);
- the relay (`relay/`);
- the iPhone app (`ios/`);
- the Mac menu (Phone Access).

Phases 1 and 2 below were folded into one: no web page at `/m`; the native app talks through the
relay from the start.

The end-to-end test covers the bridge, the relay and the app's Swift core. The iOS-only parts (the
camera, notifications, the extension) still need a first build in Xcode and a run on a phone.

A security review found six problems, all fixed:
- the relay could swap which request a notification's Allow approved;
- long commands were shown only in part;
- "don't ask again" applied rules the phone never showed;
- the relay could crash the bridge;
- a removed phone could knock the Mac off the relay;
- notification buttons ignored "Face ID for every approval".

**Then (December 7): the web app became the main phone app.** A native app leaves out Android, and
needs Xcode and Apple's program before anyone can try it. The relay now serves a home-screen web
app (`relay/app`) that speaks the same protocol, with Web Push sent by the relay itself (its own
VAPID key, the payload sealed by the Mac as for the iPhone app). The iPhone app stays as an
option, with no new features. What the web app gives up: a hardware key, Face ID, and code that
doesn't come from the relay ([05-phone.md](05-phone.md#the-web-app)); and on an iPhone, buttons on
notifications.

**Then (December 8): the phone becomes enough to run the agents away from the desk.** The relay is
deployed and the web app works on a phone. Everything it shows still comes from the Mac. The plan,
in four steps:
1. **See.**
   - The buddy's screen at the top of the app: the firmware itself (`buddy.wasm`) runs in the
     browser, fed the same lines as the buddy on the desk.
   - Each session's conversation, read from Claude Code's transcript when a phone asks for it,
     a page at a time, and then live while it's open on the phone.
2. **Talk.**
   - Messages show as sent, then taken.
   - Stop, at Claude's next step.
   - A notification when a long turn finishes, with quick replies.
   - Voice: dictation, and replies read aloud.
   - Photos into a session.
3. **Run the fleet.**
   - Start a session in a folder Claude Code has worked in (`claude --bg`), and resume one.
   - "What changed": the project's git diff.
   - Search, and a summary of what happened since you last looked.
4. **Harden.**
   - A passkey lock (Face ID or fingerprint). The Mac checks the passkey's signature on
     approvals.
   - The Mac checks that the relay serves the web app it expects, and holds back conversations if
     not.
   - Keep the Mac awake while agents work.
   - Sharing into Blip on Android, app shortcuts, and notes to the desk buddy.

Decided with it:
- Conversations on phones are off until turned on in the Mac's Phone Access menu. The bridge reads
  a transcript only for a paired phone that asks, and blanks well-known secrets (tokens, keys)
  before anything leaves the Mac.
- The phone keeps a conversation only while it's open: nothing is stored.
- Sessions can be started from the phone when that's turned on, only in folders Claude Code has
  already worked in, and never with permission prompts off.
- Claude's thinking shows folded away.
- The iPhone app gets none of this.

**Built (December 8), all four steps.** The bridge reads conversations (`conversation.js`), runs
`git` and `claude --bg` (`workspace.js`), checks passkeys (`passkey.js`) and the relay's web app
(`relay-check.js`). The web app has the chat (`chat.js`), the buddy's screen (`core/buddy.js`), new
sessions, search, the summary, pictures, the share sheet and the lock. The Mac's Phone Access menu
has the three switches. Measured against Claude Code 2.1.339 on this Mac:
- `claude --bg --permission-mode plan -- "<prompt>"` starts in about 4 seconds and prints
  `backgrounded · <short id>`. A prompt that starts with `-` arrives whole.
- In a folder that was never trusted, it refuses: "Workspace not trusted". The phone shows that.
- A message to the inbox is recorded as `origin: {kind: "peer", from: "phone"}`, wrapped in a
  preamble and a warning to Claude; the phone shows the message alone.
- Subagents' reports are recorded the same way, with `handback: true`; the phone shows them as a
  one-line note.
- `claude --bg --resume <id>` of a stopped session continues it under a new session id, with the
  whole conversation. The app follows the new one.
- `claude stop <short id>` ends a background session, and its entry leaves `~/.claude/sessions`.

A security review (December 8) found nothing of high severity, and seven things, all fixed:
- With a passkey, only "risky" approvals needed it, and "risky" missed edits, other tools and some
  ways to delete. Now every approval from a phone with a passkey needs it, and the risky rules
  are wider (edits outside the project or to settings, hooks and dotfiles count).
- Redaction missed some fields (a Grep pattern, a search query); now it covers every field.
- A phone could flood the Mac with heavy requests: now one at a time per phone, with limits.
- One-tap Allow on notifications covered files and other tools whose notification shows only a
  name: now commands, web addresses and searches only, and no buttons while locked.
- Any web page could pre-fill a message through the share target: now it's shown whole and used
  only on a tap.
- Pictures could land in a folder another user made (Linux's shared `/tmp`): now a folder of this
  user's own, checked, and capped.
- The stop hook, as an HTTP hook, let whatever answered on the bridge's port allow any tool call:
  now it's a command that can only ever print "stop".

**Later:**
- Try the web app on an Android phone.
- Build the native app in Xcode, and try it on a phone.
- Live Activities (native only).

## The short version

- **Your VS Code problem already has an official fix.**
  - Type `/remote-control` (or `/rc`) in the VS Code extension's prompt box. Or turn on **Enable
    Remote Control for all sessions** in the extension's settings (Claude Code v2.1.203 or later).
    That connects every new VS Code session to the Claude phone app.
  - Desktop connects new sessions on its own; VS Code doesn't until you turn that on. That is
    probably the difference you saw.
  - The limits:
    - It needs a claude.ai subscription (Pro, Max, Ultra, Team, Enterprise). API keys, Bedrock,
      Vertex and gateways get nothing.
    - While a session is connected, "the session transcript … is stored on Anthropic servers".
    - It covers Claude Code only.
    - It is a research preview with open reliability bugs: silent disconnects, sessions dropping
      after about 20 minutes idle.
- **So don't build another chat client for Claude.** Anthropic, OpenAI (Codex in the ChatGPT app)
  and Cursor now each have one for their own agent.
- **Build what nobody has:**
  - One place for every session you started yourself, in the terminal, VS Code or Desktop, and
    later from other agents.
  - Glanceable status, and one-tap answers to permission requests and questions.
  - End-to-end encryption, free to run.
  - The menu bar face and the desk buddy alongside.
- **Blip is already halfway there.** Its hooks see every session in every surface, which is
  exactly what the third-party tools lack (see below).

## What exists

| Product | What it does from the phone | Which sessions | Connection | Notes |
|---|---|---|---|---|
| [Anthropic Remote Control](https://code.claude.com/docs/en/remote-control) | Observe, approve, answer, send prompts; starts sessions in server mode | CLI, Desktop, VS Code, JetBrains; Claude Code only | Anthropic API, TLS, not end-to-end | Subscription only; transcript stored by Anthropic; preview |
| [Codex in the ChatGPT app](https://learn.chatgpt.com/docs/remote-connections) | All of it | Only computers running the ChatGPT desktop app, not the Codex CLI or IDE extension | OpenAI | Preview since May 2026 |
| [Cursor Remote Control](https://cursor.com/changelog/remote-control-local-agents) | Observe, send prompts | Cursor's own agents | not stated | Oct 2026 |
| [Happy](https://github.com/slopus/happy) | All of it | Only sessions started with `happy claude` / `happy codex`; VS Code requested, not done | Its relay, end-to-end encrypted, self-hostable | MIT, 25k stars; CLI in "maintenance mode" |
| [HAPI](https://github.com/tiann/hapi) | Observe, approve, prompt, start | Sessions it wraps | Own hub, Tailscale or Cloudflare Tunnel; end-to-end encrypted | AGPL |
| [Paseo](https://github.com/getpaseo/paseo) | Observe, prompt, start | Sessions its daemon starts | Optional relay, end-to-end encrypted | Apache-2.0, 27k stars |
| [CloudCLI (claudecodeui)](https://github.com/siteboon/claudecodeui) | Observe, prompt, start, resume | Starts its own; lists `~/.claude` | Self-hosted web, you bring the tunnel | AGPL |
| [Moshi](https://getmoshi.app/) | Full terminal, plus hook alerts | Sessions in tmux/Zellij | SSH/Mosh, Tailscale | Closed, has Live Activities and Watch |
| ntfy approvers ([1](https://github.com/yuuichieguchi/claude-remote-approver), [2](https://github.com/ssarnecki/claude-code-phone-notifications)) | Approve, answer | Any surface (hooks) | Public ntfy.sh, plain text | Tiny projects |
| tmux + Tailscale + an SSH app | A terminal | Only sessions inside tmux | SSH | DIY |

Every third-party tool either launches the session itself (a wrapper) or reaches only terminals
inside tmux. None of them controls a session you started yourself in the VS Code panel or Desktop.
The ntfy approvers do that for approvals, through hooks, but send your commands in plain text through
a public server. Also gone or going: Omnara dropped its mobile app, Dispatch is being retired, and
Conductor was bought by Meta and is winding down.

## What Claude Code lets an outside program do

Hooks in `~/.claude/settings.json` run the same way in the terminal, the VS Code extension and
Desktop's local sessions ([hooks](https://code.claude.com/docs/en/hooks),
[desktop](https://code.claude.com/docs/en/desktop#shared-configuration)).

| From the phone | How | Terminal | VS Code / Desktop |
|---|---|---|---|
| See every session | The hooks we already have, and transcripts | yes | yes |
| Approve or deny a tool | A synchronous `PermissionRequest` hook returns `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` (or `deny` with a `message`, `interrupt`). Default timeout 600 s, no documented maximum; on timeout the normal prompt carries on | yes, but it's unclear whether the dialog shows while the hook waits (an open issue measured "first answer wins"); **measure** | yes: "the hooks run alongside your host, and whichever decides first applies", so the desk and the phone race |
| Answer Claude's multiple-choice question | `allow` with `updatedInput` that repeats `questions` and adds `answers: {"<question>": "<label>"}` | yes | yes |
| Approve a plan (`ExitPlanMode`) | `allow` with `updatedInput` | yes (can't "clear context" as the dialog can) | yes |
| Send a new prompt to a running session | The session's inbox socket: hooks get `CLAUDE_CODE_MESSAGING_SOCKET` and `…_TOKEN` (v2.1.224+); an idle session starts a new turn, a busy one reads it between tool calls ([cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging)). Fallback: a `Stop` hook that returns `decision: "block"` with the text (at most 8 in a row) | yes | yes, *unverified* in practice |
| Start a session | `claude --bg --name … "prompt"` in a project folder, or the Agent SDK; it can be opened later in the terminal or VS Code | yes | opens there afterwards |
| Stop a session | Only cooperative: the next hook returns `continue: false`, or `deny` + `interrupt` during a prompt. No documented immediate interrupt | partly | partly |

Caveats to know before building:
- The inbox socket's message format is only partly documented. The auth line is
  `{"type":"auth","token":…}`, and the rest is read from the binary. Messages arrive labelled as
  coming from another session, and can never approve anything.
- Today our hooks are `async: true` and ignore the reply. The permission hook must become
  synchronous, and it must answer at once with nothing whenever no phone is paired or reachable, so
  Claude is never slowed down.
- `CLAUDE_CODE_BRIDGE_SESSION_ID` gives the official Remote Control session's ID, so the app can open
  that conversation in the Claude app for a full chat.

## How the phone reaches the Mac

| Option | Cost, 1 user | Cost, 10k users | End-to-end encryption | Push | Catch |
|---|---|---|---|---|---|
| **Cloudflare Worker + Durable Object relay** (recommended) | $0 | about $30/month (estimate); the free plan covers a few hundred users | yes, in the app | through APNs (below) | The project runs it, or each user deploys their own |
| Tailscale | $0 | $0 | yes (WireGuard) | none | VPN must be on on the phone; no alerts when the app is closed |
| Cloudflare Tunnel | $0 with your own domain | per user | no, TLS ends at Cloudflare | none | Puts the bridge on the internet |
| Supabase / Firebase | $0 | $600–1,500/month (estimate) | in the app | FCM | Expensive at scale |
| CloudKit | $0 | $0 | not under our control | silent pushes, a few per hour | Too slow for "needs you" |
| ntfy | $0 | paid tiers | no | yes | Alerts only |

The recommended design:
- The Mac's bridge keeps one outbound WebSocket to a Durable Object for its pairing. The phone
  connects to the same object.
- Durable Objects hibernate between messages and aren't billed for the idle time, and messages the
  relay sends out are free.
- Everything is encrypted end to end, so the relay only sees ciphertext and timing.
- The relay URL is a setting, with a **Deploy to Cloudflare** button for people who want their own.

**Push notifications** ("Claude needs you" while the app is closed):
- A native app needs Apple's paid developer program (**$99/year**), and the relay has to hold the
  push key. That is a reason to run one shared relay.
- *Unverified*: that a Cloudflare Worker can send APNs pushes over HTTP/2 (community reports say
  yes). Test this first. The fallback is a small Node push service.
- A home-screen web app (PWA) gets Web Push on iOS 16.4+ for free. But its notifications can't carry
  Approve/Deny buttons, and it gets no Live Activities or Watch.

## Security: this is remote code execution

A tap on the phone runs commands on the Mac, so:
- **Opt-in and visible.**
  - Remote control is off by default.
  - When it's on, the menu bar shows it, with a kill switch.
- **The relay is hostile.**
  - Pairing goes by QR code on the Mac: the relay address, a one-time secret and the Mac's key.
  - Every device has its own keys. On the iPhone they live in the Secure Enclave (P-256, which
    Node's `crypto` also speaks, so the bridge needs no new dependency).
  - Messages carry counters, and every approval is bound to the request's ID, a hash of the exact
    command and a short expiry.
  - The Mac accepts nothing unsigned or stale.
- **Risky actions need Face ID**: `rm -rf`, `sudo`, `curl | sh`, force pushes, free-text prompts,
  and "always allow".
- **Show the real command, not Claude's summary of it.**
- **Deny comes first among the notification buttons.** A Watch double tap fires the first one.
- **The Mac keeps limits and a record**: rate limits, an append-only audit log, and devices you can
  remove.
- **Live Activity updates sent by push can't be encrypted**: iOS reads their content itself. They
  show only counts, like "2 working · 1 needs you". Widgets are drawn on the phone from the app's own
  data, so they can show more.
- **The bridge's rule changes**:
  - Today it is "everything stays local".
  - It becomes "content leaves the Mac only encrypted, and only after you turn it on".
  - The rule changes in README, AGENTS.md and [02-bridge.md](02-bridge.md#security).

## What the app would be

- **One inbox.**
  - Every session from the terminal, VS Code and Desktop, with the same faces as the buddy.
  - Sessions that need you come first.
  - Later: Codex and Gemini, if their hooks allow it (*unverified*).
- **Answer in one tap.**
  - Approve or deny from the notification itself, with the real command shown.
  - Answer Claude's questions as buttons.
  - Approve a plan.
- **Prompt and start.**
  - Send a message to any session.
  - Start a session in a chosen project folder.
  - Stop one.
- **At a glance.**
  - A Live Activity or Dynamic Island while sessions work.
  - Approvals from the Apple Watch.
  - A widget.
- **Everything else keeps working.** The menu bar and the buddy show when an answer came from the
  phone, and the desk answers if the phone doesn't.
- **For the full conversation**, a button opens the official Remote Control session in the Claude
  app when there is one.
- **For everyone.** API-key, Bedrock and gateway users, and organizations whose policy rules out
  Remote Control.

## Plan

0. **Test the unknowns (an evening).**
   - In the terminal, does a held `PermissionRequest` hook hide the dialog or race it?
   - Does the inbox socket accept a message from the bridge, and how does Claude see it?
   - Can a Worker push to APNs?
   - Do the relay's keep-alive pings count as billed requests?
1. **Local first (a weekend, $0, no App Store).**
   - The bridge gains a control API: approve, deny, answer, prompt, stop.
   - The synchronous permission hook, with "away" mode and failing open.
   - A mobile page at `/m`, reachable from the phone through Tailscale Serve.
   - Web Push sent straight from the bridge.
2. **The relay (2–3 weekends).**
   - A Cloudflare Worker and Durable Object, QR pairing, end-to-end encryption.
   - The same page then works from anywhere.
3. **The native app ($99/year).**
   - Actionable notifications, Face ID, Live Activity, Watch, widgets.
   - TestFlight, then the App Store, with a demo mode for review.
4. **Later.** Other agents, the Deploy to Cloudflare button, a direct mode on the LAN or tailnet.

## Decisions (asked on 5 December; answers under Status, above)

1. **Web app first, or straight to a native app?** A native app means the $99/year Apple program.
2. **One shared relay that you run, or each user deploys their own?** Push needs a shared piece
   either way.
3. **Claude Code only at first, or other agents from the start?**
4. **The name.** "Claude" is Anthropic's trademark. A GitHub project can say "unofficial", but
   App Store review rejects names that use someone else's mark without permission (guideline 5.2).
   The iOS app may need its own name, or Anthropic's permission.
