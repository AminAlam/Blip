# Phone access: Agent Buddy on your iPhone

Agent Buddy is the phone app for Blip. It shows every Claude Code session on your Macs:
the ones in the terminal, in VS Code and in the desktop app. From the phone you can:

- allow or deny a command, with the real command on screen;
- answer Claude's multiple-choice questions;
- approve a plan, or send it back with a note;
- send a message to any session.

It works from anywhere, through a small relay you run for free on Cloudflare. The relay only
carries end-to-end encrypted messages.

It is off until you turn it on. "Agent Buddy" is a working name.

```
 Claude Code ──hooks──▶ bridge (Mac) ◀──wss──▶ relay (Cloudflare) ◀──wss──▶ Agent Buddy (iPhone)
 (terminal, VS Code,      remote.js            one Durable Object          sealed with keys only
  desktop app)            e2e.js               per Mac, sees ciphertext    the Mac and phone have
```

## What it can and can't do

| From the phone | How | Notes |
|---|---|---|
| See every session | The hooks the bridge already has | Every surface, including VS Code and the desktop app |
| Allow or deny a tool | A `PermissionRequest` HTTP hook that the bridge holds open until the phone answers | Claude Code shows its own dialog at the same time. Whichever answer comes first wins (measured in the terminal on 2.1.337; the docs say the same for VS Code and the desktop app). When you answer at the desk, Claude Code drops the request and the phone's card goes away |
| Allow, and don't ask again | `updatedPermissions` from Claude Code's own suggestions | The phone spells out each rule ("Allow Bash(npm test:*) in this project, for you"), and only those it shows are applied. Needs Face ID |
| Deny and stop Claude | `deny` with `interrupt: true` | |
| Answer a question | `allow` with `updatedInput.answers` | Multi-select answers are joined with ", " |
| Approve a plan | `allow` on `ExitPlanMode` | "Keep planning" denies with your note |
| Send a message | The session's inbox socket (cross-session messaging, Claude Code 2.1.224+) | An idle session starts a turn; a busy one reads it at its next step |
| Start or stop a session | Not yet | Stopping is only possible while Claude asks for something (Deny and stop) |

Limits:
- **A message from the phone is a message from "another session".**
  - Claude is told that another Claude session sent it, and treats it as a teammate's request.
  - It can't approve anything.
  - In a session that bypasses permission prompts, Claude Code holds it for your approval at the
    desk ([cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging)).
- **No background connection.** The app connects while it is open. While it is closed, push
  notifications cover requests. Each one carries Allow and Deny buttons, and the app wakes up long
  enough to answer.
- **The hook waits at most 10 minutes.** After that Claude Code's dialog is the only way to answer.

## Set it up

1. **Deploy the relay** (once, free): [relay/README.md](../relay/README.md). You get an address
   like `wss://agent-buddy-relay.<you>.workers.dev`.
2. **Update the hooks**: `./install.sh --hooks`, or `node bridge/install-hooks.js`. This adds the
   approval hook. `node bridge/install-hooks.js --check` says whether you have it.
3. **Turn it on.** In the menu bar, choose Blip → **Phone Access** → **Turn On Phone
   Access**, and give it the relay's address. Without the app:
   `curl -X POST -d '{"enabled":true,"relay":"wss://…"}' http://127.0.0.1:7337/api/remote`.
4. **Install the app** on your iPhone: [ios/README.md](../ios/README.md). It needs Xcode, and the
   Apple Developer Program for push notifications.
5. **Pair.** On the Mac, choose **Phone Access → Pair a Phone…**. Then scan the code in the app.
   - The code works once, for 10 minutes.
   - **Copy Link** gives the same thing as an `agentbuddy://pair/…` link.
   - Each Mac is paired separately, and the app shows all of them in one list.

To remove a phone, choose **Phone Access → Phones → Remove…** on the Mac. To stop everything,
choose **Turn Off Phone Access**. Any request still waiting is released to the desk at once.

## Security

This is remote control of your Mac, so:

- **Off by default.**
  - Turning it on asks first.
  - The menu shows **Phone Access (On)**, and how many phones are connected.
- **The relay is untrusted.**
  - It sees when the Mac and the phones connect, how much they send, and the push tokens. It
    doesn't see which request a push is about, or what kind it is.
  - It never sees a session, a command, a prompt or an answer.
  - It can drop messages, but can't read, forge or replay them.
- **Pairing** happens by QR code, shown on the Mac. The code holds:
  - the relay's address;
  - the room's secret (to get into the relay room at all);
  - the Mac's public key;
  - a one-time pairing secret.

  A phone becomes a device only when it proves that it knows the pairing secret and holds the
  private key it presented. The code works once, for 10 minutes. Closing the window cancels it,
  and so does making a new one.
- **Check the pairing code.** After pairing, the Mac and the phone both show six digits. They're
  derived from the two keys. If someone else saw the QR code and paired first, the Mac shows their
  code, not yours: remove that phone.
- **Keys.**
  - Each phone makes its own P-256 key for each Mac. On an iPhone it lives in the Secure Enclave
    and never leaves it.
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
  - A file preview cut short says so, and allowing it then needs Face ID.
  - Invisible characters (bidi controls, zero-width characters, control characters) are spelled
    out, like `⟨U+202E⟩`, and make the request risky.
- **Face ID.** The phone asks for it before:
  - allowing a risky command;
  - "don't ask again".

  The settings add "every approval" and "messages". The bridge flags these commands as risky:
  - `rm -rf` and `sudo`;
  - piping a download into a shell;
  - force-pushes and `git reset --hard`;
  - disk tools;
  - `chmod 777`;
  - publishing a package;
  - `terraform apply`, `kubectl delete` and `DROP TABLE`.

- **Notifications.**
  - A notification offers Allow only for a command that isn't risky and fits in it whole.
    Otherwise it offers Deny and Open.
  - Questions and plans offer Open.
  - With "Face ID for every approval", Allow is never on a notification. On a notification, Allow
    only needs the phone unlocked.
  - The buttons, and the request they act on, come from inside the sealed payload, never from
    what the relay sends. A notification for a request that has run out has no buttons.
  - Deny comes first.
- **A record.** Every pairing, decision and message is appended to `remote-log.jsonl` next to
  `remote.json`. Commands are cut to 300 characters there, and message text is not logged, only
  its length.
- **Limits.** At most 20 messages per phone per 10 minutes, and at most 30 pushes a minute per relay
  room.
- **Relay credentials.** Knowing the room's secret gets you to the room's door, not in.
  - The relay remembers the first credential that the Mac, and each phone ID, show it. After that
    it refuses any other for that name. So a removed phone, or anyone who once saw a QR code,
    can't push the Mac or a paired phone off the relay.
  - When you remove a phone, the Mac asks the relay to block that phone's ID too.
  - The Mac's credential comes from its private key, and each phone's from the key it shares with
    the Mac.

The bridge's other promises still hold:
- It listens on 127.0.0.1 only and checks `Host` and `Origin`.
- It makes no other network calls of its own. (It does run `claude` to refresh the plan figures;
  see [02-bridge.md](02-bridge.md#how-fresh-the-figures-are).)
- It sends nothing anywhere until you turn phone access on.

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
- **Sealed frames** look like `{"t":"x","s":session id,"n":counter,"x":base64url(ciphertext|tag)}`:
  - AES-256-GCM;
  - the nonce is 4 zero bytes and the counter as a big-endian u64.
- **Errors in clear** are `{"t":"err","code":…}`, with one of these codes:
  - `unknown-device`
  - `pairing-closed`
  - `rehandshake` (also the answer to anything the Mac can't open)
  - `removed`

Inside the sealed frames, the phone sends requests, each with a number `n`. The Mac answers each
with `{"t":"ack","n":…,"ok":true|false,"error":…}`.

| Phone → Mac | |
|---|---|
| `{"t":"hello","name":"…","push":{"token":"…","env":"sandbox"\|"production"}}` | first message; push is optional |
| `{"t":"get"}` | send the state now |
| `{"t":"decide","id":"…","behavior":"allow"\|"deny","message":"…","interrupt":bool,"always":[0,…],"answers":{"<question>":"<label>" or ["…"]}}` | answer a request. `always` lists the indexes of the request's `always` rules to apply. `answers` are keyed by the question as shown (or its index) |
| `{"t":"prompt","session":"…","text":"…"}` | a message into that session's inbox |
| `{"t":"push","token":"…","env":"…"}` | a new push token (empty: none) |

The Mac sends `{"t":"state","now":ms,"mac":"<name>","sessions":[…],"requests":[…],"today":{…},"usage":[…]}`.
- It sends it after hello, then at most every 250 ms while something changes, and only when the
  content changed.
- Sessions are `publicSession` from `server.js`, plus `inbox` (it can take messages) and `surface`
  (`terminal`, `vscode`, `desktop` or `jetbrains`, from Claude Code's session registry). Sessions
  quiet for 12 hours come with `archived: true`; the app keeps them under **Archived**
  ([the archive](02-bridge.md#the-archive)).
- Requests have these fields:
  - `id`, `session`, `label`, `at` and `expiresAt`;
  - `kind`: `permission`, `question` or `plan`;
  - `tool` and `title`;
  - `risky`, `hidden` (it had invisible characters), `cut` (something shown only in part),
    `commandCut` (the command itself: it can't be allowed from the phone) and `length` (a cut
    preview's full length);
  - `canAlways`, and `always`: `[{"i":0,"text":"Allow Bash(npm test:*) in this project, for you"}]`;
  - depending on the tool: `command`, `description`, `file`, `preview`, `questions` or `plan`.

**Push notifications.** For each request the bridge asks the relay to push to each phone that has a
token: `{"to":"relay","t":"push","items":[{"token","env","x"}]}`.
- Apple and the relay see only "Agent Buddy: A session needs you", with no category.
- `x` is sealed with `HKDF(ECDH(P, M), salt = SHA-256("AgentBuddy/1 push"), info = P | M)`, as
  nonce | ciphertext | tag.
- Inside it: `{"v":2,"id","session","kind","risky","quick","exp","title","body","mac"}`.
  - `quick` means the body shows the whole request and it isn't risky.
  - `exp` is when the request runs out.
- The app's notification extension opens `x`. It shows the session, the title and the command, and
  picks the buttons from `kind`, `risky` and `quick`.
- A button press answers the `id` from inside the seal.
- The relay needs Apple's key to send them ([relay/README.md](../relay/README.md#push-notifications)).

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
  ports, with a stand-in inbox. A scripted phone then checks these 47 things:
  - pairing, and the pairing code;
  - strangers, used codes, and impostors at the relay;
  - the real command, the risky flag, invisible characters and cut commands;
  - allow, deny, "always" (only the rules shown) and answers (long questions included);
  - the desk winning the race;
  - messages;
  - replays;
  - reconnects;
  - removal;
  - the relay's room check.
- `ios/Tools/check.sh` compiles the app's code for the Mac and renders its screens to
  `build/ios/shots`. `npm test -- --swift ../build/ios/interop` then runs the app's own Swift core
  through the same bridge and relay as a second phone. That adds 20 checks. It uses a real Secure
  Enclave key on Apple silicon, and checks that it opens a push the bridge sealed and reads the
  request inside.
