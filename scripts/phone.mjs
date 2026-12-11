// What the phone part of install.sh (scripts/phone.sh) can't do in bash: talk to the bridge and to
// the relay, and read JSON. Prints plain lines for the shell; a message on stderr and exit 1 when
// something is wrong.
//
//   state <folder>              phone access, as this install's bridge keeps it in remote.json: "enabled 1",
//                               "relay wss://…", "conversations 0", "start 0", "phones 2"
//   mine <port> <folder>        exit 0 if the bridge on that port is this install's: it proves that it
//                               knows the key in control.key
//   normal <address>            https://… for an address given as https://, wss:// or a bare host name
//   worker <https> <folder>     the Worker's name at that address (empty: can't tell)
//   account <https> <folder>    the Cloudflare account it was deployed to, when this computer did it
//   build                       what this folder's relay code is, in 16 hex digits
//   compare <https>             "current"; "app" or "code" (it serves another web app, or runs other
//                               code); "down …" (it doesn't answer, or isn't a relay)
//   live <https> <seconds>      waits until the relay there is this folder's
//   accounts                    `wrangler whoami --json` on stdin: "login <email>", "account <id> <name>";
//                               exit 1: nobody is logged in, 2: it's something else
//   missing <file>              exit 0 if wrangler's output file says that there is no such Worker
//   deployed <file> [<https>]   the address in wrangler's output file: that one when it's among them
//   remember <https> <worker> <account> <folder>   writes relay.json
//   set <port> <folder> <json>  POST /api/remote, with the key
//   online <port> <folder> <seconds>   waits until the bridge is connected and the relay serves its web app
//
// <folder> is Blip's data folder: state.json, remote.json, control.key, and relay.json, which install.sh
// writes ({address, worker, account}) so that an update goes to the same Worker.
//
// The bridge that answers on the port can be another user's, or another home folder's: the port is the
// whole computer's. So what is set up, and which relay to deploy to, comes from <folder> alone, and the
// key goes only to a bridge that has proved that it knows it (proves, in bridge/control.js).

import crypto from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as control from '../bridge/control.js';
import { checkRelay, expected } from '../bridge/relay-check.js';

// proves(): whether what answers on the port has the key, asked without showing it. A control.js from
// before it has none, and then no bridge proves anything: the key goes nowhere.
const { HEADER, keyFile, readKey } = control;
const proves = control.proves || (async () => false);

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// what /health calls itself: the second is a relay deployed before it was renamed
const NAMES = ['blip-relay', 'agent-buddy-relay'];
const [command, ...args] = process.argv.slice(2);

const fail = (message) => { console.error(message); process.exit(1); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const relayJson = (dir) => readJson(path.join(dir, 'relay.json')) || {};
const bridge = (port) => `http://127.0.0.1:${port}`;
const stateFile = (dir) => path.join(dir, 'state.json');   // the key and the rest are next to it

// the bridge stores wss://…, wrangler prints https://…: the same relay
function normal(address) {
  let a = String(address).trim().replace(/^ws(s?):\/\//i, 'http$1://');
  if (!/^https?:\/\//i.test(a)) a = `https://${a}`;
  let u;
  try { u = new URL(a); } catch { fail(`${address} is not a web address.`); }
  if (u.protocol === 'http:' && !['127.0.0.1', 'localhost'].includes(u.hostname)) fail(`${address}: a relay needs https:// (or wss://).`);
  if (u.pathname !== '/' || u.search || u.hash) fail(`${address}: give the relay's address alone, with nothing after the host name.`);
  return u.origin;
}

function build() {
  const hash = crypto.createHash('sha256');
  const src = path.join(ROOT, 'relay', 'src');
  for (const f of readdirSync(src).filter((x) => x.endsWith('.js')).sort()) hash.update(`${f}\n`).update(readFileSync(path.join(src, f)));
  hash.update(readFileSync(path.join(ROOT, 'relay', 'wrangler.toml')));
  return hash.digest('hex').slice(0, 16);
}

// { ok, build } or { error }
async function health(address) {
  try {
    const res = await fetch(`${address}/health`, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    const j = await res.json().catch(() => null);
    if (res.status === 200 && j?.ok && NAMES.includes(j.name)) return { ok: true, build: String(j.build || '') };
    return { error: `${address} answers, but not as Blip's relay (HTTP ${res.status})` };
  } catch (e) {
    return { error: `${address} doesn't answer (${e.cause?.code || e.cause?.message || e.message})` };
  }
}

// What's at that address, next to this folder's relay: { is: 'current' | 'app' | 'code' } or { error }
async function compare(address) {
  const h = await health(address);
  if (!h.ok) return { error: h.error };
  const r = await checkRelay(address, await expected(path.join(ROOT, 'bridge', 'web-app.json')));
  if (r.error) return { error: r.error };
  return { is: !r.ok ? 'app' : h.build === build() ? 'current' : 'code' };
}

async function remote(port) {
  const res = await fetch(`${bridge(port)}/api/remote`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// This install's key, once the bridge on that port has proved that it knows it; null if it doesn't.
// `tries`: a bridge that has just started writes the key first, and needs a moment.
async function provenKey(port, dir, tries = 10) {
  for (let i = 1; ; i++) {
    const key = await readKey(stateFile(dir));
    if (key && await proves(bridge(port), key)) return key;
    if (i >= tries) return null;
    await sleep(300);
  }
}
const stranger = (port, dir) => `The bridge on port ${port} isn't this install's: it doesn't know the key in ${keyFile(stateFile(dir))}. `
  + 'It was sent nothing.';

// POST to this install's bridge, with the key. Asks for the proof each time: what listens on a port can change.
async function post(port, dir, pathname, body) {
  const key = await provenKey(port, dir);
  if (!key) fail(stranger(port, dir));
  return fetch(bridge(port) + pathname, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', [HEADER]: key },
    body,
    signal: AbortSignal.timeout(30_000),
  });
}

switch (command) {
  case 'state': {
    const [dir] = args;
    const s = readJson(path.join(dir, 'remote.json')) || {};
    console.log(`enabled ${s.enabled ? 1 : 0}`);
    const relay = s.relay || relayJson(dir).address || '';   // deployed, but not given to the bridge yet
    console.log(`relay ${/^\S+$/.test(relay) ? relay : ''}`);
    console.log(`conversations ${s.conversations ? 1 : 0}`);
    console.log(`start ${s.startSessions ? 1 : 0}`);
    console.log(`phones ${Array.isArray(s.devices) ? s.devices.length : 0}`);
    break;
  }

  case 'mine':
    if (!await provenKey(args[0], args[1], 1)) process.exit(1);
    break;

  case 'normal':
    console.log(normal(args[0]));
    break;

  case 'worker': {
    const known = relayJson(args[1]);
    console.log(known.address === args[0] && known.worker
      ? known.worker
      : /^https:\/\/([a-z0-9][a-z0-9_-]*)\.[a-z0-9-]+\.workers\.dev$/.exec(args[0])?.[1] || '');
    break;
  }

  case 'account': {
    const known = relayJson(args[1]);
    console.log(known.address === args[0] && /^[0-9a-f]{32}$/.test(known.account || '') ? known.account : '');
    break;
  }

  case 'build':
    console.log(build());
    break;

  case 'compare': {
    const r = await compare(args[0]);
    console.log(r.error ? `down ${r.error}` : r.is);
    break;
  }

  case 'live': {
    const until = Date.now() + Number(args[1]) * 1000;
    for (;;) {
      const r = await compare(args[0]);
      if (r.is === 'current') break;
      if (Date.now() > until) {
        if (r.is === 'code') break;   // the app is the right one: good enough
        fail(r.error || `${args[0]} still serves the old version of the phone app`);
      }
      await sleep(3000);
    }
    break;
  }

  case 'accounts': {
    let j;
    try { j = JSON.parse(readFileSync(0, 'utf8')); } catch { process.exit(2); }
    if (j?.loggedIn !== true) process.exit(j?.loggedIn === false ? 1 : 2);
    const line = (s) => String(s || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
    if (j.email) console.log(`login ${line(j.email)}`);
    for (const a of j.accounts || []) if (/^[0-9a-f]{32}$/.test(a.id)) console.log(`account ${a.id} ${line(a.name)}`);
    break;
  }

  case 'missing': {
    // Cloudflare's code for "This Worker does not exist on your account". Anything else proves nothing.
    let missing = false;
    try {
      for (const l of readFileSync(args[0], 'utf8').split('\n')) {
        if (l.trim() && JSON.parse(l).type === 'command-failed') missing = Number(JSON.parse(l).code) === 10007;
      }
    } catch { /* no file, or not one we can read: can't tell */ }
    if (!missing) process.exit(1);
    break;
  }

  case 'deployed': {
    const [file, known] = args;
    let targets = [];
    try {
      for (const l of readFileSync(file, 'utf8').split('\n')) {
        if (!l.trim()) continue;
        const e = JSON.parse(l);
        if (e.type === 'deploy') targets = e.targets || [];
      }
    } catch { /* no file: no address */ }
    // "https://blip-relay.you.workers.dev", or "relay.example.com (custom domain)"
    // (http://127.0.0.1:… only from a test's stand-in for wrangler)
    const found = targets.map(String)
      .map((t) => t.replace(/ \(custom domain.*$/, ''))
      .map((t) => (/^[a-z0-9.-]+$/i.test(t) ? `https://${t}` : t))
      .filter((t) => /^(https:\/\/[a-z0-9.-]+|http:\/\/127\.0\.0\.1:\d+)$/i.test(t));
    const pick = found.includes(known) ? known : found.find((t) => t.endsWith('.workers.dev')) || found[0];
    if (!pick) process.exit(1);
    console.log(pick);
    break;
  }

  case 'remember': {
    const [address, worker, account, dir] = args;
    writeFileSync(path.join(dir, 'relay.json'), `${JSON.stringify({ address, worker, account }, null, 2)}\n`);
    break;
  }

  case 'set': {
    const [port, dir, body] = args;
    const res = await post(port, dir, '/api/remote', body)
      .catch((e) => fail(`The bridge doesn't answer on port ${port} (${e.cause?.code || e.message}).`));
    const j = await res.json().catch(() => ({}));
    if (!res.ok) fail(j.error || `The bridge answered HTTP ${res.status}.`);
    break;
  }

  case 'online': {
    const [port, dir, seconds] = args;
    if (!await provenKey(port, dir)) fail(stranger(port, dir));
    const until = Date.now() + Number(seconds) * 1000;
    for (let i = 1; ; i++) {
      const s = await remote(port).catch((e) => ({ error: e.message }));
      if (s.online && s.check?.ok) break;
      if (Date.now() > until) {
        fail(!s.online ? `not connected to the relay${s.error ? `: ${s.error}` : ''}`
          : `the relay serves another version of the phone app (${s.check?.error || (s.check?.changed || []).join(', ')})`);
      }
      // the bridge looks at the relay's app when it connects, and then not for a while: ask it to look again
      if (s.online && i % 5 === 0) await post(port, dir, '/api/remote/check', '{}').catch(() => {});
      await sleep(1000);
    }
    break;
  }

  default:
    fail(`phone.mjs: unknown command ${command || ''}`);
}
