# Agent Buddy relay

A Cloudflare Worker that carries messages between Claude Buddy's bridge on your Mac and the Agent
Buddy app on your phone, and sends the phone's push notifications. Each Mac gets one Durable
Object (a "room").

The two ends encrypt everything themselves, so the relay only ever passes ciphertext along. The
design and the protocol are in [docs/05-phone.md](../docs/05-phone.md).

You run your own relay, on your own Cloudflare account. One relay is enough for all your Macs and
phones.

## Deploy

You need a Cloudflare account (the free plan is enough) and Node 20 or later.

```bash
cd relay
npm install
npx wrangler login       # opens the browser, once
npx wrangler deploy
```

The first deploy asks you to choose a `workers.dev` subdomain. It then prints the relay's
address, for example `https://agent-buddy-relay.<you>.workers.dev`. Give that address to Claude
Buddy, either with `https://` or with `wss://`:

- **In the menu bar:** Phone Access → Relay Address…
- **Without the app:**
  `curl -X POST -d '{"relay":"wss://agent-buddy-relay.<you>.workers.dev"}' http://127.0.0.1:7337/api/remote`

The bridge needs Node 22 or later to reach the relay, because that version has a built-in
WebSocket.

To check that the relay is up, run `curl https://agent-buddy-relay.<you>.workers.dev/health`. It
answers `{"ok":true,"name":"agent-buddy-relay","push":false}`. `push` turns `true` once the keys
below are set.

## Push notifications

Without push notifications, the app sees requests only while it is open. With them, a request
shows up on the lock screen with Allow and Deny buttons.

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
- The text "Agent Buddy: A session needs you".
- A request ID.
- A sealed blob that only the phone can open.

The app's notification extension opens the blob on the phone and puts the session, the command and
the buttons in its place.

## What it costs

Nothing, for one person. A room sleeps between messages (WebSocket hibernation). Keep-alive pings
are answered without waking it. While it sleeps, it isn't billed for time.

Rough traffic:
- A connected Mac sends a ping every 25 seconds.
- While a session works, the bridge sends a state update every few seconds at most.
- Each approval sends a push.

All of that stays well inside the Workers Free plan's daily allowance of Durable Object requests.
In that allowance, 20 incoming WebSocket messages count as one request. See
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
for the current numbers.

## What it stores and logs

- **Stored**, for each room:
  - the times of the last minute's pushes, which enforce the 30-a-minute limit;
  - a hash of the credential that the Mac, and each phone ID, first connected with. After that the
    room refuses any other credential for the same name, and phones the Mac removed are blocked.
- **Not stored:** messages, keys or push tokens.
- **Logs:** off in `wrangler.toml` (`observability.enabled = false`). The relay prints only Apple's
  errors (`apns <status> <reason>`). You can watch them with `npx wrangler tail`.

The room's name is a hash of a secret that only your Mac and your phones have. Anyone who doesn't
have that secret gets `401` and never reaches a room. Someone who has it (a phone you removed, say)
still can't read anything, and can't take the place of your Mac or of a paired phone. The Mac
doesn't answer phones it hasn't paired.

Anyone can make a room of their own on your relay and send pushes through it. They can only reach
phones whose push tokens they already have, and only 30 a minute per room. If that ever matters,
turn push off by deleting the secrets (`npx wrangler secret delete APNS_KEY`).

## Run it locally

```bash
npm run dev              # wrangler dev on 127.0.0.1:8787
```

Point a test bridge at it with `ws://127.0.0.1:8787`. The bridge and the app accept `ws://` only for
`127.0.0.1` and `localhost`. A real phone needs the deployed relay, or another `wss://` address
that reaches this one.

## Test

```bash
npm test                                   # the bridge, this relay and a scripted phone, end to end
npm test -- --swift ../build/ios/interop   # also the app's own Swift code (ios/Tools/check.sh builds it)
```

The test starts its own bridge on a spare port, with throwaway settings. It never touches your
bridge, your hooks or your `~/.claude`.
