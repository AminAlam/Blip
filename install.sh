#!/usr/bin/env bash
# Installs Blip for your user, on macOS or Linux. Run it again at any time: it updates
# what is there and keeps your settings. It never uses sudo. Options: ./install.sh --help.
# The walk-through (also for coding agents) is INSTALL.md.
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"   # also when started as `sh install.sh`
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$ROOT/scripts/lib.sh"

usage() {
  cat <<'EOF'
Installs Blip, which shows what your Claude Code sessions are doing, and lets you answer them
from your phone.

Usage: ./install.sh [setup] [options]       install, or update what is there
       ./install.sh --phone [options]       the same, and set up your phone
       ./install.sh --update [--deploy]     get the newest version and update everything

Setup, one of:
  --menubar       the macOS menu bar app. It runs the bridge itself and starts at login.
                  (The default on macOS.)
  --bridge-only   just the bridge, kept running by launchd (macOS) or systemd --user (Linux).
                  For a buddy without the Mac app, or for Linux. (The default on Linux.)

Options:
  --hooks         connect Claude Code: add hooks to ~/.claude/settings.json (backed up first)
  --no-hooks      leave ~/.claude/settings.json alone
                  With neither, the installer shows the change and asks; when there is no
                  terminal to ask in, it leaves the file alone.
  --no-hardware   never look for a buddy on USB. This is saved; turn it back on in the
                  control panel (Settings).
  --dry-run       check what's needed and show what would happen, including the exact change
                  to ~/.claude/settings.json. Changes nothing, and contacts nobody.
  -h, --help      this help

Your phone (needs Node.js 22.12 or newer, and a Cloudflare account; the free plan is enough):
  --phone         also deploy a relay to your own Cloudflare account, turn on phone access and pair
                  your phone. It explains each step and asks before it deploys. Run it again to
                  pair another phone, or to carry on where it stopped.
  --deploy        yes to that question: deploy the relay without asking
  --relay URL     use a relay you already have (from another computer) instead of a new one
  --conversations, --no-conversations
                  show conversations on your phone, or stop showing them. Off unless you turn it on.
  --start-sessions, --no-start-sessions
                  let your phone start Claude Code sessions, or stop letting it. Off unless you
                  turn it on.
                  Without these four, the installer asks; when there is no terminal to ask in, it
                  leaves both as they are.
  Any of these sets up the phone, as if you had said --phone.

Updating:
  --update        git pull, then the relay (if you have one, and it changed), then Blip on this
                  computer, with the setup it was installed with. It asks before it deploys the
                  relay; --deploy says yes.

Environment:
  BUDDY_PORT=7338         the bridge's port (default 7337; the menu bar app always uses 7337)
  BUDDY_NODE=/path/node   the Node.js to use (default: found for you, see scripts/find-node.sh)
  CLOUDFLARE_ACCOUNT_ID   which account gets the relay, when your Cloudflare login has several
  CLOUDFLARE_API_TOKEN    log in to Cloudflare with a token instead of a browser (wrangler reads it)

What the hooks do: on each Claude Code event (a session starts, you send a prompt, a tool runs,
Claude finishes) a one-line curl posts the event to the bridge on 127.0.0.1. One more lets a paired
phone, or away mode, answer permission requests. Nothing leaves your machine unless you set up the
phone.

Uninstall: ./uninstall.sh
EOF
}

MODE="" HOOKS=ask NO_HARDWARE=0 DRY=0 PHONE=0 UPDATE=0 DEPLOY=ask RELAY_ARG="" CONVERSATIONS=ask START_SESSIONS=ask
want_relay=0
for arg in "$@"; do
  if [ "$want_relay" = 1 ]; then RELAY_ARG=$arg; want_relay=0; continue; fi
  case "$arg" in
    --menubar|--menu-bar) MODE=menubar ;;
    --bridge-only) MODE=bridge ;;
    --hooks) HOOKS=yes ;;
    --no-hooks) HOOKS=no ;;
    --no-hardware) NO_HARDWARE=1 ;;
    --dry-run) DRY=1 ;;
    --phone) PHONE=1 ;;
    --update) UPDATE=1 ;;
    --deploy) DEPLOY=yes ;;
    --relay) PHONE=1; want_relay=1 ;;
    --relay=*) PHONE=1; RELAY_ARG=${arg#--relay=} ;;
    --conversations) PHONE=1; CONVERSATIONS=yes ;;
    --no-conversations) PHONE=1; CONVERSATIONS=no ;;
    --start-sessions) PHONE=1; START_SESSIONS=yes ;;
    --no-start-sessions) PHONE=1; START_SESSIONS=no ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n\n' "$arg" >&2; usage >&2; exit 2 ;;
  esac
done

[ "$want_relay" = 0 ] || die "--relay needs the relay's address: --relay https://blip-relay.you.workers.dev"
[ "$DEPLOY" = ask ] || [ "$UPDATE" = 1 ] || PHONE=1

[ "$(id -u)" != 0 ] || die "Run this as yourself, not as root or with sudo: Blip installs into your home folder."

# --update: the newest version first. Then this script again, as it may have changed too.
if [ "$UPDATE" = 1 ] && [ -z "${BLIP_PULLED:-}" ]; then
  say "Getting the newest version (git pull)"
  if [ "$DRY" = 1 ]; then would "run git pull --ff-only in $(tilde "$ROOT"), then go on with the new version"
  else
    git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 ||
      die "$(tilde "$ROOT") isn't a git clone, so there is nothing to pull. Download Blip again, or clone it, and run ./install.sh there."
    git -C "$ROOT" pull --ff-only ||
      die "git pull didn't work (above), so nothing was updated. If your own changes are in the way, commit or stash them, then run this again."
    export BLIP_PULLED=1
    exec "$BASH" "$ROOT/install.sh" "$@"
  fi
fi

# --phone and --update keep the setup that is installed: its kind, and its port
installed=""
if [ -n "$PLIST" ] && [ -f "$PLIST" ]; then installed=bridge
elif [ -n "$APP" ] && { [ -d "$APP" ] || [ -d "$OLD_APP" ]; }; then installed=menubar
elif [ -n "$UNIT" ] && { [ -f "$UNIT" ] || [ -d "$DATA/bridge" ]; }; then installed=bridge
fi
if [ "$UPDATE" = 1 ] || [ "$PHONE" = 1 ]; then
  [ "$UPDATE" = 0 ] || [ -n "$installed" ] || die "Blip isn't installed for this user, so there is nothing to update. To install it: ./install.sh"
  if [ -n "$installed" ] && [ "${MODE:-$installed}" = "$installed" ]; then
    MODE=$installed
    [ "$MODE" = menubar ] || [ -n "${BUDDY_PORT:-}" ] || PORT=$(installed_port)
  fi
fi
case "$OS" in
  Darwin) MODE=${MODE:-menubar} ;;
  Linux)
    MODE=${MODE:-bridge}
    [ "$MODE" = bridge ] || die "The menu bar app is for macOS. On Linux: ./install.sh --bridge-only"
    ;;
  *) die "This installer is for macOS and Linux ($OS here). Nobody has tried Blip on Windows yet: see INSTALL.md." ;;
esac
[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1024 ] && [ "$PORT" -le 65535 ] ||
  die "BUDDY_PORT=$PORT is not a port number from 1024 to 65535."
[ "$MODE" = bridge ] || [ "$PORT" = 7337 ] ||
  die "The menu bar app always uses port 7337. Unset BUDDY_PORT, or use --bridge-only."

TMP=$(mktemp -d "${TMPDIR:-/tmp}/claude-buddy-install.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

if [ "$MODE" = menubar ]; then what="the menu bar app (with the bridge inside)"
elif [ "$OS" = Darwin ]; then what="the bridge, as a launchd agent"
else what="the bridge, as a systemd user service"
fi
if [ "$UPDATE" = 1 ]; then echo "Blip: updating $what on port $PORT."
else echo "Blip: installing $what on port $PORT$([ "$PHONE" = 0 ] || echo ", and setting up your phone")."
fi
[ "$DRY" = 0 ] || echo "Dry run: nothing will be changed."

# ------------------------------------------------------------------ what's needed

say "Checking what's needed"
problems=0
need() { printf '  NO   %s\n' "$1"; shift; for line in "$@"; do note "$line"; done; problems=$((problems + 1)); }

if [ "$MODE" = menubar ]; then
  macos=$(sw_vers -productVersion)
  if [ "${macos%%.*}" -ge 14 ]; then ok "macOS $macos"
  else need "macOS 14 or newer for the menu bar app (this is $macos)" "Use the bridge alone instead: ./install.sh --bridge-only"
  fi
  if xcode-select -p >/dev/null 2>&1 && swiftc=$(xcrun --find swiftc 2>/dev/null); then ok "swiftc: $swiftc"
  else need "swiftc, from Apple's Command Line Tools (Xcode itself isn't needed)" \
    "Install them: xcode-select --install   (a dialog opens; it takes a few minutes)"
  fi
fi

if command -v curl >/dev/null 2>&1; then ok "curl: $(command -v curl)"
else need "curl: the hooks use it to reach the bridge" "Install it with your package manager, e.g. sudo apt install curl"
fi

# Node.js 20 runs the bridge. Phone access needs 22 (its WebSocket), and wrangler, which deploys the
# relay, 22.12 (relay/package-lock.json).
phone_was_on=0
if grep -q '^  "enabled": true' "$DATA/remote.json" 2>/dev/null; then phone_was_on=1; fi
node_min=20
if [ "$PHONE" = 1 ] || [ "$UPDATE$phone_was_on" = 11 ]; then node_min=22.12; fi
NODE="" NPM=""
if [ "$node_min" = 20 ] && [ "$phone_was_on" = 1 ]; then
  NODE=$(BUDDY_NODE_MIN=22 "$ROOT/scripts/find-node.sh" 2>/dev/null) ||
    warn "phone access is on, and needs Node.js 22 or newer: with an older one, your phone stops working"
fi
if [ -n "$NODE" ] || NODE=$(BUDDY_NODE_MIN=$node_min "$ROOT/scripts/find-node.sh" 2>"$TMP/node.err"); then
  ok "node $("$NODE" --version): $NODE"
  if [ -x "$(dirname "$NODE")/npm" ]; then NPM="$(dirname "$NODE")/npm"
  else NPM=$(command -v npm 2>/dev/null || true)
  fi
  if [ -n "$NPM" ]; then ok "npm $(PATH="$(dirname "$NODE"):$PATH" "$NPM" --version): $NPM"
  else need "npm, which comes with Node.js" "Reinstall Node.js the way you installed it (for Homebrew: brew reinstall node)"
  fi
else
  NODE=""
  if [ "$node_min" = 20 ]; then need "Node.js 20 or newer"
  else need "Node.js $node_min or newer, for your phone (Blip without it runs on 20)"
  fi
  sed 's/^/       /' "$TMP/node.err"
fi

if [ "$OS" = Linux ]; then
  if has_systemd; then ok "systemd --user"
  elif systemctl --user show-environment >/dev/null 2>&1; then
    warn "no systemd user session for $HOME (it has another home folder): the bridge will run in the background until you log out"
  else warn "no systemd user session: the bridge will run in the background until you log out"
    note "To keep it running, enable systemd, then run this again."
  fi
fi

[ "$problems" = 0 ] || die "Install what is missing (above), then run ./install.sh again."
# npm and npm-run scripts look for `node` on the PATH: make it this one
export PATH="$(dirname "$NODE"):$PATH"

# ------------------------------------------------------------------ what is there already

say "Looking for an earlier install"
installed_app=""   # the menu bar app, under its name or the one before the rename
if [ -n "$APP" ]; then
  if [ -d "$APP" ]; then installed_app=$APP; elif [ -d "$OLD_APP" ]; then installed_app=$OLD_APP; fi
fi
# One app per account: its login item and its one running copy go by the app's ID, whatever HOME says
if [ "$MODE" = menubar ]; then
  account_home=$("$NODE" -p 'require("node:os").userInfo().homedir')
  [ "$HOME" -ef "$account_home" ] || die "HOME is $HOME, but this account's home folder is $account_home.
  The menu bar app can only be installed from there: macOS keeps one per account, so this would meddle with that one.
  For a test install in another folder, use the bridge alone: BUDDY_PORT=7338 ./install.sh --bridge-only"
fi
if [ "$OS" = Darwin ] && [ "$MODE" = bridge ] && [ -n "$installed_app" ]; then
  die "The menu bar app is installed ($(tilde "$installed_app")) and runs its own bridge; a second one would fight it for the port.
  Keep the app:          ./install.sh --menubar
  Or remove it first:    ./uninstall.sh --keep-hooks   and then ./install.sh --bridge-only"
fi
if [ "$OS" = Darwin ] && [ "$MODE" = bridge ] && launchd_loaded && [ "$(launchd_path)" != "$PLIST" ]; then
  die "A Blip bridge service ($LABEL) is already loaded, but from $(launchd_path), not $(tilde "$PLIST"):
  another home folder's install. Remove that one with its own ./uninstall.sh first."
fi
service=""   # an installed bridge service, which this run updates
if [ -n "$PLIST" ] && [ -f "$PLIST" ]; then service="launchd agent $(tilde "$PLIST")"; fi
if [ -n "$UNIT" ] && [ -f "$UNIT" ]; then service="systemd unit $(tilde "$UNIT")"; fi
if [ -z "$service" ] && [ "$MODE" = bridge ] && pgrep -f "$BRIDGE_RX" >/dev/null 2>&1; then
  service="started in the background by an earlier ./install.sh"   # Linux without systemd
fi
# the phone's options again, for the commands this suggests
phone_options() {
  if [ "$PHONE" = 1 ]; then printf ' --phone'; fi
  if [ -n "$RELAY_ARG" ]; then printf ' --relay %s' "$RELAY_ARG"; fi
  if [ "$DEPLOY" = yes ]; then printf ' --deploy'; fi
  case "$CONVERSATIONS" in yes) printf ' --conversations' ;; no) printf ' --no-conversations' ;; esac
  case "$START_SESSIONS" in yes) printf ' --start-sessions' ;; no) printf ' --no-start-sessions' ;; esac
}
# this command again on a free port, as a bridge-only install (the menu bar app always uses 7337);
# $1: extra options
on_another_port() {
  local next=7338 c
  [ "$PORT" = 7337 ] || next=$((PORT + 1))
  c="BUDDY_PORT=$next ./install.sh --bridge-only${1:+ $1}"
  [ "$HOOKS" = yes ] && c="$c --hooks"
  [ "$HOOKS" = no ] && c="$c --no-hooks"
  c="$c$(phone_options)"
  [ "$DRY" = 1 ] && c="$c --dry-run"
  printf '%s' "$c"
}
listener() { local who; who=$(port_owner); [ -z "$who" ] || printf '\n  Listening there: %s' "$who"; }

switching=0  # --menubar over an earlier --bridge-only: the app replaces the service
if [ "$MODE" = menubar ] && [ -n "$service" ]; then switching=1; fi

case "$(probe_port)" in
  free) ok "nothing is running on 127.0.0.1:$PORT yet" ;;
  ours)
    if ! bridge_is_ours; then
      die "A Blip bridge that this installer didn't set up answers on port $PORT.$(listener)
  If you started it by hand (make bridge, npm start), stop it there and run this again.
  If it belongs to someone or something else, or you're not sure, leave it alone and use another port,
  with the hardware off (that bridge has the buddy, if one is plugged in)$([ "$MODE" = bridge ] || printf '%s' ".
  The menu bar app always uses port 7337, so that means the bridge alone"):
  $(on_another_port --no-hardware)"
    elif [ "$MODE" = menubar ] && [ "$installed_app" = "$APP" ] && [ -n "$APP" ]; then ok "the menu bar app is installed: updating it"
    elif [ "$MODE" = menubar ] && [ -n "$installed_app" ]; then ok "the menu bar app is installed as $(tilde "$OLD_APP"): replacing it with $(tilde "$APP")"
    else ok "the bridge is running${service:+ ($service)}: updating it"
    fi
    ;;
  other)
    die "Something other than Blip is using 127.0.0.1:$PORT.$(listener)
  Stop it, or give the bridge another port:
  $(on_another_port "$([ "$NO_HARDWARE" = 0 ] || echo --no-hardware)")"
    ;;
esac
[ "$switching" = 0 ] || note "the bridge service from --bridge-only will be removed: the app runs the bridge itself"

# ------------------------------------------------------------------ the phone: the relay that's there

. "$ROOT/scripts/phone.sh"
phone_state
if [ -n "$RELAY_ARG" ]; then
  address=$(phone_helper normal "$RELAY_ARG") || die "That isn't a relay's address (above)."
  if [ -n "$RELAY" ] && [ "$RELAY" != "$address" ] && [ "$PHONES" != 0 ]; then
    warn "Blip uses the relay at $RELAY now. Phones paired through it have to pair again, at the new one."
  fi
  RELAY=$address
fi
if [ -n "$RELAY" ] && { [ "$PHONE" = 1 ] || [ "$UPDATE$PHONE_ON" = 11 ]; }; then relay_first; fi

# ------------------------------------------------------------------ install

# --phone over an install that is this folder's version already: nothing to build or restart
is_current() {
  [ "$PHONE" = 1 ] && [ "$UPDATE" = 0 ] && [ "$NO_HARDWARE" = 0 ] && [ "$MODE" = "$installed" ] || return 1
  [ "$(probe_port)" = ours ] && bridge_is_ours && [ "$(installed_node)" = "$NODE" ] || return 1
  diff -rq -x node_modules -x '.*' -x control.key "$ROOT/bridge" "$DATA/bridge" >/dev/null 2>&1 || return 1
  [ "$MODE" = bridge ] || { [ -d "$APP" ] && [ -z "$(find "$ROOT/app" -type f -newer "$APP/Contents/MacOS/ClaudeBuddy")" ]; }
}
CURRENT=0
if is_current; then
  CURRENT=1
  say "Blip on this computer"
  ok "installed already, and up to date"
fi

if [ "$CURRENT" = 0 ]; then   # ---- to the end of "is it up?"
say "Installing the bridge's dependencies (npm ci, in $(tilde "$ROOT/bridge"))"
if [ "$DRY" = 1 ]; then would "run: npm ci --omit=dev"
elif (cd "$ROOT/bridge" && "$NPM" ci --omit=dev --no-audit --no-fund --no-update-notifier); then ok "done"
else
  warn "npm ci failed (above). The bridge works without it, but can't talk to the buddy hardware:"
  note "that needs serialport, which is optional. To retry later: (cd bridge && npm ci --omit=dev), then ./install.sh again."
fi

# The bridge runs from a copy: macOS keeps background services out of ~/Documents and ~/Desktop,
# and the copy keeps running if you move or delete this folder.
copy_bridge() {
  if [ "$DRY" = 1 ]; then would "copy $(tilde "$ROOT/bridge") to $(tilde "$DATA/bridge")"; return; fi
  mkdir -p "$DATA"
  rm -rf "$DATA/bridge.new"
  cp -R "$ROOT/bridge" "$DATA/bridge.new"
  # not what a bridge run by hand in this folder keeps there: its settings, keys and pairings
  find "$DATA/bridge.new" -mindepth 1 -maxdepth 1 \( -name '.*' -o -name control.key \) -exec rm -rf {} +
  rm -rf "$DATA/bridge"
  mv "$DATA/bridge.new" "$DATA/bridge"
  ok "copied to $(tilde "$DATA/bridge")"
}

# $1: path; the content on stdin
write_file() {
  if [ "$DRY" = 1 ]; then would "write $(tilde "$1"):"; sed 's/^/         /'; return; fi
  mkdir -p "$(dirname "$1")"
  cat > "$1"
  ok "wrote $(tilde "$1")"
}

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

# --no-hardware: saved in the bridge's settings before it starts, so it never even lists the USB ports
save_hardware_off() {
  [ "$NO_HARDWARE" = 1 ] || return 0
  if [ "$DRY" = 1 ]; then would "save \"hardware\": false in $(tilde "$STATE") before the bridge starts"; return; fi
  mkdir -p "$(dirname "$STATE")"
  "$NODE" -e '
    const fs = require("fs"), file = process.argv[1];
    let settings = {};
    try { settings = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    settings.hardware = false;
    fs.writeFileSync(file, JSON.stringify(settings, null, 2));' "$STATE"
  ok "hardware off: the bridge won't look at USB ports (turn it back on in the control panel, Settings)"
}

# a bridge still running from this install's copy (started without a service, or left over):
# it would keep the port from the new one
stop_strays() {
  pkill -f "$BRIDGE_RX" 2>/dev/null || return 0
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do pgrep -f "$BRIDGE_RX" >/dev/null 2>&1 || return 0; sleep 0.3; done
}

if [ "$MODE" = menubar ]; then
  if [ "$switching" = 1 ]; then
    say "Removing the bridge service (the app runs the bridge from now on)"
    if [ "$DRY" = 1 ]; then would "stop $LABEL and delete $(tilde "$PLIST")"
    else launchd_stop; rm -f "$PLIST"; ok "removed"
    fi
  fi
  say "Building and installing the menu bar app (app/build.sh; about a minute)"
  if [ "$DRY" = 1 ]; then
    would "compile the app, install it as $(tilde "$APP"), copy the bridge to $(tilde "$DATA/bridge"),"
    note "record the node it runs in $(tilde "$DATA/node-path"), turn on Start at Login and open the app"
    [ ! -d "$OLD_APP" ] || note "and delete $(tilde "$OLD_APP"), the same app under its old name, with its login item"
    [ "$NO_HARDWARE" = 0 ] || note "and save \"hardware\": false in $(tilde "$STATE") before the app starts the bridge"
  else
    hardware=on; [ "$NO_HARDWARE" = 0 ] || hardware=off
    BUDDY_NODE="$NODE" BUDDY_HARDWARE=$hardware "$ROOT/app/build.sh"
  fi

elif [ "$OS" = Darwin ]; then
  say "Installing the bridge as a launchd agent ($LABEL)"
  if [ "$DRY" = 1 ]; then would "stop $LABEL if it runs"; else launchd_stop; stop_strays; fi
  copy_bridge
  save_hardware_off
  write_file "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Blip bridge, written by install.sh; ./uninstall.sh removes it. -->
<plist version="1.0">
<dict>
  <key>Label</key>             <string>$LABEL</string>
  <key>ProgramArguments</key>  <array><string>$(xml "$NODE")</string><string>$(xml "$DATA/bridge/server.js")</string></array>
  <key>WorkingDirectory</key>  <string>$(xml "$DATA/bridge")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>             <string>$(xml "$HOME")</string>
    <key>BUDDY_PORT</key>       <string>$PORT</string>
    <key>BUDDY_STATE_FILE</key> <string>$(xml "$STATE")</string>
    <key>PATH</key>             <string>$(xml "$(dirname "$NODE")"):/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key>         <true/>
  <key>KeepAlive</key>         <true/>
  <key>StandardOutPath</key>   <string>$(xml "$LOG")</string>
  <key>StandardErrorPath</key> <string>$(xml "$LOG")</string>
</dict>
</plist>
EOF
  if [ "$DRY" = 1 ]; then would "start it: launchctl bootstrap gui/$(id -u) $(tilde "$PLIST")"
  else
    mkdir -p "$(dirname "$LOG")"
    # right after a bootout, launchd can still be tearing the old one down: try a few times
    for try in 1 2 3 4 5 6; do
      if launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>"$TMP/launchctl.err"; then break; fi
      [ "$try" = 6 ] && die "launchctl couldn't start the bridge: $(cat "$TMP/launchctl.err")"
      sleep 1
    done
    ok "started; it starts again at every login"
  fi

else
  say "Installing the bridge as a systemd user service ($UNIT_NAME)"
  if has_systemd; then
    if [ "$DRY" = 1 ]; then would "stop $UNIT_NAME if it runs"; else systemctl --user stop "$UNIT_NAME" 2>/dev/null || true; stop_strays; fi
    copy_bridge
    save_hardware_off
    unit() { printf '%s' "$1" | sed -e 's/%/%%/g'; }   # systemd expands % specifiers
    write_file "$UNIT" <<EOF
# Blip bridge, written by install.sh; ./uninstall.sh removes it.
[Unit]
Description=Blip bridge (http://127.0.0.1:$PORT)

[Service]
ExecStart="$(unit "$NODE")" "$(unit "$DATA/bridge/server.js")"
WorkingDirectory=$(unit "$DATA/bridge")
Environment="HOME=$(unit "$HOME")" "BUDDY_PORT=$PORT" "BUDDY_STATE_FILE=$(unit "$STATE")"
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF
    if [ "$DRY" = 1 ]; then would "run: systemctl --user daemon-reload, enable $UNIT_NAME, restart $UNIT_NAME"
    else
      systemctl --user daemon-reload
      systemctl --user enable "$UNIT_NAME"
      systemctl --user restart "$UNIT_NAME"
      ok "started; it starts again when you log in"
    fi
  else
    if [ "$DRY" = 1 ]; then would "stop a bridge it started before"; else stop_strays; fi
    copy_bridge
    save_hardware_off
    if [ "$DRY" = 1 ]; then would "start it in the background (nohup), logging to $(tilde "$LOG")"
    else
      mkdir -p "$DATA"
      # (`cd && node &` would leave a shell waiting for node, with this script's output still open:
      # whoever reads that output, an agent for one, would wait for as long as the bridge runs)
      (cd "$DATA/bridge"; BUDDY_PORT="$PORT" BUDDY_STATE_FILE="$STATE" nohup "$NODE" "$DATA/bridge/server.js" </dev/null >>"$LOG" 2>&1 &)
      ok "started in the background (no systemd: it stops when you log out; run ./install.sh again to restart it)"
    fi
  fi
fi

# ------------------------------------------------------------------ is it up?

say "Waiting for the bridge on http://127.0.0.1:$PORT"
if [ "$DRY" = 1 ]; then would "wait up to 30 s for http://127.0.0.1:$PORT/api/state to answer"
else
  up=0 answers=free
  for _ in $(seq 1 60); do
    answers=$(probe_port)
    if [ "$answers" = ours ] && bridge_is_ours; then up=1; break; fi
    sleep 0.5
  done
  [ "$up" = 1 ] || [ "$answers" = free ] || bridge_is_ours || die "Something else answers on 127.0.0.1:$PORT, so the bridge just installed can't.$(listener)
  Stop it, then run this again. Or, to leave it alone: ./uninstall.sh --keep-hooks, then
  $(on_another_port "$([ "$NO_HARDWARE" = 0 ] || echo --no-hardware)")"
  if [ "$up" = 0 ]; then
    echo "The bridge didn't answer. The end of its log:" >&2
    if [ -n "$UNIT" ] && has_systemd; then journalctl --user -u "$UNIT_NAME" -n 20 --no-pager >&2 || true
    else tail -n 20 "$LOG" >&2 2>/dev/null || true
    fi
    die "The bridge isn't answering on http://127.0.0.1:$PORT. See the log above, and Troubleshooting in INSTALL.md."
  fi
  ok "it answers"
fi
fi   # ---- CURRENT = 0

if [ "$NO_HARDWARE" = 1 ] && [ "$DRY" = 0 ] &&
   curl -s -m 5 "http://127.0.0.1:$PORT/api/state" 2>/dev/null | grep -F '"hardware":true' >/dev/null; then
  # saved before the start already; this only catches a bridge that didn't read it
  curl -s -m 5 -X POST -H 'Content-Type: application/json' -d '{"enabled":false}' \
    "http://127.0.0.1:$PORT/api/device" >/dev/null || true
fi

# ------------------------------------------------------------------ Claude Code hooks

hooks() { BUDDY_PORT=$PORT "$NODE" "$ROOT/bridge/install-hooks.js" "$@"; }

# the change to ~/.claude/settings.json, as a diff
hooks_diff() {
  "$NODE" -e '
    const fs = require("fs");
    try { process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(process.argv[1], "utf8")), null, 2) + "\n"); }
    catch (e) { if (e.code !== "ENOENT") { console.error(e.message); process.exit(1); } }' "$SETTINGS" > "$TMP/before.json" || return 1
  hooks --dry-run > "$TMP/after.json" || return 1
  { diff -u --label "~/.claude/settings.json (now)" --label "~/.claude/settings.json (with the hooks)" \
      "$TMP/before.json" "$TMP/after.json" || true; } | sed 's/^/    /'
}

say "Connecting Claude Code (hooks)"
note "On each Claude Code event (a session starts, you send a prompt, a tool runs, Claude finishes)"
note "a one-line curl posts the event to the bridge on 127.0.0.1:$PORT, on this computer."
hooks_status="" hooks_new=1 hooks_rc=0
hooks --check >/dev/null 2>&1 || hooks_rc=$?
if [ "$hooks_rc" = 0 ]; then
  ok "already in $(tilde "$SETTINGS"); nothing to change"
  hooks_status=installed hooks_new=0
elif [ "$HOOKS" = no ]; then
  note "left alone (--no-hooks). To connect Claude Code later: ./install.sh --hooks"
elif [ "$UPDATE" = 1 ] && [ "$HOOKS" = ask ] && ! grep -qs "127\.0\.0\.1:$PORT/hook" "$SETTINGS"; then
  # an update changes hooks that are there; it doesn't ask again for ones that were left out
  note "not installed, and an update leaves it so. To connect Claude Code: ./install.sh --hooks"
else
  hooks_diff > "$TMP/hooks.diff" || die "Couldn't read $(tilde "$SETTINGS") (above). Fix it, or restore a backup, then run ./install.sh again."
  echo
  [ "$hooks_rc" -lt 3 ] || note "Yours are from an earlier version of Blip. They still work; this brings them up to date."
  if [ -f "$SETTINGS" ]; then keep="Everything else in the file stays as it is, and a backup is made first."
  else keep="The file doesn't exist yet: it will be created."
  fi
  echo "  The change to $(tilde "$SETTINGS"): 11 hooks on 10 Claude Code events (sessions starting"
  echo "  and ending, prompts, tool use, permission requests, notifications, Claude stopping). They send the"
  echo "  event to http://127.0.0.1:$PORT. Nine run in the background. Claude Code waits for these two:"
  echo "   - Permission requests: a second hook asks the bridge whether a paired phone answers. Without one, the"
  echo "     bridge has no opinion and says so at once. With one, Claude Code shows its own dialog as well, and"
  echo "     the first answer wins. In away mode the bridge says no at once, for you."
  echo "   - Claude stopping: the bridge answers at once (the hook gives up after 2 seconds). In away mode it can"
  echo "     have Claude carry on once per turn, with a note that is fixed in this file. It can't allow anything."
  echo "  Phone access and away mode are both off until you turn them on."
  if [ "$HOOKS" = yes ] && [ "$DRY" = 0 ]; then
    echo "  $keep ($(grep -c '^    +[^+]' "$TMP/hooks.diff") lines added; ./install.sh --dry-run shows them.)"
  else
    echo "  $keep Exactly:"
    cat "$TMP/hooks.diff"
  fi
  echo
  if [ "$HOOKS" = ask ] && [ "$DRY" = 0 ] && [ -t 0 ]; then
    read -r -p "  Add these hooks? [y/N] " answer || answer=""   # end of input: no
    if is_yes "$answer"; then HOOKS=yes; else HOOKS=no; fi
  fi
  if [ "$DRY" = 1 ]; then
    if [ "$HOOKS" = yes ]; then would "make this change (--hooks)"
    else note "(dry run) Not made. To make it: the same command with --hooks; to leave the file alone: --no-hooks."
    fi
  elif [ "$HOOKS" = yes ]; then
    hooks > "$TMP/hooks.out" 2>&1 || { cat "$TMP/hooks.out"; die "Couldn't add the hooks to $SETTINGS (above). The bridge itself is installed."; }
    sed 's/^/       /' "$TMP/hooks.out"
    hooks --check >/dev/null || die "The hooks didn't end up in $SETTINGS; see above."
    hooks_status=installed
  elif [ "$HOOKS" = ask ]; then
    note "Not changed: that needs --hooks, or a yes typed in a terminal. Once you're happy with the change above,"
    note "run this again with --hooks."
  else
    note "Not changed. To connect Claude Code later: ./install.sh --hooks"
  fi
fi

# ------------------------------------------------------------------ the phone: a first relay

if [ "$PHONE" = 1 ] && [ -z "$RELAY" ]; then relay_new; fi
if [ "$PHONE" = 1 ] && [ "$DRY" = 1 ]; then phone_on; phone_pair; fi

# ------------------------------------------------------------------ summary

command_line="./install.sh"
[ "$MODE" = bridge ] && command_line="$command_line --bridge-only"
[ "$HOOKS" = yes ] && command_line="$command_line --hooks"
[ "$NO_HARDWARE" = 1 ] && command_line="$command_line --no-hardware"
[ "$HOOKS" = no ] && command_line="$command_line --no-hooks"
command_line="$command_line$(phone_options)"
if [ "$UPDATE" = 1 ]; then
  command_line="./install.sh --update"
  [ "$HOOKS" = ask ] || command_line="$command_line --$([ "$HOOKS" = yes ] || echo no-)hooks"
  [ "$DEPLOY" = ask ] || command_line="$command_line --deploy"
fi
[ "$PORT" = 7337 ] || command_line="BUDDY_PORT=$PORT $command_line"

if [ "$DRY" = 1 ]; then
  echo
  do_it="To install"; [ "$UPDATE" = 0 ] || do_it="To update"
  if [ "$HOOKS" = ask ] && [ -s "$TMP/hooks.diff" ]; then
    echo "Dry run finished: nothing was changed. $do_it: $command_line --hooks   (or --no-hooks)"
  else
    echo "Dry run finished: nothing was changed. $do_it: $command_line"
  fi
  exit 0
fi

say "Checking the result"
# The bridge's view of the hardware, in words. A buddy that is plugged in needs a few seconds
# after a (re)start to answer the handshake, so "checking" and "seen before" wait a little.
hardware=""
for _ in $(seq 1 12); do
  state=$(curl -s -m 5 "http://127.0.0.1:$PORT/api/state") || die "The bridge stopped answering on http://127.0.0.1:$PORT."
  hardware=$(printf '%s' "$state" | "$NODE" -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const d = JSON.parse(s).device || {};
      const pending = d.enabled && !d.verified && (d.checking || d.seen);
      console.log((pending ? "wait " : "") + (d.verified ? `buddy connected (firmware ${d.fw})`
        : d.off === "setting" ? "switched off (turn it on in the control panel, Settings)"
        : d.off === "env" ? "switched off by BUDDY_DEVICE=off"
        : d.off === "no-serialport" ? "no serial support (serialport did not install): runs without the buddy"
        : d.seen ? "looking for your buddy on USB (not plugged in now)"
        : "looks for a buddy on USB; none connected (fine without one)"));
    });')
  [[ "$hardware" == "wait "* ]] || break
  sleep 0.5
done
hardware=${hardware#wait }
ok "the bridge answers on http://127.0.0.1:$PORT/api/state"
if [ "$MODE" = menubar ]; then
  if pgrep -f "$(rx "$APP/Contents/MacOS/ClaudeBuddy")" >/dev/null; then ok "the menu bar app is running"; else warn "the menu bar app isn't running: open $(tilde "$APP")"; fi
  running="the menu bar app ($(tilde "$APP")); it runs the bridge and starts at login"
  logs=$(tilde "$LOG")
elif [ "$OS" = Darwin ]; then
  launchd_loaded && ok "launchd agent $LABEL is loaded"
  running="the bridge, as launchd agent $LABEL; it starts at login"
  logs=$(tilde "$LOG")
elif has_systemd; then
  systemctl --user is-active --quiet "$UNIT_NAME" && ok "systemd service $UNIT_NAME is active"
  running="the bridge, as systemd user service $UNIT_NAME"
  logs="journalctl --user -u $UNIT_NAME"
else
  running="the bridge, in the background until you log out (no systemd)"
  logs=$(tilde "$LOG")
fi
hooks_rc=0; hooks --check >/dev/null || hooks_rc=$?
if [ "$hooks_rc" = 0 ]; then hooks_line="installed in $(tilde "$SETTINGS")"; hooks_status=installed
elif [ "$hooks_rc" -ge 3 ]; then hooks_line="installed, from an earlier version: ./install.sh --hooks updates them"; hooks_status=older
else hooks_line="not installed: ./install.sh --hooks"
fi

if [ "$PHONE" = 1 ]; then phone_on
elif [ "$PHONE_ON" = 1 ]; then phone_connected 20
fi
if [ "$PHONE_ON" = 1 ]; then
  phone_line="on, through $RELAY"
  [ "$HAS_CONVERSATIONS" = 0 ] || phone_line="$phone_line, with conversations"
  [ "$HAS_START" = 0 ] || phone_line="$phone_line, can start sessions"
else phone_line="not set up: $(rerun --phone)"
fi

cat <<EOF

Blip is $([ "$UPDATE" = 1 ] && echo "up to date" || echo installed).

  Running:        $running
  Control panel:  http://127.0.0.1:$PORT
  Hardware:       $hardware
  Hooks:          $hooks_line
  Phone:          $phone_line
  Logs:           $logs
  Uninstall:      $(tilde "$ROOT")/uninstall.sh   (keeps your settings; --purge deletes them too)

EOF
if [ "$hooks_status" = older ]; then
  echo "Claude Code's hooks are from an earlier version. They still work; to update them: ./install.sh --hooks"
elif [ "$hooks_status" = installed ]; then
  [ "$hooks_new" = 0 ] || echo "Start a new Claude Code session so the hooks load: sessions that are already open won't report."
else
  echo "Claude Code isn't connected yet. Run ./install.sh --hooks, then start a new Claude Code session."
fi
[ "$MODE" != menubar ] || echo "Look for the little face in the menu bar: click it for details, right-click for a menu."
if [ "$PHONE" = 1 ]; then phone_pair; fi
