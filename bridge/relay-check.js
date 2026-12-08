// Does the relay serve the web app this Mac expects? The phone runs whatever code the relay sends it,
// so the bridge looks now and then: it fetches each of the app's files from the relay and compares
// them with the hashes of the version it was built with (web-app.json, made from relay/app by
// relay/hash-app.mjs). If they differ, remote.js holds back what only the app should see
// (conversations, diffs, starting sessions) until they match again.
//
// A tripwire, not a guarantee: a relay that knows who's asking could answer the Mac and the phone
// differently. But a changed app, or a relay deployed from another version, shows up here.

import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function expected(file) {
  try {
    const j = JSON.parse(await readFile(file, 'utf8'));
    return j && typeof j.files === 'object' ? j : null;
  } catch {
    return null;
  }
}

// { ok, changed: [paths], missing: [paths], error }
export async function checkRelay(relay, want, { timeoutMs = 10_000 } = {}) {
  if (!want) return { ok: false, error: "this Mac doesn't know which web app to expect (web-app.json is missing)" };
  const base = String(relay).replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/+$/, '');
  const changed = [];
  const missing = [];
  for (const [p, hash] of Object.entries(want.files)) {
    const url = `${base}${p === '/index.html' ? '/' : p}`;
    let res;
    try {
      res = await fetch(url, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'cache-control': 'no-cache' } });
    } catch (e) {
      return { ok: false, error: `couldn't reach the relay (${e.message})` };
    }
    if (res.status !== 200) { missing.push(p); continue; }
    const got = crypto.createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex');
    if (got !== hash) changed.push(p);
  }
  return { ok: !changed.length && !missing.length, changed, missing, at: Date.now() };
}
