// Remote control: the phone app (Agent Buddy) reaches this bridge through a relay, end to end
// encrypted (e2e.js). Off until you turn it on; see docs/05-phone.md.
//
//   * pairing: a one-time QR code (pairingLink) holds the relay, the room's secret, this Mac's key
//     and a pairing secret. A phone that proves both waits: it gets nothing and can do nothing until
//     someone at the computer compares six digits and says yes (approveDevice). Then it's a device
//   * the relay link: one outbound WebSocket to the relay's room for this Mac
//   * approvals: Claude Code's PermissionRequest HTTP hook (POST /hook/permission) is held here
//     until a phone answers, the desk answers (Claude Code then drops the request), or it runs out
//   * prompts: text from the phone goes into the session's inbox socket, which Claude Code lists in
//     ~/.claude/sessions/<pid>.json (cross-session messaging, Claude Code 2.1.224+)
//   * an append-only log of every remote action: remote-log.jsonl, next to the state file
//   * conversations (conversation.js), when turned on: a session's transcript, a page at a time, then
//     live while a phone has it open; with secrets blanked. Held back while the relay serves a web
//     app other than the one this Mac expects (relay-check.js)
//   * starting, resuming and stopping sessions, what changed, photos (workspace.js); passkeys for
//     what's sensitive (passkey.js); the buddy's screen (the lines the buddy is sent)
//
// The relay sees: when this Mac and its phones connect, how much they send, and the push tokens
// (or, for the web app, the browser's push address).
// Never a session, a command, a prompt or an answer, nor which request a push is about.

import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { readFile, appendFile, stat, mkdir, open, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as e2e from './e2e.js';
import { claudeSessions, isOpenSession } from './claude-sessions.js';
import * as conv from './conversation.js';
import * as work from './workspace.js';
import * as files from './files.js';
import * as passkey from './passkey.js';
import { checkRelay, expected as expectedApp } from './relay-check.js';
import { findClaude } from './plan-refresh.js';
import { holdMs } from './waits.js';
import { writeWhole } from './write-file.js';

const PAIRING_MS = 10 * 60_000;     // a QR code works this long, once
const APPROVE_MS = Math.min(Number(process.env.BUDDY_APPROVE_MS) || Infinity, 5 * 60_000);   // a phone that scanned it waits this long for a yes at the computer (the test makes it shorter)
const MAX_HELD = 100;               // requests held for phones at once; past that, they're answered at the Mac only
const REQUESTS_FIT = 110_000;       // bytes of JSON: what the waiting requests may take of one message to a phone (see publicRequests)
const STATE_EVERY_MS = 250;         // state updates to phones, at most this often
const PING_MS = 25_000;             // the relay answers "ping" without waking up (auto-response)
const DEAD_MS = 2.5 * PING_MS;      // nothing heard from the relay for this long: the link is dead (the Mac slept, or changed networks)
const PROMPTS_PER_10MIN = 20;
const MAX_PROMPT = 8000;
const WATCH_MS = 700;               // an open conversation: new lines are looked for this often
const CHAT_FRAME = 100_000;         // a message of items holds about this much JSON at most
const STOP_MS = 10 * 60_000;        // "stop" waits this long for the session's next step
const SETTLED_MS = 1000;            // a held request's transcript is looked at this often, for an answer at the desk
const LIST_EVERY = 5;               // ... and Claude Code's list of sessions every this many looks
const PROMPT_GRACE_MS = 2000;       // a prompt reported this soon after a request came before it (see observe)
const CHECK_MS = 6 * 3600_000;      // the relay's web app is checked this often (and on connecting)
const UPLOAD_MAX = 6 * 1024 * 1024;
const DONE_AFTER_MS = 60_000;       // a turn at least this long gets a "finished" notification
const STARTS_PER_10MIN = 6;
const READS_PER_10MIN = 120;         // diffs, searches, summaries, folders and files, a phone
const FILE_PART = 96 * 1024;         // a file goes to a phone in parts of this many bytes (base64 makes them 128 KB)
const OPEN_MS = 3 * 60_000;          // a file's later parts are kept this long for the phone that asked
const DEFAULT_PREFS = { remind: true, done: true, usage: true, digest: false, quick: ['Continue', 'Commit it'] };
const REMIND_MS = Number(process.env.BUDDY_REMIND_MS) || 15 * 60_000;   // a request open this long gets one more notification
// What that one adds in Blip's own words, after the request itself and how long it has waited
const REMINDERS = ['I have started a web.', 'I have counted my pixels: 8192. Still 8192.',
  'I am not drumming my fingers. They do it on their own.', 'The spider says hello.'];
const WEB_APP = process.env.BUDDY_WEB_APP || path.join(path.dirname(fileURLToPath(import.meta.url)), 'web-app.json');

const clip = (s, n) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// Commands worth a second look (the phone asks for Face ID before allowing them).
const RISKY = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive|--force)/i,
  /\brm\s+(?:[^;&|\n]*\s)?-[a-z]*r/i, /\bfind\b[^;&|\n]*\s-(delete|exec\s+rm)\b/,
  /\bbase64\s+(-d|-D|--decode)\b/, /\b(ba|z|da)?sh\s+-c\s+["']?\$\(/, /\beval\s/,
  /\b(curl|wget)\b[^\n]*(;|&&|\|\|)\s*(sudo\s+)?((ba|z|da)?sh|source|\.)\s+\S/, /\bchmod\s+[^;&|\n]*\+x\b[^\n]*(;|&&)\s*\.?\//,
  /\bgit\s+push\b[^;&|\n]*\s\+\S/,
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

// Files whose changes reach beyond the project: Claude Code's settings and hooks, git hooks, keys,
// shell startup files, login items. A write there, or anywhere outside the session's folder, is risky.
const RISKY_PATH = /(^|\/)(\.claude(\/|$)|\.git\/(hooks|config)\b|\.ssh\/|\.aws\/|\.gnupg\/|\.config\/(git|fish|gh)\/|\.(bash|zsh)(rc|env|_profile|_login)$|\.z(shrc|shenv|profile|login)$|\.profile$|\.(npm|yarn|pypi)rc$|\.gitconfig$|\.netrc$|Library\/(LaunchAgents|LaunchDaemons)\/|\.vscode\/(settings|tasks)\.json$|\.mcp\.json$|CLAUDE\.md$)/;
export function isRiskyPath(file, cwd) {
  const f = String(file || '');
  if (!f) return false;
  const abs = path.resolve(path.isAbsolute(f) ? f : path.join(String(cwd || '/'), f));
  if (RISKY_PATH.test(abs)) return true;
  if (!cwd || !path.isAbsolute(String(cwd))) return true;
  const rel = path.relative(path.resolve(String(cwd)), abs);
  return rel === '' || rel.startsWith('..') || path.isAbsolute(rel);
}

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

// What a phone calls itself, for a dialog, a menu or a terminal: one line, nothing hidden in it
const cleanName = (name) => clip(String(name ?? '').replace(/\s+/g, ' ').replace(HIDDEN, '').trim(), 60) || 'Phone';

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
      r.risky = isRiskyPath(input.file_path, ev.cwd);
      break;
    case 'Edit': case 'MultiEdit': {
      r.title = 'Edit a file';
      r.file = shown(r, input.file_path, 1000);
      const all = name === 'Edit' ? diff(input.old_string, input.new_string)
        : (Array.isArray(input.edits) ? input.edits : []).map((e) => diff(e?.old_string, e?.new_string)).join('\n\n');
      r.preview = shown(r, all, 6000);
      r.length = all.length;
      r.risky = isRiskyPath(input.file_path, ev.cwd);
      break;
    }
    case 'NotebookEdit':
      r.title = 'Edit a notebook';
      r.file = shown(r, input.notebook_path, 1000);
      r.preview = shown(r, input.new_source, 6000);
      r.length = String(input.new_source ?? '').length;
      r.risky = isRiskyPath(input.notebook_path, ev.cwd);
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

// Where a phone's notifications go: an APNs token (the iPhone app) or a Web Push subscription (the
// web app, which the relay serves). Anything malformed means none. The relay checks the push
// service's address again before it sends anything there.
function pushTarget(p) {
  if (!p || typeof p !== 'object') return null;
  if (p.web && typeof p.web === 'object') {
    const { endpoint, p256dh, auth } = p.web;
    let u;
    try { u = new URL(String(endpoint)); } catch { return null; }
    const local = u.protocol === 'http:' && u.hostname === '127.0.0.1';  // the relay's test
    if (!(u.protocol === 'https:' || local) || String(endpoint).length > 1000) return null;
    if (!/^[A-Za-z0-9_-]{87}$/.test(String(p256dh)) || !/^[A-Za-z0-9_-]{22}$/.test(String(auth))) return null;
    return { web: { endpoint: u.href, p256dh, auth } };
  }
  if (p.token) return { token: clip(p.token, 200), env: p.env === 'sandbox' ? 'sandbox' : 'production' };
  return null;
}

// Which sessions have an inbox, and where they run: Claude Code's own list (claude-sessions.js).
async function registry(opt) {
  return (await claudeSessions(opt)).sessions;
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

// session(id): what server.js knows of a session ({ transcript, cwd, label, status, title });
// buddyLines(): the lines that bring a buddy's screen up to date; setNote(title, text): the buddy's note;
// setScreen({mode} | {minutes, label}): what the buddy shows, or a countdown on it; onLapsed(session):
// a request of its can't be answered from a phone any more, and may still be open at the Mac;
// onSettled(r, how, behavior): a request held for the phones is over, whatever ended it (see finish)
export async function createRemote({ stateFile, log = console.log, snapshot, onChange = () => {}, session = () => null, buddyLines = () => [], setNote = () => {}, setAway = () => {}, setScreen = () => {}, onLapsed = () => {}, onSettled = () => {} }) {
  // next to the state file, hidden when it is (bridge/.remote.json in a checkout)
  const dir = path.dirname(stateFile);
  const dot = path.basename(stateFile).startsWith('.') ? '.' : '';
  const FILE = path.join(dir, `${dot}remote.json`);
  const AUDIT = path.join(dir, `${dot}remote-log.jsonl`);
  const WAITING = path.join(dir, `${dot}remote-waiting.json`);   // what phones were told is waiting (see noteWaiting)
  // Blip's own files, locked in a project's files whatever their names (a checkout of Blip keeps them in bridge/)
  const OWN = [stateFile, FILE, AUDIT, WAITING, path.join(dir, `${dot}usage.json`), path.join(dir, 'control.key')];

  let cfg = { enabled: false, relay: process.env.BUDDY_RELAY || '', name: '', roomSecret: '', macKey: '', devices: [], conversations: false, startSessions: false, keepAwake: false };
  try { Object.assign(cfg, JSON.parse(await readFile(FILE, 'utf8'))); } catch { /* first run */ }
  if (!cfg.macKey) cfg.macKey = e2e.b64u(e2e.keyPair().priv);
  if (!cfg.roomSecret) cfg.roomSecret = e2e.b64u(crypto.randomBytes(32));
  const mac = e2e.keyPair(e2e.unb64u(cfg.macKey));
  const macName = () => cfg.name || os.hostname().replace(/\.local$/, '').replace(/-/g, ' ');

  // one at a time, so the last one written is the newest
  let saving = Promise.resolve();
  function save() {
    const now = saving.then(async () => {
      await mkdir(dir, { recursive: true });
      await writeWhole(FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    });
    saving = now.catch(() => {});
    return now;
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
  // A phone that scanned the code and waits for a yes at the computer: { id, name, pub, psk, push, at,
  // expires, timer }, one at a time, in memory only. It isn't a device: whatever goes to phones
  // (state, notifications, the buddy's lines) goes to cfg.devices, and to channels that are `ready`,
  // which a waiting phone's never is.
  let asking = null;
  const lateKeys = new Map();   // device id -> the pairing secret, until a phone that was approved has come back once (it may not have heard)
  const phonesOnline = new Set();
  const channels = new Map();   // device id -> { channel, pub, pairing, waiting, ready, lastState }
  const requests = new Map();   // request id -> held PermissionRequest (see hold)
  const promptLog = new Map();  // device id -> recent prompt times
  const startLog = new Map();   // device id -> recent session starts
  const readLog = new Map();    // device id -> recent diffs, searches, summaries, folders and files
  const opened = new Map();     // device id -> the file it's being sent, in parts: { key, v, data, of, timer }
  const noteLog = new Map();    // device id -> recent notes on the buddy
  const showLog = new Map();    // device id -> recent changes to what the buddy shows
  const stops = new Map();      // session id -> when a phone asked it to stop
  const phonePrompts = new Map(); // session id -> when a phone last wrote to it
  const uploads = new Map();    // device id -> a picture on its way, in parts
  const challenges = passkey.createChallenges();
  const usageAlerted = new Map(); // limit -> the reset it was alerted for
  let check = { ok: false, error: 'not checked yet' };   // the relay serves the expected web app
  let checkTimer = null;
  let claudeBin = null;
  const claude = () => {
    claudeBin ||= findClaude();
    if (!claudeBin) throw new Error("Couldn't find the claude command on this Mac.");
    return claudeBin;
  };
  const prefsOf = (d) => ({ ...DEFAULT_PREFS, ...(d?.prefs || {}) });

  const device = (id) => cfg.devices.find((d) => d.id === id);
  const usable = () => cfg.enabled && Boolean(cfg.relay);
  // the phone that waits for a yes, unless it ran out (timers stand still while a Mac sleeps)
  const waitingPhone = () => {
    if (asking && Date.now() >= asking.expires) turnAway('expired');
    return asking;
  };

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
    let heard = Date.now();
    let over = false;
    sock.onopen = () => {
      if (ws !== sock) return;
      online = true; lastError = ''; backoff = 1000; heard = Date.now();
      log(`remote: connected to the relay ${url.host}`);
      clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        // a link that died quietly (the Mac slept, or changed networks) can look open for many
        // minutes, and a waiting request would reach nobody: start a new one
        if (Date.now() - heard > DEAD_MS) { try { sock.close(); } catch { /* gone */ } return lost({ reason: 'no answer' }); }
        try { sock.send('ping'); } catch { /* closing */ }
      }, PING_MS);
      runCheck();
      settleLeftovers();
      for (const r of requests.values()) if (!r.pushed) notify(r);   // asked while the link was down
      onChange();
    };
    // the relay is untrusted: nothing it sends may take the bridge down
    sock.onmessage = (m) => {
      if (ws !== sock) return;
      heard = Date.now();
      if (typeof m.data !== 'string' || m.data === 'pong') return;
      try { onRelay(m.data); } catch (e) { log(`remote: ignored a frame from the relay (${e.message})`); }
    };
    sock.onerror = (e) => { if (ws === sock) lastError = e?.message || e?.error?.message || 'could not reach the relay'; };
    sock.onclose = (e) => lost(e);
    const lost = (e) => {
      if (over || (ws && ws !== sock)) return;   // dealt with, or another took its place
      over = true;
      clearInterval(pingTimer);
      ws = null;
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

  // Does the relay serve the web app this Mac was built with? Until it does, what only the app
  // should see (conversations, diffs, starting sessions) is held back (relay-check.js).
  async function runCheck() {
    clearTimeout(checkTimer);
    if (!usable()) return;
    const want = await expectedApp(WEB_APP);
    const r = await checkRelay(cfg.relay, want).catch((e) => ({ ok: false, error: e.message }));
    const was = check.ok;
    check = { ...r, at: Date.now() };
    if (!r.ok && (was || !check.logged)) {
      log(`remote: the relay's web app ${r.error ? `couldn't be checked (${r.error})` : `differs from this Mac's (${[...(r.changed || []), ...(r.missing || [])].slice(0, 4).join(', ')})`}; conversations are held back`);
      check.logged = true;
    } else if (r.ok && !was) log('remote: the relay serves the web app this Mac expects');
    if (was !== r.ok) { for (const c of channels.values()) c.lastState = ''; changed(); onChange(); }
    checkTimer = setTimeout(runCheck, r.ok ? CHECK_MS : r.error ? 60_000 : 10 * 60_000);
    checkTimer.unref?.();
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
      const wait = waitingPhone()?.id === id ? asking : null;
      const had = known || wait;
      if (had && had.pub !== d.p) throw new Error('key changed');
      // the pairing secret it must know: the open code's or, for a phone that comes back without
      // having heard that it was approved, the one it used
      let psk = null;
      let code = null;
      if (d.pair) {
        if (had) psk = wait?.psk || lateKeys.get(id) || null;
        else if (pairing && Date.now() < pairing.expires) { code = pairing; psk = code.psk; }
        if (!psk) return toPhone(id, { t: 'err', code: 'pairing-closed' });
      } else if (!had) return toPhone(id, { t: 'err', code: 'unknown-device' });
      const r = e2e.respond(mac, d, { psk, welcome: { mac: macName(), v: 1 } });
      // a pairing handshake belongs to the QR code it was made with: a newer code, or a closed one, ends it
      channels.set(id, { channel: r.channel, pub: d.p, pairing: code, waiting: false, ready: false, lastState: '' });
      return toPhone(id, r.reply);
    }
    if (d.t !== 'x') return;
    const c = channels.get(id);
    if (!c) return toPhone(id, { t: 'err', code: 'rehandshake' });
    const msg = c.channel.unwrap(d);  // throws on anything forged or replayed
    if (c.waiting) {
      // nobody has said yes yet: whatever it asks, no
      return toPhone(id, c.channel.wrap({ t: 'ack', n: msg.n, ok: false, error: 'Waiting for a yes at the computer.' }));
    }
    if (!c.ready) {
      if (msg.t !== 'hello') throw new Error('expected hello');
      if (c.pairing) {
        if (c.pairing !== pairing || Date.now() > pairing.expires) throw new Error('pairing closed');
        pairing = null;  // one phone per QR code
        ask({ id, name: cleanName(msg.name), pub: c.pub, psk: c.pairing.psk });
        c.pairing = null;
      }
      if (waitingPhone()?.id === id) {
        c.waiting = true;
        asking.push = pushTarget(msg.push) || asking.push;
        // it works out the six digits itself: they prove something only if each end does
        toPhone(id, c.channel.wrap({ t: 'pending', now: Date.now(), expiresAt: asking.expires }));
        return onChange();
      }
      const dev = device(id);
      if (!dev) throw new Error('not paired');   // turned away since its handshake
      c.ready = true;
      lateKeys.delete(id);
      dev.lastSeen = Date.now();
      if (msg.name) dev.name = cleanName(msg.name);
      if (pushTarget(msg.push)) dev.push = pushTarget(msg.push);
      save().catch(() => {});
      sendState(id, true);
      return onChange();
    }
    device(id) && (device(id).lastSeen = Date.now());
    enqueue(id, msg);
  }

  // ---------------------------------------------------------------- a yes or no at the computer

  const codeOf = (pub) => e2e.pairCode(e2e.unb64u(pub), mac.pub);

  function ask(phone) {
    if (asking) turnAway('replaced');
    const at = Date.now();
    asking = { ...phone, push: null, at, expires: at + APPROVE_MS };
    asking.timer = setTimeout(() => turnAway('expired'), APPROVE_MS);
    audit('pairing-asked', { device: phone.id, name: phone.name, code: codeOf(phone.pub) });
    log(`remote: ${phone.name} asks to pair (code ${codeOf(phone.pub)}): waiting for a yes at the computer`);
  }

  // The waiting phone won't be paired: a no at the computer (refused), no answer in time (expired), a
  // newer code (replaced), or phone access turned off or moved to another relay (off)
  function turnAway(why) {
    const p = asking;
    if (!p) return;
    asking = null;
    clearTimeout(p.timer);
    toPhone(p.id, { t: 'err', code: why === 'expired' ? 'pairing-closed' : 'removed' });
    channels.delete(p.id);
    if (why === 'refused') relaySend({ to: 'relay', t: 'block', id: p.id });   // to try again, a phone makes a new key
    audit('pairing-refused', { device: p.id, name: p.name, why });
    log(`remote: ${p.name} was not paired (${why})`);
    onChange();
  }

  async function approveDevice(id) {
    const p = waitingPhone();
    if (!p || p.id !== id) throw new Error('no phone is waiting under that id: it may have run out of time');
    asking = null;
    clearTimeout(p.timer);
    const dev = { id, name: p.name, pub: p.pub, addedAt: Date.now(), lastSeen: Date.now(), push: p.push };
    cfg.devices.push(dev);
    lateKeys.set(id, p.psk);
    try { await save(); } catch (e) {
      // not on disk, so not paired
      asking = p;
      cfg.devices = cfg.devices.filter((d) => d !== dev);
      lateKeys.delete(id);
      turnAway('not saved');
      throw new Error(`couldn't save the pairing (${e.message})`);
    }
    audit('paired', { device: id, name: p.name, code: codeOf(p.pub) });
    log(`remote: paired ${p.name} (code ${codeOf(p.pub)})`);
    const c = channels.get(id);
    if (c?.waiting) {
      c.waiting = false;
      c.ready = true;
      sendState(id, true).catch(() => {});
    }
    onChange();
  }

  // The heavy requests (they read transcripts, run git or claude) run one at a time per phone, with
  // at most 16 waiting, so a phone, or code that isn't the app, can't swamp the Mac
  const HEAVY = new Set(['history', 'full', 'diff', 'files', 'file', 'search', 'digest', 'folders', 'recent', 'start', 'resume', 'upload', 'stop', 'watch']);
  const queues = new Map();   // device id -> { tail, size }
  function enqueue(id, msg) {
    const fail = (e) => sendSealed(id, { t: 'ack', n: msg.n, ok: false, error: e.message, ...(e.code === 'gone' ? { gone: true } : {}) });
    if (!HEAVY.has(msg.t)) return handle(id, msg).catch(fail);
    const q = queues.get(id) || { tail: Promise.resolve(), size: 0 };
    if (q.size >= 16) return fail(new Error('The Mac is busy with this phone: try again in a moment.'));
    q.size++;
    queues.set(id, q);
    q.tail = q.tail.then(() => handle(id, msg).catch(fail)).finally(() => {
      if (--q.size === 0 && queues.get(id) === q) queues.delete(id);
    });
  }

  // ---------------------------------------------------------------- what phones ask for

  async function handle(id, msg) {
    if (!device(id)) throw new Error('not paired');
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
          dev.push = pushTarget(msg);
          await save();
        }
        return ack();
      }
      case 'decide': {
        const r = requests.get(String(msg.id || ''));
        if (!r) throw Object.assign(new Error('this request is no longer waiting: it was answered, or the phone can no longer answer it'), { code: 'gone' });
        // a phone with a passkey signs every approval (answers and plans too): nothing is allowed
        // from it without a touch of the sensor, whatever code the phone runs
        if (msg.behavior === 'allow') needPasskey(id, 'decide', r.id, msg.pk);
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
        phonePrompts.set(sid, Date.now());
        stops.delete(sid);  // a new message: carry on
        audit('prompt', { device: id, session: sid, chars: text.length });
        return ack();
      }
      default:
        return handleMore(id, msg, ack);
    }
  }

  function need(what) {
    if (what === 'start' ? !cfg.startSessions : !cfg.conversations) {
      throw new Error(what === 'start' ? 'Starting sessions from phones is off on this Mac (Blip, then Phone Access).'
        : 'Conversations on phones are off on this Mac (Blip, then Phone Access).');
    }
    if (!check.ok) throw new Error("The relay isn't serving the web app this Mac expects, so this is held back. See Blip, then Phone Access, on the Mac.");
  }

  // A phone with a passkey must sign what's sensitive: a fresh nonce from us, for this purpose
  function needPasskey(id, purpose, ref, pk) {
    const dev = device(id);
    if (!dev?.passkey) return;
    if (!pk || typeof pk !== 'object' || !challenges.take(id, purpose, String(ref), pk.nonce)) throw new Error('Confirm it with your passkey.');
    const { count } = passkey.verify(dev.passkey, pk, { ...passkey.siteOf(cfg.relay), challenge: passkey.challengeText(purpose, String(ref), pk.nonce) });
    if (count > (dev.passkey.count || 0)) { dev.passkey.count = count; save().catch(() => {}); }
  }

  // What we know of a session: server.js's view, Claude Code's list, and its transcript.
  //   started: the folder it started in. Claude Code's list has it, and so does the transcript's
  //     first record; Claude Code keeps the transcript under that folder's name, and resumes it there.
  //   now: where it is now, from the hooks' cwd, which a `cd` moves (to /tmp, to a scratch folder).
  //   cwd: the folder it started in when that's known, else where it is now.
  async function sessionOf(sid) {
    if (!conv.isSessionId(sid)) throw new Error('no such session');
    const info = session(sid) || {};
    const reg = (await registry()).get(sid) || null;
    const now = info.cwd || '';
    const file = await conv.transcriptFor(sid, { known: info.transcript, cwd: reg?.cwd || now });
    const started = reg?.cwd || (file ? await conv.cwdOf(file) : '') || '';
    return { ...info, id: sid, cwd: started || now, started, now, file, reg };
  }

  // The session's project folder, for what changed (and its files):
  //   1. where it is now, when that's the same repository as where it started: another worktree of
  //      it (EnterWorktree, a `cd` into .claude/worktrees/x) gives that worktree's top folder
  //   2. else where it started, if that's a repository (it's now in /tmp, a scratch folder or
  //      another repository)
  //   3. else where it is now, if that's a repository
  //   4. else where it started (and the diff says why there's nothing to compare)
  // Where it is now when nothing else is known. Resuming always uses where it started (sessionOf).
  async function projectOf(s) {
    const { started, now } = s;
    if (!started || !now || started === now) return started || now;
    const [a, b] = await Promise.all([work.gitTop(started), work.gitTop(now)]);
    if (a.ok && b.ok && a.common && a.common === b.common) return a.top === b.top ? started : b.top;
    if (a.ok) return started;
    return b.ok ? now : started;
  }

  // Items to a phone, in messages of at most CHAT_FRAME of JSON
  function sendItems(id, head, items) {
    let batch = [];
    let size = 0;
    const flush = (last) => { sendSealed(id, { ...head, items: batch, ...(last ? {} : { more: true }) }); batch = []; size = 0; };
    for (const it of items) {
      const n = JSON.stringify(it).length;
      if (size + n > CHAT_FRAME && batch.length) flush(false);
      batch.push(it);
      size += n;
    }
    flush(true);
  }

  // The conversation a phone has open: what's added to its transcript, as it's added
  function watchTick(id, c, w) {
    if (channels.get(id) !== c || c.watch !== w) return clearInterval(w.timer);
    if (w.busy || !cfg.conversations || !check.ok) return;
    w.busy = true;
    conv.readAfter(w.file, w.at).then((r) => {
      if (channels.get(id) !== c || c.watch !== w) return;
      w.at = r.to;
      if (r.reset) sendSealed(id, { t: 'chat', session: w.session, reset: true });
      else if (r.items.length) sendItems(id, { t: 'chat', session: w.session, to: r.to }, r.items);
    }).catch(() => {}).finally(() => { w.busy = false; });
  }

  // A sealed message must stay under the relay's 256 KB a frame (base64 adds a third): long texts
  // and diffs are cut to fit, and say so
  const FIT = 160_000;
  function fitText(o, keys) {
    let size = JSON.stringify(o).length;
    for (let round = 0; size > FIT && round < 8; round++) {
      const ratio = FIT / size * 0.9;
      for (const k of keys) {
        if (typeof o[k] === 'string' && o[k].length > 200) { o[k] = o[k].slice(0, Math.floor(o[k].length * ratio)); o.cut = true; }
      }
      size = JSON.stringify(o).length;
    }
    return o;
  }
  function fitFull(r) {
    if (r.edits) {
      r.edits.forEach((e) => fitText(e, ['old', 'new']));
      while (JSON.stringify(r).length > FIT && r.edits.length > 1) { r.edits.pop(); r.cut = true; }
      return fitText(r.edits[0] || {}, ['old', 'new']) && r;
    }
    return fitText(r, ['text']);
  }
  function fitDiff(r) {
    if (!r.files) return r;
    const files = [...r.files].sort((a, b) => (b.diff || '').length - (a.diff || '').length);
    for (const f of files) {
      if (JSON.stringify(r).length <= FIT) break;
      if (f.diff) { f.diff = ''; f.cut = true; r.cut = true; }
    }
    return r;
  }

  // A folder's entries, as many as fit in a message (a long name takes room): the rest are `more`
  function fitList(r) {
    while (r.entries.length && Buffer.byteLength(JSON.stringify(r)) > FIT) {
      const drop = Math.max(1, Math.ceil(r.entries.length / 10));
      r.entries = r.entries.slice(0, -drop);
      r.more += drop;
    }
    return r;
  }

  // What git says of the files in a folder, for a few seconds (a phone looks in one folder after another)
  const statusCache = new Map();   // folder -> { at, status }
  function gitStatusOf(dir) {
    const hit = statusCache.get(dir);
    if (hit && Date.now() - hit.at < 5000) return hit.status;
    const status = work.gitStatus(dir).catch(() => null);
    statusCache.set(dir, { at: Date.now(), status });
    for (const [k, v] of statusCache) if (Date.now() - v.at > 5000) statusCache.delete(k);
    return status;
  }

  function rateLimit(map, id, n, what) {
    const recent = (map.get(id) || []).filter((t) => Date.now() - t < 600_000);
    if (recent.length >= n) throw new Error(`too many ${what}: wait a few minutes`);
    recent.push(Date.now());
    map.set(id, recent);
  }

  async function handleMore(id, msg, ack) {
    const c = channels.get(id);
    const dev = device(id);
    switch (msg.t) {
      // ---- conversations
      case 'history': {
        need('read');
        const s = await sessionOf(String(msg.session || ''));
        if (!s.file) throw new Error("This session's conversation isn't on this Mac.");
        const before = Number.isInteger(msg.before) && msg.before >= 0 ? msg.before : undefined;
        // a smaller page when one is too big for a message (a few huge records)
        let page;
        for (const [budget, maxItems] of [[100_000, 160], [30_000, 40], [5_000, 4]]) {
          page = await conv.readPage(s.file, { ...(before === undefined ? {} : { before }), budget, maxItems });
          if (JSON.stringify(page.items).length <= FIT) break;
        }
        return ack({ session: s.id, items: page.items, from: page.from, to: page.to });
      }
      case 'watch': {
        need('read');
        const s = await sessionOf(String(msg.session || ''));
        if (!s.file) throw new Error("This session's conversation isn't on this Mac.");
        if (c.watch) clearInterval(c.watch.timer);
        const w = { session: s.id, file: s.file, at: Number.isInteger(msg.from) && msg.from >= 0 ? msg.from : 0, busy: false };
        w.timer = setInterval(() => watchTick(id, c, w), WATCH_MS);
        c.watch = w;
        watchTick(id, c, w);
        return ack();
      }
      case 'unwatch':
        if (c.watch) { clearInterval(c.watch.timer); c.watch = null; }
        return ack();
      case 'full': {
        need('read');
        const s = await sessionOf(String(msg.session || ''));
        if (!s.file) throw new Error("This session's conversation isn't on this Mac.");
        return ack(fitFull(await conv.readFull(s.file, msg.id, String(msg.kind || ''))));
      }
      case 'diff': {
        need('read');
        rateLimit(readLog, id, READS_PER_10MIN, 'requests');
        const dir = await projectOf(await sessionOf(String(msg.session || '')));
        if (!dir) throw new Error("Couldn't find this session's folder.");
        const r = await work.gitChanges(dir, { redact: conv.redact });
        return ack(fitDiff(r.git ? r : { ...r, folder: conv.shortPath(dir) }));
      }
      // ---- the project's files (files.js): read-only, in the project folder only
      case 'files': {
        need('read');
        rateLimit(readLog, id, READS_PER_10MIN, 'requests');
        const dir = await projectOf(await sessionOf(String(msg.session || '')));
        if (!dir) throw new Error("Couldn't find this session's folder.");
        const r = await files.list(dir, msg.path, { q: msg.q, own: OWN });
        const git = await gitStatusOf(dir);
        if (git) {
          for (const e of r.entries) Object.assign(e, files.marksOf(r.path ? `${r.path}/${e.name}` : e.name, e.type === 'dir', git.files));
          r.git = { branch: git.branch, prefix: git.prefix };
        }
        return ack(fitList(r));
      }
      case 'file': {
        need('read');
        const key = `${msg.session}\n${msg.path}`;
        // a later part: from what was read for the first, never read again
        if (msg.i) {
          const o = opened.get(id);
          const i = Number(msg.i);
          if (!o || o.key !== key || o.v !== msg.v || !Number.isInteger(i) || i < 1 || i >= o.of) throw new Error('Blip let go of this file on the Mac: open it again.');
          return ack({ i, of: o.of, v: o.v, data: o.data.subarray(i * FILE_PART, (i + 1) * FILE_PART).toString('base64') });
        }
        rateLimit(readLog, id, READS_PER_10MIN, 'requests');
        const dir = await projectOf(await sessionOf(String(msg.session || '')));
        if (!dir) throw new Error("Couldn't find this session's folder.");
        const { data = Buffer.alloc(0), ...meta } = await files.read(dir, msg.path, { redact: conv.redact, own: OWN });
        const git = await gitStatusOf(dir);
        const { st, via } = git ? files.marksOf(meta.path, false, git.files) : {};
        const of = Math.max(1, Math.ceil(data.length / FILE_PART));
        const v = crypto.randomBytes(8).toString('hex');
        const was = opened.get(id);
        if (was) clearTimeout(was.timer);
        opened.delete(id);
        if (of > 1) {
          const timer = setTimeout(() => { if (opened.get(id)?.v === v) opened.delete(id); }, OPEN_MS);
          timer.unref?.();
          opened.set(id, { key, v, data, of, timer });
        }
        return ack({ ...meta, ...(st ? { st, ...(via ? { via } : {}) } : {}), ...(git ? { git: { branch: git.branch, prefix: git.prefix } } : {}), bytes: data.length, i: 0, of, v, data: data.subarray(0, FILE_PART).toString('base64') });
      }
      case 'search': {
        need('read');
        rateLimit(readLog, id, READS_PER_10MIN, 'requests');
        const titleOf = (sid) => session(sid)?.label || '';
        return ack(await conv.search(msg.q, { titleOf }));
      }
      case 'digest': {
        rateLimit(readLog, id, READS_PER_10MIN, 'requests');
        const since = Math.max(Number(msg.since) || 0, Date.now() - 7 * 86_400_000);
        const list = snapshot().sessions.filter((x) => (x.updatedAt || 0) >= since).slice(0, 30);
        const read = cfg.conversations && check.ok;
        const out = [];
        for (const x of list) {
          const e = { id: x.id, label: x.label, project: x.project, status: x.status, result: x.result, lastDuration: x.lastDuration, updatedAt: x.updatedAt, archived: x.archived };
          if (read) {
            const s = await sessionOf(x.id).catch(() => null);
            if (s?.file) {
              const a = await conv.activity(s.file, since);
              Object.assign(e, { prompts: a.prompts, tools: a.tools, files: a.files, last: a.last.slice(0, 600), lastAt: a.lastAt });
            }
          }
          out.push(e);
        }
        return ack({ since, sessions: out, full: read });
      }

      // ---- running sessions
      case 'stop': {
        const s = await sessionOf(String(msg.session || ''));
        if (!s.status && !s.reg) throw new Error('no such session');
        if (s.reg?.kind === 'bg') {
          await work.stopBackground(claude(), s.id);
          audit('stop', { device: id, session: s.id, how: 'background' });
          return ack({ how: 'stopped' });
        }
        if (s.status === 'idle') return ack({ how: 'idle' });
        for (const [k, t] of stops) if (Date.now() - t > STOP_MS) stops.delete(k);
        stops.set(s.id, Date.now());
        // a request it's waiting on: denied, with "interrupt"
        for (const r of [...requests.values()]) {
          if (r.session === s.id) finish(r, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'Stopped from the phone.', interrupt: true } } }, `phone:${id}`);
        }
        // and, while it works, a word it reads at its next step (to an idle one, a message would start a turn)
        if (s.status === 'busy' && s.reg?.socket) {
          await postToInbox(s.id, 'Please stop now and wait: I asked from my phone. Do not start anything else until I write again.').catch(() => {});
        }
        audit('stop', { device: id, session: s.id, how: 'asked' });
        return ack({ how: 'asked' });
      }
      case 'folders':
        need('start');
        return ack({ folders: await conv.folders() });
      case 'recent': {
        need('read');
        const open = await registry();
        return ack({ recent: (await conv.recent()).map((r) => ({ ...r, open: open.has(r.session) })) });
      }
      case 'start': {
        need('start');
        const cwd = String(msg.cwd || '');
        rateLimit(startLog, id, STARTS_PER_10MIN, 'new sessions');
        if (!(await conv.folders({ maxAge: 0 })).some((f) => f.cwd === cwd)) throw new Error("Claude Code hasn't worked in that folder on this Mac.");
        needPasskey(id, 'start', cwd, msg.pk);
        const r = await work.startSession(claude(), { cwd, prompt: msg.prompt, name: msg.name, mode: msg.mode || 'ask' });
        audit('start', { device: id, cwd, mode: msg.mode || 'ask', chars: String(msg.prompt || '').length, id: r.id });
        log(`remote: started a session in ${path.basename(cwd)} from ${dev?.name || 'a phone'}`);
        return ack(r);
      }
      case 'resume': {
        need('start');
        const s = await sessionOf(String(msg.session || ''));
        if (!s.file || !s.cwd) throw new Error("Couldn't find that session's conversation on this Mac.");
        if (s.reg) throw new Error("It's still open: write to it instead.");
        // in the folder it started in: Claude Code looks for the conversation under that folder's name
        if (!(await stat(s.cwd).then((x) => x.isDirectory(), () => false))) throw new Error(`The folder it ran in (${conv.shortPath(s.cwd)}) isn't there any more.`);
        rateLimit(startLog, id, STARTS_PER_10MIN, 'new sessions');
        needPasskey(id, 'resume', s.id, msg.pk);
        const r = await work.resumeSession(claude(), { sessionId: s.id, cwd: s.cwd, mode: msg.mode || 'ask' });
        audit('resume', { device: id, session: s.id, mode: msg.mode || 'ask' });
        return ack(r);
      }
      case 'upload': {
        const sid = String(msg.session || '');
        const i = Number(msg.i);
        const of = Number(msg.of);   // how many parts (msg.n is the request's number)
        if (i === 0) {
          if (!Number.isInteger(of) || of < 1 || of > 80) throw new Error('bad picture');
          uploads.set(id, { id: String(msg.id || ''), of, parts: [], size: 0, session: sid, text: clip(String(msg.text ?? '').trim(), MAX_PROMPT) });
        }
        const up = uploads.get(id);
        if (!up || up.id !== String(msg.id || '') || i !== up.parts.length || up.session !== sid) { uploads.delete(id); throw new Error('The picture came in out of order: send it again.'); }
        const part = Buffer.from(String(msg.data || ''), 'base64');
        up.size += part.length;
        if (up.size > UPLOAD_MAX) { uploads.delete(id); throw new Error('too big (6 MB at most)'); }
        up.parts.push(part);
        if (up.parts.length < up.of) return ack({ got: up.parts.length });
        uploads.delete(id);
        rateLimit(promptLog, id, PROMPTS_PER_10MIN, 'messages');
        const file = await work.savePhoto(Buffer.concat(up.parts));
        await postToInbox(sid, `${up.text ? `${up.text}\n\n` : ''}(A picture from my phone, saved at ${file}. Read that file to see it.)`);
        phonePrompts.set(sid, Date.now());
        stops.delete(sid);
        audit('photo', { device: id, session: sid, bytes: up.size });
        return ack({ saved: true });
      }

      // ---- the buddy, settings, passkeys
      case 'visible':   // the app is on screen: it sees what happens, so no "finished" notifications
        c.visible = Boolean(msg.on);
        return ack();
      case 'screen':
        c.screen = Boolean(msg.on);
        if (c.screen) sendSealed(id, { t: 'buddy', full: true, lines: buddyLines() });
        return ack();
      case 'note': {
        rateLimit(noteLog, id, 20, 'notes');
        const title = clip(String(msg.title ?? '').replace(/\s+/g, ' ').trim(), 30);
        const text = clip(String(msg.text ?? '').trim(), 300);
        setNote(title, text);
        audit('note', { device: id, chars: title.length + text.length });
        return ack();
      }
      case 'show': {   // what the buddy shows: {mode} or {minutes, label} for the timer
        rateLimit(showLog, id, 60, 'screen changes');
        const minutes = msg.minutes === undefined ? undefined : Number(msg.minutes);
        const label = clip(String(msg.label ?? '').replace(/\s+/g, ' ').trim(), 18);
        setScreen(minutes === undefined ? { mode: String(msg.mode ?? '') } : { minutes, label });
        audit('screen', { device: id, mode: minutes === undefined ? String(msg.mode ?? '') : 'timer', minutes });
        return ack();
      }
      case 'away': {   // you're away (or back): Claude doesn't wait for you (away.js)
        if (typeof msg.on !== 'boolean') throw new Error('on must be true or false');
        audit(`away-${msg.on ? 'on' : 'off'}`, { device: id });
        setAway(msg.on, `from ${device(id)?.name || 'a phone'}`);
        return ack();
      }
      case 'prefs': {
        if (!dev) throw new Error('not paired');
        const p = prefsOf(dev);
        for (const k of ['remind', 'done', 'usage', 'digest']) if (typeof msg[k] === 'boolean') p[k] = msg[k];
        if (Array.isArray(msg.quick)) p.quick = msg.quick.map((q) => clip(String(q ?? '').replace(/\s+/g, ' ').trim(), 60)).filter(Boolean).slice(0, 3);
        dev.prefs = p;
        await save();
        c.lastState = '';
        changed();
        return ack({ prefs: p });
      }
      case 'challenge': {
        const purpose = String(msg.purpose || '');
        if (!['decide', 'start', 'resume', 'passkey'].includes(purpose)) throw new Error('bad challenge');
        return ack({ nonce: challenges.make(id, purpose, clip(String(msg.ref ?? ''), 1000)) });
      }
      case 'passkey': {
        if (!dev) throw new Error('not paired');
        if (dev.passkey) needPasskey(id, 'passkey', 'change', msg.pk);  // changing or removing it takes the one there is
        if (msg.remove) {
          dev.passkey = null;
          audit('passkey-off', { device: id });
        } else {
          const k = passkey.checkKey(msg.key || {});
          // proof that it works: the new passkey signs a nonce of ours
          if (!msg.proof || !challenges.take(id, 'passkey', 'add', msg.proof.nonce)) throw new Error('Confirm the new passkey.');
          passkey.verify(k, msg.proof, { ...passkey.siteOf(cfg.relay), challenge: passkey.challengeText('passkey', 'add', msg.proof.nonce) });
          dev.passkey = k;
          audit('passkey-on', { device: id });
        }
        await save();
        c.lastState = '';
        changed();
        onChange();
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
      if (r.trimmed) throw new Error('too much is waiting to show this one in full: answer others first, or answer it at your Mac');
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
        // as the terminal offers: approve and accept edits from here on, or approve and keep asking
        // (Claude Code's default after a plan). Nothing else: never a mode that skips permissions.
        if (msg.mode !== undefined && msg.mode !== 'acceptEdits') throw new Error('a plan can only be approved as it is, or with Accept Edits');
        if (msg.mode === 'acceptEdits') decision.updatedPermissions = [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }];
      }
      // "don't ask again": only the rules the phone showed and sent back
      if (msg.always !== undefined && msg.always !== false) {
        if (!Array.isArray(msg.always)) throw new Error('update the app to use "don\'t ask again"');
        const picked = [...new Set(msg.always.map(Number))].filter((i) => Number.isInteger(i) && r.suggestions[i]);
        if (picked.length) decision.updatedPermissions = [...(decision.updatedPermissions || []), ...picked.map((i) => r.suggestions[i])];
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
    // its tool call is done with: the same command asked again is another one (see claimPre)
    if (r.toolUseId) forgetPre(r.session, r.toolUseId);
    if (!r.res.writableEnded) {
      r.res.writeHead(200, { 'Content-Type': 'application/json' });
      r.res.end(JSON.stringify(output));
    }
    if (how !== 'desk') log(`remote: ${r.view.tool} in ${r.label}: ${output.hookSpecificOutput?.decision?.behavior || 'no decision'} (${how})`);
    if (r.pushed?.length) {
      if (online) settledPush(r, how);
      else leftovers.push({ id: r.id, session: r.session, label: r.label, pushTitle: r.pushTitle, pushed: r.pushed, how });   // said when the link is back
      noteWaiting();
    }
    if (how === 'timeout') onLapsed(r.session);
    changed();
    onChange();
    clearTimeout(r.remind);
    onSettled(r, how, output.hookSpecificOutput?.decision?.behavior || '');
  }

  // POST /hook/permission: Claude Code waits for our answer while it shows its own dialog; the
  // first answer wins. With nobody to ask we answer at once, with no decision. It's held while the
  // relay can't be reached too: the phones hear of it when the link is back.
  // info: { label, wait }, the hook's own timeout in seconds (waits.js)
  function hold(ev, req, res, info = {}) {
    const none = () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); };
    if (!usable() || !cfg.devices.length || !ev || ev.hook_event_name !== 'PermissionRequest') return none();
    if (requests.size >= MAX_HELD) { log(`remote: ${MAX_HELD} requests are waiting already: this one is answered at the Mac`); return none(); }
    // a phone asked this session to stop: its next request is denied, with "interrupt"
    const stopAt = stops.get(String(ev.session_id || ''));
    if (stopAt && Date.now() - stopAt < STOP_MS) {
      stops.delete(String(ev.session_id || ''));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'Stopped from the phone.', interrupt: true } } }));
    }
    const id = crypto.randomBytes(9).toString('base64url');
    const view = describeRequest(ev);
    const at = Date.now();
    const r = {
      id, res, view,
      session: String(ev.session_id || ''),
      label: info.label || path.basename(ev.cwd || '') || 'claude',
      input: ev.tool_input && typeof ev.tool_input === 'object' ? ev.tool_input : {},
      suggestions: Array.isArray(ev.permission_suggestions) ? ev.permission_suggestions : [],
      at,
      expires: at + holdMs(info.wait),
      // to see it answered elsewhere (see observe): the tool call it's for, and whose it is
      tool: String(ev.tool_name || ''),
      key: inputKey(ev.tool_input),
      agent: String(ev.agent_id || ''),
      toolUseId: '',
      transcript: null,
      offset: -1,
      asked: false,      // Claude Code's list said "waiting" since the request came ...
      moved: 0,          // ... and then not, this many looks in a row
    };
    r.toolUseId = claimPre(r);
    // the desk answered (or the session went away): Claude Code closes the request
    res.on('close', () => { if (requests.has(id)) finish(r, {}, 'desk'); });
    requests.set(id, r);
    settleTimer ??= setInterval(settleTick, SETTLED_MS);
    watchTranscript(r, ev);
    unattended(r, info);
    changed();
    onChange();
    notify(r);
    r.remind = setTimeout(remind, REMIND_MS, r);
  }

  // `claude -p` and programs that drive Claude Code: there may be no dialog at the Mac, and nothing
  // goes on until this is settled (measured: `claude -p` waits for the hook). They get the ten
  // minutes they always had, so a script nobody is watching doesn't hang all night.
  async function unattended(r, info) {
    const who = (await registry({ maxAge: 0 }).catch(() => new Map())).get(r.session);
    if (!who || isOpenSession(who) || !requests.has(r.id)) return;
    if (!online) return finish(r, {}, 'no phone to ask');
    r.expires = r.at + holdMs(info.wait, { unattended: true });
    changed();
  }

  // ---------------------------------------------------------------- answered elsewhere
  // In the terminal, an answer at the desk makes Claude Code close the hook's connection, and the
  // request goes at once (res.on('close') above). The VS Code extension and the desktop app leave
  // it open until the hook's timeout (measured: plans and questions answered at the Mac stayed on
  // the phone for ten minutes). So the bridge also watches what Claude Code does next:
  //   - the request names no tool call, but the PreToolUse just before it does (tool_use_id), with
  //     the same tool and input: that links them, whichever of the two arrives first;
  //   - approved: PostToolUse (or PostToolUseFailure) for that tool call;
  //   - denied: no hook says so, but the transcript gets the tool call's result, an error;
  //   - the turn ending, or a new prompt, settles whatever the session was asking;
  //   - and Claude Code's own list of sessions says "waiting" while a dialog is open: once it has
  //     said so and then says otherwise, twice in a row, the dialog is gone.
  // A wrong guess costs only the phone's card: the hook answers "no decision", and Claude Code's
  // own dialog carries on.

  const inputKey = (input) => { try { return crypto.createHash('sha256').update(JSON.stringify(input ?? {})).digest('base64'); } catch { return ''; } };
  const recentPre = new Map();   // session id -> [{ id, tool, key, at }], its latest PreToolUse events
  let settleTimer = null;

  function claimPre(r) {
    const list = recentPre.get(r.session) || [];
    const taken = new Set([...requests.values()].map((x) => x.toolUseId).filter(Boolean));
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i];
      if (p.tool === r.tool && p.key === r.key && !taken.has(p.id)) return p.id;
    }
    return '';
  }

  // The same command can be asked about again and again, and its PreToolUse may come after the
  // request: a tool call that's over must not be taken for the new one
  function forgetPre(sid, tuid) {
    const list = recentPre.get(sid);
    if (list) recentPre.set(sid, list.filter((x) => x.id !== tuid));
  }

  // Every hook event, from server.js
  function observe(ev) {
    if (!ev || typeof ev !== 'object') return;
    const sid = String(ev.session_id || '');
    const name = ev.hook_event_name;
    const tuid = typeof ev.tool_use_id === 'string' ? ev.tool_use_id : '';
    if (name === 'PreToolUse' && tuid) {
      const p = { id: tuid, tool: String(ev.tool_name || ''), key: inputKey(ev.tool_input), at: Date.now() };
      // the async reporting hook can come after the request it belongs to
      const r = [...requests.values()].find((x) => x.session === sid && !x.toolUseId && x.tool === p.tool && x.key === p.key);
      if (r) r.toolUseId = p.id;
      const list = (recentPre.get(sid) || []).filter((x) => p.at - x.at < 15 * 60_000).slice(-15);
      list.push(p);
      recentPre.set(sid, list);
      return;
    }
    if ((name === 'PostToolUse' || name === 'PostToolUseFailure') && tuid) {
      for (const r of [...requests.values()]) if (r.session === sid && r.toolUseId === tuid) finish(r, {}, 'answered at the Mac');
      forgetPre(sid, tuid);
      return;
    }
    // the session moved on: what it asked was answered (a subagent's own requests only when it ends)
    const main = !ev.agent_id;
    if ((main && ['UserPromptSubmit', 'Stop', 'StopFailure'].includes(name)) || name === 'SessionEnd') {
      for (const r of [...requests.values()]) {
        if (r.session !== sid || (name !== 'SessionEnd' && r.agent)) continue;
        // the reporting hooks are async: the prompt that led to this request can be reported after it
        if (name === 'UserPromptSubmit' && Date.now() - r.at < PROMPT_GRACE_MS) continue;
        finish(r, {}, 'answered at the Mac');
      }
    }
    if (name === 'SubagentStop' && ev.agent_id) {
      for (const r of [...requests.values()]) if (r.session === sid && r.agent === String(ev.agent_id)) finish(r, {}, 'answered at the Mac');
    }
    if (name === 'SessionEnd') recentPre.delete(sid);
  }

  // The transcript, from where it ended when the request came: a result for the tool call means
  // it was answered (a denial has no hook of its own). Only tool call IDs are looked at.
  async function watchTranscript(r, ev) {
    const file = await conv.transcriptFor(r.session, { known: typeof ev.transcript_path === 'string' ? ev.transcript_path : null, cwd: ev.cwd || '' }).catch(() => null);
    if (!file || !requests.has(r.id)) return;
    try { r.offset = (await stat(file)).size; } catch { return; }
    r.transcript = file;
  }

  let looks = 0;
  async function settleTick() {
    if (!requests.size) { clearInterval(settleTimer); settleTimer = null; return; }
    // by the clock on the wall, which goes on while the Mac sleeps: what the phone shows and what
    // the bridge does agree after a night with the lid closed
    for (const r of [...requests.values()]) if (Date.now() >= r.expires) finish(r, {}, 'timeout');
    if (++looks % LIST_EVERY === 0) {
      const list = await registry().catch(() => new Map());
      for (const r of [...requests.values()]) {
        const status = r.agent ? '' : list.get(r.session)?.status;
        if (status === 'waiting') { r.asked = true; r.moved = 0; } else if (status && r.asked && ++r.moved >= 2) finish(r, {}, 'answered at the Mac');
      }
    }
    for (const r of [...requests.values()].filter((x) => x.transcript && x.offset >= 0)) {
      if (!r.toolUseId || r.reading) continue;
      r.reading = true;
      try {
        if (await answeredIn(r)) finish(r, {}, 'answered at the Mac');
      } catch { /* the file moved: the other signs still work */ } finally { r.reading = false; }
    }
  }

  async function answeredIn(r) {
    const size = (await stat(r.transcript)).size;
    if (size <= r.offset) return false;
    const fh = await open(r.transcript, 'r');
    let text;
    try {
      const len = Math.min(size - r.offset, 4 * 1024 * 1024);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, r.offset);
      text = buf.toString('utf8');
    } finally { await fh.close(); }
    const end = text.lastIndexOf('\n');
    if (end < 0) return false;            // half a line: next time
    r.offset += Buffer.byteLength(text.slice(0, end + 1));
    const needle = `"tool_use_id":"${r.toolUseId}"`;
    for (const line of text.slice(0, end).split('\n')) {
      if (!line.includes(needle)) continue;
      try {
        const j = JSON.parse(line);
        const content = Array.isArray(j?.message?.content) ? j.message.content : [];
        if (content.some((c) => c?.type === 'tool_result' && c.tool_use_id === r.toolUseId)) return true;
      } catch { /* not a whole record */ }
    }
    return false;
  }

  // The notification for a request that's settled, on the phones that got one and aren't looking
  // at the app (which tidies its own): replaced, quietly, by what happened. A push must show
  // something, so it isn't simply taken away; the app closes these the next time it's open.
  function settledPush(r, how) {
    if (!r.pushed?.length || !online) return;
    const by = how.startsWith('phone:') ? how.slice(6) : '';
    const targets = cfg.devices.filter((d) => r.pushed.includes(d.id) && d.push?.web && d.id !== by
      && !(channels.get(d.id)?.ready && channels.get(d.id).visible && phonesOnline.has(d.id)));
    const body = how === 'timeout' ? 'The phone can no longer answer this one: answer it at your Mac.'
      : how === 'restart' ? 'Blip started again, so the phone can no longer answer this one. If Claude is still asking, answer it at your Mac.'
      : how === 'off' ? 'Phone access was turned off. If Claude is still asking, answer it at your Mac.'
      : how === 'away' ? 'Away mode is on: Claude was told to carry on without it.'
      : by ? 'Answered on another phone.' : 'Answered at your Mac.';
    pushTo(targets, () => ({ v: 2, id: r.id, session: r.session, kind: 'settled', exp: Date.now() + 12 * 3600_000, title: r.pushTitle || r.label, body, mac: macName() }));
  }

  // What phones were told is waiting, kept on disk while it is: if the bridge stops, its requests are
  // gone (Claude Code's connection went with it, and it doesn't ask twice), but the notifications on
  // the phones would still offer to answer them. The next start says so (settleLeftovers), and so does
  // the next connection for what was settled while the relay couldn't be reached.
  let writingWaiting = Promise.resolve();
  function noteWaiting() {
    writingWaiting = writingWaiting.then(async () => {
      const list = [...requests.values()].filter((r) => r.pushed?.length)
        .map((r) => ({ id: r.id, session: r.session, label: r.label, pushTitle: r.pushTitle, pushed: r.pushed }));
      if (list.length || leftovers.length) await writeWhole(WAITING, JSON.stringify([...leftovers, ...list]), { mode: 0o600 });
      else await rm(WAITING, { force: true });
    }).catch((e) => log(`remote: couldn't note what's waiting (${e.message})`));
  }

  let leftovers = [];
  try { leftovers = JSON.parse(await readFile(WAITING, 'utf8')).filter((r) => r && typeof r.id === 'string' && Array.isArray(r.pushed)).slice(-MAX_HELD); } catch { /* none */ }
  function settleLeftovers() {
    if (!leftovers.length) return;
    const list = leftovers;
    leftovers = [];
    for (const r of list) settledPush(r, r.how || 'restart');
    noteWaiting();
  }

  const publicRequest = (r) => ({
    id: r.id, session: r.session, label: r.label, at: r.at, expiresAt: r.expires,
    canAlways: r.suggestions.length > 0, always: r.suggestions.map((x, i) => ({ i, text: describeSuggestion(x) })),
    ...r.view,
  });

  // The waiting requests for one message to a phone, which must stay under the relay's limit for a
  // frame (256 KB, or the relay closes the link). Over hours they can add up: the oldest come whole,
  // and the ones past what fits come with their start only, marked as cut. A command, a question or
  // a plan cut like that can't be allowed from the phone (decide); as others are answered, it comes
  // whole.
  function publicRequests() {
    let left = REQUESTS_FIT;
    const bytes = (o) => Buffer.byteLength(JSON.stringify(o));
    return [...requests.values()].map((r) => {
      let q = publicRequest(r);
      let size = bytes(q);
      r.trimmed = false;
      if (size > left) {
        const short = (v) => (typeof v === 'string' && v.length > 300 ? `${v.slice(0, 300)}…` : v);
        r.trimmed = q.kind !== 'permission' || String(q.command || '').length > 300;
        q = { ...q, command: short(q.command), preview: short(q.preview), plan: short(q.plan), file: short(q.file), cut: true, commandCut: Boolean(q.commandCut || r.trimmed), trimmed: r.trimmed, always: [], canAlways: false };
        if (q.kind === 'question') q.questions = (q.questions || []).map((x) => ({ question: short(x.question), header: x.header, multiSelect: x.multiSelect, options: [] }));
        size = bytes(q);
      }
      left -= size;
      return q;
    });
  }

  // ---------------------------------------------------------------- push notifications
  // The relay sends them: through Apple for the iPhone app (the relay holds Apple's key), by Web Push
  // for the web app. For each phone it gets a blob sealed with a key only that phone and this Mac
  // know; the iPhone app's notification extension, or the web app's service worker, opens it to
  // show the real text.

  // still: the reminder's extra line (see remind)
  function notify(r, { targets = cfg.devices.filter((d) => d.push?.token || d.push?.web), still = '' } = {}) {
    if (!targets.length || !online) return;
    const v = r.view;
    const body = v.kind === 'question' ? (v.questions?.[0]?.question || 'Claude has a question')
      : v.kind === 'plan' ? 'The plan is ready for you'
        : v.command || v.file || v.title;
    // Allow straight from the notification only when it shows the whole thing, and it isn't risky
    // (for files and other tools the body is only a name, so those open the app)
    const quick = v.kind === 'permission' && ['Bash', 'WebFetch', 'WebSearch'].includes(v.tool) && !v.risky && !v.cut
      && body.length <= 300 && body.split('\n').length <= 6;
    // everything the phone acts on comes from inside the seal: the relay can't swap the request,
    // its kind or its buttons, and an old notification runs out with the request
    const content = {
      v: 2, id: r.id, session: r.session, kind: v.kind, risky: v.risky, quick, exp: r.expires,
      title: `${r.label} · ${v.title}`, body: clip(body, 300), mac: macName(),
      ...(still ? { still } : {}),
    };
    r.pushed = [...new Set([...(r.pushed || []), ...targets.map((d) => d.id)])];
    r.pushTitle = content.title;
    const items = targets.map((d) => {
      // a phone with a passkey allows only in the app, where it can sign
      const x = e2e.sealPush(e2e.pushKey(mac, e2e.unb64u(d.pub)), d.passkey ? { ...content, quick: false } : content);
      return d.push.web ? { web: d.push.web, x } : { token: d.push.token, env: d.push.env, x };
    });
    relaySend({ to: 'relay', t: 'push', items });
    noteWaiting();
  }

  // Nobody has answered for a quarter of an hour: the phone hears of it once more. It is the first
  // notification again, sealed the same way, with the same id, text and buttons, so it takes the
  // first one's place; plus one line after the request (`still`). Only to the web app, not to a phone
  // that has Blip on its screen or turned reminders off, and once for all a session asks at a time.
  function remind(r) {
    if (!requests.has(r.id)) return;
    if (!online) { r.remind = setTimeout(remind, Math.min(REMIND_MS, 60_000), r); return; }   // once the relay is back
    if ([...requests.values()].some((x) => x.session === r.session && x.reminded)) return;
    const targets = webPhones('remind').filter((d) => !(channels.get(d.id)?.ready && channels.get(d.id).visible && phonesOnline.has(d.id)));
    if (!targets.length) return;
    r.reminded = true;
    notify(r, { targets, still: `Still waiting, ${ago(Date.now() - r.at)} now. ${REMINDERS[crypto.randomInt(REMINDERS.length)]}` });
  }

  // Notifications to the web app only: the iPhone app doesn't know these kinds
  function pushTo(targets, contentOf) {
    if (!online || !targets.length) return;
    const items = targets.map((d) => ({ web: d.push.web, x: e2e.sealPush(e2e.pushKey(mac, e2e.unb64u(d.pub)), contentOf(d)) }));
    relaySend({ to: 'relay', t: 'push', items });
  }
  const webPhones = (pref) => cfg.devices.filter((d) => d.push?.web && prefsOf(d)[pref]);
  const ago = (ms) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : ms < 5_400_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);

  // A turn ended (server.js, on Stop). A phone hears of it when the turn was long, or when that phone
  // started it, unless the app is on its screen right now.
  function turnDone({ session: sid, label, duration = 0, error = false }) {
    stops.delete(sid);
    const asked = phonePrompts.get(sid);
    const fromPhone = Boolean(asked) && Date.now() - asked <= duration + 15_000;
    phonePrompts.delete(sid);
    if (!online || !(duration >= DONE_AFTER_MS || fromPhone)) return;
    const targets = webPhones('done').filter((d) => !(channels.get(d.id)?.ready && channels.get(d.id).visible && phonesOnline.has(d.id)));
    if (!targets.length) return;
    (async () => {
      let body = error ? 'It stopped with an error.' : `Finished after ${ago(duration)}.`;
      if (cfg.conversations && check.ok) {
        const s = await sessionOf(sid).catch(() => null);
        const reply = s?.file ? await conv.lastReply(s.file) : '';
        if (reply) body = reply.replace(/\s+/g, ' ');
      }
      const inbox = Boolean((await registry()).get(sid)?.socket);
      pushTo(targets, (d) => ({
        v: 2, id: `done.${crypto.randomBytes(6).toString('base64url')}`, session: sid, kind: 'done', exp: Date.now() + 12 * 3600_000,
        title: `${label} · ${error ? 'error' : 'finished'}`, body: clip(body, 240), mac: macName(), replies: inbox && !d.passkey ? prefsOf(d).quick : [],
      }));
    })().catch((e) => log(`remote: no "finished" notification (${e.message})`));
  }

  // A plan limit at 90%: once per limit and reset
  function watchUsage() {
    if (!online) return;
    for (const l of snapshot().usage || []) {
      const key = `${l.name}|${l.resetsAt}`;
      if (!(l.used >= 90) || cfg.usageAlerted?.[l.name] === key) continue;
      cfg.usageAlerted = { ...(cfg.usageAlerted || {}), [l.name]: key };
      save().catch(() => {});
      const resets = l.resetsAt ? new Date(l.resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      pushTo(webPhones('usage'), () => ({
        v: 2, id: `usage.${crypto.randomBytes(6).toString('base64url')}`, kind: 'usage', exp: Date.now() + 6 * 3600_000,
        title: `${l.label} at ${Math.round(l.used)}%`, body: resets ? `It resets at ${resets}.` : 'Almost at the limit.', mac: macName(),
      }));
    }
  }

  // At 8 in the morning, if the sessions did anything overnight: what happened, in one line
  function morning() {
    const now = new Date();
    const day = now.toDateString();
    if (!online || now.getHours() < 8 || now.getHours() >= 11 || cfg.digestDay === day) return;
    cfg.digestDay = day;
    save().catch(() => {});
    const since = Date.now() - 12 * 3600_000;
    const list = snapshot().sessions.filter((x) => (x.updatedAt || 0) >= since);
    if (!list.length) return;
    const n = (k, one, many) => (k === 1 ? one : `${k} ${many}`);
    const done = list.filter((x) => x.result === 'done').length;
    const failed = list.filter((x) => x.result === 'error').length;
    const waiting = list.filter((x) => x.status === 'waiting').length;
    const parts = [
      done && `${n(done, 'one session', 'sessions')} finished`,
      failed && (failed === 1 ? 'one stopped with an error' : `${failed} stopped with errors`),
      waiting && `${n(waiting, 'one needs', 'need')} you`,
    ].filter(Boolean);
    pushTo(webPhones('digest'), () => ({
      v: 2, id: `digest.${day}`, kind: 'digest', exp: Date.now() + 8 * 3600_000, since,
      title: 'While you were away', body: parts.length ? `${parts.join(', ')}.` : `${n(list.length, 'One session', 'sessions')} worked.`, mac: macName(),
    }));
  }
  const alarms = setInterval(() => { watchUsage(); morning(); }, 60_000);
  alarms.unref?.();

  // The buddy's lines (server.js's send), for phones that show its screen: they run the firmware too
  let buddyQueue = [];
  let buddyTimer = null;
  function buddyLine(line) {
    if (!online || !line || line.length > 6000) return;
    if (![...channels.values()].some((c) => c.ready && c.screen)) return;
    if (/^\{"cmd":"(mirror|status|led)"/.test(line)) return;
    buddyQueue.push(line.trim());
    if (buddyQueue.length > 40) buddyQueue = buddyQueue.slice(-40);
    if (!buddyTimer) {
      buddyTimer = setTimeout(() => {
        buddyTimer = null;
        const lines = buddyQueue;
        buddyQueue = [];
        for (const [id, c] of channels) if (c.ready && c.screen) sendSealed(id, { t: 'buddy', lines });
      }, 150);
    }
  }

  // The PreToolUse hook that waits (install-hooks.js --stop-hook): a session a phone asked to stop
  // stops before its next step
  // The stop hook's question: should this session stop here? (true once, after a phone asked).
  // The hook itself turns a yes into Claude Code's answer (install-hooks.js), so nothing answering
  // on the bridge's port can make it allow or change a tool call.
  function pretool(ev) {
    const sid = String(ev?.session_id || '');
    const at = stops.get(sid);
    if (!at || Date.now() - at > STOP_MS) return false;
    stops.delete(sid);
    audit('stopped', { session: sid });
    log('remote: stopped a session before its next step, as a phone asked');
    return true;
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
      return { ...s, inbox: Boolean(r?.socket), surface: r?.kind === 'bg' ? 'background' : surfaceOf(r?.entrypoint), bg: r?.kind === 'bg' };
    });
    const dev = device(id);
    const features = {
      conversations: cfg.conversations && check.ok,
      start: cfg.startSessions && check.ok,
      held: (cfg.conversations || cfg.startSessions) && !check.ok,   // on, but the relay's app isn't the expected one
      awake: cfg.keepAwake,
    };
    const you = { passkey: dev?.passkey ? { id: dev.passkey.id } : null, prefs: prefsOf(dev) };
    const body = { mac: macName(), sessions, requests: publicRequests(), today: snap.today, usage: snap.usage, away: snap.away || null, screen: snap.screen || null, features, you };
    const key = JSON.stringify(body);
    if (!force && key === c.lastState) return;
    c.lastState = key;
    sendSealed(id, { t: 'state', now: Date.now(), ...body });
  }

  // ---------------------------------------------------------------- local API (the app and the panel)

  function status() {
    const wait = waitingPhone();
    return {
      enabled: cfg.enabled,
      relay: cfg.relay,
      online,
      error: cfg.enabled ? lastError : '',
      name: macName(),
      pairing: pairing && Date.now() < pairing.expires ? { expiresAt: pairing.expires } : null,
      // a phone that waits for a yes here (approveDevice, or removeDevice for a no)
      pending: wait ? [{ id: wait.id, name: wait.name, code: codeOf(wait.pub), at: wait.at, expiresAt: wait.expires, online: phonesOnline.has(wait.id) }] : [],
      devices: cfg.devices.map((d) => ({
        id: d.id, name: d.name, addedAt: d.addedAt, lastSeen: d.lastSeen, online: phonesOnline.has(d.id), push: Boolean(d.push), web: Boolean(d.push?.web),
        code: codeOf(d.pub), passkey: Boolean(d.passkey),
      })),
      waiting: requests.size,
      conversations: Boolean(cfg.conversations),
      startSessions: Boolean(cfg.startSessions),
      keepAwake: Boolean(cfg.keepAwake),
      // does the relay serve the web app this Mac expects (relay-check.js)
      check: { ok: check.ok, error: check.error || '', changed: [...(check.changed || []), ...(check.missing || [])].slice(0, 10), at: check.at || 0 },
    };
  }

  async function configure({ enabled, relay, name, conversations, startSessions, keepAwake } = {}) {
    if (relay !== undefined) {
      // wrangler prints https://…; the same address with wss:// is the WebSocket
      const r = String(relay).trim().replace(/^http(s?):\/\//i, 'ws$1://').replace(/\/+$/, '');
      if (r && !/^wss?:\/\/[^\s/]+$/.test(r)) throw new Error('the relay address must start with wss:// (or https://), with no path');
      if (r !== cfg.relay) { pairing = null; turnAway('off'); disconnect(); cfg.relay = r; }
    }
    if (name !== undefined) cfg.name = clip(String(name).trim(), 60);
    for (const [k, v] of Object.entries({ conversations, startSessions, keepAwake })) {
      if (v === undefined || Boolean(v) === Boolean(cfg[k])) continue;
      cfg[k] = Boolean(v);
      audit(`${k}-${cfg[k] ? 'on' : 'off'}`);
      log(`remote: ${{ conversations: 'conversations on phones', startSessions: 'starting sessions from phones', keepAwake: 'keeping the Mac awake while agents work' }[k]} ${cfg[k] ? 'on' : 'off'}`);
      if (k === 'conversations' && !cfg[k]) for (const c of channels.values()) if (c.watch) { clearInterval(c.watch.timer); c.watch = null; }
      for (const c of channels.values()) c.lastState = '';
      changed();
    }
    if (enabled !== undefined) {
      cfg.enabled = Boolean(enabled);
      audit(cfg.enabled ? 'on' : 'off');
      if (!cfg.enabled) {
        pairing = null;
        turnAway('off');
        for (const r of [...requests.values()]) finish(r, {}, 'off');   // while the link is up, to tell the phones
        disconnect();
      }
    }
    await save();
    connect();
    onChange();
    return status();
  }

  // Away mode turned on: whatever is waiting on a phone gets away mode's answer now
  function answerAll(answerFor, how) {
    for (const r of [...requests.values()]) finish(r, answerFor(r), how);
  }

  function openPairing() {
    if (!cfg.enabled) throw new Error('turn remote control on first');
    if (!cfg.relay) throw new Error('set the relay address first');
    turnAway('replaced');   // a phone still waiting came with an older code: the new one is for another try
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

  // Forgets a phone, or says no to the one that waits
  async function removeDevice(id) {
    if (waitingPhone()?.id === id) return turnAway('refused');
    const before = cfg.devices.length;
    cfg.devices = cfg.devices.filter((d) => d.id !== id);
    if (cfg.devices.length === before) throw new Error('no such device');
    lateKeys.delete(id);
    clearTimeout(opened.get(id)?.timer);
    opened.delete(id);
    if (channels.has(id)) { toPhone(id, { t: 'err', code: 'removed' }); channels.delete(id); }
    relaySend({ to: 'relay', t: 'block', id });  // and the relay won't let it in under that name again
    audit('removed', { device: id });
    await save();
    onChange();
  }

  connect();
  return { status, configure, openPairing, closePairing, approveDevice, removeDevice, hold, observe, changed, pending: () => requests.size, holds: (sid) => [...requests.values()].some((r) => r.session === sid), turnDone, buddyLine, pretool, answerAll, recheck: runCheck, keepAwake: () => Boolean(cfg.keepAwake) };
}
