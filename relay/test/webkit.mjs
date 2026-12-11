// The web app in WebKit, the engine iPhones use: does a redraw lose your place (test/place.js)?
// macOS only, needs the Command Line Tools. No relay and no bridge: the app's files are served from
// here, and it runs its demo.
//
//   cd relay && node test/webkit.mjs [another folder to serve instead of relay/app]

import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, statSync, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(process.argv[2] || path.join(HERE, '..', 'app'));
const OUT = path.join(HERE, '..', '..', 'build', 'web');
if (process.platform !== 'darwin') { console.log('skipped: WebKit needs macOS'); process.exit(0); }

const bin = path.join(OUT, 'webkit');
const src = path.join(HERE, 'webkit.swift');
if (!existsSync(bin) || statSync(bin).mtimeMs < statSync(src).mtimeMs) {
  mkdirSync(OUT, { recursive: true });
  execFileSync('swiftc', ['-O', '-o', bin, src], { stdio: 'inherit' });
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  const p = path.normalize(new URL(req.url, 'http://x').pathname);
  try {
    const body = await readFile(path.join(APP, p === '/' ? 'index.html' : p));
    res.writeHead(200, { 'content-type': TYPES[path.extname(p === '/' ? '/index.html' : p)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const { error, stdout, stderr } = await new Promise((resolve) => execFile(bin,
  [`http://localhost:${server.address().port}/`, path.join(HERE, 'place.js')], { timeout: 90_000 },
  (e, out, err) => resolve({ error: e, stdout: out, stderr: err })));
server.close();
if (error) { console.log(`FAIL ${stderr.trim() || error.message}`); process.exit(1); }
const results = JSON.parse(stdout);
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.what}`);
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
