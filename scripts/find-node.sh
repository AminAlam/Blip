#!/bin/sh
# Prints the absolute path of a Node.js 20 or newer to run the bridge with. If there is none, it
# says on stderr how to get one, and exits 1.
#
#   scripts/find-node.sh            the path, on stdout
#   BUDDY_NODE=/path/to/node ...    use this one (it still has to be 20 or newer)
#   BUDDY_NODE_MIN=22.12 ...        ask for a newer one than 20 (install.sh does, for the phone)
#
# Where it looks, in order:
#   1. $BUDDY_NODE
#   2. `node` on your PATH
#   3. `node` in your login shell: version managers (nvm, fnm, asdf, Volta, mise) are usually set
#      up in ~/.zshrc or ~/.bashrc, which a script, a launchd agent or an app never reads
#   4. the usual install places: Volta, fnm, nvm, asdf, mise (the newest version of each),
#      Homebrew, /usr/local, /usr/bin
#
# The path it prints has to keep working with no shell around: the menu bar app, launchd and
# systemd run it directly. A `node` in a system place (Homebrew, /usr/local, /usr/bin) is printed
# as it is, since those links survive upgrades. Anything else (a version manager's shim, fnm's
# per-shell link) is replaced by the real binary behind it, as node itself reports it
# (process.execPath).
set -u

MIN=${BUDDY_NODE_MIN:-20}
too_old=""

# "22.11.0" for a node that says v22.11.0
version() { "$1" --version 2>/dev/null | sed -n 's/^v\([0-9][0-9]*\.[0-9][0-9.]*\).*/\1/p'; }

# is version $1 (22.11.0) at least $2 (22.12, or 20)?
at_least() {
  major=${1%%.*}; rest=${1#*.}; minor=${rest%%.*}
  want=${2%%.*}; want_minor=0
  case "$2" in *.*) want_minor=${2#*.} ;; esac
  [ "$major" -gt "$want" ] || { [ "$major" -eq "$want" ] && [ "$minor" -ge "$want_minor" ]; }
}

# a place where a `node` link outlives upgrades
stable() {
  case "$1" in
    /opt/homebrew/*|/usr/local/*|/home/linuxbrew/.linuxbrew/*|/usr/bin/*|/bin/*|/opt/local/bin/*|/snap/bin/*|/run/current-system/*|/nix/var/nix/profiles/*) return 0 ;;
    *) return 1 ;;
  esac
}

# $1: a node. Prints a path for it that works outside a shell, if it is new enough.
accept() {
  [ -n "$1" ] && [ -x "$1" ] || return 1
  v=$(version "$1")
  [ -n "$v" ] || return 1
  if ! at_least "$v" "$MIN"; then
    case "$too_old" in *"  $1 is Node $v"*) ;; *) too_old="$too_old
  $1 is Node $v" ;; esac
    return 1
  fi
  if stable "$1"; then
    printf '%s\n' "$1"
  else
    real=$("$1" -p process.execPath 2>/dev/null) && [ -x "$real" ] || real=$1
    printf '%s\n' "$real"
  fi
}

# $1/<version>/$2 for each installed version, newest first ("v22.11.0" and "22.11.0" alike)
newest() {
  [ -d "$1" ] || return 0
  for d in "$1"/*; do
    [ -x "$d/$2" ] || continue
    key=$(basename "$d" | sed 's/^v//' | awk -F. '{ printf "%05d%05d%05d", $1, $2, $3 }')
    printf '%s %s\n' "$key" "$d/$2"
  done | sort -r | cut -d' ' -f2-
}

# 1. asked for by name
if [ -n "${BUDDY_NODE:-}" ]; then
  accept "$BUDDY_NODE" && exit 0
  echo "BUDDY_NODE=$BUDDY_NODE is not a Node.js $MIN or newer.$too_old" >&2
  exit 1
fi

# 2. on the PATH
accept "$(command -v node 2>/dev/null)" && exit 0

# 3. in the login shell, interactive too (that is where nvm and fnm are set up), given 10 s.
#    Its startup files may print things, so only lines that start with "/" count: the last two
#    are what `command -v node` says and the real binary, as node reports it.
shell=${SHELL:-/bin/sh}
if [ -x "$shell" ] && tmp=$(mktemp "${TMPDIR:-/tmp}/find-node.XXXXXX"); then
  # into a file, not a pipe: whatever a stuck startup file left running can't keep us waiting
  "$shell" -l -i -c 'command -v node; node -p process.execPath' </dev/null >"$tmp" 2>/dev/null &
  pid=$!
  (sleep 10 && kill "$pid") >/dev/null 2>&1 &
  watchdog=$!
  wait "$pid" 2>/dev/null
  { kill "$watchdog" && wait "$watchdog"; } 2>/dev/null
  out=$(grep '^/' "$tmp" | tail -n 2)
  rm -f "$tmp"
  called=$(printf '%s\n' "$out" | sed -n 1p)
  real=$(printf '%s\n' "$out" | sed -n 2p)
  if [ -n "$called" ]; then
    if stable "$called"; then accept "$called" && exit 0
    else accept "$real" && exit 0     # a shim or a per-shell link: the binary behind it
    fi
  fi
fi

# 4. the usual places
while IFS= read -r candidate; do
  [ -n "$candidate" ] && accept "$candidate" && exit 0
done <<EOF
$HOME/.volta/bin/node
${FNM_DIR:-$HOME/.fnm}/aliases/default/bin/node
$HOME/Library/Application Support/fnm/aliases/default/bin/node
${XDG_DATA_HOME:-$HOME/.local/share}/fnm/aliases/default/bin/node
$(newest "${NVM_DIR:-$HOME/.nvm}/versions/node" bin/node)
$(newest "$HOME/.asdf/installs/nodejs" bin/node)
$(newest "${XDG_DATA_HOME:-$HOME/.local/share}/mise/installs/node" bin/node)
/opt/homebrew/bin/node
/usr/local/bin/node
/home/linuxbrew/.linuxbrew/bin/node
/usr/bin/node
EOF

# none: say how to get one, with the tools this machine already has
{
  if [ -n "$too_old" ]; then
    echo "Blip needs Node.js $MIN or newer. Found only:$too_old"
  else
    echo "Blip needs Node.js $MIN or newer, and found none."
  fi
  echo "Install a current one, open a new terminal, then run this again. With what you have here:"
  any=""
  if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then any=1; echo "  nvm:       nvm install --lts && nvm alias default 'lts/*'"; fi
  if command -v fnm >/dev/null 2>&1; then any=1; echo "  fnm:       fnm install --lts && fnm default lts-latest"; fi
  if command -v volta >/dev/null 2>&1 || [ -x "$HOME/.volta/bin/volta" ]; then any=1; echo "  Volta:     volta install node@lts"; fi
  if command -v asdf >/dev/null 2>&1 || [ -d "$HOME/.asdf" ]; then any=1
    echo "  asdf:      asdf plugin add nodejs; asdf install nodejs latest && asdf set --home nodejs \$(asdf latest nodejs)"
    echo "             (asdf before 0.16: asdf global nodejs \$(asdf latest nodejs))"
  fi
  if command -v mise >/dev/null 2>&1; then any=1; echo "  mise:      mise use -g node@lts"; fi
  if command -v brew >/dev/null 2>&1; then any=1; echo "  Homebrew:  brew install node"; fi
  if [ -z "$any" ]; then
    if [ "$(uname -s)" = Darwin ]; then
      echo "  Homebrew (https://brew.sh), then: brew install node"
      echo "  or the macOS installer from https://nodejs.org"
    else
      echo "  your distribution's nodejs package, if it is $MIN or newer (Debian/Ubuntu: https://github.com/nodesource/distributions)"
      echo "  or nvm (https://github.com/nvm-sh/nvm), then: nvm install --lts"
    fi
  fi
  echo "If node is installed somewhere else, name it: BUDDY_NODE=/path/to/node ./install.sh"
} >&2
exit 1
