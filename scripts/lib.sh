# Shared by install.sh and uninstall.sh (sourced, bash): where Blip puts things, and a few
# helpers. Everything lives under your home folder; nothing here needs sudo.

PORT=${BUDDY_PORT:-7337}
OS=$(uname -s)
SETTINGS="$HOME/.claude/settings.json"     # Claude Code's user settings: the hooks go here
LABEL=local.claude-buddy.bridge             # the launchd agent (macOS, --bridge-only)
UNIT_NAME=claude-buddy-bridge.service       # the systemd user unit (Linux)

case "$OS" in
  Darwin)
    # DATA and LOG keep the project's old name, Claude Buddy, so existing installs carry on
    DATA="$HOME/Library/Application Support/Claude Buddy"   # bridge/ (a copy), node-path, state.json, usage.json
    LOG="$HOME/Library/Logs/Claude Buddy.log"               # the app's and the bridge's log
    APP="$HOME/Applications/Blip.app"
    OLD_APP="$HOME/Applications/Claude Buddy.app"           # the app before the rename: replaced, or removed
    PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
    UNIT=""
    ;;
  *)
    DATA="${XDG_DATA_HOME:-$HOME/.local/share}/claude-buddy"  # bridge/ (a copy), state.json, usage.json
    LOG="$DATA/bridge.log"                                   # only without systemd; with it: journalctl --user -u claude-buddy-bridge
    APP=""
    OLD_APP=""
    PLIST=""
    UNIT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$UNIT_NAME"
    ;;
esac
STATE="$DATA/state.json"

say()  { printf '\n==> %s\n' "$*"; }
ok()   { printf '  ok   %s\n' "$*"; }
note() { printf '       %s\n' "$*"; }
warn() { printf '  !!   %s\n' "$*"; }
die()  { printf '\nError: %s\n' "$*" >&2; exit 1; }
would() { printf '  (dry run) would %s\n' "$*"; }

# is this answer a yes? Only "y" and "yes" are, as in bridge/pair.js; anything else is a no.
is_yes() { case "$1" in [yY]|[yY][eE][sS]) return 0 ;; *) return 1 ;; esac; }

# a path for people: ~/… instead of /Users/you/…
tilde() {
  case "$1" in
    "$HOME") printf '~' ;;
    "$HOME"/*) printf '~/%s' "${1#"$HOME"/}" ;;
    *) printf '%s' "$1" ;;
  esac
}

# a path as a pattern for pgrep -f and pkill -f, which read it as a regular expression
rx() { printf '%s' "$1" | sed 's/[][\.*^$+?(){}|]/\\&/g'; }
BRIDGE_RX=$(rx "$DATA/bridge/server.js")   # the bridge this install runs, and no other

# the command line of the program listening on 127.0.0.1:$PORT, when lsof or ss can tell (they
# can't for another user's). Returns 1 when neither of them is there, or ps can't read the command
# (a sandbox keeps setuid programs like /bin/ps from running), so the caller asks pgrep instead.
port_command() {
  local pid="" cmd="" PATH="$PATH:/usr/sbin:/sbin"
  if command -v lsof >/dev/null 2>&1; then
    pid=$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -n 1) || true
  elif command -v ss >/dev/null 2>&1; then
    pid=$(ss -ltnpH "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -n 1 | cut -d= -f2) || true
  else return 1
  fi
  [ -n "$pid" ] || return 0
  cmd=$(ps -ww -p "$pid" -o command= 2>/dev/null) || true
  [ -n "$cmd" ] || return 1
  printf '%s\n' "$cmd"
}
port_owner() { { port_command || true; } | cut -c1-200; }   # the same, for people

# Is the bridge on 127.0.0.1:$PORT this home folder's install, and not another user's, another home
# folder's, or one run by hand? It is when it knows our key, or when it runs our copy (a bridge from
# before the key can't prove anything). Uses NODE and ROOT.
bridge_is_ours() {
  local running
  "$NODE" "$ROOT/scripts/phone.mjs" mine "$PORT" "$DATA" >/dev/null 2>&1 && return 0
  if running=$(port_command); then
    case "$running" in *"$DATA/bridge/server.js"*) return 0 ;; *) return 1 ;; esac
  fi
  pgrep -f "$BRIDGE_RX" >/dev/null 2>&1
}

# the port of the installed bridge service, or else the one our hooks report to
installed_port() {
  local p=""
  if [ -n "$PLIST" ] && [ -f "$PLIST" ]; then
    p=$(plutil -extract EnvironmentVariables.BUDDY_PORT raw "$PLIST" 2>/dev/null || true)
  elif [ -n "$UNIT" ] && [ -f "$UNIT" ]; then
    p=$(sed -n 's/.*"BUDDY_PORT=\([0-9]*\)".*/\1/p' "$UNIT" | head -n 1)
  elif [ -f "$SETTINGS" ]; then
    p=$(sed -n 's|.*--data-binary @- http://127\.0\.0\.1:\([0-9]*\)/hook.*|\1|p' "$SETTINGS" | head -n 1)
  fi
  [[ "$p" =~ ^[0-9]+$ ]] || p=7337
  printf '%s' "$p"
}

# the node the installed bridge runs with (empty: can't tell)
installed_node() {
  if [ -n "$PLIST" ] && [ -f "$PLIST" ]; then plutil -extract ProgramArguments.0 raw "$PLIST" 2>/dev/null || true
  elif [ -n "$UNIT" ] && [ -f "$UNIT" ]; then sed -n 's/^ExecStart="\([^"]*\)".*/\1/p' "$UNIT" | head -n 1
  elif [ -n "$APP" ] && [ -f "$DATA/node-path" ]; then head -n 1 "$DATA/node-path"
  fi
}

# What answers on 127.0.0.1:$PORT: "free", "ours" (a Blip bridge) or "other".
probe_port() {
  local out rc=0
  out=$(curl -s -m 3 "http://127.0.0.1:$PORT/api/state" 2>/dev/null) || rc=$?
  if [ "$rc" = 7 ]; then echo free
  elif [ "$rc" = 0 ] && [[ "$out" == *'"heartbeat"'* && "$out" == *'"device"'* ]]; then echo ours
  else echo other
  fi
}

# Does systemd --user run this home folder's services? Its units are the account's: with another HOME
# (a test install) it doesn't see ours, and the one it has under the same name isn't ours to stop.
has_systemd() {
  local env dir
  command -v systemctl >/dev/null 2>&1 && env=$(systemctl --user show-environment 2>/dev/null) || return 1
  dir=$(printf '%s\n' "$env" | sed -n 's/^XDG_CONFIG_HOME=//p')
  [ -n "$dir" ] || dir=$(printf '%s\n' "$env" | sed -n 's|^HOME=\(.*\)|\1/.config|p')
  [ "$dir" = "${UNIT%/systemd/user/*}" ] || [ "$dir" -ef "${UNIT%/systemd/user/*}" ]
}

launchd_loaded() { launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; }

# the plist the loaded agent came from (empty when none is loaded). The label belongs to the user,
# not to a home folder: a test install with another HOME can hold it.
launchd_path() { { launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null || true; } | sed -n 's/^[[:space:]]*path = //p' | head -n 1; }

# stop the agent if it is this home folder's, and only then
launchd_stop() {
  [ "$(launchd_path)" = "$PLIST" ] || return 0
  launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do launchd_loaded || return 0; sleep 0.5; done
}
