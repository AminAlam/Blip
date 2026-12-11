// The local key: what a program on this computer must show before it may change phone access.
//
// The bridge listens on 127.0.0.1, where any program and any user of this computer can reach it. So
// every POST to /api/remote (and below it) needs the header X-Blip-Key, with the value in
// control.key, next to the bridge's state file. Only your own user can read that file (mode 0600).
// The bridge makes it when it's missing. The menu bar app and pair.js read it.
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
