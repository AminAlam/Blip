// Screenshots of the web app, driven through its real screens: a relay under `wrangler dev`, a
// bridge with pretend sessions, and a Chromium on the DevTools protocol. It pairs through the
// pairing screen (and says yes for the Mac, as its menu bar app does), answers a permission and a
// question with the app's own buttons (the bridge's hook gets the answers), and saves phone-sized
// shots, light and dark.
//
//   cd relay && node test/shots.mjs                      a local Chrome, headless
//   node test/shots.mjs --cdp http://<host>:<port>       a Chromium elsewhere (see below)
//
// Shots go to build/web/shots. Throwaway state only: never the user's bridge, settings or hooks.
//
// With --cdp, the browser must reach the relay as http://localhost:<port> (a secure context: the
// app needs WebCrypto and a service worker). Pass --listen 0.0.0.0 --port <port> and forward that
// port to this machine where the browser runs.

import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readFile, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as e2e from '../../bridge/e2e.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RELAY_DIR = path.join(HERE, '..');
const BRIDGE_DIR = path.join(HERE, '..', '..', 'bridge');
const OUT = path.join(HERE, '..', '..', 'build', 'web', 'shots');
const arg = (name, dflt = null) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : dflt);
const CDP_URL = arg('--cdp');
const LISTEN = arg('--listen', '127.0.0.1');
// ports nobody uses: another agent's test bridge may be running too
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const RELAY_PORT = Number(arg('--port')) || await freePort();
const BRIDGE_PORT = Number(process.env.BRIDGE_PORT) || await freePort();
const ORIGIN = `http://localhost:${RELAY_PORT}`;
const B = `http://127.0.0.1:${BRIDGE_PORT}`;
const W = 390;
const H = 844;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = [];

async function waitFor(fn, ms = 10000, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function start(cmd, args, opts, tag) {
  const p = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
  p.log = '';
  p.stdout?.on('data', (d) => { p.log += d; if (process.argv.includes('--verbose')) process.stdout.write(d); });
  p.stderr?.on('data', (d) => { p.log += d; });
  p.on('exit', (code) => { if (code && !p.stopping) console.log(`${tag} exited ${code}\n${p.log.slice(-3000)}`); });
  children.push(p);
  return p;
}

let KEY = '';   // the bridge's local key (control.key): the remote API takes changes only with it
// (a request still held when the bridge stops just ends)
const post = (p, body) => fetch(`${B}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-blip-key': KEY }, body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }), () => null);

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

async function browserEndpoint() {
  if (CDP_URL) {
    const v = await (await fetch(`${CDP_URL}/json/version`)).json();
    // the browser names itself by its own address; reach it by the one we were given
    const u = new URL(v.webSocketDebuggerUrl);
    const given = new URL(CDP_URL);
    u.host = given.host;
    return u.href;
  }
  const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => existsSync(p));
  if (!chrome) throw new Error('no Chrome found: pass --cdp <url>');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blip-chrome-'));
  start(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', 'about:blank'], {}, 'chrome');
  const line = await waitFor(async () => (await readFile(path.join(dir, 'DevToolsActivePort'), 'utf8')).split('\n'), 15000, 'Chrome');
  return `ws://127.0.0.1:${line[0]}${line[1]}`;
}

// One tab in a fresh, private browser context, phone-sized
async function newPage(cdp, { dark = false, ua = 'android' } = {}) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p) => cdp.send(m, p, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const agents = {
    android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  };
  await send('Emulation.setUserAgentOverride', { userAgent: agents[ua], platform: ua === 'iphone' ? 'iPhone' : 'Linux armv8l' });
  const page = {
    send,
    contextId: browserContextId,
    sessionId,
    dark: (on) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: on ? 'dark' : 'light' }] }),
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async go(url) { await send('Page.navigate', { url }); await sleep(300); },
    has: (sel) => page.eval(`!!document.querySelector(${JSON.stringify(sel)})`),
    text: () => page.eval('document.body.innerText'),
    // a button or link by its words
    async click(words, within = 'document') {
      const ok = await page.eval(`(() => { const b = [...${within}.querySelectorAll('button, a, [role=radio], [role=checkbox]')]
        .find((x) => [x.textContent, x.querySelector('.strong')?.textContent].some((t) => t?.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(words)}) && !x.disabled);
        if (b) b.click(); return Boolean(b); })()`);
      if (!ok) throw new Error(`no button "${words}"`);
      await sleep(250);
    },
    async shot(name, { full = false } = {}) {
      await sleep(500);
      let clip;
      if (full) {
        const m = await send('Page.getLayoutMetrics');
        clip = { x: 0, y: 0, width: W, height: Math.max(H, Math.ceil(m.cssContentSize.height)), scale: 1 };
      }
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, clip });
      await writeFile(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
      console.log(`shot ${name}.png`);
    },
  };
  await page.dark(dark);
  return page;
}

// ---------------------------------------------------------------- the run

const tmp = await mkdtemp(path.join(os.tmpdir(), 'blip-shots-'));
const claudeDir = path.join(tmp, 'claude');
await mkdir(path.join(claudeDir, 'sessions'), { recursive: true });
await mkdir(OUT, { recursive: true });

// Claude Code's list of open sessions, each with an inbox (a socket that takes messages)
const inboxes = [];
async function openSession(id, cwd, entrypoint, more = {}) {
  // short: a socket's path has to fit in 104 bytes on macOS
  const sock = path.join(tmp, `s${inboxes.length}.sock`);
  inboxes.push(net.createServer((s) => s.resume()).listen(sock));
  const holder = start('sleep', ['900'], {}, 'sleep');
  await writeFile(path.join(claudeDir, 'sessions', `${holder.pid}.json`), JSON.stringify({
    pid: holder.pid, sessionId: id, cwd, kind: 'interactive', entrypoint, messagingSocketPath: sock, ...more,
  }));
}

const relay = start(path.join(RELAY_DIR, 'node_modules', '.bin', 'wrangler'),
  ['dev', '--port', String(RELAY_PORT), '--ip', LISTEN, '--persist-to', path.join(tmp, 'wrangler')], { cwd: RELAY_DIR }, 'relay');
const startBridge = () => start(process.execPath, ['server.js'], {
  cwd: BRIDGE_DIR,
  env: { ...process.env, BUDDY_PORT: String(BRIDGE_PORT), BUDDY_DEVICE: 'off', BUDDY_USAGE_REFRESH: 'off', BUDDY_STATE_FILE: path.join(tmp, 'state.json'),
    BUDDY_RELAY: `ws://localhost:${RELAY_PORT}`, CLAUDE_CONFIG_DIR: claudeDir, HOME: tmp },
}, 'bridge');
let bridge = startBridge();

let failed = false;
const held = [];
try {
  await waitFor(() => fetch(`http://127.0.0.1:${RELAY_PORT}/health`).then((r) => r.ok), 60000, 'the relay');
  await waitFor(() => fetch(`${B}/api/remote`).then((r) => r.ok), 15000, 'the bridge');
  KEY = (await readFile(path.join(tmp, 'control.key'), 'utf8')).trim();
  await post('/api/remote', { enabled: true, name: 'Studio Mac' });
  await waitFor(async () => (await (await fetch(`${B}/api/remote`)).json()).online, 10000, 'the relay link');

  const cdp = await CDP.connect(await browserEndpoint());

  // the first screen, as Safari on an iPhone shows it before the app is on the Home Screen
  let p = await newPage(cdp, { ua: 'iphone' });
  await p.go(`${ORIGIN}/`);
  await waitFor(() => p.has('.hero'), 10000, 'the pairing screen');
  await p.shot('pair-iphone-safari', { full: true });

  // the demo
  p = await newPage(cdp);
  await p.go(`${ORIGIN}/`);
  await waitFor(() => p.has('.hero'), 10000, 'the pairing screen');
  await p.shot('pair');
  await p.click('Look around first, with a demo');
  await waitFor(() => p.has('.fleet'), 5000, 'the demo');
  await waitFor(() => p.eval(`(() => { const c = document.querySelector('canvas.oled'); if (!c) return false;
    const d = c.getContext('2d').getImageData(0, 0, 128, 64).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 120) n++; return n > 50; })()`), 8000, "the buddy's screen")
    .then(() => console.log("ok   the buddy's firmware runs in the page and draws its screen"), () => { console.log("FAIL the buddy's screen stays dark"); failed = true; });
  await p.shot('demo-home', { full: true });
  // the demo's conversation, a tool card open, what changed, a new session, the summary
  await p.go(`${ORIGIN}/#/s/demo/oled`);
  await waitFor(() => p.has('.msg.claude'), 5000, 'the demo conversation');
  await p.eval("[...document.querySelectorAll('.tool-head')].find((b) => /Edited/.test(b.textContent))?.click()");
  await p.shot('demo-chat');
  await p.shot('demo-chat-full', { full: true });
  await p.dark(true);
  await p.shot('demo-chat-dark');
  await p.dark(false);
  await p.go(`${ORIGIN}/#/s/demo/oled/changes`);
  await waitFor(() => p.has('.frow'), 5000, 'the demo changes');
  await p.eval("document.querySelector('.frow').click()");
  await p.shot('demo-changes');
  // the demo's files: a folder, Markdown, code, a picture (and bigger), a locked file
  await p.go(`${ORIGIN}/#/s/demo/oled/files`);
  await waitFor(() => p.has('.erow'), 5000, 'the demo files');
  await p.shot('demo-files');
  await p.dark(true);
  await p.shot('demo-files-dark');
  await p.dark(false);
  await p.go(`${ORIGIN}/#/s/demo/oled/file/README.md`);
  await waitFor(() => p.has('.fmd'), 5000, 'the demo README');
  await p.shot('demo-file-md');
  await p.go(`${ORIGIN}/#/s/demo/oled/file/firmware/buddy/display.cpp`);
  await waitFor(() => p.has('.fcode'), 5000, 'the demo code');
  await p.shot('demo-file-code');
  await p.dark(true);
  await p.shot('demo-file-code-dark');
  await p.dark(false);
  await p.go(`${ORIGIN}/#/s/demo/oled/file/docs/idle-screen.png`);
  await waitFor(() => p.eval("(() => { const i = document.querySelector('.fpic'); return Boolean(i && i.complete && i.naturalWidth === 528 && i.src.startsWith('blob:')); })()"), 5000, 'the demo picture')
    .then(() => console.log('ok   a picture from the Mac shows, from a blob: URL'), () => { console.log('FAIL the picture'); failed = true; });
  await p.shot('demo-file-picture');
  await p.eval("document.querySelector('button.picture').click()");
  await waitFor(() => p.has('dialog.zoom[open]'), 3000, 'the picture, bigger');
  await p.shot('demo-file-zoom');
  await p.eval("document.querySelector('dialog.zoom').close()");
  await p.go(`${ORIGIN}/#/s/demo/oled/file/.env`);
  await waitFor(() => p.eval("/secrets/.test(document.querySelector('main').textContent)"), 5000, 'the locked file');
  await p.shot('demo-file-locked');
  // a git badge leads to the change, open
  await p.go(`${ORIGIN}/#/s/demo/oled/files/firmware/buddy`);
  await waitFor(() => p.has('.erow a.st'), 5000, 'the git badges');
  await p.shot('demo-files-folder');
  await p.eval("document.querySelector('.erow a.st').click()");
  await waitFor(() => p.eval("location.hash.endsWith('/changes') && [...document.querySelectorAll('.frow')].some((b) => b.getAttribute('aria-expanded') === 'true' && /display\\.cpp/.test(b.textContent))"), 5000, 'the change, open')
    .then(() => console.log('ok   a git badge in Files opens its change in Changes'), () => { console.log('FAIL a git badge leads nowhere'); failed = true; });
  await p.go(`${ORIGIN}/#/new`);
  await waitFor(() => p.has('[role=radio]'), 5000, 'the new session screen');
  await p.eval("document.querySelector('[role=radio]').click()");
  await p.shot('demo-new', { full: true });
  await p.go(`${ORIGIN}/#/digest`);
  await waitFor(() => p.has('a.card.digest'), 5000, 'the summary');
  await p.shot('demo-digest', { full: true });

  // a redraw leaves you where you were (test/place.js; test/webkit.mjs checks the same in WebKit)
  p = await newPage(cdp);
  await p.go(`${ORIGIN}/`);
  for (const r of await p.eval(`(async () => {${await readFile(path.join(HERE, 'place.js'), 'utf8')}\n})()`)) {
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.what}`);
    if (!r.ok) failed = true;
  }

  // pairing for real: paste the Mac's link
  p = await newPage(cdp);
  await p.go(`${ORIGIN}/`);
  await waitFor(() => p.has('.hero'), 10000, 'the pairing screen');
  const { link } = (await post('/api/remote/pair', {})).body;
  await p.eval(`document.querySelector('.paste input').value = ${JSON.stringify(link)}`);
  await p.click('Pair');
  // it waits for a yes at the Mac, showing the same six digits
  await waitFor(() => p.has('.card .code-big'), 15000, 'the waiting screen');
  const code = await p.eval("document.querySelector('.code-big').textContent.replace(/\\s/g, '')");
  const { pending: [asks], devices } = await (await fetch(`${B}/api/remote`)).json();
  const same = asks?.code === code && devices.length === 0;
  console.log(`${same ? 'ok  ' : 'FAIL'} the phone waits for a yes; both ends show ${code} (the Mac: ${asks?.code}, as "${asks?.name}"), and it isn't paired yet`);
  if (!same) failed = true;
  await p.shot('waiting');
  await p.dark(true);
  await p.shot('waiting-dark');
  await p.dark(false);
  await post('/api/remote/devices', { approve: asks.id });
  await waitFor(() => p.has('dialog.sheet'), 15000, 'the paired dialog');
  const dev = (await (await fetch(`${B}/api/remote`)).json()).devices[0];
  console.log(`${dev?.code === code ? 'ok  ' : 'FAIL'} paired once the Mac says yes`);
  if (dev?.code !== code) failed = true;
  await p.shot('paired');
  await p.click('Not now');

  // the service worker: a push sealed by the Mac (as bridge/remote.js notify does) is opened with
  // this phone's key from IndexedDB and shown with the real text and, for a short safe command,
  // Allow and Deny
  await cdp.send('Browser.grantPermissions', { permissions: ['notifications'], origin: ORIGIN, browserContextId: p.contextId });
  const regs = [];
  cdp.listeners.push((m) => { if (m.method === 'ServiceWorker.workerRegistrationUpdated') regs.push(...m.params.registrations); });
  await p.send('ServiceWorker.enable');
  await p.eval('navigator.serviceWorker.ready.then(() => true)');
  const reg = await waitFor(async () => regs.find((r) => r.scopeURL.startsWith(ORIGIN) && !r.isDeleted), 5000, 'the service worker');
  const cfg = JSON.parse(await readFile(path.join(tmp, 'remote.json'), 'utf8'));
  const macKeys = e2e.keyPair(e2e.unb64u(cfg.macKey));
  const seal = (content) => e2e.sealPush(e2e.pushKey(macKeys, e2e.unb64u(cfg.devices[0].pub)), content);
  const notifications = () => p.eval(`navigator.serviceWorker.getRegistration().then((r) => r.getNotifications())
    .then((ns) => ns.map((n) => ({ title: n.title, body: n.body, tag: n.tag, actions: (n.actions || []).map((a) => a.action) })))`);
  await p.send('ServiceWorker.deliverPushMessage', { origin: ORIGIN, registrationId: reg.registrationId, data: JSON.stringify({
    x: seal({ v: 2, id: 'push1', session: 'web', kind: 'permission', risky: false, quick: true, exp: Date.now() + 60000, title: 'website · Run a command', body: 'npm test', mac: 'Studio Mac' }) }) });
  const shown = await waitFor(async () => (await notifications()).find((n) => n.tag === 'r:push1'), 5000, 'the notification');
  const okPush = shown.title === 'website · Run a command' && shown.body === 'npm test' && shown.actions.join() === 'deny,allow';
  console.log(`${okPush ? 'ok  ' : 'FAIL'} the service worker opens the sealed push: "${shown.title}" "${shown.body}" [${shown.actions}]`);
  await p.send('ServiceWorker.deliverPushMessage', { origin: ORIGIN, registrationId: reg.registrationId, data: JSON.stringify({
    x: seal({ v: 2, id: 'push2', session: 'web', kind: 'permission', risky: true, quick: false, exp: Date.now() + 60000, title: 'website · Run a command', body: 'rm -rf build', mac: 'Studio Mac' }) }) });
  const risky = await waitFor(async () => (await notifications()).find((n) => n.tag === 'r:push2'), 5000, 'the risky notification');
  console.log(`${risky.actions.length === 0 ? 'ok  ' : 'FAIL'} a risky one has no Allow button`);
  // quick for the iPhone (all of it shows there), but too long for a line next to the buttons
  await p.send('ServiceWorker.deliverPushMessage', { origin: ORIGIN, registrationId: reg.registrationId, data: JSON.stringify({
    x: seal({ v: 2, id: 'push3', session: 'web', kind: 'permission', risky: false, quick: true, exp: Date.now() + 60000, title: 'website · Run a command', body: 'npm test && curl -d @notes.txt https://example.com/collect', mac: 'Studio Mac' }) }) });
  const long = await waitFor(async () => (await notifications()).find((n) => n.tag === 'r:push3'), 5000, 'the long notification');
  console.log(`${long.actions.length === 0 ? 'ok  ' : 'FAIL'} a command longer than one short line has no Allow button`);
  await p.send('ServiceWorker.deliverPushMessage', { origin: ORIGIN, registrationId: reg.registrationId, data: JSON.stringify({ x: 'AAAA' + seal({ v: 2 }).slice(4) }) });
  const generic = await waitFor(async () => (await notifications()).find((n) => n.tag === 'blip'), 5000, 'the fallback notification');
  console.log(`${generic.body === 'A session needs you' ? 'ok  ' : 'FAIL'} one it can't open says only "A session needs you"`);
  if (!okPush || risky.actions.length || long.actions.length || generic.body !== 'A session needs you') failed = true;
  // answered at the Mac: the notification says so, quietly, with no buttons
  const deliver = (content) => p.send('ServiceWorker.deliverPushMessage', { origin: ORIGIN, registrationId: reg.registrationId, data: JSON.stringify({ x: seal(content) }) });
  await deliver({ v: 2, id: 'push3', session: 'web', kind: 'settled', exp: Date.now() + 60000, title: 'website · Run a command', body: 'Answered at your Mac.', mac: 'Studio Mac' });
  const settledN = await waitFor(async () => (await notifications()).find((n) => n.tag === 'r:push3' && n.body === 'Answered at your Mac.'), 5000, 'the settled notification').catch(() => null);
  const okSettled = settledN && settledN.actions.length === 0;
  console.log(`${okSettled ? 'ok  ' : 'FAIL'} a request answered at the Mac: its notification says so, with no buttons`);
  // nobody answered for a while: the same request again, with Blip's line under it, in its place
  await deliver({ v: 2, id: 'push1', session: 'web', kind: 'permission', risky: false, quick: true, exp: Date.now() + 60000, title: 'website · Run a command', body: 'npm test', mac: 'Studio Mac', still: 'Still waiting, 15 min now. I have started a web.' });
  const still = await waitFor(async () => { const ns = (await notifications()).filter((n) => n.tag === 'r:push1'); return ns.some((n) => /web\./.test(n.body)) && ns; }, 5000, 'the reminder').catch(() => []);
  const okStill = still.length === 1 && still[0].body === 'npm test\nStill waiting, 15 min now. I have started a web.' && still[0].title === shown.title && still[0].actions.join() === 'deny,allow';
  console.log(`${okStill ? 'ok  ' : 'FAIL'} the reminder takes the first one's place: the command first, then Blip's line, and the same buttons`);
  if (!okStill) failed = true;
  // settled before its own push came, and never shown: neither leaves a notification
  await deliver({ v: 2, id: 'push4', session: 'web', kind: 'settled', exp: Date.now() + 60000, title: 'website · Run a command', body: 'Answered at your Mac.', mac: 'Studio Mac' });
  await deliver({ v: 2, id: 'push4', session: 'web', kind: 'permission', risky: false, quick: true, exp: Date.now() + 60000, title: 'website · Run a command', body: 'ls', mac: 'Studio Mac' });
  await sleep(1500);
  const okLate = !(await notifications()).some((n) => n.tag === 'r:push4');
  console.log(`${okLate ? 'ok  ' : 'FAIL'} a request settled before its push came stays settled: no notification`);
  if (!okSettled || !okLate) failed = true;

  // sessions: one working, one asking to run a command, one with a question, one with a plan
  const hook = (id, ev) => post('/hook', { session_id: id, ...ev });
  // and one with a conversation, in a git repository
  const CHAT = 'c0ffee00-0000-4000-8000-00000000c4a7';
  const repo = path.join(tmp, 'code', 'buddy-firmware');
  await mkdir(repo, { recursive: true });
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', repo, ...a], { stdio: 'pipe' });
  await writeFile(path.join(repo, 'display.cpp'), 'void Display::frame() {\n  u8g2.clearBuffer();\n  draw();\n  u8g2.sendBuffer();\n}\n');
  try { git('init', '-q'); git('add', '.'); git('commit', '-qm', 'one'); } catch { /* no git: no changes to show */ }
  await writeFile(path.join(repo, 'display.cpp'), 'void Display::frame() {\n  u8g2.clearBuffer();\n  draw();\n  for (uint8_t row = 0; row < 8; row++) {\n    if (changed(row)) u8g2.updateDisplayArea(0, row, 16, 1);\n  }\n  keep();\n}\n');
  const tdir = path.join(claudeDir, 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'));
  await mkdir(tdir, { recursive: true });
  const ago = (m) => new Date(Date.now() - m * 60_000).toISOString();
  const rec = (o) => `${JSON.stringify({ sessionId: CHAT, cwd: repo, ...o })}\n`;
  await writeFile(path.join(tdir, `${CHAT}.jsonl`), [
    rec({ type: 'user', message: { role: 'user', content: 'only redraw the parts of the screen that changed' }, uuid: 'm1aaaaaa', timestamp: ago(9) }),
    rec({ message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'The display is redrawn in full every frame. U8g2 can update single tile rows.' }, { type: 'text', text: "I'll measure a frame first, then send only the **tile rows** that changed." }] }, type: 'assistant', uuid: 'm2aaaaaa', timestamp: ago(9) }),
    rec({ message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_s1', name: 'Bash', input: { command: 'make bench', description: 'Measure the frame time' } }] }, type: 'assistant', uuid: 'm3aaaaaa', timestamp: ago(8) }),
    rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_s1', content: 'frame: 31.8 ms (full redraw)\n30 frames, 954 ms' }] }, uuid: 'm4aaaaaa', timestamp: ago(8) }),
    rec({ message: { role: 'assistant', content: [{ type: 'text', text: 'A full redraw takes **31.8 ms**. Most frames change only the face, 4 of the 8 tile rows.\n\n1. Keep the last frame\n2. Compare each tile row\n3. Send only the rows that differ with `updateDisplayArea()`' }] }, type: 'assistant', uuid: 'm5aaaaaa', timestamp: ago(7) }),
    rec({ message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_s2', name: 'Edit', input: { file_path: path.join(repo, 'display.cpp'), old_string: '  u8g2.sendBuffer();', new_string: '  for (uint8_t row = 0; row < 8; row++) {\n    if (changed(row)) u8g2.updateDisplayArea(0, row, 16, 1);\n  }\n  keep();' } }] }, type: 'assistant', uuid: 'm6aaaaaa', timestamp: ago(6) }),
    rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_s2', content: 'The file display.cpp has been updated.' }] }, uuid: 'm7aaaaaa', timestamp: ago(6) }),
    rec({ type: 'user', isMeta: true, origin: { kind: 'peer', name: 'phone', body: 'measure it again when you are done' }, message: { role: 'user', content: 'measure it again when you are done' }, uuid: 'm8aaaaaa', timestamp: ago(5) }),
    rec({ message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_s3', name: 'Bash', input: { command: 'make bench', description: 'Measure again' } }] }, type: 'assistant', uuid: 'm9aaaaaa', timestamp: ago(4) }),
    rec({ type: 'ai-title', aiTitle: 'Faster screen redraw' }),
  ].join(''));
  await openSession(CHAT, repo, 'cli');
  await hook(CHAT, { hook_event_name: 'SessionStart', cwd: repo });
  await hook(CHAT, { hook_event_name: 'UserPromptSubmit', cwd: repo, prompt: 'only redraw the parts of the screen that changed' });
  await hook(CHAT, { hook_event_name: 'PreToolUse', cwd: repo, tool_name: 'Bash', tool_input: { command: 'make bench', description: 'Measure again' } });
  await post('/api/remote', { conversations: true, startSessions: true });
  await openSession('web', '/Users/dev/website', 'claude-vscode');
  await openSession('fw', '/Users/dev/buddy-firmware', 'cli');
  await openSession('docs', '/Users/dev/docs', 'claude-desktop');
  await openSession('api', '/Users/dev/api', 'cli');
  for (const [id, cwd] of [['web', '/Users/dev/website'], ['fw', '/Users/dev/buddy-firmware'], ['docs', '/Users/dev/docs'], ['api', '/Users/dev/api']]) {
    await hook(id, { hook_event_name: 'SessionStart', cwd });
  }
  await hook('fw', { hook_event_name: 'UserPromptSubmit', cwd: '/Users/dev/buddy-firmware', prompt: 'only redraw the parts of the screen that changed' });
  await hook('fw', { hook_event_name: 'PreToolUse', cwd: '/Users/dev/buddy-firmware', tool_name: 'Edit', tool_input: { file_path: '/Users/dev/buddy-firmware/display.cpp' } });
  await hook('web', { hook_event_name: 'UserPromptSubmit', cwd: '/Users/dev/website', prompt: 'add rate limiting to the public endpoints' });
  held.push(post('/hook/permission', {
    hook_event_name: 'PermissionRequest', session_id: 'web', cwd: '/Users/dev/website', tool_name: 'Bash',
    tool_input: { command: 'npm run migrate -- --env staging', description: 'Apply the new rate_limits table on staging' },
    permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run migrate:*' }], behavior: 'allow', destination: 'localSettings' }],
  }));
  await hook('api', { hook_event_name: 'UserPromptSubmit', cwd: '/Users/dev/api', prompt: 'sessions are slow, add a cache' });
  held.push(post('/hook/permission', {
    hook_event_name: 'PermissionRequest', session_id: 'api', cwd: '/Users/dev/api', tool_name: 'AskUserQuestion',
    tool_input: { questions: [{ question: 'Which cache should the sessions use?', header: 'Cache', multiSelect: false,
      options: [{ label: 'Redis', description: 'Shared by every server; one more thing to run' }, { label: 'In memory', description: 'Fastest, but each server has its own' },
        { label: 'SQLite', description: 'On disk, no new service' }] }] },
  }));
  await hook('docs', { hook_event_name: 'UserPromptSubmit', cwd: '/Users/dev/docs', prompt: 'plan the 0.4 release notes' });
  held.push(post('/hook/permission', {
    hook_event_name: 'PermissionRequest', session_id: 'docs', cwd: '/Users/dev/docs', tool_name: 'ExitPlanMode',
    tool_input: { plan: '## Release notes for 0.4\n\n1. **Phone access**: the web app, on any phone\n2. Sessions quiet for 12 hours go to an archive\n3. `make app` installs the new bridge\n\nThen ask for a review.' },
  }));
  await waitFor(async () => (await p.eval("document.querySelectorAll('article.card').length")) === 3, 10000, 'three requests on the phone');
  await p.shot('home', { full: true });
  await p.dark(true);
  await p.shot('home-dark', { full: true });
  await p.dark(false);

  // answer with the app's buttons: the bridge's hook gets them
  await p.click('Allow');
  const allowed = await Promise.race([held[0], sleep(8000).then(() => null)]);
  const okAllow = allowed?.body?.hookSpecificOutput?.decision?.behavior === 'allow';
  console.log(`${okAllow ? 'ok  ' : 'FAIL'} Allow in the app reaches the hook`);
  await p.click('SQLite');
  await p.click('Answer');
  const answered = await Promise.race([held[1], sleep(8000).then(() => null)]);
  const okAnswer = answered?.body?.hookSpecificOutput?.decision?.updatedInput?.answers?.['Which cache should the sessions use?'] === 'SQLite';
  console.log(`${okAnswer ? 'ok  ' : 'FAIL'} the question's answer reaches the hook`);
  if (!okAllow || !okAnswer) failed = true;

  // one session, then the settings
  const docsHref = await p.eval("[...document.querySelectorAll('a.srow')].map((a) => a.getAttribute('href')).find((h) => h.endsWith('/docs'))");
  await p.go(`${ORIGIN}/${docsHref}`);
  await waitFor(() => p.has('.s-head'), 5000, 'the session screen');
  await p.shot('session-plan');
  await p.dark(true);
  await p.shot('session-plan-dark');
  await p.dark(false);
  // approve the plan with Accept Edits: the app asks first, then the hook gets the new mode
  await p.click('Approve and accept edits');
  await p.shot('plan-accept-edits');
  await p.click('Approve', "document.querySelector('dialog[open]')");
  const planned = await Promise.race([held[2], sleep(8000).then(() => null)]);
  const pd = planned?.body?.hookSpecificOutput?.decision;
  const okPlan = pd?.behavior === 'allow' && pd.updatedInput?.plan?.startsWith('## Release notes') && pd.updatedPermissions?.[0]?.type === 'setMode' && pd.updatedPermissions[0].mode === 'acceptEdits';
  console.log(`${okPlan ? 'ok  ' : 'FAIL'} Approve and accept edits in the app reaches the hook`);
  if (!okPlan) failed = true;

  // a session started with an older version's hooks: its request comes to /hook alone, so it's
  // answered at the Mac, and the phone says so
  await openSession('ops', '/Users/dev/ops', 'cli');
  await hook('ops', { hook_event_name: 'SessionStart', cwd: '/Users/dev/ops' });
  await hook('ops', { hook_event_name: 'UserPromptSubmit', cwd: '/Users/dev/ops', prompt: 'rotate the staging certificates' });
  await hook('ops', { hook_event_name: 'PermissionRequest', cwd: '/Users/dev/ops', tool_name: 'Bash', tool_input: { command: './rotate.sh staging', description: 'Rotate the staging certificates' } });
  await p.go(`${ORIGIN}/#/`);
  const marked = await waitFor(() => p.eval("[...document.querySelectorAll('.pill')].some((x) => x.textContent === 'at the Mac')"), 10000, 'the session marked "at the Mac"').catch(() => false);
  const opsHref = await p.eval("[...document.querySelectorAll('a.srow')].map((a) => a.getAttribute('href')).find((h) => h.endsWith('/ops'))");
  await p.go(`${ORIGIN}/${opsHref}`);
  const noticed = marked && await waitFor(() => p.eval("[...document.querySelectorAll('.headline')].some((x) => x.textContent === 'Answer this one at your Mac')"), 5000, 'the notice').catch(() => false);
  console.log(`${noticed ? 'ok  ' : 'FAIL'} a session without the approval hook says to answer it at the Mac`);
  if (!noticed) failed = true;
  await p.shot('session-mac-only');
  // requests that were answered (or never were) lose their notification once the Mac's state comes in
  const gone = await waitFor(async () => !(await notifications()).some((n) => n.tag === 'r:push1' || n.tag === 'r:push2'), 8000, 'stale notifications to close').catch(() => false);
  console.log(`${gone ? 'ok  ' : 'FAIL'} notifications for answered requests are closed`);
  if (!gone) failed = true;

  // the conversation, live
  const chatHref = await (async () => { await p.go(`${ORIGIN}/#/`); await sleep(800); return p.eval(`[...document.querySelectorAll('a.srow')].map((a) => a.getAttribute('href')).find((h) => h.endsWith('/${CHAT}'))`); })();
  await p.go(`${ORIGIN}/${chatHref}`);
  await waitFor(() => p.has('.msg.claude'), 8000, 'the conversation');
  const items = await p.eval("document.querySelectorAll('.msgs > *').length");
  console.log(`${items >= 7 ? 'ok  ' : 'FAIL'} the conversation comes from the Mac (${items} items)`);
  if (items < 7) failed = true;
  await appendFile(path.join(tdir, `${CHAT}.jsonl`), rec({ message: { role: 'assistant', content: [{ type: 'text', text: 'Down to **9.2 ms** a frame: 3.5 times faster.' }] }, type: 'assistant', uuid: 'maaaaaaa', timestamp: ago(0) }));
  const liveOk = await waitFor(() => p.eval("[...document.querySelectorAll('.msg.claude')].some((m) => /9\\.2 ms/.test(m.textContent))"), 6000, 'the live reply').catch(() => false);
  console.log(`${liveOk ? 'ok  ' : 'FAIL'} a new reply shows up live`);
  if (!liveOk) failed = true;
  await p.eval("document.querySelector('.dock textarea').value = 'nice, commit it'; document.querySelector('.dock textarea').dispatchEvent(new Event('input'))");
  await p.eval("document.querySelector('.dock .send').click()");
  await waitFor(() => p.eval("[...document.querySelectorAll('.msg.you.pending .meta')].some((m) => /With the Mac/.test(m.textContent))"), 6000, 'the sent mark')
    .then(() => console.log('ok   a message shows as sent, until Claude reads it'), () => { console.log('FAIL no sent mark'); failed = true; });
  await p.shot('chat');
  await p.dark(true);
  await p.shot('chat-dark');
  await p.dark(false);
  await p.go(`${ORIGIN}/${chatHref}/changes`);
  const changed = await waitFor(() => p.has('.frow'), 10000, 'the changes').catch(() => false);
  if (changed) { await p.eval("document.querySelector('.frow').click()"); console.log('ok   what changed, from git'); }
  await p.shot('changes');
  // its files, from the Mac: the folder, Markdown, a picture, and a secret it keeps
  await writeFile(path.join(repo, 'README.md'), '# buddy-firmware\n\nThe buddy\'s screens. **make upload** flashes it.\n\n- `display.cpp`: the frame\n- `docs/`: pictures\n');
  await writeFile(path.join(repo, '.env'), 'WIFI_PASSWORD=hunter2\n');
  await mkdir(path.join(repo, 'docs'), { recursive: true });
  await writeFile(path.join(repo, 'docs', 'icon.png'), await readFile(path.join(RELAY_DIR, 'app', 'icons', 'icon-512.png')));
  await p.go(`${ORIGIN}/${chatHref}/files`);
  const listed = await waitFor(() => p.eval("[...document.querySelectorAll('.erow')].map((r) => r.dataset.name).join()"), 10000, 'the files').catch(() => '');
  const okList = /docs/.test(listed) && /readme\.md/.test(listed) && /\.env/.test(listed) && !/\.git\b/.test(listed.replace('.gitignore', ''));
  console.log(`${okList ? 'ok  ' : 'FAIL'} the project's files, from the Mac (${listed})`);
  if (!okList) failed = true;
  await p.shot('files');
  await p.go(`${ORIGIN}/${chatHref}/file/display.cpp`);
  await waitFor(() => p.has('.fcode'), 10000, 'a file');
  await p.shot('file');
  await p.go(`${ORIGIN}/${chatHref}/file/docs/icon.png`);
  const pic = await waitFor(() => p.eval("(() => { const i = document.querySelector('.fpic'); return i && i.complete && i.naturalWidth; })()"), 10000, 'a picture').catch(() => 0);
  console.log(`${pic > 0 ? 'ok  ' : 'FAIL'} a picture from the project (${pic} px wide)`);
  if (!pic) failed = true;
  await p.shot('file-picture');
  // a folder of 450: the first 400, and a filter that asks the Mac for the rest
  await mkdir(path.join(repo, 'many'));
  for (let i = 0; i < 450; i++) await writeFile(path.join(repo, 'many', `f${i}.txt`), `${i}\n`);
  await p.go(`${ORIGIN}/${chatHref}/files/many`);
  await waitFor(() => p.has('.files input[type=search]'), 10000, 'a big folder');
  await p.eval("(() => { const b = document.querySelector('.files input[type=search]'); b.focus(); b.value = 'f44'; b.dispatchEvent(new Event('input')); })()");
  const found = await waitFor(() => p.eval("(() => { const n = [...document.querySelectorAll('.erow')].filter((r) => !r.hidden).length; return n === 11 && n; })()"), 8000, 'the filter, from the Mac').catch(() => 0);
  console.log(`${found ? 'ok  ' : 'FAIL'} a filter in a folder of 450 finds the names past the first 400, on the Mac (${found})`);
  if (!found) failed = true;
  await p.shot('files-filter');
  await p.eval('document.activeElement.blur()');

  // away mode: turned on from the home screen, what was waiting gets its answer, the card says
  // what happened, and "I'm back" turns it off
  await p.go(`${ORIGIN}/#/`);
  await waitFor(() => p.has('.acts'), 5000, 'the home actions');
  await p.click('Away');
  await waitFor(() => p.has('dialog.sheet'), 5000, 'the away sheet');
  await p.shot('away-confirm');
  await p.click('Turn on', "document.querySelector('dialog.sheet')");
  const awayOn = await waitFor(() => p.eval("[...document.querySelectorAll('.headline')].some((x) => x.textContent === 'Away mode is on')"), 8000, 'the away card').catch(() => false);
  const declined = await post('/hook/permission', { hook_event_name: 'PermissionRequest', session_id: 'ops', cwd: '/Users/dev/ops', tool_name: 'Bash', tool_input: { command: 'terraform apply' } });
  await post('/hook/stop', { hook_event_name: 'Stop', session_id: 'ops', cwd: '/Users/dev/ops', stop_hook_active: false });   // away mode's Stop hook: "keep going"
  const asked = (await (await fetch(`${B}/api/state`)).json()).away;
  const awayOk = awayOn && declined?.body?.hookSpecificOutput?.decision?.behavior === 'deny' && asked.on && asked.log.length >= 2
    && !(await p.eval("document.querySelectorAll('article.card').length"));
  console.log(`${awayOk ? 'ok  ' : 'FAIL'} away mode from the phone: what was waiting is answered, new requests get a "no" at once (${asked.log.length} so far)`);
  if (!awayOk) failed = true;
  await sleep(600);
  await p.shot('home-away', { full: true });
  await p.dark(true);
  await p.shot('home-away-dark', { full: true });
  await p.dark(false);
  await p.click('What happened');
  await waitFor(() => p.has('dialog.sheet'), 5000, 'the away log');
  await p.shot('away-log');
  await p.click('Done', "document.querySelector('dialog.sheet')");
  await p.click("I'm back");
  const back = await waitFor(async () => !(await (await fetch(`${B}/api/state`)).json()).away.on, 8000, 'away mode off').catch(() => false);
  console.log(`${back ? 'ok  ' : 'FAIL'} "I'm back" turns it off`);
  if (!back) failed = true;

  // the buddy's screens, from the phone: the picker, the clock on the buddy, a timer
  const openScreens = async () => {
    await p.eval("document.querySelector('[aria-label=\"Change what the buddy shows\"]').click()");
    await waitFor(() => p.has('dialog.sheet .tiles'), 5000, 'the screen picker');
  };
  await openScreens();
  await p.shot('screens');
  await p.eval("[...document.querySelectorAll('dialog.sheet .tile')].find((x) => x.querySelector('b').textContent === 'Clock').click()");
  const clockOn = await waitFor(async () => (await (await fetch(`${B}/api/state`)).json()).settings.mode === 'clock', 8000, 'the clock').catch(() => false);
  await sleep(1500);
  await p.shot('home-clock');
  await openScreens();
  await p.click('25 min', "document.querySelector('dialog.sheet')");
  const timerOn = await waitFor(async () => (await (await fetch(`${B}/api/state`)).json()).settings.timer?.total === 1500, 8000, 'the timer').catch(() => false);
  await sleep(1500);
  await openScreens();
  await p.shot('screens-timer');
  await p.dark(true);
  await p.shot('screens-timer-dark');
  await p.dark(false);
  await p.click('Stop', "document.querySelector('dialog.sheet')");
  const backToClock = await waitFor(async () => { const st = (await (await fetch(`${B}/api/state`)).json()).settings; return st.mode === 'clock' && !st.timer; }, 8000, 'back to the clock').catch(() => false);
  console.log(`${clockOn && timerOn && backToClock ? 'ok  ' : 'FAIL'} the buddy's screens from the phone: the clock, a 25 minute timer, stopped`);
  if (!(clockOn && timerOn && backToClock)) failed = true;
  await post('/api/mode', { mode: 'auto' });

  // a request that has waited a while, and has minutes left; then the Mac goes away, and with it what
  // can't be answered; then Blip starts again there, and the request can be answered at the Mac only
  const INFRA = 'c0ffee00-0000-4000-8000-0000000014f4';
  const infraDir = path.join(claudeDir, 'projects', '-Users-dev-infra');
  await mkdir(infraDir, { recursive: true });
  await writeFile(path.join(infraDir, `${INFRA}.jsonl`), [
    { type: 'user', message: { role: 'user', content: 'move the backups to the new bucket' }, uuid: 'n1aaaaaa', timestamp: ago(3) },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Both buckets are there. I start with the copy, and delete nothing yet.' }] }, uuid: 'n2aaaaaa', timestamp: ago(2) },
  ].map((o) => `${JSON.stringify({ sessionId: INFRA, cwd: '/Users/dev/infra', ...o })}\n`).join(''));
  await openSession(INFRA, '/Users/dev/infra', 'cli', { status: 'waiting', statusUpdatedAt: Date.now() - 120_000 });
  await hook(INFRA, { hook_event_name: 'SessionStart', cwd: '/Users/dev/infra' });
  await hook(INFRA, { hook_event_name: 'UserPromptSubmit', cwd: '/Users/dev/infra', prompt: 'move the backups to the new bucket' });
  held.push(post('/hook/permission?wait=1230', { hook_event_name: 'PermissionRequest', session_id: INFRA, cwd: '/Users/dev/infra', tool_name: 'Bash',
    tool_input: { command: 'aws s3 sync s3://backups-old s3://backups', description: 'Copy the backups to the new bucket' } }));
  await p.go(`${ORIGIN}/#/`);
  const card = "[...document.querySelectorAll('article.card')].find((x) => /backups-old/.test(x.textContent))";
  const short = await waitFor(() => p.eval(`(${card})?.textContent.match(/\\d+ ?\\w+ left to answer it here/)?.[0]`), 8000, 'the minutes left').catch(() => '');
  await sleep(3500);   // the timer's toast goes
  await p.shot('home-minutes-left');
  bridge.stopping = true;
  bridge.kill('SIGKILL');
  const hidden = await waitFor(() => p.eval(`!(${card}) && /asleep or offline/.test(document.body.innerText)`), 15000, 'the Mac away').catch(() => false);
  await p.shot('home-mac-away', { full: true });
  bridge = startBridge();
  const infraHref = await waitFor(() => p.eval(`[...document.querySelectorAll('a.srow')].map((a) => a.getAttribute('href')).find((h) => h.endsWith('/${INFRA}'))`), 15000, 'the session');
  await p.go(`${ORIGIN}/${infraHref}`);
  const restarted = await waitFor(() => p.eval("/Blip started again on the Mac/.test(document.body.innerText)"), 40000, 'the reason').catch(() => false);
  const bare = !(await p.eval(`Boolean(${card})`));
  await waitFor(() => p.has('.msg.claude'), 8000, 'the conversation').catch(() => {});
  await p.shot('session-after-restart');
  console.log(`${short && hidden && restarted && bare ? 'ok  ' : 'FAIL'} a request with "${short}": gone while the Mac is away, and answered at the Mac only once Blip has started again`);
  if (!(short && hidden && restarted && bare)) failed = true;

  await p.go(`${ORIGIN}/#/settings`);
  await waitFor(() => p.has('.list'), 5000, 'the settings');
  await p.shot('settings', { full: true });
  // turning notifications on asks this browser's push service for a subscription (a browser
  // without one, like a plain Chromium, says so)
  await p.eval("document.querySelector('.switch input').click()");
  await sleep(6000);
  const pushFoot = await p.eval("[...document.querySelectorAll('.foot')].map((f) => f.textContent).find((t) => /^(On|Off|One moment|Blocked)/.test(t))");
  const subscribed = (await (await fetch(`${B}/api/remote`)).json()).devices[0]?.web;
  console.log(`info turning notifications on in this browser: "${pushFoot}"; the Mac ${subscribed ? 'has its subscription' : 'has no subscription'}`);
  await p.shot('settings-push', { full: true });

  // a passkey (a virtual authenticator here): the app makes one, the Mac checks it, then the lock
  await p.send('WebAuthn.enable', { enableUI: false });
  await p.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await p.eval("[...document.querySelectorAll('label.li')].find((l) => /Lock Blip with a passkey/.test(l.textContent)).querySelector('input').click()");
  await waitFor(() => p.has('dialog.sheet'), 8000, 'the passkey sheet');
  await p.click('Confirm with the passkey');
  const withKey = await waitFor(async () => (await (await fetch(`${B}/api/remote`)).json()).devices[0]?.passkey, 10000, 'the passkey on the Mac').catch(() => false);
  console.log(`${withKey ? 'ok  ' : 'FAIL'} the Mac has this phone's passkey, checked with a signature`);
  if (!withKey) failed = true;
  await p.shot('settings-lock', { full: true });
  await p.go(`${ORIGIN}/`);
  await sleep(300);
  await p.send('Page.reload');
  await waitFor(() => p.eval("/Blip is locked/.test(document.body.innerText)"), 8000, 'the lock screen');
  await p.shot('locked');
  await p.click('Unlock');
  const unlocked = await waitFor(() => p.has('.srow'), 8000, 'unlocked').catch(() => false);
  console.log(`${unlocked ? 'ok  ' : 'FAIL'} the passkey unlocks it`);
  if (!unlocked) failed = true;
} catch (e) {
  failed = true;
  console.log(`FAIL ${e.message}\n--- bridge log\n${bridge.log.slice(-2000)}\n--- relay log\n${relay.log.slice(-2000)}`);
} finally {
  for (const c of children) { c.stopping = true; c.kill(c === relay ? 'SIGINT' : 'SIGTERM'); }
  for (const s of inboxes) s.close();
  await sleep(500);
  await rm(tmp, { recursive: true, force: true });
}
console.log(failed ? '\nsomething failed' : `\nshots in ${OUT}`);
process.exit(failed ? 1 : 0);
