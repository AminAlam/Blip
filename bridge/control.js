// The local key: what a program on this computer must show before it may change phone access.
//
// The bridge listens on 127.0.0.1, where any program and any user of this computer can reach it. So
// every POST to /api/remote (and below it) needs the header X-Blip-Key, with the value in
// control.key, next to the bridge's state file. Only your own user can read that file (mode 0600).
// The bridge makes it when it's missing. The menu bar app and pair.js read it.
//
// Before either sends the key, it asks for proof that the bridge is what answers (proves): while Blip
// is down, anybody on this computer can listen on its port, and would be handed the key.
//
// What it stops: other users of this computer, and programs that can reach the port but not your
// files (a sandboxed app, a container on the host's network). What it doesn't: a program running as
// you can read the key, as it can read and change the rest of Blip's files. See docs/05-phone.md.

import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';

export const HEADER = 'x-blip-key';
const VALID = /^[0-9a-f]{64}$/;

export const keyFile = (stateFile) => path.join(path.dirname(stateFile), 'control.key');

// The key next to this state file, or null
export async function readKey(stateFile) {
  try {
    const k = (await readFile(keyFile(stateFile), 'utf8')).trim();
    return VALID.test(k) ? k : null;
  } catch {
    return null;
  }
}

// The bridge's key: the one that's there, or a new one. If it can't be written, nobody can know it,
// and every change to phone access is refused.
export async function ensureKey(stateFile, log = () => {}) {
  const file = keyFile(stateFile);
  let key = await readKey(stateFile);
  try {
    if (!key) {
      key = crypto.randomBytes(32).toString('hex');
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, `${key}\n`, { mode: 0o600 });
    }
    await chmod(file, 0o600);   // also one that was there with a wider mode
  } catch (e) {
    log(`couldn't write ${file} (${e.message}): phone access can't be changed until that works`);
  }
  return key;
}

// Compared in constant time, whatever the length of what was sent
export function keyOk(key, given) {
  const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return typeof given === 'string' && VALID.test(String(key)) && crypto.timingSafeEqual(hash(key), hash(given));
}

// GET /api/remote/proof?nonce=<64 hex characters>: what only a program that has the key can answer.
// HMAC-SHA256 over `blip-proof:` and the nonce, both as text; the HMAC's key is the key as it stands
// in control.key, 64 characters. No answer says anything about the key, so the question needs none.
export const NONCE = /^[0-9a-f]{64}$/i;
export const proof = (key, nonce) => crypto.createHmac('sha256', key).update(`blip-proof:${nonce}`).digest('hex');

// Whether what answers at `base` has the key, asked without showing it. Send X-Blip-Key only after
// true, and ask again before each request that carries it: the bridge may have gone in between, and
// something else come. False too for a bridge from before this question, and when nothing answers.
// `base` is http://127.0.0.1:<port>, never localhost: that may mean ::1, where another program can
// listen beside the bridge and pass the question on (docs/05-phone.md says what this can't stop).
export async function proves(base, key, ms = 3000) {
  if (!VALID.test(String(key))) return false;
  const nonce = crypto.randomBytes(32).toString('hex');   // new each time: an answer overheard earlier is worth nothing
  try {
    const res = await fetch(`${base}/api/remote/proof?nonce=${nonce}`, { redirect: 'error', signal: AbortSignal.timeout(ms) });
    const given = res.ok ? (await res.json()).proof : '';
    return typeof given === 'string' && /^[0-9a-f]{64}$/.test(given)
      && crypto.timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(proof(key, nonce), 'hex'));
  } catch {
    return false;
  }
}

// Where a bridge on this computer may keep its state file, likeliest first: where BUDDY_STATE_FILE
// says, where the installer puts it (scripts/lib.sh), and next to this file, for a bridge run by hand
// from a checkout.
export function stateFiles(env = process.env, home = os.homedir()) {
  if (env.BUDDY_STATE_FILE) return [env.BUDDY_STATE_FILE];
  return [
    process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Claude Buddy/state.json')
      : path.join(env.XDG_DATA_HOME || path.join(home, '.local/share'), 'claude-buddy/state.json'),
    path.join(path.dirname(fileURLToPath(import.meta.url)), '.state.json'),
  ];
}
