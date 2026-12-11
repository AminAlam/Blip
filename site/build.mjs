// Puts the public page together in build/site: the page itself (this folder), and the phone app
// (relay/app) in its demo mode, under app/. Nothing is copied into the repository twice.
//
//   node site/build.mjs                 build/site, and what each file weighs
//   node site/build.mjs --serve 7441    then serves it at http://localhost:7441/Blip/
//
// The app's own files use root paths (/app.js), which the relay needs. Only its index.html is
// rewritten here: relative paths, demo/story.js before app.js, and without what a demo doesn't need
// (the service worker, the manifest, the QR reader, the pairing crypto, the app's storage). The page works under any path.

import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync, statSync, existsSync, createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const APP = path.join(ROOT, 'relay', 'app');
const OUT = path.join(ROOT, 'build', 'site');
const PAGE = 'https://aminalam.github.io/Blip/';   // only for the social image's address
const CORE = ['core/link.js', 'core/demo.js', 'core/buddy.js'];
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'";

const fail = (why) => { console.error(`site: ${why}`); process.exit(1); };
const copy = (from, to) => { mkdirSync(path.dirname(path.join(OUT, to)), { recursive: true }); cpSync(from, path.join(OUT, to)); };

rmSync(OUT, { recursive: true, force: true });

// the page
for (const f of ['site.css', 'site.js', 'img/blip.svg', 'img/thumb.svg', 'img/desk.webp', 'fonts/nunito.woff2', 'fonts/OFL.txt']) copy(path.join(HERE, f), f);
let page = readFileSync(path.join(HERE, 'index.html'), 'utf8');
const social = ['social.png', 'social.jpg'].find((f) => existsSync(path.join(ROOT, 'docs', 'media', f)));
if (social) copy(path.join(ROOT, 'docs', 'media', social), social);
page = page.replace('<!-- build:social -->', social
  ? `<meta property="og:image" content="${PAGE}${social}">\n  <meta name="twitter:card" content="summary_large_image">` : '');
writeFileSync(path.join(OUT, 'index.html'), page);
copy(path.join(APP, 'buddy.wasm'), 'buddy.wasm');
copy(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'notices.txt');

// the phone app, in demo mode
for (const f of ['app.css', 'app.js', 'chat.js', ...CORE]) copy(path.join(APP, f), `app/${f}`);
copy(path.join(HERE, 'demo', 'story.js'), 'app/story.js');
copy(path.join(HERE, 'demo', 'framed.css'), 'app/framed.css');
let html = readFileSync(path.join(APP, 'index.html'), 'utf8');
const swap = (from, to) => { if (!from.test(html)) fail(`relay/app/index.html has no ${from}: update site/build.mjs`); html = html.replace(from, to); };
swap(/^.*rel="manifest".*\n/m, '');
swap(/^.*rel="apple-touch-icon".*\n/m, '');
swap(/^.*core\/store\.js.*\n/m, '');
swap(/^.*core\/e2e\.js.*\n/m, '');
swap(/^.*rel="icon".*$/m, '  <link rel="icon" href="../img/blip.svg" type="image/svg+xml">');
swap(/<title>Blip<\/title>/, `<title>Blip’s phone app, with a pretend computer</title>\n  <meta name="robots" content="noindex">\n  <meta http-equiv="Content-Security-Policy" content="${CSP}">`);
swap(/^(\s*)<script src="\/app\.js" defer><\/script>/m, '$1<script src="/story.js" defer></script>\n$&');
swap(/^(\s*)<link rel="stylesheet" href="\/app\.css">/m, '$&\n$1<link rel="stylesheet" href="/framed.css">');
html = html.replace(/(src|href)="\/(?!\/)/g, '$1="');
writeFileSync(path.join(OUT, 'app', 'index.html'), html);

// every file the two pages name is there, and neither names a file at the root or on another server
for (const [dir, text] of [['', page], ['app', html]]) {
  for (const [, url] of text.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (/^(https:\/\/github\.com\/|#)/.test(url)) continue;
    if (/^(\/|[a-z]+:)/i.test(url)) fail(`${dir || 'the page'} names ${url}`);
    const file = path.join(OUT, dir, url);
    if (!existsSync(url.endsWith('/') ? path.join(file, 'index.html') : file)) fail(`${dir || 'the page'} names ${url}, which isn't there`);
  }
}

// what it weighs
const NOT_LOADED = /(^|\/)(OFL\.txt|notices\.txt|social\.(png|jpg))$/;
const files = readdirSync(OUT, { recursive: true }).map(String).filter((f) => statSync(path.join(OUT, f)).isFile()).sort();
let raw = 0;
let zipped = 0;
for (const f of files) {
  const b = readFileSync(path.join(OUT, f));
  const z = /\.(webp|woff2|png|jpg)$/.test(f) ? b.length : gzipSync(b, { level: 6 }).length;
  console.log(`${(b.length / 1024).toFixed(1).padStart(7)} KB ${(z / 1024).toFixed(1).padStart(7)} KB gzipped  ${f}${NOT_LOADED.test(f) ? '  (not loaded by the page)' : ''}`);
  if (!NOT_LOADED.test(f)) { raw += b.length; zipped += z; }
}
console.log(`${(raw / 1024).toFixed(0).padStart(7)} KB ${(zipped / 1024).toFixed(0).padStart(7)} KB gzipped  for the whole page, the phone app included`);

// --serve: the way GitHub Pages does it, under /Blip/
const at = process.argv.indexOf('--serve');
if (at > 0) {
  const port = Number(process.argv[at + 1]) || 7441;
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
  createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (url === '/Blip') { res.writeHead(301, { location: '/Blip/' }); return res.end(); }
    const file = path.normalize(path.join(OUT, url.replace(/^\/Blip\//, ''), url.endsWith('/') ? 'index.html' : ''));
    if (!url.startsWith('/Blip/') || !file.startsWith(OUT + path.sep) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const etag = `"${statSync(file).mtimeMs}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', etag, 'cache-control': 'max-age=600' });
    createReadStream(file).pipe(res);
  }).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/Blip/`));
}
