#!/usr/bin/env node
// Pairs a phone from a terminal, as the menu bar app's Pair a Phone… does in a window:
//
//   node bridge/pair.js                    the QR codes, the six digits, and a yes or no
//   node bridge/pair.js --relay <address>  sets the relay and turns phone access on first
//   node bridge/pair.js --link             prints the pairing link instead of its QR code, to paste in Blip
//
// and the rest of the app's Phone Access menu:
//
//   node bridge/pair.js --set <json>       changes a switch, as POST /api/remote takes it
//   node bridge/pair.js --remove <id>      removes a phone
//
// It talks to the bridge on 127.0.0.1 (BUDDY_PORT, 7337 unless you say otherwise) with the local key,
// control.key, which only the user who runs the bridge can read: in an installed Blip's folder, next
// to BUDDY_STATE_FILE when that's set, or here in bridge/ for a bridge run by hand (control.js). Each
// time, before it sends the key, what answers there has to prove that it has the key itself.

import readline from 'node:readline';
import { HEADER, keyFile, proves, readKey, stateFiles } from './control.js';
import { terminal } from './qr.js';

const PORT = Number(process.env.BUDDY_PORT || 7337);
const BRIDGE = `http://127.0.0.1:${PORT}`;
const USAGE = `Pairs a phone with Blip from a terminal.

  node bridge/pair.js                    show the QR codes, then ask about the phone
  node bridge/pair.js --relay <address>  set the relay and turn phone access on first
  node bridge/pair.js --link             print the pairing link instead of its QR code
  node bridge/pair.js --set <json>       change a switch: '{"conversations":true}', '{"enabled":false}'
  node bridge/pair.js --remove <id>      remove a phone (its id is in GET /api/remote)

BUDDY_PORT and BUDDY_STATE_FILE say which bridge, when it isn't the installed one.`;

const say = (...lines) => console.log(lines.join('\n'));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const bold = (s) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[0m` : s);
// what a phone calls itself goes on a terminal: printable characters only
const plain = (s) => String(s ?? '').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').slice(0, 60);
const spaced = (code) => `${String(code).slice(0, 3)} ${String(code).slice(3)}`;

class Stop extends Error {}   // ends it with a message, not a stack

let key = null;

const NOBODY = `Nothing answers at ${BRIDGE}. Is Blip running? ./install.sh installs and starts it.
If your bridge uses another port: BUDDY_PORT=<port> node bridge/pair.js`;
const IMPOSTOR = `Something other than your Blip seems to answer at ${BRIDGE}: it couldn't prove
that it has your Blip's key. So it wasn't sent the key, and nothing was changed.

Another program, maybe another user's, may have taken the port while Blip was off. See what it is
(nothing listed means it's another user's), stop it, and start Blip again:
  lsof -nP -iTCP:${PORT} -sTCP:LISTEN
Or it's a Blip from before this check: ./install.sh brings it up to date.
Or it's another bridge of yours, with its settings elsewhere:
  BUDDY_STATE_FILE=<its state file> node bridge/pair.js`;

// Does anything answer at all? (What it says isn't shown: it could be anybody's words.)
const somebody = () => fetch(BRIDGE, { redirect: 'manual', signal: AbortSignal.timeout(5000) }).catch(() => { throw new Stop(NOBODY); });

// With a body it's a change, which takes the key: first, proof that the bridge is what answers
async function call(path, body) {
  let res;
  if (body !== undefined && !(await proves(BRIDGE, key))) {
    await somebody();
    throw new Stop(IMPOSTOR);
  }
  try {
    res = await fetch(BRIDGE + path, body === undefined ? {} : {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', [HEADER]: key || '' }, body: JSON.stringify(body),
    });
  } catch {
    throw new Stop(NOBODY);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw new Stop(json?.error ? `The bridge said: ${plain(json.error).slice(0, 300)}` : `The bridge answered ${res.status}.`);
  return json;
}
const status = () => call('/api/remote');

// The key that this bridge has too, from the places one may be
async function findKey() {
  const files = stateFiles();
  let found = false;
  for (const f of files) {
    key = await readKey(f);
    if (key && await proves(BRIDGE, key)) return;
    found ||= Boolean(key);
  }
  await somebody();
  if (found) throw new Stop(IMPOSTOR);
  throw new Stop(`This needs the bridge's local key, and couldn't find one. Looked for:\n${files.map((f) => `  ${keyFile(f)}`).join('\n')}\n`
    + 'Run it as the user who runs the bridge. If the bridge keeps its settings elsewhere, say where:\n  BUDDY_STATE_FILE=<its state file> node bridge/pair.js');
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY) });
rl.setPrompt('');   // it redraws its prompt when the window changes size: none, outside a question
let ended = false;
rl.on('close', () => { ended = true; });

// The line typed, or null when there's none to come (end of input) or `signal` ends the question
function question(text, signal) {
  if (ended) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (v) => { rl.off('close', none); signal?.removeEventListener('abort', none); resolve(v); };
    const none = () => done(null);
    rl.once('close', none);
    signal?.addEventListener('abort', none, { once: true });
    rl.question(text, signal ? { signal } : {}, done);
  });
}
const isYes = (s) => /^\s*y(es)?\s*$/i.test(s || '');

// A QR code, once the window is big enough to show all of it
async function showCode(text) {
  const lines = terminal(text);
  const width = lines[0].split('▀').length - 1;
  const height = lines.length + 3;
  const fits = () => !process.stdout.isTTY || (process.stdout.columns >= width && process.stdout.rows >= height);
  if (!fits()) {
    say(`  This window is ${process.stdout.columns} by ${process.stdout.rows}, and the code needs ${width} by ${height}.`,
      '  Make the window bigger, or its text smaller, and the code appears.',
      '  (Or stop with Ctrl-C, and use --link to get a link to paste in Blip.)');
    while (!fits() && !ended) await sleep(200);
  }
  say('', ...lines, '');
}

const appURL = (relay) => {
  try {
    const u = new URL(relay);
    return `${u.protocol === 'wss:' ? 'https:' : 'http:'}//${u.host}/`;
  } catch { return ''; }
};

// Phone access on, and the relay reached
async function ready(relay) {
  await findKey();
  let st = await status();
  if (relay) st = await call('/api/remote', { relay, enabled: true });
  if (!st.relay) throw new Stop('Phone access has no relay yet. Deploy yours (relay/README.md), then:\n  node bridge/pair.js --relay wss://<your relay>');
  if (!st.enabled) {
    say('Phone access is off. With it on, a phone you pair can approve commands, answer Claude\'s', 'questions and write to your sessions, through your own relay, end-to-end encrypted.');
    if (!isYes(await question('Turn it on? [y/N] '))) throw new Stop('Left off.');
    st = await call('/api/remote', { enabled: true });
  }
  for (const end = Date.now() + 15_000; !st.online; st = await status()) {
    if (Date.now() > end) throw new Stop(`The bridge can't reach the relay at ${st.relay}${st.error ? ` (${plain(st.error)})` : ''}.`);
    await sleep(300);
  }
  return st;
}

let open = false;       // our code is open
let waiting = null;     // the phone that waits for an answer

// The phone that scanned the code, or a paired one if somebody was quicker in the menu bar app
async function nextPhone(before, expiresAt) {
  for (;;) {
    const st = await status();
    const paired = st.devices.find((d) => !before.has(d.id));
    if (paired) return { paired };
    if (st.pending[0]) return { pending: st.pending[0] };
    if (!st.pairing) throw new Stop(Date.now() >= expiresAt ? 'Nobody scanned the code in time. Run this again for a new one.' : 'The code was closed, or another one replaced it. Run this again for a new one.');
    await sleep(600);
  }
}

// Yes or no. Also ends when it's settled elsewhere (the menu bar app asks too), or runs out of time.
async function decide(phone) {
  const gone = new AbortController();
  const watch = setInterval(async () => {
    const st = await status().catch(() => null);
    if (st && st.pending[0]?.id !== phone.id) gone.abort();
  }, 1000);
  const answer = await question('Pair it? Only if the digits are the same. [y/N] ', gone.signal);
  clearInterval(watch);
  if (gone.signal.aborted) {
    say('');
    const st = await status();
    if (st.devices.some((d) => d.id === phone.id)) return true;
    throw new Stop(Date.now() >= phone.expiresAt ? 'Nobody answered in time, so it was not paired. Run this again for a new code.' : 'It was turned down in the meantime. Nothing was paired.');
  }
  await call('/api/remote/devices', isYes(answer) ? { approve: phone.id } : { remove: phone.id });
  return isYes(answer);
}

// Ctrl-C, or the end for any other reason: a code nobody scanned shouldn't stay open, and a phone
// nobody said yes to isn't paired
async function tidy() {
  const [o, w] = [open, waiting];
  open = false;
  waiting = null;
  // (not one that was paired in the menu bar app a moment ago)
  if (w && (await status().catch(() => null))?.pending?.some((p) => p.id === w.id)) await call('/api/remote/devices', { remove: w.id }).catch(() => {});
  if (o) await call('/api/remote/pair', { close: true }).catch(() => {});
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a === '-h' || a === '--help')) return say(USAGE);
  const value = (name) => {
    const at = args.indexOf(name);
    if (at < 0) return null;
    const v = args.splice(at, 2)[1];
    if (!v) throw new Stop(USAGE);
    return v;
  };
  const [relay, set, remove] = [value('--relay'), value('--set'), value('--remove')];
  const asLink = args.includes('--link');
  if (args.some((a) => a !== '--link') || [relay || asLink, set, remove].filter(Boolean).length > 1) throw new Stop(USAGE);

  if (set || remove) {
    let body = { remove };
    try { if (set) body = JSON.parse(set); } catch { throw new Stop(`That isn't JSON: ${set}`); }
    await findKey();
    const now = await call(set ? '/api/remote' : '/api/remote/devices', body);
    const on = (b) => (b ? 'on' : 'off');
    return say(`Phone access ${on(now.enabled)}, conversations ${on(now.conversations)}, starting sessions ${on(now.startSessions)}, keeping this computer awake ${on(now.keepAwake)}.`,
      `Phones: ${now.devices.map((d) => `${plain(d.name)} (${d.id})`).join(', ') || 'none'}`);
  }

  const st = await ready(relay);
  const url = appURL(st.relay);
  say('', bold('1. Open Blip on the phone'), '', '  Scan this with the phone\'s camera, add Blip to the Home Screen, and open it from there:');
  await showCode(url);
  say(`  ${url}`, '');
  if (await question('Press Return when Blip is open on the phone. ') === null) throw new Stop('\nNothing was paired.');

  const before = new Set(st.devices.map((d) => d.id));
  const { link, expiresAt } = await call('/api/remote/pair', {});
  open = true;
  say('', bold('2. Scan the pairing code'), '');
  if (asLink) say('  In Blip on the phone, paste this link and tap Pair:', '', link, '');
  else {
    say('  In Blip on the phone, tap Scan the code, and scan this:');
    await showCode(link);
  }
  say('  It works once, for 10 minutes. Nobody gets in without your yes. Waiting for a phone…');

  const { pending, paired } = await nextPhone(before, expiresAt);
  open = false;
  let name = plain(paired?.name);
  const { id } = paired || pending;
  if (pending) {
    waiting = pending;
    name = plain(pending.name);
    say('', bold('3. Is it yours?'), '', `  "${name}" asks to pair. The phone should show the same six digits:`, '', `      ${bold(spaced(pending.code))}`, '');
    const yes = await decide(pending);
    waiting = null;
    if (!yes) throw new Stop(`Not paired. "${name}" got nothing from this computer.`);
  }
  say('', `${bold('Paired.')} "${name}" now sees your sessions and can answer Claude.`,
    `To remove it later: Blip in the menu bar, then Phone Access. Without the app: node bridge/pair.js --remove ${id}`);
}

async function stop(code) {
  await tidy();
  process.exit(code);
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { say('', 'Stopped. Nothing was paired.'); stop(130); });
rl.on('SIGINT', () => process.emit('SIGINT'));

main().then(() => stop(0), (e) => {
  console.error(e instanceof Stop ? e.message : e);
  stop(1);
});
