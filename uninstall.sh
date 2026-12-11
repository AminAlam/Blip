#!/usr/bin/env bash
# Removes Blip: the menu bar app and its login item, the bridge service (launchd or
# systemd), the bridge's copy, and the Claude Code hooks. Your settings and usage history stay
# unless you add --purge. Safe to run again. Never uses sudo.
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"   # also when started as `sh uninstall.sh`
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$ROOT/scripts/lib.sh"

usage() {
  cat <<'EOF'
Removes Blip.

Usage: ./uninstall.sh [options]

  --purge        also delete Blip's own settings (state.json), phone pairings
                 (remote.json, relay.json, remote-log.jsonl), usage history and log
  --keep-hooks   leave the hooks in ~/.claude/settings.json (to switch setups:
                 ./uninstall.sh --keep-hooks, then ./install.sh with the other one)
  --dry-run      show what would be removed; change nothing
  -h, --help     this help

Removes: the hooks (only ours, via bridge/install-hooks.js --uninstall, after a backup),
~/Applications/Blip.app and its login item, the launchd agent or systemd user
service, and the bridge's copy. Keeps, unless --purge: Blip's state.json,
usage.json, and remote.json with its log (phone pairings) and relay.json (where the relay is).
The relay itself stays on your Cloudflare account: the end of the run says how to delete it.
The rest of ~/.claude/settings.json is never touched.
EOF
}

PURGE=0 KEEP_HOOKS=0 DRY=0
for arg in "$@"; do
  case "$arg" in
    --purge) PURGE=1 ;;
    --keep-hooks) KEEP_HOOKS=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n\n' "$arg" >&2; usage >&2; exit 2 ;;
  esac
done
[ "$(id -u)" != 0 ] || die "Run this as yourself, not as root or with sudo."
TMP=$(mktemp -d "${TMPDIR:-/tmp}/claude-buddy-uninstall.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

# the port of the installed bridge service (or else the one our hooks report to), unless BUDDY_PORT
# says otherwise
[ -n "${BUDDY_PORT:-}" ] || PORT=$(installed_port)
# the relay on Cloudflare, if phone access was set up: it isn't ours to delete, but say so at the end
relay=$(sed -n 's/^  "relay": "wss:\/\/\([^"]*\)".*/\1/p' "$DATA/remote.json" 2>/dev/null | head -n 1 || true)
# (or deployed, and phone access never turned on)
[ -n "$relay" ] || relay=$(sed -n 's/^  "address": "https:\/\/\([^"]*\)".*/\1/p' "$DATA/relay.json" 2>/dev/null | head -n 1 || true)

echo "Blip: uninstalling."
[ "$DRY" = 0 ] || echo "Dry run: nothing will be changed."

hooks_left=0
# --- the hooks: only ours, through the same script that added them (it backs the file up first)
say "Claude Code hooks ($(tilde "$SETTINGS"))"
if [ "$KEEP_HOOKS" = 1 ]; then
  note "kept (--keep-hooks)"
elif [ ! -f "$SETTINGS" ] || ! grep -q '127\.0\.0\.1:[0-9]*/hook' "$SETTINGS"; then
  ok "none of ours there"
elif NODE=$("$ROOT/scripts/find-node.sh" 2>/dev/null); then
  if [ "$DRY" = 1 ]; then
    if "$NODE" "$ROOT/bridge/install-hooks.js" --uninstall --dry-run > "$TMP/after.json" 2> "$TMP/hooks.err"; then
      "$NODE" -e 'const fs = require("fs"); process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(process.argv[1], "utf8")), null, 2) + "\n")' \
        "$SETTINGS" > "$TMP/before.json"
      would "make this change (after a backup):"
      { diff -u --label "~/.claude/settings.json (now)" --label "~/.claude/settings.json (without the hooks)" \
          "$TMP/before.json" "$TMP/after.json" || true; } | sed 's/^/    /'
    else
      sed 's/^/       /' "$TMP/hooks.err"; warn "the real run will leave the hooks in place until the file is fixed"
    fi
  elif "$NODE" "$ROOT/bridge/install-hooks.js" --uninstall > "$TMP/hooks.out" 2>&1; then
    sed 's/^/       /' "$TMP/hooks.out"
  else
    sed 's/^/       /' "$TMP/hooks.out"
    warn "the hooks are still there. Fix the file (above), then run ./uninstall.sh again for them."
    hooks_left=1
  fi
else
  warn "no Node.js to remove them with. Remove them by hand: in $(tilde "$SETTINGS"), delete every hook"
  note "whose command contains 127.0.0.1:$PORT/hook (or restore a backup: $(tilde "$SETTINGS").claude-buddy-backup-*)."
fi

# --- the menu bar app (macOS), under its name or the one before the rename (Claude Buddy.app)
if [ -n "$APP" ]; then
  say "Menu bar app ($(tilde "$APP"))"
  if [ ! -d "$APP" ] && [ ! -d "$OLD_APP" ]; then ok "not installed"; fi
  for app in "$APP" "$OLD_APP"; do
    [ -d "$app" ] || continue
    if [ "$DRY" = 1 ]; then would "turn off the login item of $(tilde "$app"), quit it and delete it"; continue; fi
    "$app/Contents/MacOS/ClaudeBuddy" --login off 2>/dev/null | sed 's/^/       /' || true
    if pgrep -f "$(rx "$app/Contents/MacOS/ClaudeBuddy")" >/dev/null 2>&1; then   # this one, not another account's
      osascript -e 'quit app id "local.claude-buddy.menubar"' >/dev/null 2>&1 || true
      sleep 1
      pkill -f "$(rx "$app/Contents/MacOS/ClaudeBuddy")" 2>/dev/null || true
    fi
    pkill -f "$BRIDGE_RX" 2>/dev/null || true   # its bridge, if it outlived it
    /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister \
      -u "$app" >/dev/null 2>&1 || true
    rm -rf "$app"
    ok "removed $(tilde "$app") (and its login item)"
  done
fi

# --- the bridge service
if [ -n "$PLIST" ]; then
  say "Bridge service (launchd agent $LABEL)"
  # only ours: the label belongs to the user, so another home folder's install can hold it
  loaded=$(launchd_path)
  [ -z "$loaded" ] || [ "$loaded" = "$PLIST" ] ||
    note "the one loaded now comes from $loaded, another home folder's install: left alone"
  if [ ! -f "$PLIST" ] && [ "$loaded" != "$PLIST" ]; then ok "not installed"
  elif [ "$DRY" = 1 ]; then would "stop it and delete $(tilde "$PLIST")"
  else
    if [ "$loaded" = "$PLIST" ]; then launchd_stop; rm -f "$PLIST"; ok "stopped and removed"
    else rm -f "$PLIST"; ok "removed $(tilde "$PLIST") (it wasn't loaded)"
    fi
  fi
fi
if [ -n "$UNIT" ]; then
  say "Bridge service (systemd user unit $UNIT_NAME)"
  if [ ! -f "$UNIT" ]; then ok "not installed"
  elif [ "$DRY" = 1 ]; then would "stop and disable it, delete $(tilde "$UNIT")"
  else
    if has_systemd; then systemctl --user disable --now "$UNIT_NAME" 2>/dev/null || true; fi
    rm -f "$UNIT"
    if has_systemd; then systemctl --user daemon-reload || true; fi
    ok "stopped and removed"
  fi
  # started without systemd (WSL without systemd)
  if pgrep -f "$BRIDGE_RX" >/dev/null 2>&1; then
    if [ "$DRY" = 1 ]; then would "stop the bridge running in the background"
    else pkill -f "$BRIDGE_RX" || true; ok "stopped the bridge running in the background"
    fi
  fi
fi

# --- files
say "Files in $(tilde "$DATA")"
if [ ! -d "$DATA" ]; then ok "none"
elif [ "$PURGE" = 1 ]; then
  if [ "$DRY" = 1 ]; then would "delete $(tilde "$DATA") (settings, phone pairings, usage history) and the log"
  else
    rm -rf "$DATA"
    [ -z "$APP" ] || rm -f "$LOG"
    ok "deleted, with Blip's settings and usage history (--purge)"
  fi
else
  # control.key only opens the running bridge's phone settings: the next bridge makes a new one
  if [ ! -e "$DATA/bridge" ] && [ ! -e "$DATA/node-path" ]; then ok "the bridge's copy is gone already"
  elif [ "$DRY" = 1 ]; then would "delete the bridge's copy ($(tilde "$DATA/bridge")), node-path and control.key"
  else rm -rf "$DATA/bridge" "$DATA/bridge.new" "$DATA/node-path" "$DATA/control.key"; ok "deleted the bridge's copy"
  fi
  kept=$(cd "$DATA" 2>/dev/null && ls -A | grep -v -x -e bridge -e bridge.new -e node-path -e control.key | tr '\n' ' ' || true)
  [ -z "$kept" ] || note "kept Blip's settings and history: $kept(./uninstall.sh --purge deletes them)"
fi

# --- done?
if [ "$DRY" = 1 ]; then
  echo
  echo "Dry run finished: nothing was changed. To uninstall: $([ -z "${BUDDY_PORT:-}" ] || echo "BUDDY_PORT=$BUDDY_PORT ")./uninstall.sh$([ "$PURGE" = 0 ] || echo ' --purge')$([ "$KEEP_HOOKS" = 0 ] || echo ' --keep-hooks')"
  exit 0
fi
say "Checking"
case "$(probe_port)" in
  ours) warn "a Blip bridge still answers on 127.0.0.1:$PORT. This uninstaller didn't start it: one run by hand"
        note "(make bridge, npm start), or another user's. If it is yours, stop it where it was started." ;;
  *) ok "nothing answers on 127.0.0.1:$PORT any more" ;;
esac
backups=$({ ls "$SETTINGS".claude-buddy-backup-* 2>/dev/null || true; } | wc -l | tr -d ' ')
if [ "$backups" != 0 ]; then
  note "kept: $backups backup(s) of settings.json, one from before each change: $(tilde "$SETTINGS").claude-buddy-backup-*"
  note "(the time in each name is UTC). Delete them once you don't need them."
fi
if [ -n "$relay" ]; then
  note "your relay is still on Cloudflare, at https://$relay. If no other computer uses it, delete the Worker"
  case "$relay" in
    *.workers.dev) note "in the Cloudflare dashboard, or here: (cd relay && npm ci && npx wrangler delete --name ${relay%%.*})" ;;
    *) note "in the Cloudflare dashboard." ;;
  esac
fi
echo
if [ "$hooks_left" = 1 ]; then
  echo "Blip is uninstalled, except for its hooks in $(tilde "$SETTINGS") (see above)."
  exit 1
fi
if [ "$KEEP_HOOKS" = 1 ]; then echo "Blip is uninstalled; its hooks stay in $(tilde "$SETTINGS") (--keep-hooks)."
else echo "Blip is uninstalled. Claude Code sessions that are already open keep their hooks until they end."
fi
