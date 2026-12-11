#!/bin/sh
# Builds "Blip.app" (menu bar app), installs it in ~/Applications, copies the bridge to
# ~/Library/Application Support/Claude Buddy/bridge, records which node runs it, turns on Start at
# Login and launches it. (./install.sh runs this for the menu bar setup.)
#
#   app/build.sh               build + install + launch
#   app/build.sh --no-install  just build into build/app
#   BUDDY_NODE=/path/to/node app/build.sh   run the bridge with this node (default: scripts/find-node.sh picks one)
#   BUDDY_HARDWARE=off app/build.sh          also switch the hardware off in state.json (install.sh --no-hardware)
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
APP_NAME="Blip.app"
OUT="$ROOT/build/app/$APP_NAME"
DEST="$HOME/Applications/$APP_NAME"
OLD_DEST="$HOME/Applications/Claude Buddy.app"   # the app before the rename to Blip: replaced below
SUPPORT="$HOME/Library/Application Support/Claude Buddy"   # the old name, kept: existing installs live there
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

echo "==> compiling"
rm -rf "$OUT"
mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources"
# target = LSMinimumSystemVersion in Info.plist, so the compiler flags anything newer
swiftc -O -parse-as-library -target "$(uname -m)-apple-macos14.0" \
  -o "$OUT/Contents/MacOS/ClaudeBuddy" "$ROOT"/app/*.swift
cp "$ROOT/app/Info.plist" "$OUT/Contents/Info.plist"
# where the "Build a Blip…" menu item leads: BUDDY_PROJECT_URL here, or BuddyProjectURL in app/Info.plist
if [ -n "${BUDDY_PROJECT_URL:-}" ]; then
  /usr/libexec/PlistBuddy -c "Set :BuddyProjectURL $BUDDY_PROJECT_URL" "$OUT/Contents/Info.plist"
fi
codesign --force --sign - "$OUT"   # ad-hoc signature: enough to run on this Mac

[ "${1:-}" = "--no-install" ] && { echo "built $OUT"; exit 0; }

# The app can't see your shell's PATH, so a node from nvm, fnm, asdf or Volta is invisible to it.
# Pick one here, where the shell is, and write down where it is (app/NodeFinder.swift reads it).
NODE=$("$ROOT/scripts/find-node.sh")
echo "==> node: $NODE ($("$NODE" --version))"

# One app per account: its login item and its one running copy go by the bundle ID, whatever HOME says.
# From another home folder (a test install), this would meddle with the real one.
ACCOUNT_HOME=$("$NODE" -p 'require("node:os").userInfo().homedir')
if ! [ "$HOME" -ef "$ACCOUNT_HOME" ]; then
  echo "HOME is $HOME, but this account's home folder is $ACCOUNT_HOME: the app can only be installed from there." >&2
  echo "To compile it without installing it: app/build.sh --no-install" >&2
  exit 1
fi

echo "==> copying the bridge to $SUPPORT/bridge"
# the clone may live in ~/Documents or ~/Desktop, which macOS shields from background apps, so run a copy
if [ ! -d "$ROOT/bridge/node_modules" ]; then
  (cd "$ROOT/bridge" && PATH="$(dirname "$NODE"):$PATH" npm install --no-fund --no-audit) ||
    echo "    npm install failed: the bridge runs, but without the buddy hardware (serialport is optional)"
fi
mkdir -p "$SUPPORT/bridge"
rsync -a --delete --exclude .state.json --exclude ".usage.json*" --exclude ".remote*.json*" --exclude control.key "$ROOT/bridge/" "$SUPPORT/bridge/"
printf '%s\n' "$NODE" > "$SUPPORT/node-path"
# carry over settings from a bridge you ran by hand, the first time
if [ ! -f "$SUPPORT/state.json" ] && [ -f "$ROOT/bridge/.state.json" ]; then
  cp "$ROOT/bridge/.state.json" "$SUPPORT/state.json"
fi

echo "==> installing $DEST"
# quit the copy installed here (not another account's or home folder's), and the bridge it ran;
# pgrep and pkill read the paths as regular expressions, hence rx
rx() { printf '%s' "$1" | sed 's/[][\.*^$+?(){}|]/\\&/g'; }
for app in "$DEST" "$OLD_DEST"; do
  if pgrep -f "$(rx "$app/Contents/MacOS/ClaudeBuddy")" >/dev/null 2>&1; then
    osascript -e 'quit app id "local.claude-buddy.menubar"' >/dev/null 2>&1 || true
    sleep 1
    pkill -f "$(rx "$app/Contents/MacOS/ClaudeBuddy")" 2>/dev/null || true
  fi
done
# the same app under its old name: its login item goes, then the app (same bundle id, so the
# notification permission carries over to Blip.app)
if [ -d "$OLD_DEST" ]; then
  echo "==> replacing $OLD_DEST (the old name)"
  "$OLD_DEST/Contents/MacOS/ClaudeBuddy" --login off >/dev/null 2>&1 || true
  "$LSREGISTER" -u "$OLD_DEST" >/dev/null 2>&1 || true
  rm -rf "$OLD_DEST"
fi
pkill -f "$(rx "$SUPPORT/bridge/server.js")" 2>/dev/null || true
sleep 1
# switched off before the app starts its bridge, which then never even lists the USB ports
if [ "${BUDDY_HARDWARE:-}" = off ]; then
  "$NODE" -e '
    const fs = require("fs"), file = process.argv[1];
    let settings = {};
    try { settings = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    settings.hardware = false;
    fs.writeFileSync(file, JSON.stringify(settings, null, 2));' "$SUPPORT/state.json"
  echo "==> hardware off: the bridge won't look at USB ports (the control panel's Settings turn it back on)"
fi
mkdir -p "$HOME/Applications"
rm -rf "$DEST"
cp -R "$OUT" "$DEST"
"$LSREGISTER" -f "$DEST" >/dev/null 2>&1 || true

echo "==> start at login"
"$DEST/Contents/MacOS/ClaudeBuddy" --login on || true

# without BUDDY_NODE, so it finds node as it will at login: from node-path
env -u BUDDY_NODE open "$DEST"
echo "==> Blip is running: look for its icon in the menu bar"
