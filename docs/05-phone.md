# Phone access: Blip on your phone

Blip's phone app shows every Claude Code session on your Macs: the ones in the terminal, in
VS Code and in the desktop app. From the phone you can:

- allow or deny a command, with the real command on screen;
- answer Claude's multiple-choice questions;
- approve a plan, or send it back with a note;
- send a message to any session;
- stop a session.

With **conversations on phones** turned on, on the Mac, the web app also:

- shows each session's conversation, live: your prompts, Claude's replies, the commands it ran
  and their output, the files it edited;
- shows what changed in the session's folder, from `git`;
- shows the session's project files, read-only: folders, text and code, Markdown, pictures;
- sends a picture from the phone into a session;
- searches past conversations, and sums up what happened while you were away;
- starts a new session, or picks up an old one, in a folder Claude Code has worked in (a second
  switch);
- tells you when a long task finishes, with your quick replies on the notification.

At the top of its home screen, it shows the buddy's own screen: the buddy's firmware, running in
the phone, drawing what the one on your desk shows (or would show).

It works from anywhere, through a small relay you run for free on Cloudflare. The relay only
carries end-to-end encrypted messages.

There are two phone apps. Both speak the same protocol, through the same relay:

- **The web app**, the main one. The relay serves it at its own address. Add it to the Home
  Screen of an iPhone or an Android phone, and it opens like an app and gets notifications. No App
  Store, no Xcode. Its code is in [relay/app](../relay/app).
- **Agent Buddy**, a native iPhone app ([ios/README.md](../ios/README.md)), which you build
  yourself with Xcode. Its key lives in the Secure Enclave, it asks for Face ID, and its code
  doesn't come from the relay. It works as before, but gets no new features for now.

Phone access is off until you turn it on.

```
 Claude Code ──hooks──▶ bridge (Mac) ◀──wss──▶ relay (Cloudflare) ◀──wss──▶ Blip on the phone
 (terminal, VS Code,      remote.js            one Durable Object          the web app (the relay
  desktop app)            e2e.js               per Mac, sees ciphertext    serves it), or Agent Buddy
```

## What it can and can't do

| From the phone | How | Notes |
|---|---|---|
| See every session | The hooks the bridge already has | Every surface, including VS Code and the desktop app |
| Allow or deny a tool | A `PermissionRequest` HTTP hook that the bridge holds open until the phone answers | Claude Code shows its own dialog at the same time. Whichever answer comes first wins (measured in the terminal on 2.1.337; the docs say the same for VS Code and the desktop app). When you answer at the desk, the phone's card goes away, and a notification for it says "Answered at your Mac" (below) |
| Allow, and don't ask again | `updatedPermissions` from Claude Code's own suggestions | The phone spells out each rule ("Allow Bash(npm test:*) in this project, for you"), and only those it shows are applied. Needs Face ID (iPhone app) or a second tap to confirm (web app), and the passkey when the phone has one |
| Deny and stop Claude | `deny` with `interrupt: true` | |
| Answer a question | `allow` with `updatedInput.answers` | Multi-select answers are joined with ", " |
| Approve a plan | `allow` on `ExitPlanMode`; with **Approve and accept edits**, also `setMode` `acceptEdits` for the session | As in the terminal: **Approve** leaves Claude asking before edits, **Approve and accept edits** lets it edit without asking (it still asks before commands), **Keep planning** denies with your note. No other mode can be chosen. Measured on 2.1.339 |
| Send a message | The session's inbox socket (cross-session messaging, Claude Code 2.1.224+) | An idle session starts a turn; a busy one reads it at its next step |
| Stop a session | A background session: `claude stop`. Any other: a request it's waiting on is denied with `interrupt`; a busy one gets a message asking it to stop, and the next permission request it makes is denied and interrupted. With the optional stop hook, its next tool call is refused and the turn ends | Without the stop hook, a session that needs no permission keeps going until it reads the message |
| See the conversation | The session's transcript, read on the Mac when the phone asks (`conversation.js`) | Needs **See Conversations**. Thinking shows only where the transcript has its text |
| What changed | `git status` and `git diff` in the session's folder (`workspace.js`) | Needs **See Conversations**. Hooks, pagers and the fsmonitor are off for these runs |
| See the project's files | A folder at a time, a file at a time, read on the Mac when the phone asks (`files.js`) | Needs **See Conversations**. Read-only, in the project folder only. Files that may hold secrets are listed with a lock and never sent. Text up to 200 KB, pictures up to 2 MB (a bigger one is made smaller on a Mac with `sips`) |
| Send a picture | Saved on the Mac (a private temporary folder, deleted after a day), then the session is told where | At most 6 MB; JPEG, PNG, WebP or GIF only. The app turns it into a JPEG of at most 1600 pixels first, which also drops its location data |
| Start a session | `claude --bg` in the folder, with "ask first", "accept edits" or "plan first" | Needs **Start Sessions**, and the passkey when the phone has one. Never with permissions skipped. Only in a folder Claude Code has worked in, and has been trusted in (Claude Code refuses others). 6 per 10 minutes |
| Pick a session up again | `claude --bg --resume <id>` | The same as starting one. Not while it's still open |
| Change the buddy's screen | `{"t":"show","mode":"clock"}`, or `{"t":"show","minutes":25}` for a timer: the panel's screens and timer | The screen button under the buddy on the home screen: Auto, Claude, Sessions, Clock, Today, Usage, a note, and a timer of 5, 15, 25 or 50 minutes (or Stop). The buddy on the desk and the one on the phone both change. 60 per 10 minutes; no passkey, it only changes what's shown |
| Away mode | `{"t":"away","on":true}`: the bridge answers Claude for you ([away mode](02-bridge.md#away-mode)) | **Away** on the home screen, and **I'm back**. While it's on, nothing comes to the phone to answer: each request gets a "no" with a note to carry on without you, and requests already waiting get the same. The card's **What happened** lists them. No passkey: it can only say no |
| "Finished" and usage notifications | The bridge's own `Stop` hook; the plan figures | A turn of a minute or more, or one you started from the phone, while the app isn't on screen. The reply is in the notification only with **See Conversations** on |

Limits:
- **A message from the phone is a message from "another session".**
  - Claude is told that another Claude session sent it, and treats it as a teammate's request.
  - It can't approve anything.
  - In a session that bypasses permission prompts, Claude Code holds it for your approval at the
    desk ([cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging)).
- **No background connection.** The app connects while it is open. While it is closed, push
  notifications cover requests. For a short command that isn't risky, a notification has Allow and
  Deny buttons, and the app connects just long enough to answer: in the iPhone app, and in the web
  app on Android and on computers. On an iPhone, the web app's notifications have no buttons
  (Safari doesn't offer them): tap one to open the request.
- **A request waits up to 12 hours**, while the Mac is awake and Blip runs. After that Claude Code's
  dialog on the Mac is the only way to answer. See [How long a request waits](#how-long-a-request-waits).
- **Answered at the desk.** In the terminal, Claude Code drops the hook's request at once. The VS
  Code extension and the desktop app leave it open until the hook's timeout (measured when that was
  ten minutes: plans and questions answered at the Mac stayed on the phone for all of it), so the
  bridge also watches what follows. The request names no tool call, but the `PreToolUse` just before it does, with the
  same tool and input. An approval brings `PostToolUse` for that call; a denial brings no hook, but
  the transcript gets the call's result within a second (the bridge reads only tool call IDs
  there). The turn ending or a new prompt settles the rest, and so does Claude Code's list of
  sessions, which says `waiting` while a dialog is open: once it has said so and then no longer does,
  for two looks 5 seconds apart, the dialog is gone. Then the card goes, and phones that got
  a notification get a sealed `settled` push that replaces it with "Answered at your Mac" (or "on
  another phone"), quietly and with no buttons. A push must show something, so this is replaced
  rather than removed; the app closes it when it next opens.
- **A session without the approval hook is answered at the Mac.** Claude Code runs both of Blip's
  hooks for each request. When a request reaches the bridge only through the reporting hook, the
  session is marked (`macOnly`), and the phone shows it as **at the Mac**, with how to fix it.

## Set it up

**The short way:** `./install.sh --phone`, in the folder you installed Blip from. It does steps 1 to 3
and goes on to pairing, and asks before it puts anything on your Cloudflare account. Your part is
the phone: steps 4 to 6. The same command again pairs another phone. It needs Node 22.12 or later.

Step by step:

1. **Deploy the relay** (once, free): [relay/README.md](../relay/README.md#deploy). You get an address
   like `https://blip-relay.<you>.workers.dev`. It serves the web app too. (A relay from before
   December 2026 is called `agent-buddy-relay`, and keeps that name:
   [updating](../relay/README.md#updating).)
2. **Update the hooks**: `./install.sh --hooks`, or `node bridge/install-hooks.js`. This adds the
   approval hook. `node bridge/install-hooks.js --check` says whether you have it. Without it no
   approval reaches a phone. The menu bar app checks at start, and then **Phone Access** offers
   **Let Phones Answer Approvals…**, which runs the installer after you say yes. With hooks from a
   version that gave phones ten minutes, it offers **Let Them Wait Up to 12 Hours…** instead. Start
   open sessions again afterwards if their requests don't reach the phone, or still run out early.
   (A terminal session on Claude Code 2.1.339 took up the new hook without that.)
3. **Turn it on.** In the menu bar, choose Blip → **Phone Access** → **Turn On Phone
   Access**, and give it the relay's address. Without the app: `./install.sh --phone --relay https://…`,
   or `node bridge/pair.js --relay wss://…`, which does this step and pairs a phone
   ([without the app](#without-the-app)).
   Under **What Phones Can Do**, the same menu has three more switches, all off at first:
   - **See Conversations**: the conversations, what changed, the project's files, pictures, search and the summary;
   - **Start Sessions**: new sessions, and old ones picked up again;
   - **Keep This Mac Awake While Claude Works**: `caffeinate -i` while any session works, so the
     Mac doesn't sleep under a long task (macOS only).

   Without the app: `./install.sh --conversations` and `./install.sh --start-sessions` for the first
   two, and `--no-conversations` and `--no-start-sessions` to turn them off again.
4. **Put the app on your phone.** Open the relay's address on the phone,
   `https://blip-relay.<you>.workers.dev`. The Mac's pairing window (next step) shows it
   as a QR code for the camera too. Then add it to the Home Screen, and open Blip from there:
   - **iPhone:** in Safari, Share → **Add to Home Screen**. Notifications need iOS 16.4 or later.
   - **Android:** **Install** in the app, or Chrome's menu → **Add to Home screen**.

   Or build the native iPhone app instead: [ios/README.md](../ios/README.md). It needs Xcode, and
   the Apple Developer Program for push notifications.
5. **Pair.** On the Mac, choose **Phone Access → Pair a Phone…**. Then, in the app, tap **Scan the
   code** and scan the big code. The Mac asks **Pair this phone?**, with the phone's name and six
   digits. The phone shows six digits too. If they're the same, choose **Pair**.
   - Until you do, the phone gets nothing and can do nothing. Blip waits 5 minutes for your answer;
     **Don't Pair**, closing the window and no answer are all a no.
   - The code works once, for 10 minutes.
   - **Copy Link** gives the same thing as an `agentbuddy://pair/…` link, to paste into the app.
   - On an iPhone, pair in the Home Screen app, not in Safari. The Home Screen app keeps its own
     storage, so a key made in Safari stays in Safari, and only the Home Screen app gets
     notifications.
   - Each Mac is paired separately, and the app shows all of them in one list. The web app pairs
     only with Macs that use the relay it came from.
6. **Turn on notifications.** The web app offers it right after pairing, and in Settings.

To remove a phone, choose **Phone Access → Phones → Remove…** on the Mac. To stop everything,
choose **Turn Off Phone Access**. Any request still waiting is released to the desk at once.

### Without the app

On Linux, or on a Mac without the menu bar app, pair from a terminal, as the user who runs the
bridge:

```bash
node bridge/pair.js --relay wss://blip-relay.<you>.workers.dev   # the first time
node bridge/pair.js                                                     # after that
```

It shows the app's address as a QR code, then the pairing code. Once a phone has scanned it, it
shows the phone's name and the six digits, and asks. Only `y` or `yes` is a yes; Return, Ctrl-C and
no answer in 5 minutes are a no. The pairing code needs a window of about 75 by 40 characters;
in a smaller one it waits until you enlarge it. `--link` prints the link to paste instead. The link
is as good as the code: whoever has it can ask to pair.

It finds an installed bridge, or one run by hand from this folder. For any other, say which:
`BUDDY_PORT`, and `BUDDY_STATE_FILE` for its state file.

The rest of the Phone Access menu:

```bash
node bridge/pair.js --set '{"conversations":true}'   # or startSessions, or keepAwake; false turns it off
node bridge/pair.js --set '{"enabled":false}'        # phone access off
curl -s http://127.0.0.1:7337/api/remote             # the phones ("devices"), each with its id
node bridge/pair.js --remove <id>                    # remove one
```

Each of these sends the bridge its [local key](#the-local-key), and only after the bridge has proved
that it has the key too. Write your own `curl` with the key, and you skip that check.

### The stop hook

**Optional.** To stop any session from the phone at its very next step, not only
the background ones or those waiting on you, add a hook that asks the bridge before each tool call:
`node bridge/install-hooks.js --stop-hook` (and `--no-stop-hook` to take it out again). It's a
command with a 5 second timeout: `curl` asks the bridge, and only when the bridge says `stop` does
the command print its one fixed answer, which ends the turn. So it blocks only a session that a
phone asked to stop in the last 10 minutes, once, and nothing listening on the bridge's port can
use it to allow or change a tool call. When the bridge isn't running, Claude Code carries on as
if it weren't there. It adds a few milliseconds to each tool call.

## How long a request waits

**Up to 12 hours** (11 h 59 min: the bridge lets go a minute before Claude Code would). The limit
is the approval hook's `timeout` in `~/.claude/settings.json`, and the hook's address tells the bridge
the same number, `/hook/permission?wait=43200`. `bridge/waits.js` has it once, for both. Claude Code
names no maximum for a hook's timeout ([hooks](https://code.claude.com/docs/en/hooks)): 600 seconds is
only its default.

**Why 12.** It covers an evening and a night. Nothing we measured changed with the length of the wait:
one local connection stays open, with nothing sent on it. But the longest wait we have measured is
70 minutes, so the rest of the 12 hours is what the settings say, not what we have seen. Measured with
Claude Code 2.1.339 on macOS, each answered from a paired (scripted) phone:

| Waited | What | Claude Code |
|---|---|---|
| 15 min | an approval, and a question | in a terminal |
| 51 min | an approval, with the hook as the installer writes it | in a terminal |
| 65 min | an approval, and a question | in a terminal |
| 70 min | an approval | driven over the protocol the VS Code extension uses (not the extension itself) |

Every answer reached Claude Code, which carried on within about a second. In the 65 and 70 minute
waits the phone was away for the last 48 minutes, until it answered, and the hook's connection was the
same one throughout, with not a byte on it after the request. All but the 51 minute one ran on a copy of the bridge made to
hold longer, before the limit was chosen.

A request gets less than 12 hours when:
- **the hook is from an earlier version of Blip:** ten minutes (590 seconds). `node
  bridge/install-hooks.js --check` says so (exit 4, or 5 when away mode's hook is missing too), the
  bridge writes it in its log, and the menu bar app offers the update;
- **nobody is at the Mac's end:** `claude -p`, or a program that runs Claude Code. `claude -p` shows no
  dialog and does nothing until the hook answers (measured on 2.1.339), so it still gets ten minutes,
  not a night. The bridge tells them by the `sdk-…` entrypoint in Claude Code's list of sessions;
- **a hundred are waiting already:** the next one is answered at the Mac only.

**What ends it early, and what the phone shows then:**

| What happens | The request | On the phone |
|---|---|---|
| Answered at the Mac | Settled by whichever answer came first | The card goes. Its notification says "Answered at your Mac" |
| The relay or the internet goes away | Keeps waiting, and so does one asked meanwhile | "Asleep or offline", and no card, since it couldn't be answered. When the link is back: what still waits, with a notification for what was asked meanwhile |
| The link dies without a word (another network, the Mac slept) | Keeps waiting | The bridge notices within a minute and a half, when the relay's `pong` stays out, and connects again (measured with the relay frozen: 65 seconds) |
| The bridge stops or starts again | Can no longer be answered from a phone: Claude Code's connection went with the bridge, and it asks only once. Its dialog on the Mac carries on | The card goes, its notification says so, and the session shows **at the Mac**, with the reason |
| It runs out | No decision: the dialog on the Mac carries on | The same |
| The Mac sleeps | Not tested. The phone can't reach a sleeping Mac | "Asleep or offline". **Keep This Mac Awake While Claude Works** counts a request that waits on a phone as work |

For the notifications, the bridge keeps a note of what it told phones is waiting (the request's ID,
the session and the title, not the command) in `remote-waiting.json`, next to `remote.json`, mode
0600. The file is there only while something waits. The relay asks the push services to keep every
notification for 12 hours, for a phone that's off or out of reach. It isn't told which ones are
requests, or how long one has left: that is inside the seal, and the phone goes by it.

**Many at once.** With 99 requests held, each writing a 20 KB file, the bridge took 23 MB more memory
and 0.15% of a core. One message to a phone has to stay under the relay's 256 KB, so past about 110 KB
of requests the rest come with their start only (`trimmed`). One whose command, plan or question is cut
like that can't be allowed from the phone until others are answered and it comes whole.

**The reminder.** When nobody has answered for 15 minutes, the web app gets one more notification:

> **api · Run a command**
> git push origin main
> Still waiting, 15 min now. I have started a web.

- It takes the first one's place: the same request, the same buttons under the same rules, with the
  command first and Blip's line after it. The browser is asked to alert again, which Android and
  Chromium need to be told.
- Once per request, and once for everything a session asks at the same time. Never a second one.
- Not to a phone that has Blip on its screen, or that has **A reminder after 15 minutes** turned off (in
  Settings, on by default; it's kept per phone). If the relay can't be reached at that moment, it goes
  within a minute of the link coming back, if the request still waits.
- It's sealed like the first one: Apple, Google and the relay can't read it.
- The native iPhone app doesn't get it.

## API keys and gateways

Blip doesn't use Claude Code's login, and works the same without a claude.ai account. It needs hooks,
transcripts, and Claude Code's list of sessions and inboxes, and those are there whatever Claude Code
signs in with. Measured with Claude Code 2.1.339 in a terminal on macOS, against a stand-in for the API
on the same machine (nothing went to Anthropic), in three setups: an API key alone
(`ANTHROPIC_API_KEY`), an API key with another address (`ANTHROPIC_BASE_URL`), and a gateway's token
(`ANTHROPIC_AUTH_TOKEN` with `ANTHROPIC_BASE_URL`). In each, from the phone: a command allowed, one denied
with a note, a question answered, a plan approved, the conversation read and followed live, a message
sent to the session, and a session started, answered and stopped. Not tested: Amazon Bedrock,
Google Vertex AI, Microsoft Foundry, and any particular gateway product.

Two things differ:
- **Sessions started from the phone** run with what the bridge can see, and the menu bar app and a
  service don't see what your shell profile exports. If the key or the gateway is set only there, the new
  session says "Not logged in". Put it in the `env` block of `~/.claude/settings.json` instead
  (measured
  with a gateway's address and token: that works).
- **Plan usage** stays empty: an API key has no plan limits. The token counts work.

## Security

This is remote control of your Mac, so:

- **Off by default.**
  - Turning it on asks first.
  - The menu shows **Phone Access (On)**, and how many phones are connected.
- **The relay can't read the messages.**
  - It sees when the Mac and the phones connect, how much they send, and the push tokens (for the
    web app, the browser's push address). It doesn't see which request a push is about, or what
    kind it is.
  - It never sees a session, a command, a prompt or an answer.
  - It can drop messages, but can't read, forge or replay them.
  - It does serve the web app's code, which is a reason to trust it more than the above: see
    [the web app](#the-web-app) below.
- **Pairing takes a QR code and a yes.** The code is shown on the Mac, and holds:
  - the relay's address;
  - the room's secret (to get into the relay room at all);
  - the Mac's public key;
  - a one-time pairing secret.

  A phone that proves it knows the pairing secret, and holds the private key it presented, may ask.
  It becomes a device only when someone at the Mac says yes ([below](#a-yes-at-the-computer)). The
  code works once, for 10 minutes. Closing the window cancels it, and so does making a new one.
- **Compare the six digits.** Each end works them out from the two keys. If someone else saw the QR
  code and scanned it first, the Mac asks about their phone, with their digits, and yours says the
  code was already used: choose **Don't Pair**, and make a new code.
- **Changing phone access takes the [local key](#the-local-key)**, which only your user can read.
- **Keys.**
  - Each phone makes its own P-256 key for each Mac. In the iPhone app it lives in the Secure
    Enclave and never leaves it. In the web app it's a WebCrypto key made non-extractable, kept in
    the browser's storage for the app ([below](#the-web-app)).
  - The Mac's key is in `remote.json`, next to the bridge's `state.json`, mode 0600.
- **Every connection** starts with a fresh handshake ([below](#the-protocol)). That gives forward
  secrecy and mutual authentication. Messages are numbered, and anything out of order ends the
  session.
- **Approvals are bound to a request.**
  - The phone answers a random request ID.
  - The bridge maps that ID to the one held hook connection.
  - An ID that was already answered is refused.
- **What you see is what runs.**
  - The phone shows the real command or file, not Claude's summary of it.
  - Lines wrap, so nothing hides off to the side.
  - A command longer than its box must be opened in full before Allow appears.
  - A command too long to send (over 20,000 characters) can only be denied from the phone. The
    bridge refuses to allow it.
  - A file preview cut short says so, and allowing it then needs Face ID (or, in the web app, a
    second tap).
  - Invisible characters (bidi controls, zero-width characters, control characters) are spelled
    out, like `⟨U+202E⟩`, and make the request risky.
- **Face ID, and asking twice.** The iPhone app asks for Face ID before:
  - allowing a risky command;
  - "don't ask again".

  Its settings add "every approval" and "messages". The web app shows the command again and asks you
  to confirm, for the same two, and for every approval with **Confirm every approval** on. With
  **Lock Blip with a passkey** on, every approval also needs Face ID, a fingerprint or the phone's
  code, and the Mac checks it ([the passkey](#the-passkey)). The bridge flags these commands as risky:
  - `rm -rf` and `sudo`;
  - piping a download into a shell;
  - force-pushes and `git reset --hard`;
  - disk tools;
  - `chmod 777`;
  - publishing a package;
  - `terraform apply`, `kubectl delete` and `DROP TABLE`.

- **Notifications.**
  - A notification offers Allow only for a command, a web address or a search that isn't risky and
    fits in it whole. Never for a file or another tool, whose notification shows only a name, and
    never from a phone locked with a passkey. Otherwise it offers Deny and Open.
  - The web app is stricter: one line of 40 characters at most. Android's pop-up and the desktop
    browsers show the buttons next to a message cut to a line or two.
  - Questions and plans offer Open.
  - With "Face ID for every approval" (or the web app's "Confirm every approval"), Allow is never
    on a notification. On a notification, Allow only needs the phone unlocked.
  - The buttons, and the request they act on, come from inside the sealed payload, never from
    what the relay sends. A notification for a request that has run out has no buttons.
  - Deny comes first.
- **A record.** Every phone that asked to pair, your answer, and every decision and message is
  appended to `remote-log.jsonl` next to `remote.json`. Commands are cut to 300 characters there,
  and message text is not logged, only its length.
- **Limits.** At most 20 messages (and pictures) per phone per 10 minutes, and at most 30 pushes a
  minute per relay room (both kinds together). With conversations on: what reads transcripts, runs
  `git` or starts `claude` runs one request at a time per phone, with 16 at most waiting; 120 diffs,
  searches, summaries, folders and files, 6 new sessions and 20 notes on the buddy per phone per 10
  minutes.
- **Relay credentials.** Knowing the room's secret gets you to the room's door, not in.
  - The relay remembers the first credential that the Mac, and each phone ID, show it. After that
    it refuses any other for that name. So a removed phone, or anyone who once saw a QR code,
    can't push the Mac or a paired phone off the relay.
  - When you remove a phone, the Mac asks the relay to block that phone's ID too.
  - The Mac's credential comes from its private key, and each phone's from the key it shares with
    the Mac.

### A yes at the computer

A phone that has scanned the code waits. The Mac app asks about it (or `pair.js`, in a terminal).
Until the yes:

- It gets nothing: no sessions, no requests, no notification. The bridge tells it the Mac's name and
  how long it will wait for you, and the phone shows its six digits and what to do at the computer.
- It can do nothing: every request it sends is refused.
- It isn't stored. The bridge keeps it in memory only.

What ends the wait:

| | |
|---|---|
| **Yes** | The phone is saved as a device and gets the sessions. If its connection had dropped, it finds itself paired when it comes back |
| **No** | It's turned away, and the relay blocks its ID. To try again it needs a new code, and makes a new key |
| **5 minutes** without an answer | Turned away. To try again: a new code |
| **A second phone**, with the same code | Told that the code was used. The first one goes on waiting |
| **A new code** on the Mac | The phone that waited with the old one is turned away. One waits at a time |
| **Phone access off**, or another relay | Turned away |
| **The bridge restarts** | It forgets the waiting phone and any open code, and the phone is told to start over. Paired phones stay paired |

A phone that drops off while it waits (its screen locks on the way to the Mac) can come back and
wait on; its 5 minutes don't start again. In `remote-log.jsonl`, `pairing-asked` is a phone asking,
`paired` a yes, and `pairing-refused` the rest, with the reason (a restart leaves no line).

Phones paired before this version stay paired.

### The local key

The bridge listens on 127.0.0.1, and that address isn't yours alone: any program, and any other user
of the computer, can reach it. So a request that changes phone access (any `POST` to `/api/remote`
or below it) must carry the key in `control.key`, next to the bridge's `state.json`. Without it the
answer is 403, and nothing changes.

- The key is 32 random bytes. The bridge makes it when there's none, with mode 0600: only your user
  can read it. If it can't write the file, it refuses every change.
- The menu bar app and `pair.js` read it there. To change it, delete the file and restart the bridge.
- **They make the bridge prove itself first.** While Blip is off, any program, another user's too,
  can listen on its port, and whatever asked for a change would hand it the key. So before each
  request that carries the key, they send a fresh random nonce to `GET /api/remote/proof`, and only
  something that has the key can answer it: HMAC-SHA256 with the key, over `blip-proof:` and the
  nonce. Without the right answer they send nothing, and say that something other than your Blip
  answers there. The answer tells nothing about the key, and an answer heard once is no good for the
  next nonce.

**What it stops:** another user of this computer, and a program that can reach the port but not your
files (a sandboxed app, a container), from setting the relay, turning a switch on, opening a pairing
code, saying yes to a phone, or removing one.

**What it doesn't stop:**

- **A program running as you.** It can read `control.key`, and say yes to its own phone. It could as
  well change Blip's own files, or `~/.claude/settings.json`. macOS and Linux give your programs
  your files, and no key in a file changes that.
- **Reading.** `GET /api/state`, `/api/events`, `/api/remote` and the control panel need no key, so
  any user of this computer can read what they show: session names, each session's last prompt
  (unless you turned prompts off), commands, file names, usage, the relay's address and the names of
  your phones. Not a conversation, and not a pairing code.
- **The rest of the API.** Any user of this computer can still send the bridge events, change what
  the buddy shows, or switch away mode. A made-up event shows up as a session, and a made-up approval
  request can reach your phone; your answer goes to whoever made it up, not to Claude Code.
- **A go-between.** A program that can reach your bridge can ask it for a proof, and pass the
  answer on as its own. The proof doesn't say which address it came from, so a program that sits on
  another address, and asks your bridge for each answer, gets the key from whatever trusts it.
  While the bridge listens on `127.0.0.1:7337`, nobody else can listen there (measured on macOS 27:
  a second program, even as the same user and with `SO_REUSEADDR` and `SO_REUSEPORT`, couldn't; one
  on `0.0.0.0` could, but got nothing for `127.0.0.1`). So it takes one of these:
  - a caller pointed at another port, while your bridge runs: for example a second bridge of yours
    with `BUDDY_PORT`, and `pair.js` run without it, at a port somebody else took;
  - a caller that says `localhost`, which may mean `::1`, where another program can listen beside
    the bridge. The app and `pair.js` say `127.0.0.1`. Do the same in anything you write.
- **The moment in between.** The proof is asked for just before each request with the key, not on
  the same connection. A program that took the port in the milliseconds between the two would get
  the key. It would have to stop your bridge first, and another user can't.
- **Older ones.** A bridge from before the proof has no answer, so the app and `pair.js` don't send
  it the key: they say something else answers, and that an older Blip is one of the reasons. Update
  the bridge (`./install.sh`, or `make app`). An older app or `pair.js` doesn't ask for proof at
  all, and sends the key as before.

If you share the computer with people you don't trust, phone access isn't for that computer.

### Conversations on phones

Showing conversations means message content leaves the Mac, so it's a switch of its own,
off until you turn it on.

- **Read on demand, kept nowhere.** The bridge reads a page of the transcript when a phone asks,
  turns it into items, seals it for that phone, and forgets it. Nothing is cached, on the Mac, at
  the relay, or in the app's storage: the app holds the conversation only while it's open.
- **Only transcripts.** The phone names a session; the bridge finds its transcript itself, under
  `~/.claude/projects`, from a session ID that must be a UUID. A phone can't name a file.
- **Secrets are hidden first.** Before an item leaves, `redact()` goes over every text in it and
  blanks private keys (with or without their BEGIN line), tokens and keys of the well-known kinds
  (GitHub, GitLab, Anthropic, OpenAI, AWS, Slack, Google, Stripe, npm, JWTs, `Bearer` and `Basic`
  credentials), passwords in URLs, and `KEY=value` lines whose name says secret, token, password or
  key. It's a net, not a guarantee: a password in plain words looks like any other word.
- **What changed** runs `git status` and `git diff` in the session's own folder, with hooks, the
  pager and the fsmonitor turned off, and the diff goes through `redact()` too, before it's cut.
  The session's folder is the one it started in (Claude Code's list of open sessions, or the
  transcript's first record), not wherever a `cd` took it last (`/tmp`, a scratch folder, another
  repository), with two exceptions. When the current folder is in the same repository (the same
  `git rev-parse --git-common-dir`, as a real path) but another worktree of it, as after
  `EnterWorktree` or a `cd` into `.claude/worktrees/x`, it's that worktree's top folder. And when
  the start folder isn't a repository and the current one is, it's the current one. Resuming a
  session from a phone always runs in the folder it started in. When there's nothing to compare, the phone
  says why: no such folder any more, not a repository (git's own words, and only those), git taking
  too long, git missing, the Mac refusing the folder, or the first line git wrote.
- **Pictures** are checked to be pictures by their first bytes, and saved in a folder of the Mac's
  temporary space that only you can open (`blip-photos-<your user id>`), for a day, 200 MB at most.
- **The project's files** (`files.js`) are read-only, and come from the same project folder as what
  changed. Nothing on the phone can write, rename or delete a file, and no path from a phone reaches
  a shell.
  - **Inside the project folder only.** A phone sends a path relative to it: names joined by `/`.
    An absolute path, `.` and `..` are refused before anything is looked up. The path's real path
    (links followed) must be inside the folder's real path. A link that leads out is listed as a
    link, with no word of where it leads, and never followed; one that leads inside says to a file
    or a folder.
  - **Never `.git`.** It isn't listed, and nothing in it is read.
  - **Locked, never sent.** What may hold secrets is listed with a lock ("may hold secrets: open it
    on the Mac"), and refused if a phone asks for it, by name or through a link to it: `.env` and
    its kind (`.env.local`, `prod.env`), keys and certificates (`*.pem`, `*.key`, `*.p12`, `*.pfx`,
    `*.p8`, `*.jks`, `*.keystore`, `*.ppk`), `id_rsa`, `id_ed25519` and the other SSH keys,
    `.netrc`, `.npmrc`, `.pypirc`, `.pgpass`, `.git-credentials`, `.htpasswd`, `.dockercfg`,
    `.vault-token`, `.s3cfg`, `.boto`, `.my.cnf`, `.terraformrc`, `credentials*`, `client_secret*`,
    a service account's key, `kubeconfig`, `*.keychain*`, `*.kdbx`, Terraform state and variables,
    `secret.*` and `secrets.*`, and everything in `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`,
    `.azure` and `.password-store`. Blip's own files (its state, `remote.json`, the log, the local
    key) are locked wherever they are, by their real path.
  - **Text** is known by its bytes (no NUL, few control characters). It goes through `redact()`,
    then is cut at 200 KB, at the end of a line: a cut can't leave half a secret showing. UTF-8, or
    UTF-16 with its mark; anything else is read as Windows-1252, and the app says so.
  - **Pictures** are known by their first bytes: PNG, JPEG, GIF and WebP, nothing else. Up to 1 MB
    and 16 megapixels, one goes as it is. A bigger one is made smaller on a Mac, to 1600 pixels a
    side, by `/usr/bin/sips`, run directly (never through a shell) with fixed arguments, the
    picture's real path and an output file in a new folder of the Mac's temporary space that only
    you can open, deleted at once. Without `sips` (Linux), a picture up to 2 MB goes as it is, and a
    bigger one isn't sent. An SVG is text: the app shows its source and never draws it.
  - **Anything else** (a PDF, an archive, a program): its name, size, age and what kind of file it
    is, from its first bytes. None of its content.
  - **Caps.** A folder shows its first 400 entries (folders first); a filter looks through all of
    them, on the Mac. A file goes in parts of 96 KB, which the Mac keeps for 3 minutes for the
    phone that asked, and reads once. Folders and files count toward the 120 reads a phone may make
    in 10 minutes, with diffs, searches and summaries.
  - **Not in your home folder.** A session whose folder is your home folder, or above it, shows no
    files at all.
  - **Not logged.** Like reading a conversation, reading a file isn't written to
    `remote-log.jsonl`.

  What this doesn't stop:
  - **Locks go by name.** A secret in `config.json` or `notes.txt` isn't locked: only `redact()`
    stands in front of it, and it's a net, not a guarantee. Keep secrets in files named like
    secrets, or out of the project folder.
  - **A changed web app** (from whoever controls the relay's Cloudflare account) could read any
    file a phone can: everything not locked in the project folder of every open session. The relay
    check holds files back with conversations when the relay serves another app.
  - **Something already on the Mac.** A program that swaps a file for a link between Blip's check
    and its read could get one file read outside the project. Blip opens the file without following
    links and checks it's the one it looked at, which closes this for text; `sips` reads by path, so
    a picture still has the small window. A hard link in the project to a file elsewhere is that
    file, under the link's name. Either takes a program already running as you on the Mac, which
    could read the file itself.
- **Markdown becomes elements, never HTML.** Claude's replies are Markdown. The app turns them into
  elements with text nodes (`chat.js`): headings, lists, tables, code, bold, italics, links. A
  link opens only if it's `http` or `https`, in a new tab, without a referrer.
- **Search and the summary** read the transcripts of the last 30 days and 7 days, on the Mac, with
  a time limit, and send back short snippets, redacted.
- Turning the switch off ends every live view at once.

### Starting sessions

- A second switch, off at first.
- Only in a folder that Claude Code has worked in on this Mac (a transcript says so). The phone
  picks from that list; any other folder is refused.
- With "ask first" (`manual`), "accept edits" or "plan first". Never `bypassPermissions`, and the
  prompt goes after `--`, so it can't be read as an option.
- At most 6 a phone per 10 minutes. Each one is in `remote-log.jsonl`, with the folder and the
  prompt's length.
- They run in the background: `claude agents` lists them on the Mac.

### The passkey

The web app can lock itself with a passkey: Face ID, a fingerprint, or the phone's code. The
phone keeps the private half; the Mac keeps the public half with the phone's pairing, and checks a
signature (`passkey.js`) before it:

- allows anything: a command, a file, an answer to a question, a plan, "don't ask again";
- starts or resumes a session;
- changes or removes the passkey.

Deny needs nothing. Each signature covers a one-time challenge from the Mac
(`<purpose>:<ref>:<nonce>`, good for 2 minutes), the relay's origin, and the user-verified flag.
So a changed web app can't approve anything, start a session, or quietly turn the lock off,
without you touching the sensor at that moment. What it could still do is swap the request you
meant for another one that's waiting (the phone's passkey sheet doesn't show what it signs), and
send messages: Claude Code treats those as a teammate's, never as your approval.

With the lock on, notifications have no buttons: tapping one opens Blip, which asks for the
passkey first. The lock on the app itself ("Lock after 5 minutes") is the app's own: it keeps
someone who picks up your unlocked phone out of Blip.

### The relay check

The relay serves the web app's code, so the bridge checks what it serves. Every 6 hours, and on
each connection, it fetches each file of the app from the relay and compares its SHA-256 with
`bridge/web-app.json` (made by `relay/hash-app.mjs` from `relay/app`). If any file differs,
conversations and new sessions are held back, the menu says so, and the app shows "held back".
Approvals keep working. A relay that serves one app to the bridge and another to your phone isn't
caught by this; the passkey is what covers the actions that matter there.

The bridge's other promises still hold:
- It listens on 127.0.0.1 only and checks `Host` and `Origin`.
- It makes no other network calls of its own, apart from the relay check above. (It does run
  `claude` to refresh the plan figures, see [02-bridge.md](02-bridge.md#how-fresh-the-figures-are),
  and to start and stop sessions when you ask from the phone.)
- It sends nothing anywhere until you turn phone access on.

### The web app

The web app trades the iPhone app's hardware key and its separate source of code for working on
any phone, with nothing to build. What that means:

- **The relay serves the code.** Whoever controls the relay's Cloudflare account could change the
  app. A changed app still couldn't read the phone's key out, but while it was open it could use
  it: see your sessions and answer requests. The iPhone app doesn't have this exposure, because its
  code comes from Xcode, not from the relay. So:
  - deploy the relay from this repository;
  - protect the Cloudflare account with two-factor sign-in, as you would any account that can
    publish code you run.
- **The page keeps to itself.** The relay sends it with a Content-Security-Policy:
  - scripts and styles from the relay only, nothing inline, no third-party code;
  - WebAssembly (`'wasm-unsafe-eval'`) for the buddy's firmware, `buddy.wasm`, which the relay
    serves too;
  - sockets to that relay only;
  - no framing, no referrer, and `nosniff`;
  - over HTTPS only: the relay sends plain `http` to `https` (except on `localhost`, for testing)
    and tells browsers to keep to HTTPS (`Strict-Transport-Security`).

  The QR reader ([jsQR](https://github.com/cozmo/jsQR) 1.4.0, Apache-2.0) is vendored in
  `relay/app/vendor`, and loads only when the browser has no built-in one.
- **Nothing a Mac sends becomes markup.** Commands, file names, plans, questions,
  conversations and the project's files go on screen as text, never as HTML. A Markdown file is
  drawn with the same elements as Claude's replies. A picture from the Mac is shown from a `blob:`
  URL the page makes, only after its first bytes say PNG, JPEG, GIF or WebP; an SVG is shown as its
  text. Characters in a file's name that hide or turn the text around are spelled out, like
  `⟨U+202E⟩`, and so are those in a file's text (tabs and new lines aside).
- **The key** is a P-256 WebCrypto key, made with `extractable: false` and kept in IndexedDB for
  the app's address. The page and its service worker can use it, and nothing can read it out. It
  isn't hardware-backed like the Secure Enclave. Removing Blip from the Home Screen, or clearing the
  site's data, deletes it: pair again after that.
- **One relay.** The app pairs only with a Mac whose code names the relay that served the app.
- **The share sheet** (Android). Blip takes text, links and pictures from other apps. Any web page
  could post something to it the same way, so what arrives is never sent, or put in a message, by
  itself: open a session, and Blip shows all of it and asks first.

## The protocol

Relay frames are JSON text over a WebSocket:
`wss://<relay>/v1/rooms/<room>/ws?role=mac` or `?role=phone&id=<device id>`.

- **The room's name** is the first 32 hex digits of SHA-256(room secret). The client presents the
  secret as the subprotocol `key.<secret>`, next to `agentbuddy.v1`. The Worker checks the hash and
  stores nothing.
- **Frames:**
  - Clients send `{"to": "mac" | "<device id>" | "relay", "d": {...}}`.
  - The other side gets `{"from": "<device id>" | "mac", "d": {...}}`.
  - The relay adds `{"from": "relay", "t": "peers" | "peer" | "mac" | "offline", …}`.
- **Keep-alive:** `ping` is answered with `pong` by the runtime itself, so the room doesn't wake up.
- **The device ID** is the first 16 characters of base64url(SHA-256(phone public key)).

The handshake, in `d` (P and M are the static keys of the phone and the Mac; e_p and e_m are
fresh ones):

```
phone → mac   {"t":"hs1", "p": P, "e": e_p, "pair": true|false}
mac → phone   {"t":"hs2", "e": e_m, "s": session id, "x": sealed {"t":"welcome","mac":"<name>","v":1}}

ikm  = ECDH(e_p, e_m) | ECDH(e_p, M) | ECDH(P, e_m) | ECDH(P, M) | psk
h    = SHA-256("AgentBuddy/1" | P | M | e_p | e_m | pair byte)
keys = HKDF-SHA256(ikm, salt = h, info = "AgentBuddy/1 session", 64 bytes)
       phone → mac: bytes 0–31, mac → phone: bytes 32–63; session id = base64url(h[0..9])
```

- **psk** is the pairing secret while pairing, and 32 zero bytes after that.
- **Public keys** are X9.63 (65 bytes).
- **The Mac's first message**, the welcome inside hs2, is counter 0 in its direction. It proves the
  Mac holds M.
- **The phone's first message** must be `{"t":"hello","name":…}`, counter 0. It proves the phone
  holds P, and, while pairing, that it knows psk. Until it arrives, nothing else is accepted.
- **While pairing, the Mac answers the hello** with
  `{"t":"pending","now":ms,"expiresAt":ms}`: it waits for a yes at the computer until then. Every
  request gets `{"t":"ack","n":…,"ok":false,"error":"Waiting for a yes at the computer."}`. The first
  `state` is the yes. The Mac doesn't send the six digits: the phone works them out itself.
- **Coming back while it waits**, the phone shakes hands with `"pair": false`: the Mac knows its key
  by then. If it hadn't heard `pending` yet, it uses the pairing secret again, which goes on working
  for that one key.
- **Sealed frames** look like `{"t":"x","s":session id,"n":counter,"x":base64url(ciphertext|tag)}`:
  - AES-256-GCM;
  - the nonce is 4 zero bytes and the counter as a big-endian u64.
- **Errors in clear** are `{"t":"err","code":…}`, with one of these codes:
  - `unknown-device` (also to a phone whose wait a bridge restart ended)
  - `pairing-closed`: the code was used, closed or ran out; or nobody said yes in time
  - `rehandshake` (also the answer to anything the Mac can't open)
  - `removed`: removed, or turned away while it waited

Inside the sealed frames, the phone sends requests, each with a number `n`. The Mac answers each
with `{"t":"ack","n":…,"ok":true|false,"error":…}`, and `"gone":true` when it was an answer to a
request that isn't waiting any more.

| Phone → Mac | |
|---|---|
| `{"t":"hello","name":"…","push":{"token":"…","env":"sandbox"\|"production"}}` | first message; push is optional. The web app's is `"push":{"web":{"endpoint":"…","p256dh":"…","auth":"…"}}`, its Web Push subscription |
| `{"t":"get"}` | send the state now |
| `{"t":"decide","id":"…","behavior":"allow"\|"deny","message":"…","interrupt":bool,"always":[0,…],"answers":{"<question>":"<label>" or ["…"]},"mode":"acceptEdits"}` | answer a request. `always` lists the indexes of the request's `always` rules to apply. `answers` are keyed by the question as shown (or its index). `mode`, for a plan only, can be `acceptEdits` and nothing else |
| `{"t":"prompt","session":"…","text":"…"}` | a message into that session's inbox |
| `{"t":"push","token":"…","env":"…"}` or `{"t":"push","web":{…}}` | a new push token or Web Push subscription (an empty token: none) |
| `{"t":"stop","session":"…"}` | stop it. The ack says how: `stopped` (a background session), `asked` or `idle` |
| `{"t":"visible","on":bool}` | the app is on screen (no "finished" notifications meanwhile) |
| `{"t":"screen","on":bool}` | send the buddy's lines (below) while on |
| `{"t":"note","title":"…","text":"…"}` | a note on the buddy's screen (30 and 300 characters at most) |
| `{"t":"show","mode":"auto"\|"claude"\|"sessions"\|"clock"\|"stats"\|"usage"\|"message"}` | what the buddy shows (`message` is the last note) |
| `{"t":"show","minutes":0-180,"label":"…"}` | a countdown on the buddy, then back to what it showed; `0` stops it. The label is 18 characters at most |
| `{"t":"prefs","remind":bool,"done":bool,"usage":bool,"digest":bool,"quick":["…"]}` | which notifications this phone wants beyond requests ([`remind`](#how-long-a-request-waits): a second one for a request nobody answers), and up to 3 quick replies |
| `{"t":"challenge","purpose":"decide"\|"start"\|"resume"\|"passkey","ref":"…"}` | a one-time nonce for the passkey to sign; the ack has `nonce` |
| `{"t":"passkey","key":{"id","publicKey","alg"},"proof":{…},"pk":{…}}` or `{"t":"passkey","remove":true,"pk":{…}}` | set, change or remove this phone's passkey. `proof` is the new passkey's assertion over `passkey:add:<nonce>`; `pk`, the old one's over `passkey:change:<nonce>` |

`pk`, wherever it appears, is a WebAuthn assertion, `{"id","authenticatorData","clientDataJSON","signature","nonce"}`
(base64url). `decide` takes one, over `decide:<request id>:<nonce>`, for every allow from a phone
with a passkey.

With **See Conversations** on (and the relay check passing):

| Phone → Mac | |
|---|---|
| `{"t":"history","session":"…","before":offset}` | a page of the conversation, newest last: `{"items":[…],"from":offset,"to":offset}`. `before` pages back from `from` |
| `{"t":"watch","session":"…","from":offset}` | send new items as they're written (one session per phone; the Mac looks every 0.7 s) |
| `{"t":"unwatch"}` | stop |
| `{"t":"full","session":"…","id":"…","kind":"…"}` | one cut item, whole (150,000 characters at most) |
| `{"t":"diff","session":"…"}` | `{"git","branch","root","files":[{"path","st","add","del","diff","cut"}],"cut"}` from `git` in the session's folder (`st`: `git status` letters), or `{"git":false,"reason","why","folder"}` (`reason`: `gone`, `not-folder`, `denied`, `no-git`, `timeout`, `not-repo` or `git`) |
| `{"t":"files","session":"…","path":"src/lib","q":"…"}` | a folder of the session's project (`""`, the project folder): `{"root","path","entries":[{"name","type","size","at","st","via","changes","lock","to","outside","broken"}],"total","more","git":{"branch","prefix"}}`. `type`: `dir`, `file`, `link` (`to`: `dir` or `file`; `outside`: it leads out; `broken`) or `other`. `st`: git's letters for it, `via`: the change's own path when it's a folder git doesn't track yet, `changes`: how many in a folder. 400 entries at most, `more` says how many weren't sent; `q` keeps only the names with those letters, from all of them |
| `{"t":"file","session":"…","path":"src/app.js"}` | a file: `{"root","path","name","size","at","kind","st","bytes","of","v","i":0,"data":"<base64>"}`. `kind`: `text` (`cut`, `encoding`), `picture` (`mime`, `w`, `h`, `scaled`, `big`) or `binary` (`what`). `data` is the first 96 KB of what's sent (text as UTF-8); when `of` is more than 1, ask for the rest with `{"t":"file","session","path","v","i":1…}`, within 3 minutes |
| `{"t":"search","q":"…"}` | `{"hits":[{"session","id","who","at","snippet","title","folder"}]}`, from the last 30 days |
| `{"t":"recent"}` | sessions of the last 14 days, to pick up again |
| `{"t":"upload","session":"…","id":"…","i":0,"of":n,"data":"<base64>","text":"…"}` | a picture in parts of 60 KB; after the last one the Mac saves it and tells the session |

Without the switch, `digest` (`{"t":"digest","since":ms}`, the summary since you left) still works,
with the sessions' states and no conversation.

With **Start Sessions** on:

| Phone → Mac | |
|---|---|
| `{"t":"folders"}` | the folders Claude Code has worked in |
| `{"t":"start","cwd":"…","prompt":"…","name":"…","mode":"ask"\|"edits"\|"plan","pk":{…}}` | a new background session; the ack has its short `id` |
| `{"t":"resume","session":"…","mode":"…","pk":{…}}` | an old one, again |

Any phone can also send `{"t":"away","on":true|false}`, [away mode](02-bridge.md#away-mode).

The Mac sends `{"t":"state","now":ms,"mac":"<name>","sessions":[…],"requests":[…],"today":{…},"usage":[…],"away":{…},"screen":{"mode":"…","timer":{"endsAt":ms,"total":s,"label":"…"}|null}}`.
- It sends it after hello, then at most every 250 ms while something changes, and only when the
  content changed.
- Sessions are `publicSession` from `server.js`, plus `inbox` (it can take messages) and `surface`
  (`terminal`, `vscode`, `desktop` or `jetbrains`, from Claude Code's session registry). Sessions
  quiet for 12 hours come with `archived: true`; the app keeps them under **Archived**
  ([the archive](02-bridge.md#the-archive)). `macOnly` says that what a session is asking can be
  answered at the Mac only, and `macWhy` why: `hook` (it has no approval hook), `timeout` (it waited as
  long as it could) or `restart` (the bridge started again since).
- `today`: `prompts`, `tools`, `workMs`, and [the waiting meter](02-bridge.md#the-waiting-meter): `waitMs`,
  `usualMs` and `waitLine`.
- `away`: `on`, `since`, `hook` and `log`, as `/api/state` has it ([away mode](02-bridge.md#away-mode)); null from an older bridge.
- `features`: `{"conversations","start","held","awake"}`, what this Mac allows now (`held`: the
  relay check failed). `you`: this phone's `passkey` (its id, or null) and `prefs`.
- Requests have these fields:
  - `id`, `session`, `label`, `at` and `expiresAt` ([how long it waits](#how-long-a-request-waits));
  - `kind`: `permission`, `question` or `plan`;
  - `tool` and `title`;
  - `risky`, `hidden` (it had invisible characters), `cut` (something shown only in part),
    `commandCut` (the command itself: it can't be allowed from the phone) and `length` (a cut
    preview's full length); `trimmed`, when so much is waiting that this one came with its start only
    (it comes whole once others are answered);
  - `canAlways`, and `always`: `[{"i":0,"text":"Allow Bash(npm test:*) in this project, for you"}]`;
  - depending on the tool: `command`, `description`, `file`, `preview`, `questions` or `plan`.

The Mac also sends, unasked:
- `{"t":"chat","session":"…","to":offset,"items":[…]}` while a phone watches that session (or
  `"reset":true` when the transcript was rewritten);
- `{"t":"buddy","lines":["…"],"full":bool}` while a phone shows the buddy's screen: the JSON lines the
  bridge sends its buddy (status, time, messages, the heartbeat), for the firmware in the app to run.
  `full` is a complete set, for a screen that just opened.

Conversation items are `{id,k,at,…}`, with `k` one of `you` (with `from` for a message from
another session, or `phone`), `claude`, `think`, `tool` (`name`, `kind`, `title` and what it was
asked), `result` (the output of the tool call with that `id`, `err` when it failed) and `note`.
A long text comes with `cut: true`.

**Push notifications.** For each request the bridge asks the relay to push to each phone that has a
token or a subscription: `{"to":"relay","t":"push","items":[…]}`, one item per phone,
`{"token","env","x"}` for the iPhone app and `{"web":{"endpoint","p256dh","auth"},"x"}` for the
web app.
- `x` is sealed with `HKDF(ECDH(P, M), salt = SHA-256("AgentBuddy/1 push"), info = P | M)`, as
  nonce | ciphertext | tag.
- Inside it: `{"v":2,"id","session","kind","risky","quick","exp","title","body","mac"}`.
  - `quick` means the body shows the whole request and it isn't risky.
  - `exp` is when the request runs out.
  - `still` is in the reminder only: Blip's line, shown after the body. `quick` is about the body alone.
  - `kind` `settled` replaces a request's notification with what became of it.
  - `kind` is also `done` (a long task finished; `replies`, the quick replies, when the session
    has an inbox), `usage` (a plan limit at 90%) or `digest` (the morning summary, between 8 and 11,
    once a day). The web app sends a quick reply from the notification as a `prompt`.
- A button press answers the `id` from inside the seal.
- **The iPhone app:** Apple and the relay see only "Agent Buddy: A session needs you", with no
  category. The app's notification extension opens `x`, shows the session, the title and the
  command, and picks the buttons from `kind`, `risky` and `quick`. The relay needs Apple's key to
  send them ([relay/README.md](../relay/README.md#push-notifications)).
- **The web app:** the relay sends `{"x":…}` by Web Push to the subscription's push service.
  - It's encrypted for that browser (RFC 8291, `aes128gcm`), so the push service can't read it.
  - It's signed with the relay's VAPID key (RFC 8292: an ES256 JWT for the push service's origin,
    good for 12 hours). The relay makes that key pair the first time it needs it and keeps it in a
    Durable Object of its own (`Keys`). The app subscribes with the public half, from
    `GET /v1/vapid`.
  - TTL 12 hours, as long as a request can wait, and urgency high. The same for every push.
  - The relay sends only to Apple's, Google's, Mozilla's and Microsoft's push services.
  - The app's service worker (`relay/app/sw.js`) opens `x` with each paired Mac's key in turn, and
    shows the session, the title and the command. Where the browser has notification buttons, it
    adds Deny and Allow for a `quick` permission that isn't `risky` and whose command is one line
    of 40 characters at most. Allow connects from the service worker, answers, and lets go.
  - A push it can't open shows only "A session needs you". (Browsers stop delivering to an app
    that gets a push and shows nothing.)
  - When the app comes to the front, notifications for requests that were answered go away, and
    the app's badge shows how many are waiting.

**Relay credentials.** Each connection also offers the subprotocol `auth.<credential>`:
- the Mac's is `base64url(SHA-256("AgentBuddy/1 relay mac" | its private key))`;
- a phone's is `base64url(HKDF(ECDH(P, M), salt = SHA-256("AgentBuddy/1 relay"), info = P | M, 32))`.

The room stores the SHA-256 of the first one it sees for `mac` and for each phone ID, and refuses
others. The Mac's `{"to":"relay","t":"block","id":…}` closes that phone's connection and refuses
its ID from then on.

**The pairing code** is `SHA-256("AgentBuddy/1 code" | P | M)`: the first 4 bytes as a big-endian
number, mod 1,000,000, as six digits.

## How the bridge finds a session's inbox

Claude Code lists its running sessions in `~/.claude/sessions/<pid>.json`. The bridge reads
`sessionId`, `messagingSocketPath`, `entrypoint` and `kind` from those files and checks that the
process is alive. It never opens the `.key` files next to them.

A message is one JSON line on that Unix socket, which is what Claude Code's docs show for scripts:

```json
{"type":"user","message":{"role":"user","content":"…"},"from":"phone","session_id":"<the session>"}
```

Claude Code checks `session_id`, so a message can't land in the wrong session.

## Tests

- `cd relay && npm test` starts a throwaway bridge and the relay under `wrangler dev`, both on spare
  ports, with a stand-in inbox. A scripted phone then checks:
  - the local key: without it, or with a wrong one, every change is refused and nothing changes;
  - the bridge's proof that it has the key (the HMAC, worked out apart; 400 for a bad nonce), and
    what else may sit on its port: a bridge from before the proof, an answer replayed, a made-up or
    malformed one, a redirect to the real bridge, silence. Each is turned down quickly, `pair.js`
    says so, and the stand-in never sees the key. Then the bridge stops while two `pair.js` wait to
    open a code and to say yes, and a stand-in takes its port saying all the bridge said: neither
    sends it anything;
  - pairing, and the six digits, the same at both ends;
  - the wait for a yes: a waiting phone gets nothing (no state, no push) and every request it makes is
    refused; a yes, a no, no answer in time, a second phone, a new code, phone access turned off, a
    lost connection and a bridge restart; devices paired before still connect;
  - `pair.js`: the QR codes it prints (read back with the app's own reader), a yes, a no, the end of
    input, a key that doesn't fit, `--set` and `--remove`;
  - strangers, used codes, and impostors at the relay;
  - the real command, the risky flag, invisible characters and cut commands;
  - allow, deny, "always" (only the rules shown) and answers (long questions included);
  - the desk winning the race, and answers at the desk that leave the hook open (approved, denied, the turn ending, a subagent's request);
  - messages;
  - replays;
  - reconnects;
  - removal;
  - the relay's room check.

  Then the web app's own code (`relay/app/core`) pairs as a second phone. It checks that the relay
  serves the app with its headers, the pairing code, state, answers, messages, requests sent at
  once, reconnects and a changed subscription. A stand-in push service on the same machine receives
  its notification: the test checks the relay's VAPID signature, decrypts the push as a browser
  would, and opens the seal with the app's key.

  Then, with a sample transcript, a `git` folder and a stand-in `claude`: the switches (off, on,
  held back by a changed web app), the conversation's items, secrets hidden in output and in diffs,
  live items, cut and whole texts, what changed (in the folder a session started in, after a `cd`
  out of it or into another repository; in a worktree of its repository that it went into; and why
  not, for a folder that isn't a repository or isn't there), the project's files (a listing with git's letters, locks and links; text with a token hidden; Markdown; a picture as it
  is; an SVG as text; a binary file; a big text cut in parts at 200 KB; a big picture made smaller;
  a folder of 650 files and a filter; and refused: `..`, an absolute path, a link out, a locked
  file and a link to it, `.ssh`, `.git`, the home folder, a deleted folder, the switch off, the
  relay check failing), search, the summary, the buddy's lines and notes, every way to
  stop, the stop hook, "finished" notifications, pictures (and things that aren't), starting only in
  known folders and never with skipped permissions, resuming, keep-awake, and passkeys (a missing,
  wrong or reused signature refused, and every approval needing it), the stop hook as the installer
writes it (and an impostor on the bridge's port getting nothing through it), and the wider rules for
what's risky. Plans: approved as they are, with Accept Edits (and never into another mode), and
sent back to keep planning; a session whose request comes without the approval hook, marked for the
phone and the menu. Answers at the desk seen from the hooks and the transcript, and the notification told.
Away mode: turned on from a phone, what was waiting answered, each kind's note given at once and
nothing sent to the phone, the Stop hook as the installer writes it (once a turn, main thread only,
and an impostor on the port getting only the fixed note through), and off again. The buddy's screens:
one picked from a phone, on the buddy and in the phone's state; a timer, with what comes back after
it; stopped; and no unknown screen or overlong timer.

The waiting meter: two sessions waiting at once count once, midnight, sleep, a restart, away mode, an
answer at the desk and one on the phone, and a "yes" to a command that keeps running. The reminder: one,
sealed, with the first one's ID and rules; none when it's turned off, when the request was answered, or
while Blip is on that phone's screen. Its 15 minutes are 3 seconds in the test.

How long requests wait: the installer's hook and the bridge agree on 12 hours; an older hook and a
program get ten minutes; a short wait that runs out leaves the session "at the Mac"; Claude Code's list
saying the dialog is gone; the relay stopped and started again with a request waiting and another
asked meanwhile; the bridge killed with one waiting; and a hundred at once. That makes 362 checks, in
about three minutes. The waits in them are seconds long: the hours were measured by hand, above.
- `cd relay && node test/shots.mjs` drives the web app's real screens in Chromium (a local Chrome,
  or `--cdp <url>` for one elsewhere). It pairs through the pairing screen, with the waiting screen's
  six digits checked against the bridge's before the yes, answers a permission
  and a question and approves a plan with Accept Edits, with the app's buttons, and checks that the
  hook gets them. It shows a session without the approval hook as "at the Mac", hands the service
  worker three sealed pushes, and saves phone-sized screenshots, light and dark, to
  `build/web/shots`. It also checks that the buddy's firmware draws in the page, that a
  conversation loads and updates live, that a message shows as sent until Claude reads it, and,
  with Chromium's virtual authenticator, that the passkey lock works end to end. The project's
  files: a folder from the Mac, a file, a picture (from a `blob:` URL), a filter in a folder of 450
  that finds the names past the first 400 on the Mac, and, in the demo, Markdown, code, a picture
  made bigger, a locked `.env`, and a git badge that opens its change in Changes. Away mode is turned
on from the home screen, answers a request at once, shows its card and what happened, and goes off
with **I'm back**. The screen picker changes the buddy to the clock, starts a 25 minute timer and
stops it, each checked at the bridge. A request with 20 minutes left says so; with the bridge stopped it
goes from the screen; and with the bridge started again the session says to answer it at the Mac.
- `ios/Tools/check.sh` compiles the app's code for the Mac and renders its screens to
  `build/ios/shots`. `npm test -- --swift ../build/ios/interop` then runs the app's own Swift core
  through the same bridge and relay as a second phone: first turned down, then paired with a yes. That
  adds 26 checks. It uses a real Secure Enclave key on Apple silicon, and checks that it opens a
  push the bridge sealed and reads the request inside.
