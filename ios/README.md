# Agent Buddy for iPhone

A native iPhone app for Blip. Most people should use the web app instead: the relay serves it,
it works on iPhone and Android, and there's nothing to build ([docs/05-phone.md](../docs/05-phone.md)).
This app is the option for those who want the phone's key in the Secure Enclave, Face ID before
approvals, and code that doesn't come from the relay. It works as before, with the same protocol
and relay, but gets no new features for now. With it you can:

- see every Claude Code session on your paired Macs;
- answer permission prompts, Claude's questions and plans;
- send messages to a session.

The design and the protocol are in [docs/05-phone.md](../docs/05-phone.md). The app is SwiftUI,
for iOS 17 and later, and has no dependencies.

"Agent Buddy" is a working name.

## Build and run

You need:

- **Xcode 16 or later.** The project uses Xcode 16's folder-synced groups.
- **An Apple Developer Program membership**, for push notifications. A free account can run the
  app on your own phone for 7 days at a time, without push.
- **A relay** ([relay/README.md](../relay/README.md)), and phone access turned on in Blip on
  your Mac.

Then:

1. Open `ios/AgentBuddy.xcodeproj`.
2. For both targets, **AgentBuddy** and **NotificationService**, go to *Signing & Capabilities* and
   choose your team.
   - If Xcode says the bundle ID is taken, change `io.github.aminalam.agentbuddy` to your own, in
     both targets. The extension's ID must start with the app's.
   - Use the same ID as `APNS_TOPIC` on the relay.
3. Choose your iPhone and press Run.
4. In the app, tap **Scan the code**. On the Mac, choose **Blip → Phone Access → Pair a
   Phone…** and point the camera at the code.
5. Both show six digits. If they're the same, choose **Pair** on the Mac. Until then the phone gets
   nothing.

**Look around first, with a demo** fills the app with made-up sessions. You can try it without a
Mac.

## What's where

| Path | What |
|---|---|
| `AgentBuddy/Core/E2E.swift` | The handshake, the session keys and the sealed messages. It matches `bridge/e2e.js` byte for byte |
| `AgentBuddy/Core/Pairing.swift` | The pairing link from the QR code, the pairings kept in the keychain, and each Mac's key (in the Secure Enclave when there is one) |
| `AgentBuddy/Core/MacLink.swift` | One paired Mac: the relay socket, reconnects, the handshake, requests and their acks |
| `AgentBuddy/Core/AppModel.swift` | All Macs together: sessions, requests, pairing, push |
| `AgentBuddy/Core/Models.swift` | What the bridge sends (sessions, requests, today, plan usage) |
| `AgentBuddy/Core/Auth.swift`, `Keychain.swift`, `Demo.swift` | Face ID; the keychain, shared with the notification extension; the demo Mac |
| `AgentBuddy/UI/` | The screens. `Face.swift` is the buddy's face, the same one as on the menu bar and the OLED |
| `AgentBuddy/App/` | iOS only: the app's entry point, notifications and their buttons, and the QR scanner |
| `NotificationService/` | Opens the sealed push on the phone and shows what Claude wants |
| `Config/` | The two targets' Info.plists and entitlements |
| `Tools/` | Checks that run on a Mac without Xcode (below) |

## Check it without Xcode

```bash
ios/Tools/check.sh
```

This needs only the Command Line Tools. It:

- compiles `Core/` and `UI/` for macOS;
- renders the screens at iPhone size, in light and dark, to `build/ios/shots/`;
- builds `build/ios/interop`, which runs the app's own Swift core as a phone against a real bridge
  and relay:

```bash
(cd relay && npm install && npm test -- --swift ../build/ios/interop)
```

`check.sh` leaves out `App/` and `NotificationService/` (UIKit, AVFoundation), and only Xcode
builds those. On Apple silicon the interop test uses a real Secure Enclave key.

## Notifications

- The app asks for permission after the first pairing.
- **A plain command, shown whole,** arrives with **Deny** and **Allow**. Allow needs the phone to
  be unlocked.
- **A risky command, or one too long for the notification,** gets **Deny** and **Open**. In the
  app, allowing a risky one asks for Face ID.
- **With "Face ID for every approval" on,** Allow never appears on a notification.
- **Questions and plans** get **Open**.
- **The buttons come from the sealed payload.** The notification extension opens it with the
  pairing keys and picks the buttons from what's inside. The app answers the request named inside,
  never anything the relay sent in clear. The app shares those keys with the extension through a
  keychain group (`$(AppIdentifierPrefix)io.github.aminalam.agentbuddy.shared`).

Debug builds register with Apple's development push server. TestFlight and App Store builds use
production. The relay sends each phone's notifications to the server that phone asked for.

## Not done yet

- **A TestFlight / App Store release.** That needs screenshots, a privacy label ("data not
  collected": nothing leaves the phone except end-to-end encrypted messages to your own Mac), and
  the final name.
- **Live Activities** for a long-running session.
- **iPad layout** (it runs, as a large iPhone).
