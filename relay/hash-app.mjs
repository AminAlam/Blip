// The web app's file hashes, for the bridge to check the relay against (bridge/relay-check.js).
// Run after changing anything in app/:
//
//   node relay/hash-app.mjs            writes bridge/web-app.json
//   node relay/hash-app.mjs --check    exits 1 if it's out of date (the relay test runs this)

import crypto from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(here, 'app');
const OUT = path.join(here, '..', 'bridge', 'web-app.json');

export function hashes() {
  const files = {};
  for (const f of readdirSync(APP, { recursive: true }).map(String).sort()) {
    const p = path.join(APP, f);
    if (!f || f.split(path.sep).some((x) => x.startsWith('.'))) continue;
    if (statSync(p).isDirectory()) continue;
    files[`/${f.split(path.sep).join('/')}`] = crypto.createHash('sha256').update(readFileSync(p)).digest('hex');
  }
  return { note: 'made by relay/hash-app.mjs from relay/app; the bridge checks the relay against it', files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const now = JSON.stringify(hashes(), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    const was = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
    if (was !== now) { console.error('bridge/web-app.json is out of date: run node relay/hash-app.mjs'); process.exit(1); }
    console.log('bridge/web-app.json matches relay/app');
  } else {
    writeFileSync(OUT, now);
    console.log(`wrote ${path.relative(process.cwd(), OUT)} (${Object.keys(JSON.parse(now).files).length} files)`);
  }
}
