// Remote control: the phone app (Agent Buddy) reaches this bridge through a relay, end to end
// encrypted (e2e.js). Off until you turn it on; see docs/05-phone.md.
//
//   * pairing: a one-time QR code (pairingLink) holds the relay, the room's secret, this Mac's key
//     and a pairing secret; a phone that proves both becomes a device
//   * the relay link: one outbound WebSocket to the relay's room for this Mac
//   * approvals: Claude Code's PermissionRequest HTTP hook (POST /hook/permission) is held here
//     until a phone answers, the desk answers (Claude Code then drops the request), or it runs out
//   * prompts: text from the phone goes into the session's inbox socket, which Claude Code lists in
//     ~/.claude/sessions/<pid>.json (cross-session messaging, Claude Code 2.1.224+)
//   * an append-only log of every remote action: remote-log.jsonl, next to the state file
//
// The relay sees: when this Mac and its phones connect, how much they send, and the push tokens.
// Never a session, a command, a prompt or an answer, nor which request a push is about.

import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { readFile, writeFile, appendFile, readdir, stat, chmod, mkdir } from 'node:fs/promises';
import * as e2e from './e2e.js';

const PAIRING_MS = 10 * 60_000;     // a QR code works this long, once
const HOLD_MS = 590_000;            // the hook's own timeout is 600 s: answer "no decision" before that
const STATE_EVERY_MS = 250;         // state updates to phones, at most this often
const PING_MS = 25_000;             // the relay answers "ping" without waking up (auto-response)
const PROMPTS_PER_10MIN = 20;
const MAX_PROMPT = 8000;
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');

const clip = (s, n) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// Commands worth a second look (the phone asks for Face ID before allowing them).
const RISKY = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive|--force)/i,
  /\bsudo\b/, /\bsu\s+-/, /\bdoas\b/,
  /\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/,
  /\bgit\s+push\b[^;&|]*(--force|\s-f\b|--mirror|--delete|\s:)/,
  /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D|filter-branch)/,
  /\b(mkfs|fdisk|diskutil\s+(erase|partition)|dd\s+if=)/,
  /\bchmod\s+(-R\s+)?[0-7]*777\b/, /\bchown\s+-R\b/,
  />\s*\/dev\/(disk|sd|nvme)/, /\b(kill|killall|pkill)\s+-9\b/, /\blaunchctl\s+(remove|bootout)/,
  /\b(npm|pnpm|yarn)\s+publish\b/, /\bterraform\s+(apply|destroy)\b/, /\bkubectl\s+delete\b/,
  /\bdrop\s+(table|database)\b/i, /\bshutdown\b|\breboot\b/,
];
export const isRisky = (command) => RISKY.some((re) => re.test(String(command || '')));

// Characters that change how text looks without showing up themselves: bidi controls, zero-width
// characters, control characters, tag characters. The phone sees them spelled out (⟨U+202E⟩), and a
// request that has any counts as risky.
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u115F\u1160\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDDEF]/g;

// Text for the phone: hidden characters made visible, then cut to max. Notes what happened in `r`.
function shown(r, value, max) {
  const raw = String(value ?? '');
  const text = raw.replace(HIDDEN, (c) => {
    r.hidden = true;
    return `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`;
  });
  if (text.length <= max) return text;
  r.cut = true;
  return text.slice(0, max);
}

const diff = (a, b) => `${String(a ?? '').split('\n').map((l) => `- ${l}`).join('\n')}\n${String(b ?? '').split('\n').map((l) => `+ ${l}`).join('\n')}`;

// What the phone needs to decide, and no more: the real command, the file, the question.
//   cut: something is shown only in part (a command cut short can't be allowed from the phone)
//   hidden: the text had invisible characters (shown spelled out; makes the request risky)
function describeRequest(ev) {
  const name = String(ev.tool_name || 'tool');
  const input = ev.tool_input && typeof ev.tool_input === 'object' ? ev.tool_input : {};
  const r = { tool: name, kind: 'permission', title: name, risky: false, cut: false, hidden: false };
  switch (name) {
    case 'Bash':
      r.title = 'Run a command';
      r.command = shown(r, input.command, 20000);
      r.commandCut = r.cut;
      r.description = shown(r, input.description, 300);
      r.risky = isRisky(input.command);
      break;
    case 'Write':
      r.title = 'Write a file';
      r.file = shown(r, input.file_path, 1000);
      r.preview = shown(r, input.content, 6000);
      r.length = String(input.content ?? '').length;
      break;
    case 'Edit': case 'MultiEdit': {
      r.title = 'Edit a file';
      r.file = shown(r, input.file_path, 1000);
      const all = name === 'Edit' ? diff(input.old_string, input.new_string)
        : (Array.isArray(input.edits) ? input.edits : []).map((e) => diff(e?.old_string, e?.new_string)).join('\n\n');
      r.preview = shown(r, all, 6000);
      r.length = all.length;
      break;
    }
    case 'NotebookEdit':
      r.title = 'Edit a notebook';
      r.file = shown(r, input.notebook_path, 1000);
      r.preview = shown(r, input.new_source, 6000);
      r.length = String(input.new_source ?? '').length;
      break;
    case 'WebFetch':
      r.title = 'Fetch a web page';
      r.command = shown(r, input.url, 4000);
      r.commandCut = r.cut;
      r.description = shown(r, input.prompt, 300);
      break;
    case 'WebSearch':
      r.title = 'Search the web';
      r.command = shown(r, input.query, 2000);
      r.commandCut = r.cut;
      break;
    case 'AskUserQuestion':
      r.kind = 'question';
      r.title = 'Claude has a question';
      r.questions = (Array.isArray(input.questions) ? input.questions : []).slice(0, 4).map((q) => ({
        question: shown(r, q?.question, 2000),
        header: shown(r, q?.header, 40),
        multiSelect: Boolean(q?.multiSelect),
        options: (Array.isArray(q?.options) ? q.options : []).slice(0, 8).map((o) => ({
          label: shown(r, o?.label, 200), description: shown(r, o?.description, 500),
        })),
      }));
      break;
    case 'ExitPlanMode':
      r.kind = 'plan';
      r.title = 'The plan is ready';
      r.plan = shown(r, input.plan, 30000);
      break;
    default: {
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
      r.title = mcp ? `${mcp[1]}: ${mcp[2]}` : name;
      const all = JSON.stringify(input, null, 1);
      r.preview = shown(r, all, 6000);
      r.length = all.length;
    }
  }
  if (r.hidden) r.risky = true;
  return r;
}

// Claude Code's "don't ask again" suggestions, in words: the phone shows exactly these, and only
// the ones it sends back are applied.
const WHERE = {
  session: 'for this session',
  cliArg: 'for this session',
  localSettings: 'in this project, for you',
  projectSettings: 'in this project, for everyone who uses it',
  userSettings: 'in all your projects',
};
const MODES = {
  default: 'ask as usual', acceptEdits: 'accept edits without asking', plan: 'plan mode',
  bypassPermissions: 'bypass permissions: never ask', dontAsk: "don't ask: deny what isn't allowed", auto: 'auto mode',
};
function describeSuggestion(s) {
  const r = {};
  const where = WHERE[s?.destination] || (s?.destination ? `in ${s.destination}` : '');
  const rules = () => (Array.isArray(s.rules) ? s.rules : [])
    .map((x) => (x?.ruleContent ? `${x.toolName}(${x.ruleContent})` : String(x?.toolName ?? '?'))).join(', ');
  let text;
  switch (s?.type) {
    case 'addRules': case 'replaceRules':
      text = `${{ allow: 'Allow', deny: 'Deny', ask: 'Ask before' }[s.behavior] || 'Allow'} ${rules()} ${where}`;
      break;
    case 'removeRules':
      text = `Remove the rule ${rules()} ${where}`;
      break;
    case 'setMode':
      text = `Switch to ${MODES[s.mode] ? `"${MODES[s.mode]}"` : s.mode} ${where}`;
      break;
    case 'addDirectories':
      text = `Allow access to ${(s.directories || []).join(', ')} ${where}`;
      break;
    case 'removeDirectories':
      text = `Remove access to ${(s.directories || []).join(', ')} ${where}`;
      break;
    default:
      text = JSON.stringify(s);
  }
  return shown(r, text.trim(), 500);
}

// Claude Code's own list of running sessions: which ones have an inbox, and where they run.
// Only these fields are read; the .key files next to them are never opened.
let registryCache = { at: 0, map: new Map() };
async function registry() {
  if (Date.now() - registryCache.at < 3000) return registryCache.map;
  const map = new Map();
  let names = [];
  try { names = await readdir(SESSIONS_DIR); } catch { /* no Claude Code here */ }
  await Promise.all(names.filter((n) => /^\d+\.json$/.test(n)).map(async (n) => {
    try {
      const j = JSON.parse(await readFile(path.join(SESSIONS_DIR, n), 'utf8'));
      if (!j.sessionId) return;
      try { process.kill(Number(j.pid), 0); } catch (e) { if (e.code === 'ESRCH') return; }
      map.set(String(j.sessionId), {
        socket: typeof j.messagingSocketPath === 'string' ? j.messagingSocketPath : null,
        entrypoint: String(j.entrypoint || ''),
        kind: String(j.kind || ''),
      });
    } catch { /* being written: next time */ }
  }));
  registryCache = { at: Date.now(), map };
  return map;
}

const surfaceOf = (entrypoint) => (/vscode/.test(entrypoint) ? 'vscode' : /desktop/.test(entrypoint) ? 'desktop'
  : /jetbrains|intellij/.test(entrypoint) ? 'jetbrains' : entrypoint ? 'terminal' : '');

// Writes one message into a session's inbox, as Claude Code's docs describe for scripts. The
// session shows it as a message from another session ("phone"); it starts a turn if idle.
async function postToInbox(sessionId, text) {
  const reg = await registry();
  const socket = reg.get(sessionId)?.socket;
  if (!socket) throw new Error('this session has no inbox (it needs Claude Code 2.1.224 or later)');
  if (!(await stat(socket)).isSocket()) throw new Error('the inbox is not a socket');
  const line = JSON.stringify({ type: 'user', message: { role: 'user', content: text }, from: 'phone', session_id: sessionId });
  await new Promise((resolve, reject) => {
    const sock = net.createConnection(socket);
    sock.setTimeout(5000, () => { sock.destroy(); reject(new Error('the session did not answer')); });
    sock.on('error', reject);
    sock.on('connect', () => sock.end(`${line}\n`, resolve));
  });
}

export async function createRemote({ stateFile, log = console.log, snapshot, onChange = () => {} }) {
  // next to the state file, hidden when it is (bridge/.remote.json in a checkout)
  const dir = path.dirname(stateFile);
  const dot = path.basename(stateFile).startsWith('.') ? '.' : '';
  const FILE = path.join(dir, `${dot}remote.json`);
  const AUDIT = path.join(dir, `${dot}remote-log.jsonl`);

  let cfg = { enabled: false, relay: process.env.BUDDY_RELAY || '', name: '', roomSecret: '', macKey: '', devices: [] };
  try { Object.assign(cfg, JSON.parse(await readFile(FILE, 'utf8'))); } catch { /* first run */ }
  if (!cfg.macKey) cfg.macKey = e2e.b64u(e2e.keyPair().priv);
  if (!cfg.roomSecret) cfg.roomSecret = e2e.b64u(crypto.randomBytes(32));
  const mac = e2e.keyPair(e2e.unb64u(cfg.macKey));
  const macName = () => cfg.name || os.hostname().replace(/\.local$/, '').replace(/-/g, ' ');

  async function save() {
    await mkdir(dir, { recursive: true });
    await writeFile(FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    await chmod(FILE, 0o600).catch(() => {});
  }
  // nothing is written until remote control is first turned on: until then the keys are throwaway

  const audit = (what, extra = {}) => {
    appendFile(AUDIT, `${JSON.stringify({ at: new Date().toISOString(), what, ...extra })}\n`, { mode: 0o600 }).catch(() => {});
  };

  let ws = null;
  let online = false;           // the relay link is up
  let lastError = '';
  let backoff = 1000;
  let retryTimer = null;
  let pingTimer = null;
  let pairing = null;           // { psk, expires } while a QR code is open
  const phonesOnline = new Set();
  const channels = new Map();   // device id -> { channel, pub, pairing, ready, lastState }
  const requests = new Map();   // request id -> held PermissionRequest (see hold)
  const promptLog = new Map();  // device id -> recent prompt times

  const device = (id) => cfg.devices.find((d) => d.id === id);
  const usable = () => cfg.enabled && Boolean(cfg.relay);

  // ---------------------------------------------------------------- relay link

  function connect() {
    clearTimeout(retryTimer);
    if (!usable() || ws) return;
    if (typeof WebSocket === 'undefined') { lastError = 'remote control needs Node 22 or later'; return; }
    let url;
    try {
      url = new URL(`${cfg.relay.replace(/\/+$/, '')}/v1/rooms/${e2e.roomId(e2e.unb64u(cfg.roomSecret))}/ws`);
      if (!/^wss?:$/.test(url.protocol)) throw new Error('the relay address must start with wss://');
      if (url.protocol === 'ws:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('only a local relay may use ws://');
    } catch (e) { lastError = e.message; return; }
    url.searchParams.set('role', 'mac');
    const sock = new WebSocket(url, ['agentbuddy.v1', `key.${cfg.roomSecret}`, `auth.${e2e.macToken(mac)}`]);
    ws = sock;
    sock.onopen = () => {
      online = true; lastError = ''; backoff = 1000;
      log(`remote: connected to the relay ${url.host}`);
      pingTimer = setInterval(() => { try { sock.send('ping'); } catch { /* closing */ } }, PING_MS);
      onChange();
    };
    // the relay is untrusted: nothing it sends may take the bridge down
    sock.onmessage = (m) => {
      if (typeof m.data !== 'string' || m.data === 'pong') return;
      try { onRelay(m.data); } catch (e) { log(`remote: ignored a frame from the relay (${e.message})`); }
    };
    sock.onerror = (e) => { lastError = e?.message || e?.error?.message || 'could not reach the relay'; };
    sock.onclose = (e) => {
      clearInterval(pingTimer);
      if (ws === sock) ws = null;
      const was = online;
      online = false;
      channels.clear();
      phonesOnline.clear();
      if (e?.code === 4401) lastError = 'the relay refused this room';
      if (was) log(`remote: relay link closed (${e?.code || ''} ${e?.reason || ''})`);
      onChange();
      if (usable()) { retryTimer = setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 60_000); }
    };
  }

  function disconnect() {
    clearTimeout(retryTimer);
    if (ws) { const s = ws; ws = null; try { s.close(1000, 'off'); } catch { /* gone */ } }
    online = false;
    channels.clear();
    phonesOnline.clear();
  }

  const relaySend = (obj) => { if (ws && online) ws.send(JSON.stringify(obj)); };
  const toPhone = (id, d) => relaySend({ to: id, d });
  const sendSealed = (id, obj) => {
    const c = channels.get(id);
    if (c?.ready) toPhone(id, c.channel.wrap(obj));
  };

  function onRelay(text) {
    let f;
    try { f = JSON.parse(text); } catch { return; }
    if (!f || typeof f !== 'object' || Array.isArray(f)) return;
    if (f.from === 'relay') {
      if (f.t === 'peers' && Array.isArray(f.ids)) {
        phonesOnline.clear();
        for (const id of f.ids) if (typeof id === 'string') phonesOnline.add(id);
      }
      if (f.t === 'peer' && typeof f.id === 'string') {
        if (f.on) phonesOnline.add(f.id);
        else { phonesOnline.delete(f.id); channels.delete(f.id); }
      }
      return onChange();
    }
    if (typeof f.from !== 'string' || !f.d || typeof f.d !== 'object' || Array.isArray(f.d)) return;
    try { onPhone(f.from, f.d); } catch {
      // in clear, so no details: the phone starts over
      channels.delete(f.from);
      toPhone(f.from, { t: 'err', code: 'rehandshake' });
    }
  }

  function onPhone(id, d) {
    if (d.t === 'hs1') {
      const pub = e2e.unb64u(d.p);
      if (e2e.deviceId(pub) !== id) throw new Error('device id does not match its key');
      const known = device(id);
      if (known && known.pub !== d.p) throw new Error('key changed');
      const pairNow = Boolean(d.pair) && !known;
      if (!known && !pairNow) return toPhone(id, { t: 'err', code: 'unknown-device' });
      if (pairNow && (!pairing || Date.now() > pairing.expires)) return toPhone(id, { t: 'err', code: 'pairing-closed' });
      const r = e2e.respond(mac, d, { psk: pairNow ? pairing.psk : null, welcome: { mac: macName(), v: 1 } });
      // a pairing handshake belongs to the QR code it was made with: a newer code, or a closed one, ends it
      channels.set(id, { channel: r.channel, pub: d.p, pairing: pairNow ? pairing : null, ready: false, lastState: '' });
      return toPhone(id, r.reply);
    }
    if (d.t !== 'x') return;
    const c = channels.get(id);
    if (!c) return toPhone(id, { t: 'err', code: 'rehandshake' });
    const msg = c.channel.unwrap(d);  // throws on anything forged or replayed
    if (!c.ready) {
      if (msg.t !== 'hello') throw new Error('expected hello');
      if (c.pairing) {
        if (c.pairing !== pairing || Date.now() > pairing.expires) throw new Error('pairing closed');
        pairing = null;  // one phone per QR code
        cfg.devices.push({ id, name: clip(msg.name || 'iPhone', 60), pub: c.pub, addedAt: Date.now(), lastSeen: Date.now(), push: null });
        const code = e2e.pairCode(e2e.unb64u(c.pub), mac.pub);
        audit('paired', { device: id, name: clip(msg.name, 60), code });
        log(`remote: paired ${clip(msg.name || id, 60)} (code ${code})`);
      }
      c.ready = true;
      const dev = device(id);
      if (dev) {
        dev.lastSeen = Date.now();
        if (msg.name) dev.name = clip(msg.name, 60);
        if (msg.push?.token) dev.push = { token: clip(msg.push.token, 200), env: msg.push.env === 'sandbox' ? 'sandbox' : 'production' };
      }
      save().catch(() => {});
      sendState(id, true);
      return onChange();
    }
    device(id) && (device(id).lastSeen = Date.now());
    handle(id, msg).catch((e) => sendSealed(id, { t: 'ack', n: msg.n, ok: false, error: e.message }));
  }

  // ---------------------------------------------------------------- what phones ask for

  async function handle(id, msg) {
    const ack = (extra = {}) => sendSealed(id, { t: 'ack', n: msg.n, ok: true, ...extra });
    switch (msg.t) {
      case 'get':
        sendState(id, true);
        return ack();
      case 'ping':
        return ack();
      case 'push': {
        const dev = device(id);
        if (dev) {
          dev.push = msg.token ? { token: clip(msg.token, 200), env: msg.env === 'sandbox' ? 'sandbox' : 'production' } : null;
          await save();
        }
        return ack();
      }
      case 'decide': {
        const r = requests.get(String(msg.id || ''));
        if (!r) throw new Error('this request was already answered');
        decide(r, msg, id);
        return ack();
      }
      case 'prompt': {
        const text = String(msg.text ?? '').trim();
        const sid = String(msg.session || '');
        if (!text) throw new Error('nothing to send');
        if (text.length > MAX_PROMPT) throw new Error('too long');
        const recent = (promptLog.get(id) || []).filter((t) => Date.now() - t < 600_000);
        if (recent.length >= PROMPTS_PER_10MIN) throw new Error('too many messages: wait a few minutes');
        recent.push(Date.now());
        promptLog.set(id, recent);
        await postToInbox(sid, text);
        audit('prompt', { device: id, session: sid, chars: text.length });
        return ack();
      }
      default:
        throw new Error(`unknown request ${clip(msg.t, 20)}`);
    }
  }

  // ---------------------------------------------------------------- approvals

  // Turns the phone's answer into what the PermissionRequest hook returns.
  function decide(r, msg, by) {
    const behavior = msg.behavior === 'allow' ? 'allow' : 'deny';
    const decision = { behavior };
    if (behavior === 'allow') {
      // a command the phone saw only in part can't be allowed from there
      if (r.view.commandCut) throw new Error('this command is too long to check on the phone: answer it at your Mac');
      if (r.view.kind === 'question') {
        // the phone names a question by the text it was shown (or its number); Claude Code wants
        // the answer under the question exactly as it asked it
        const answers = {};
        const asked = Array.isArray(r.input.questions) ? r.input.questions : [];
        (r.view.questions || []).forEach((q, i) => {
          const a = msg.answers?.[q.question] ?? msg.answers?.[String(i)];
          const key = String(asked[i]?.question ?? q.question);
          if (Array.isArray(a)) answers[key] = a.map(String).join(', ');
          else if (typeof a === 'string' && a) answers[key] = a;
        });
        if (!Object.keys(answers).length) throw new Error('no answer given');
        decision.updatedInput = { ...r.input, answers };
      } else if (r.view.kind === 'plan') {
        decision.updatedInput = r.input;
      }
      // "don't ask again": only the rules the phone showed and sent back
      if (msg.always !== undefined && msg.always !== false) {
        if (!Array.isArray(msg.always)) throw new Error('update the app to use "don\'t ask again"');
        const picked = [...new Set(msg.always.map(Number))].filter((i) => Number.isInteger(i) && r.suggestions[i]);
        if (picked.length) decision.updatedPermissions = picked.map((i) => r.suggestions[i]);
      }
    } else {
      decision.message = clip(msg.message, 1000) || 'Denied from the phone.';
      if (msg.interrupt) decision.interrupt = true;
    }
    finish(r, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }, `phone:${by}`);
    audit('decide', {
      device: by, session: r.session, tool: r.view.tool, behavior,
      ...(decision.updatedPermissions ? { always: decision.updatedPermissions.map((x) => describeSuggestion(x)) } : {}),
      ...(r.view.command ? { command: clip(r.view.command, 300) } : {}),
    });
  }

  function finish(r, output, how) {
    if (!requests.delete(r.id)) return;
    clearTimeout(r.timer);
    if (!r.res.writableEnded) {
      r.res.writeHead(200, { 'Content-Type': 'application/json' });
      r.res.end(JSON.stringify(output));
    }
    if (how !== 'desk') log(`remote: ${r.view.tool} in ${r.label}: ${output.hookSpecificOutput?.decision?.behavior || 'no decision'} (${how})`);
    changed();
    onChange();
  }

  // POST /hook/permission: Claude Code waits for our answer while it shows its own dialog; the
  // first answer wins. With nobody to ask we answer at once, with no decision.
  function hold(ev, req, res, info = {}) {
    const none = () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); };
    if (!cfg.enabled || !online || !cfg.devices.length || !ev || ev.hook_event_name !== 'PermissionRequest') return none();
    const id = crypto.randomBytes(9).toString('base64url');
    const view = describeRequest(ev);
    const r = {
      id, res, view,
      session: String(ev.session_id || ''),
      label: info.label || path.basename(ev.cwd || '') || 'claude',
      input: ev.tool_input && typeof ev.tool_input === 'object' ? ev.tool_input : {},
      suggestions: Array.isArray(ev.permission_suggestions) ? ev.permission_suggestions : [],
      at: Date.now(),
      timer: null,
    };
    r.timer = setTimeout(() => finish(r, {}, 'timeout'), HOLD_MS);
    // the desk answered (or the session went away): Claude Code closes the request
    res.on('close', () => { if (requests.has(id)) finish(r, {}, 'desk'); });
    requests.set(id, r);
    changed();
    onChange();
    notify(r);
  }

  const publicRequest = (r) => ({
    id: r.id, session: r.session, label: r.label, at: r.at, expiresAt: r.at + HOLD_MS,
    canAlways: r.suggestions.length > 0, always: r.suggestions.map((x, i) => ({ i, text: describeSuggestion(x) })),
    ...r.view,
  });

  // ---------------------------------------------------------------- push notifications
  // The relay holds Apple's key, so it sends them; it gets a generic alert and, for each phone, a
  // blob sealed with a key only that phone and this Mac know. The phone's notification extension
  // opens it to show the real text.

  function notify(r) {
    const targets = cfg.devices.filter((d) => d.push?.token);
    if (!targets.length || !online) return;
    const v = r.view;
    const body = v.kind === 'question' ? (v.questions?.[0]?.question || 'Claude has a question')
      : v.kind === 'plan' ? 'The plan is ready for you'
        : v.command || v.file || v.title;
    // Allow straight from the notification only when it shows the whole thing, and it isn't risky
    const quick = v.kind === 'permission' && !v.risky && !v.cut && body.length <= 300 && body.split('\n').length <= 6;
    // everything the phone acts on comes from inside the seal: the relay can't swap the request,
    // its kind or its buttons, and an old notification runs out with the request
    const content = {
      v: 2, id: r.id, session: r.session, kind: v.kind, risky: v.risky, quick, exp: r.at + HOLD_MS,
      title: `${r.label} · ${v.title}`, body: clip(body, 300), mac: macName(),
    };
    const items = targets.map((d) => ({ token: d.push.token, env: d.push.env, x: e2e.sealPush(e2e.pushKey(mac, e2e.unb64u(d.pub)), content) }));
    relaySend({ to: 'relay', t: 'push', items });
  }

  // ---------------------------------------------------------------- state for phones

  let stateTimer = null;
  function changed() {
    if (stateTimer) return;
    stateTimer = setTimeout(async () => {
      stateTimer = null;
      for (const [id, c] of channels) if (c.ready) await sendState(id).catch(() => {});
    }, STATE_EVERY_MS);
  }

  async function sendState(id, force = false) {
    const c = channels.get(id);
    if (!c?.ready) return;
    const snap = snapshot();
    const reg = await registry();
    const sessions = snap.sessions.map((s) => {
      const r = reg.get(s.id);
      return { ...s, inbox: Boolean(r?.socket), surface: surfaceOf(r?.entrypoint) };
    });
    const body = { mac: macName(), sessions, requests: [...requests.values()].map(publicRequest), today: snap.today, usage: snap.usage };
    const key = JSON.stringify(body);
    if (!force && key === c.lastState) return;
    c.lastState = key;
    sendSealed(id, { t: 'state', now: Date.now(), ...body });
  }

  // ---------------------------------------------------------------- local API (the app and the panel)

  function status() {
    return {
      enabled: cfg.enabled,
      relay: cfg.relay,
      online,
      error: cfg.enabled ? lastError : '',
      name: macName(),
      pairing: pairing && Date.now() < pairing.expires ? { expiresAt: pairing.expires } : null,
      devices: cfg.devices.map((d) => ({
        id: d.id, name: d.name, addedAt: d.addedAt, lastSeen: d.lastSeen, online: phonesOnline.has(d.id), push: Boolean(d.push),
        code: e2e.pairCode(e2e.unb64u(d.pub), mac.pub),
      })),
      waiting: requests.size,
    };
  }

  async function configure({ enabled, relay, name } = {}) {
    if (relay !== undefined) {
      // wrangler prints https://…; the same address with wss:// is the WebSocket
      const r = String(relay).trim().replace(/^http(s?):\/\//i, 'ws$1://').replace(/\/+$/, '');
      if (r && !/^wss?:\/\/[^\s/]+$/.test(r)) throw new Error('the relay address must start with wss:// (or https://), with no path');
      if (r !== cfg.relay) { disconnect(); cfg.relay = r; }
    }
    if (name !== undefined) cfg.name = clip(String(name).trim(), 60);
    if (enabled !== undefined) {
      cfg.enabled = Boolean(enabled);
      audit(cfg.enabled ? 'on' : 'off');
      if (!cfg.enabled) {
        disconnect();
        pairing = null;
        for (const r of [...requests.values()]) finish(r, {}, 'off');
      }
    }
    await save();
    connect();
    onChange();
    return status();
  }

  function openPairing() {
    if (!cfg.enabled) throw new Error('turn remote control on first');
    if (!cfg.relay) throw new Error('set the relay address first');
    const expires = Date.now() + PAIRING_MS;
    pairing = { psk: crypto.randomBytes(32), expires };
    audit('pairing-opened');
    onChange();
    return {
      link: e2e.pairingLink({ relay: cfg.relay, roomSecret: e2e.unb64u(cfg.roomSecret), macPub: mac.pub, psk: pairing.psk, name: macName(), expires }),
      expiresAt: expires,
    };
  }

  function closePairing() { pairing = null; onChange(); }

  async function removeDevice(id) {
    const before = cfg.devices.length;
    cfg.devices = cfg.devices.filter((d) => d.id !== id);
    if (cfg.devices.length === before) throw new Error('no such device');
    if (channels.has(id)) { toPhone(id, { t: 'err', code: 'removed' }); channels.delete(id); }
    relaySend({ to: 'relay', t: 'block', id });  // and the relay won't let it in under that name again
    audit('removed', { device: id });
    await save();
    onChange();
  }

  connect();
  return { status, configure, openPairing, closePairing, removeDevice, hold, changed, pending: () => requests.size };
}
