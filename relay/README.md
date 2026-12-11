# Blip's relay

A Cloudflare Worker that carries messages between Blip's bridge on your Mac and the app on your
phone, and sends the phone's push notifications. Each Mac gets one Durable Object (a "room").

It also serves the phone app itself: the web app in [app/](app), at the relay's own address.
Open that address on your phone and add it to the Home Screen. (The native iPhone app, Agent
Buddy, in [ios/](../ios), uses the same relay.)

The two ends encrypt everything themselves, so the relay only ever passes ciphertext along. The
design and the protocol are in [docs/05-phone.md](../docs/05-phone.md).

You run your own relay, on your own Cloudflare account. One relay is enough for all your Macs and
phones.

## Deploy

You need a Cloudflare account (the free plan is enough) and Node 22.12 or later, which wrangler
(Cloudflare's command-line tool) asks for. In the root of the clone:

```bash
./install.sh --phone
```

It installs wrangler here, has you log in to Cloudflare, asks, deploys the relay, gives its address to
Blip, turns phone access on and pairs your phone ([INSTALL.md](../INSTALL.md#7-the-phone-only-if-the-user-wants-it)).

### By hand

```bash
cd relay
npm ci
npx wrangler login       # opens the browser, once
npx wrangler deploy
```

The first deploy on a new account asks you to choose a `workers.dev` subdomain. It then prints the
relay's address, for example `https://blip-relay.<you>.workers.dev`. Give that address to Blip, either
with `https://` or with `wss://`:

- **In the menu bar:** Phone Access → Relay Address…
- **Without the app:** `./install.sh --phone --relay https://blip-relay.<you>.workers.dev`, in the root
  of the clone. It turns phone access on and pairs your phone, too.

The bridge needs Node 22 or later to reach the relay, because that version has a built-in
WebSocket.

The web app is then at `https://blip-relay.<you>.workers.dev`. Open it on your phone, add
it to the Home Screen, and pair from there ([docs/05-phone.md](../docs/05-phone.md#set-it-up)).

To check that the relay is up, run `curl https://blip-relay.<you>.workers.dev/health`. It
answers `{"ok":true,"name":"blip-relay","build":"…","push":false,"webPush":true,"app":true}`.
- `push` (the iPhone app's notifications) turns `true` once Apple's keys below are set.
- `build` is a hash of the relay's code, for `./install.sh --update` to see whether it changed. It's
  empty when you deployed by hand.

## Updating

`./install.sh --update`, in the root of the clone: it pulls, deploys the relay when it changed, then
updates Blip on that computer. The order matters. The web app on your phone is whatever the relay
serves, and the bridge checks that it's the one it expects. Until they match, the phone's
conversations and new sessions are held back (approvals keep working). Computers that share a relay
all need the update.

By hand: `git pull`, `npx wrangler deploy` here, then `./install.sh` in the root.

**If you deployed before December 2026**, your relay is called `agent-buddy-relay`, the name it had
then. Keep that name: it's part of the address, and the web app's pairings belong to its address. A
plain `npx wrangler deploy` would now make a second relay, called `blip-relay`, and leave yours as it
was. So add the name:

```bash
npx wrangler deploy --name agent-buddy-relay
```

`./install.sh --update` takes the name from the address Blip already uses, so it needs nothing from
you. Moving to the new name is possible too: deploy, give Blip the new address, pair your phones
again, then `npx wrangler delete --name agent-buddy-relay`.

## Push notifications

Without push notifications, the app sees requests only while it is open. With them, a request
shows up on the lock screen.

### The web app

Nothing to set up. The relay makes its own key pair for Web Push (VAPID) the first time a phone
asks for it, and keeps it in a Durable Object of its own (`Keys`). Turn notifications on in the
app.

The browser's push service (Apple's for Safari, Google's for Chrome, Mozilla's for Firefox,
Microsoft's for Edge) delivers them, and the relay sends to no other. What they see:

- **The push service:** that your relay (its address, or the contact below) sends something to your
  browser, when, how big it is, that it's urgent and how long it may wait. The message itself is
  encrypted for the browser.
- **Cloudflare, which runs the relay:** the browser's push address and keys, and a blob sealed for your
  phone, which it can't open. So not which session, command or kind of request it is.

Optionally, give the push services a contact address instead of the relay's own, in
`wrangler.toml`:

```toml
[vars]
VAPID_SUBJECT = "mailto:you@example.com"
```

### The iPhone app

Apple delivers the notifications. The relay needs a key to ask it to:

1. In [Apple Developer → Keys](https://developer.apple.com/account/resources/authkeys/list), make a
   key with **Apple Push Notifications service (APNs)** turned on. Download the `.p8` file (Apple
   lets you do this only once) and note the **Key ID**.
2. Note your **Team ID** (Membership details).
3. Store all four as secrets:

```bash
npx wrangler secret put APNS_KEY < AuthKey_ABC123XYZ.p8
npx wrangler secret put APNS_KEY_ID     # ABC123XYZ
npx wrangler secret put APNS_TEAM_ID    # your team ID
npx wrangler secret put APNS_TOPIC      # the app's bundle ID: io.github.aminalam.agentbuddy, or yours
```

Secrets are stored encrypted at Cloudflare. They never go in `wrangler.toml` or in git.

Each phone tells its Mac which Apple server to use. Builds run from Xcode use the development
("sandbox") server; TestFlight and App Store builds use production. One key works for both.

What Apple and Cloudflare see in a notification:
- The phone's push token and the app's bundle ID, which say where it goes.
- The text "Agent Buddy: A session needs you", the same for every notification.
- That it's urgent, and when it expires.
- A sealed blob that only the phone can open. The request's ID is inside it.

The app's notification extension opens the blob on the phone and puts the session, the command and
the buttons in its place.

## What it costs

Nothing, for one person. A room sleeps between messages (WebSocket hibernation). Keep-alive pings
are answered without waking it. While it sleeps, it isn't billed for time.

Rough traffic:
- A connected Mac sends a ping every 25 seconds.
- While a phone has the app open, the bridge sends it the sessions' state whenever something changes,
  four times a second at most. A phone that shows the buddy's screen, or a conversation, gets that too.
  With no phone connected, it sends none of this.
- Each approval, question and plan sends a push to every phone with notifications on, and another when
  it was answered somewhere else. A long task that finishes sends one too.

All of that stays well inside the Workers Free plan's daily allowance of Durable Object requests.
In that allowance, 20 incoming WebSocket messages count as one request. See
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
for the current numbers.

## What it stores and logs

- **Stored**, for each room:
  - the times of the last minute's pushes, which enforce the 30-a-minute limit;
  - a hash of the credential that the Mac, and each phone ID, first connected with. After that the
    room refuses any other credential for the same name, and phones the Mac removed are blocked.
- **Stored once, for the whole relay:** its Web Push key pair (`Keys`). Only the public half leaves
  it, at `GET /v1/vapid`.
- **Not stored:** messages, the phones' keys, push tokens or Web Push subscriptions.
- **Logs:** off in `wrangler.toml` (`observability.enabled = false`). The relay prints only the push
  services' errors (`apns <status> <reason>`, `webpush <status>`). You can watch them with
  `npx wrangler tail`.

The room's name is a hash of a secret that only your Mac and your phones have. Anyone who doesn't
have that secret gets `401` and never reaches a room. Someone who has it (a phone you removed, say)
still can't read anything, and can't take the place of your Mac or of a paired phone. The Mac
doesn't answer phones it hasn't paired.

Anyone can make a room of their own on your relay and send pushes through it. They can only reach
phones whose push tokens or subscriptions they already have, and only 30 a minute per room. If
that ever matters for the iPhone app, turn its push off by deleting the secrets
(`npx wrangler secret delete APNS_KEY`).

**The web app's code comes from the relay.** Whoever can deploy to your Cloudflare account can
change what your phone runs, so protect that account with two-factor sign-in. The bridge checks
the files the relay serves against the ones it expects (`bridge/web-app.json`, made by `node
hash-app.mjs` here), and the phone's passkey, if you turn the lock on, guards the weightiest
actions. What the web app gives up in exchange for running everywhere is in
[docs/05-phone.md](../docs/05-phone.md#the-web-app).

## Run it locally

```bash
npm run dev              # wrangler dev on 127.0.0.1:8787
```

Point a test bridge at it with `ws://127.0.0.1:8787`. The bridge and the app accept `ws://` only for
`127.0.0.1` and `localhost`. A real phone needs the deployed relay, or another `wss://` address
that reaches this one.

The web app is at `http://127.0.0.1:8787` then. A browser on this machine treats that address as
secure, so the keys, the service worker and the pairing all work there; pair it with a test
bridge whose relay is `ws://127.0.0.1:8787` (the app pairs only with Macs on its own relay).

## Test

```bash
npm test                                   # the bridge, this relay, a scripted phone and the web app's core, end to end
npm test -- --swift ../build/ios/interop   # also the iPhone app's own Swift code (ios/Tools/check.sh builds it)
node test/shots.mjs                        # the web app's screens in Chrome: pairs, answers, screenshots
```

The tests start their own bridge on a spare port, with throwaway settings. They never touch your
bridge, your hooks or your `~/.claude`. `shots.mjs` uses a local Chrome, or any Chromium with
`--cdp <url>`; the browser must reach the relay as `localhost` (see the top of the script).
