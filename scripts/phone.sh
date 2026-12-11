# Blip on your phone, for install.sh --phone and --update (sourced, bash): the relay on the user's
# own Cloudflare account, phone access in the bridge, and pairing. What needs JSON or the network is
# in phone.mjs. Uses install.sh's NODE, NPM, TMP, DRY, PHONE, UPDATE, DEPLOY, RELAY_ARG, CONVERSATIONS
# and START_SESSIONS.

RELAY_NAME=blip-relay   # the Worker's name for a new relay, as in relay/wrangler.toml
# BUDDY_WRANGLER: another wrangler than the one relay/package-lock.json pins (the tests use a stand-in)
WRANGLER=${BUDDY_WRANGLER:-$ROOT/relay/node_modules/.bin/wrangler}
# no telemetry on the user's behalf, and no offers that have nothing to do with the relay
export WRANGLER_SEND_METRICS=false WRANGLER_SEND_ERROR_REPORTS=false WRANGLER_NO_SKILLS_UPDATE_PROMPTS=true

RELAY=""          # https://…, once there is one
PHONE_ON=0 HAS_CONVERSATIONS=0 HAS_START=0 PHONES=0

phone_helper() { "$NODE" "$ROOT/scripts/phone.mjs" "$@"; }
wrangler() { (cd "$ROOT/relay" && "$WRANGLER" "$@"); }

# this command again, for the port this install uses
rerun() { printf '%s' "$([ "$PORT" = 7337 ] || echo "BUDDY_PORT=$PORT ")./install.sh $1"; }

# $1: what went wrong; $2: more options for the next try
phone_die() {
  if [ "$UPDATE" = 1 ]; then
    die "$1
  The Blip on this computer wasn't updated either, so it works as before. To try again: $(rerun "--update${2:+ $2}")"
  fi
  die "$1
  Blip itself works without the phone. To carry on with the phone: $(rerun "--phone${2:+ $2}")"
}

# $1: a question. Only a typed yes is a yes; without a terminal it's a no.
ask() {
  local answer=""
  [ -t 0 ] || return 1
  read -r -p "  $1 [y/N] " answer || true
  is_yes "$answer"
}

# Phone access as it is now, from this install's own files: the bridge writes each change there, and
# the one that answers on the port may be somebody else's
phone_state() {
  local key value address=""
  while read -r key value; do
    case "$key" in
      enabled) PHONE_ON=$value ;;
      relay) address=$value ;;
      conversations) HAS_CONVERSATIONS=$value ;;
      start) HAS_START=$value ;;
      phones) PHONES=$value ;;
    esac
  done <<EOT
$(phone_helper state "$DATA")
EOT
  [ -z "$address" ] || RELAY=$(phone_helper normal "$address") || RELAY=""
}

# ------------------------------------------------------------------ Cloudflare

# a shell with no browser next to it: over SSH, or Linux with no desktop
no_browser() { [ -n "${SSH_CONNECTION:-}" ] || { [ "$OS" = Linux ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; }; }

relay_tool() {
  local want have
  if [ -n "${BUDDY_WRANGLER:-}" ]; then ok "wrangler: $WRANGLER"; return; fi
  want=$("$NODE" -p 'require(process.argv[1]).packages["node_modules/wrangler"].version' "$ROOT/relay/package-lock.json")
  have=$("$NODE" -p 'require(process.argv[1]).version' "$ROOT/relay/node_modules/wrangler/package.json" 2>/dev/null || true)
  if [ "$have" = "$want" ]; then ok "wrangler $have, in $(tilde "$ROOT/relay/node_modules")"; return; fi
  note "Installing wrangler $want in $(tilde "$ROOT/relay/node_modules") (about 270 MB, from the npm registry)"
  (cd "$ROOT/relay" && "$NPM" ci --no-audit --no-fund --no-update-notifier) ||
    phone_die "Couldn't install wrangler (npm's message is above)."
  ok "wrangler $want"
}

# who is logged in, into $TMP/accounts. Returns 1 when nobody is.
relay_whoami() {
  local rc=0
  wrangler whoami --json > "$TMP/whoami" 2>"$TMP/whoami.err" </dev/null || true
  phone_helper accounts < "$TMP/whoami" > "$TMP/accounts" || rc=$?
  [ "$rc" != 2 ] || { cat "$TMP/whoami" "$TMP/whoami.err" >&2; phone_die "Wrangler couldn't ask Cloudflare who is logged in (above)."; }
  return "$rc"
}

relay_login() {
  relay_whoami && return 0
  if no_browser; then
    note "Next, log in to Cloudflare. Wrangler shows an address and a code: open the address on any device,"
    note "type the code, and allow Wrangler."
  else
    note "Next, log in to Cloudflare: your browser opens, and you allow Wrangler there, within two minutes."
  fi
  note "No account yet? You can make one on the same page; the free plan is enough."
  if [ -t 0 ]; then read -r -p "  Press Enter to go there, or Ctrl-C to stop. " _ || phone_die "Stopped."; fi
  if no_browser; then wrangler login --device --browser=false || phone_die "You're not logged in to Cloudflare, so there is no relay."
  else wrangler login || phone_die "You're not logged in to Cloudflare, so there is no relay."
  fi
  relay_whoami || phone_die "Wrangler says you're still not logged in to Cloudflare, so there is no relay."
}

# The account to deploy to, into CLOUDFLARE_ACCOUNT_ID (wrangler reads it) and ACCOUNT, for people.
# $1: the relay's address, when there is one already
relay_account() {
  local n pick="" known="" login
  n=$(grep -c '^account ' "$TMP/accounts" || true)
  login=$(sed -n 's/^login //p' "$TMP/accounts")
  [ -z "${1:-}" ] || known=$(phone_helper account "$1" "$DATA")
  if [ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then pick=$CLOUDFLARE_ACCOUNT_ID
  elif [ -n "$known" ] && grep -q "^account $known " "$TMP/accounts"; then pick=$known
  elif [ "$n" = 1 ]; then pick=$(sed -n 's/^account \([0-9a-f]*\) .*/\1/p' "$TMP/accounts")
  elif [ "$n" = 0 ]; then phone_die "This login has no Cloudflare account that can run a Worker."
  else
    echo "  This login has $n Cloudflare accounts:"
    sed -n 's/^account \([0-9a-f]*\) \(.*\)/\2  (\1)/p' "$TMP/accounts" | awk '{ printf "    %d. %s\n", NR, $0 }'
    if [ -t 0 ]; then
      read -r -p "  Which one gets the relay? [1-$n] " pick || pick=""
      [[ "$pick" =~ ^[0-9]+$ ]] && [ "$pick" -ge 1 ] && [ "$pick" -le "$n" ] || phone_die "No account chosen."
      pick=$(sed -n 's/^account \([0-9a-f]*\) .*/\1/p' "$TMP/accounts" | sed -n "${pick}p")
    else
      phone_die "Say which account gets the relay: run this again with CLOUDFLARE_ACCOUNT_ID=<the number above> in front."
    fi
  fi
  export CLOUDFLARE_ACCOUNT_ID=$pick
  ACCOUNT=$(sed -n "s/^account $pick //p" "$TMP/accounts")
  ACCOUNT="${ACCOUNT:-$pick}${login:+ (logged in as $login)}"
}

# Does the account have a Worker called $1? Prints yes, no, or nothing when Cloudflare doesn't say.
relay_exists() {
  rm -f "$TMP/exists.json"
  if (export WRANGLER_OUTPUT_FILE_PATH="$TMP/exists.json"; wrangler deployments list --name "$1" --json) >/dev/null 2>&1 </dev/null; then echo yes
  elif phone_helper missing "$TMP/exists.json"; then echo no
  fi
}

# Deploys this folder's relay. $1: the Worker's name; $2: its address, when it has one already.
# Sets RELAY. Returns 1 when the user says no.
relay_deploy() {
  local name=$1 known=${2:-} verb there rc=0
  if [ "$DRY" = 1 ]; then
    would "install wrangler, Cloudflare's command-line tool, in $(tilde "$ROOT/relay/node_modules"), if it isn't there"
    would "log in to Cloudflare, if you aren't (wrangler login, in your browser)"
    would "see whether your account has a Worker called $name already (then this updates it)"
    would "$([ "$DEPLOY" = yes ] || echo "ask, then ")run: wrangler deploy --name $name"
    return 0
  fi
  "$NODE" "$ROOT/relay/hash-app.mjs" --check >/dev/null 2>&1 ||
    warn "bridge/web-app.json doesn't match relay/app in this folder: run node relay/hash-app.mjs first, or phones see \"held back\""
  relay_tool
  relay_login
  relay_account "$known"
  ok "Cloudflare account: $ACCOUNT"
  there=$(relay_exists "$name")
  if [ -n "$known" ]; then
    [ "$there" != no ] || phone_die "This Cloudflare account has no Worker called $name, so your relay ($known) is in another one.
  Log in to that one, then run this again:   (cd relay && npx wrangler logout && npx wrangler login)"
    verb="Update the Worker $name there?"
  else
    case "$there" in
      yes)
        note "It has a Worker called $name already, probably from Blip on another computer. This updates it, and"
        note "it keeps its address and its phones. The other computer then needs ./install.sh --update as well."
        [ "$DEPLOY" = yes ] || note "(If that Worker is something else of yours, say no: this would replace it.)"
        verb="Update the Worker $name there?" ;;
      no) verb="Deploy the relay there, as a new Worker called $name?" ;;
      *) verb="Deploy the relay there, as the Worker $name? (If there is one with that name already, this updates it.)" ;;
    esac
  fi
  [ "$DEPLOY" = yes ] || ask "$verb" || return 1
  rm -f "$TMP/deploy.json"
  export WRANGLER_OUTPUT_FILE_PATH="$TMP/deploy.json"
  # in a terminal wrangler talks to the user itself: a new account first picks its workers.dev name
  if [ -t 0 ] && [ -t 1 ]; then wrangler deploy --name "$name" --var "RELAY_BUILD:$(phone_helper build)" || rc=$?
  else wrangler deploy --name "$name" --var "RELAY_BUILD:$(phone_helper build)" </dev/null || rc=$?
  fi
  unset WRANGLER_OUTPUT_FILE_PATH
  if [ "$rc" != 0 ]; then
    if grep -q 'workers.dev subdomain' "$TMP/deploy.json" 2>/dev/null; then
      phone_die "This Cloudflare account has no workers.dev name yet (the relay's address is made from it).
  Pick one here, once, then run the same command again:
  https://dash.cloudflare.com/$CLOUDFLARE_ACCOUNT_ID/workers/onboarding"
    fi
    phone_die "The relay wasn't deployed: wrangler's message is above."
  fi
  RELAY=$(phone_helper deployed "$TMP/deploy.json" "$known") ||
    phone_die "The relay is deployed, but wrangler didn't say at which address. Find it in the Cloudflare dashboard
  (Workers, then $name) and run: ./install.sh --phone --relay https://…"
  if [ -n "$known" ] && [ "$RELAY" != "$known" ]; then
    phone_die "That made a second relay, at $RELAY: your phones use $known, which is in another Cloudflare account.
  Delete the new one:   (cd relay && CLOUDFLARE_ACCOUNT_ID=$CLOUDFLARE_ACCOUNT_ID npx wrangler delete --name $name)
  Then log in to the right account (npx wrangler logout, npx wrangler login) and run this again."
  fi
  ok "deployed: $RELAY"
  mkdir -p "$DATA"
  phone_helper remember "$RELAY" "$name" "$CLOUDFLARE_ACCOUNT_ID" "$DATA"
  note "Waiting until it answers (an address that is new can take a few minutes)"
  phone_helper live "$RELAY" 240 || phone_die "The relay is deployed, but not ready yet (above). Give it a few minutes, then run the same command again."
  ok "the relay answers"
}

# ------------------------------------------------------------------ the steps install.sh runs

# The relay that's there already, before the bridge on this computer is updated: the bridge holds
# conversations back while the relay serves another version of the phone app than it expects. If this
# fails, nothing has changed yet and the two still match.
relay_first() {
  local found name
  say "The relay ($RELAY)"
  name=$(phone_helper worker "$RELAY" "$DATA")
  if [ "$DRY" = 1 ]; then
    would "ask it which version it is. If it isn't this folder's:"
    if [ -n "$name" ]; then relay_deploy "$name" "$RELAY"; else would "ask you to update it: its address doesn't say which Worker it is"; fi
    return 0
  fi
  found=$(phone_helper compare "$RELAY")
  case "$found" in
    current) ok "it's up to date"; return 0 ;;
    code)
      ok "it serves the right phone app"
      # its own code is older, or was deployed by hand: worth an update, but nothing waits for it
      [ "$UPDATE" = 1 ] && [ -n "$name" ] && { [ "$DEPLOY" = yes ] || [ -t 0 ]; } || return 0
      note "Its own code may be older than this folder's."
      relay_deploy "$name" "$RELAY" || note "Left as it is."
      return 0 ;;
    app)
      note "It serves another version of the phone app than this folder's. It comes first, then the bridge."
      [ "$UPDATE" = 1 ] || note "Is it newer, because another computer updated it? Then stop here, and update this one: $(rerun --update)" ;;
    *)
      warn "${found#down }"
      [ -z "$RELAY_ARG" ] || phone_die "So that isn't a relay to use. Check the address, or leave out --relay to deploy a new one." ;;
  esac
  [ -n "$name" ] || phone_die "Its address doesn't say which Worker it is. Deploy relay/ the way you did before (relay/README.md), then run this again."
  [ "$DEPLOY" = yes ] || [ -t 0 ] || phone_die "Updating it deploys to your Cloudflare account (the Worker $name): that needs --deploy, or a yes typed in a terminal." --deploy
  relay_deploy "$name" "$RELAY" && return 0
  [ "$UPDATE" = 0 ] && [ "$found" = app ] || phone_die "The relay wasn't updated."
  warn "Until it's updated, conversations and starting sessions are held back on your phone."
}

# The first relay
relay_new() {
  say "Blip on your phone: the relay"
  note "Your phone and this computer find each other through a relay: a small program on Cloudflare that"
  note "passes their messages along, end-to-end encrypted, and serves the phone app. You run your own, on"
  note "your own Cloudflare account. The free plan is enough. To set it up, this will:"
  note "  1. install wrangler, Cloudflare's command-line tool, in this folder"
  note "  2. have you log in to Cloudflare in your browser, if you aren't"
  note "  3. ask, then deploy the relay to your account as a Worker called $RELAY_NAME (if it has one, update it)"
  note "  4. turn on phone access, then pair your phone"
  note "Got a relay already, from another computer? Use that one: ./install.sh --phone --relay https://…"
  echo
  [ "$DRY" = 1 ] || [ "$DEPLOY" = yes ] || [ -t 0 ] ||
    phone_die "Not deployed: that needs --deploy, or a yes typed in a terminal." --deploy
  relay_deploy "$RELAY_NAME" || phone_die "Not deployed, as you said no."
}

# $1: yes, no or ask; $2: 1 when it's on already; $3: the switch; $4: its name; $5: the question. Adds
# to SWITCHES.
phone_switch() {
  local want=$1
  if [ "$2" = 1 ] && [ "$want" != no ]; then ok "$4: on already"; return; fi
  # asked once, when the phone is first set up; not again for every phone paired later
  if [ "$want" = ask ]; then if [ "$PHONE_ON" = 0 ] && ask "$5"; then want=yes; else want=""; fi; fi
  case "$want" in
    yes) SWITCHES="$SWITCHES,\"$3\":true" ;;
    no) SWITCHES="$SWITCHES,\"$3\":false" ;;
  esac
}

# Phone access in the bridge, and the two switches that are off until someone turns them on
phone_on() {
  SWITCHES=""
  say "Turning on phone access"
  if [ "$DRY" = 1 ]; then
    would "give the bridge the relay's address and turn on phone access, with the key in $(tilde "$DATA/control.key")"
    case "$CONVERSATIONS" in yes) would "turn on conversations" ;; no) would "turn off conversations" ;; *) [ "$PHONE_ON" = 1 ] || would "ask about conversations on your phone (off unless you say yes)" ;; esac
    case "$START_SESSIONS" in yes) would "turn on starting sessions" ;; no) would "turn off starting sessions" ;; *) [ "$PHONE_ON" = 1 ] || would "ask about starting sessions from your phone (off unless you say yes)" ;; esac
    return
  fi
  if [ -t 0 ] && [ "$PHONE_ON" = 0 ] && [ "$CONVERSATIONS$START_SESSIONS" = askask ] && [ "$HAS_CONVERSATIONS$HAS_START" = 00 ]; then
    note "Your phone can see your sessions and answer their requests. Two more things are off unless you want them:"
  fi
  phone_switch "$CONVERSATIONS" "$HAS_CONVERSATIONS" conversations "conversations on phones" \
    "Show conversations on your phone: prompts, replies, command output and code changes, encrypted?"
  phone_switch "$START_SESSIONS" "$HAS_START" startSessions "starting sessions from phones" \
    "Let your phone start Claude Code sessions here, in folders Claude Code has worked in?"
  phone_helper set "$PORT" "$DATA" "{\"enabled\":true,\"relay\":\"$RELAY\"$SWITCHES}" || phone_die "Couldn't turn on phone access (above)."
  ok "phone access is on, through $RELAY"
  PHONE_ON=1
  case "$SWITCHES" in *conversations\":true*) HAS_CONVERSATIONS=1 ;; *conversations\":false*) HAS_CONVERSATIONS=0 ;; esac
  case "$SWITCHES" in *startSessions\":true*) HAS_START=1 ;; *startSessions\":false*) HAS_START=0 ;; esac
  phone_connected 60
}

# the bridge reaches the relay, and the relay serves the phone app it expects. $1: seconds to wait
phone_connected() {
  if phone_helper online "$PORT" "$DATA" "$1" 2>"$TMP/online.err"; then ok "the bridge is connected to the relay"
  else
    warn "the bridge: $(cat "$TMP/online.err")"
    if grep -q 'another version' "$TMP/online.err"; then
      note "Until they match, conversations and starting sessions are held back. To update both: $(rerun --update)"
    fi
  fi
}

# The last step: needs a person with the phone in hand, at this computer
phone_pair() {
  say "Pairing your phone"
  if [ "$DRY" = 1 ]; then would "run: node bridge/pair.js, which shows the codes to scan and asks you to compare six digits"; return; fi
  if [ -z "$hooks_status" ]; then
    warn "the hooks aren't installed, so your phone would have nothing to show: $(rerun --hooks)"
  fi
  if [ ! -t 0 ] || [ ! -t 1 ]; then
    note "This part is yours: it needs your phone, and your yes on this computer."
    if [ "$MODE" = menubar ]; then
      note "Click Blip in the menu bar with the right button, then Phone Access, then Pair a Phone…"
      note "Or in a terminal, in $(tilde "$ROOT"): $(rerun --phone)   (the rest is done: it goes straight to pairing)"
    else
      note "In a terminal, in $(tilde "$ROOT"): $(rerun --phone)   (the rest is done: it goes straight to pairing)"
    fi
    return
  fi
  if [ "$PHONES" != 0 ] && ! ask "$PHONES paired already. Pair another phone?"; then return; fi
  BUDDY_PORT="$PORT" BUDDY_STATE_FILE="$STATE" "$NODE" "$DATA/bridge/pair.js" ||
    die "No phone was paired. Everything else is set up. To try again: $(rerun --phone)"
}
