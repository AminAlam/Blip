// Renders the robot's product shots in a browser: serves tools/media_robot_scene.js, three.js, the
// case's STLs and the firmware's frames, and drives a Chromium over the DevTools protocol.
// tools/media_robot.py runs it; it says what to render in a jobs file.
//
//   node tools/media_robot.mjs --work <dir> [--cdp http://<host>:<port>] [--port <p>]
//
// <dir> holds scene.json (the case's dimensions), jobs.json ([{out, width, height, samples, ...}])
// and three/ (three.js, fetched by tools/media_robot.py). Each job's picture goes to its `out`, a PNG.
//
// Without --cdp it starts a local Chrome, headless. With --cdp, the browser must reach this
// machine's port <p> as http://127.0.0.1:<p> (forward it there: ssh -R <p>:127.0.0.1:<p> ...).
// WebGL needs a GPU or SwiftShader: a Chromium without a GPU wants --enable-unsafe-swiftshader.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const arg = (name, dflt = null) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : dflt);
const WORK = path.resolve(arg('--work', path.join(ROOT, 'build', 'media', 'robot')));
const CDP_URL = arg('--cdp');
const PORT = Number(arg('--port', '0'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- the files the page needs

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<script type="importmap">{"imports": {"three": "/three/build/three.module.js", "three/addons/": "/three/examples/jsm/"}}</script>
</head><body style="margin:0;background:#000"><script type="module">
import * as robot from '/scene.js';
</script></body></html>`;

const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.stl': 'model/stl', '.json': 'application/json', '.bin': 'application/octet-stream' };
const ROUTES = [   // url prefix -> folder
  ['/three/', path.join(WORK, 'three', 'package')],
  ['/stl/', path.join(ROOT, 'case', 'print')],
];

const server = createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = null;
  if (url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); return; }
  if (url === '/scene.js') file = path.join(HERE, 'media_robot_scene.js');
  for (const [prefix, dir] of ROUTES) {
    if (url.startsWith(prefix)) {
      const f = path.resolve(dir, url.slice(prefix.length));
      if (f.startsWith(dir + path.sep)) file = f;
    }
  }
  if (!file || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// ---------------------------------------------------------------- the DevTools protocol, by hand

class CDP {
  static async connect(url) {
    const c = new CDP();
    c.ws = new WebSocket(url);
    c.n = 0;
    c.pending = new Map();
    c.listeners = [];
    await new Promise((resolve, reject) => { c.ws.onopen = resolve; c.ws.onerror = () => reject(new Error(`can't reach ${url}`)); });
    c.ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (!msg.id) { for (const fn of c.listeners) fn(msg); return; }
      const w = c.pending.get(msg.id);
      if (!w) return;
      c.pending.delete(msg.id);
      if (msg.error) w.reject(new Error(`${w.method}: ${msg.error.message}`));
      else w.resolve(msg.result);
    };
    return c;
  }

  send(method, params = {}, sessionId = undefined) {
    const id = ++this.n;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }
}

let chrome = null, chromeDir = null;
async function browserEndpoint() {
  if (CDP_URL) {
    const v = await (await fetch(`${CDP_URL}/json/version`)).json();
    const u = new URL(v.webSocketDebuggerUrl);
    u.host = new URL(CDP_URL).host;   // the browser names itself by its own address; reach it by ours
    return u.href;
  }
  const bin = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => existsSync(p));
  if (!bin) throw new Error('no Chrome found: pass --cdp <url>');
  chromeDir = await mkdtemp(path.join(os.tmpdir(), 'blip-robot-chrome-'));
  chrome = spawn(bin, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${chromeDir}`, '--no-first-run',
    '--no-default-browser-check', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    const line = await readFile(path.join(chromeDir, 'DevToolsActivePort'), 'utf8').catch(() => null);
    if (line) { const [port, p] = line.split('\n'); return `ws://127.0.0.1:${port}${p}`; }
    await sleep(150);
  }
  throw new Error('Chrome did not start');
}

async function main() {
  const scene = JSON.parse(await readFile(path.join(WORK, 'scene.json'), 'utf8'));
  const jobs = JSON.parse(await readFile(path.join(WORK, 'jobs.json'), 'utf8'));
  const cdp = await CDP.connect(await browserEndpoint());
  const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const logs = [];
  cdp.listeners.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Runtime.exceptionThrown') logs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Page.navigate', { url: `${ORIGIN}/` }, sessionId);
  const evaluate = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n${logs.join('\n')}`);
    return r.result.value;
  };
  for (let i = 0; !(await evaluate('!!window.blipReady')); i++) {
    if (i > 200) throw new Error(`the page did not load\n${logs.join('\n')}`);
    await sleep(100);
  }
  const info = await evaluate(`blip.init(${JSON.stringify({ ...scene, stl: '/stl' })})`);
  console.log(`  ${info.renderer}`);
  let n = 0;
  for (const job of jobs) {
    const t0 = Date.now();
    const url = await evaluate(`blip.render(${JSON.stringify(job)})`);
    await writeFile(job.out, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
    n++;
    if (jobs.length < 20 || n % 10 === 0 || n === jobs.length) {
      console.log(`  ${n}/${jobs.length} ${path.relative(ROOT, job.out)} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    }
  }
  await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
  cdp.ws.close();
}

try {
  await main();
} finally {
  server.close();
  if (chrome) { chrome.kill(); await sleep(300); await rm(chromeDir, { recursive: true, force: true }).catch(() => {}); }
}
