// Blip bridge
//
//   * receives Claude Code hook events at POST /hook, and keeps track of the sessions
//   * serves the control panel at http://127.0.0.1:7337 and the state the menu bar app shows
//   * if a Blip (Arduino Nano ESP32 on USB) is plugged in, keeps it up to date with
//     newline-delimited JSON. The hardware is optional: without it, nothing here touches a serial port
//     once a look at the USB ports has found none.
//   * runs the buddy's firmware itself, compiled to WebAssembly (virtual.js), so the app and the panel
//     show the buddy's screen whether one is plugged in or not
//   * if you turn it on, lets your phone answer Claude and send it messages, through a relay and end
//     to end encrypted (remote.js)
//
// Run: npm start   (from this folder)
// Env: BUDDY_PORT (http port), BUDDY_STATE_FILE (settings file),
//      BUDDY_DEVICE=off (never look for the hardware), BUDDY_SERIAL (the buddy's serial port, instead of looking for it),
//      BUDDY_RELAY (the phone relay's address, until one is set in the app or the panel)

import http from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, mkdir, open as openFile, stat, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUsage, pace } from './usage.js';
import { createPlanRefresh } from './plan-refresh.js';
import { createVirtualBuddy } from './virtual.js';
import { createRemote } from './remote.js';
import * as control from './control.js';
import { writeWhole } from './write-file.js';
import { claudeSessions, isOpenSession } from './claude-sessions.js';
import { createKeepAwake } from './workspace.js';
import { awayAnswer, kindOf, nudge } from './away.js';
import { STAGES, ask, createMeter, isFor, meterLine, newAsk, settle, take } from './patience.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTTP_PORT = Number(process.env.BUDDY_PORT || 7337);
const HOST = '127.0.0.1';
const STATE_FILE = process.env.BUDDY_STATE_FILE || path.join(HERE, '.state.json');
const NANO_ESP32 = { vendorId: '2341', productId: '0070' };
const HARDWARE_OFF = /^(off|0|false|no)$/i.test(process.env.BUDDY_DEVICE || '');  // BUDDY_DEVICE=off
const HANDSHAKE_MS = 3000;                 // a port that hasn't said it is a buddy by then is not one
const MODES = ['auto', 'claude', 'sessions', 'clock', 'message', 'stats', 'usage', 'timer'];
const SIMULATIONS = ['sleep', 'idle', 'busy', 'waiting'];
const STALE_BUSY_MS = 10 * 60_000;        // Stop doesn't fire on Esc: stop showing "working" after 10 min of silence (see stillGoing)
const FORGET_SESSION_MS = 3 * 60 * 60_000; // drop sessions we haven't heard from in 3 h
const ARCHIVE_AFTER_MS = 12 * 60 * 60_000; // an open session quiet this long goes to the archive (see isArchived)
const FOLLOW_HOLD_MS = 20_000;             // "follow" stays on a session this long after its turn ends, for the summary
const TIMER_AFTERGLOW_MS = 8000;           // the buddy celebrates the end of a timer this long
const MIRROR_FPS = 20;                     // screen mirror frame rate while someone watches /api/screen
const MAX_DEVICE_SESSIONS = 6;             // pips that fit in the buddy's strip
const LOOK_MS = 5000;                      // the waiting meter is brought up to date this often, and Claude Code's list read while someone waits

const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
const bootAt = Date.now();

// ------------------------------------------------------------------ settings (persisted)

const settings = {
  mode: 'auto',
  message: { title: 'hello', text: 'Hi from Blip!' },
  brightness: 255,
  led: 128,
  focus: null,          // null = follow the active session, or { id, project, at } = the session you picked
  showPrompts: true,    // show your prompt text on the buddy, in the popover and in the panel
  timer: null,          // { endsAt, total (s), label, backTo (mode) } while a countdown runs
  hardware: true,       // look for a buddy on USB (false: never touch a serial port)
  usageRefresh: true,   // ask Claude Code for fresh plan figures now and then (plan-refresh.js)
  away: null,           // { since } while you're away: Claude gets a "no" and a note, not a dialog (away.js)
  buddy: null,          // { fw, at } once a buddy has connected and said hello: this Mac has one
  today: null,          // today's counters, so they survive a restart
  answers: [],          // how long your last answers took, ms (patience.js)
};

try {
  Object.assign(settings, JSON.parse(await readFile(STATE_FILE, 'utf8')));
} catch { /* first run */ }
if (!MODES.includes(settings.mode)) settings.mode = 'auto';

let saveTimer = null;
let saveDue = Infinity;
function saveSettings(delay = 500) {
  const due = Date.now() + delay;
  if (saveTimer && saveDue <= due) return;  // a save is already on its way, soon enough
  clearTimeout(saveTimer);
  saveDue = due;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveDue = Infinity;
    mkdir(path.dirname(STATE_FILE), { recursive: true })
      .then(() => writeWhole(STATE_FILE, JSON.stringify({ ...settings, today: { ...today, waitMs: Math.round(meter.ms()) }, answers: meter.answers() }, null, 2))).catch(() => {});
  }, delay);
}

// ------------------------------------------------------------------ Claude state

// session_id -> session (see newSession). In demo mode ("Try the faces") `demo` stands in for it.
const sessions = new Map();
const entries = [];         // recent activity, newest first: { at, text }
const today = { key: dayKey(), prompts: 0, tools: 0, workMs: 0, hours: new Array(24).fill(0) };
if (settings.today?.key === today.key) {
  const { waitMs: _meter, ...saved } = settings.today;
  Object.assign(today, saved, { hours: (settings.today.hours || []).concat(new Array(24).fill(0)).slice(0, 24) });
}
const meter = createMeter({ waitMs: settings.today?.key === today.key ? settings.today.waitMs : 0, answers: settings.answers });
let simulate = null;        // null = live, or one of SIMULATIONS
let demo = new Map();       // the pretend sessions while simulate is set
let demoPin = null;         // a session picked while in demo mode (never saved)
let followId = null;        // the session "follow" is on
let lastHookAt = 0;
let doneAt = 0;             // last "done" celebration, so the app and panel can celebrate too
let remote = null;          // remote control (remote.js), once it has loaded

function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function rollDay() {
  const k = dayKey();
  if (k !== today.key) Object.assign(today, { key: k, prompts: 0, tools: 0, workMs: 0, hours: new Array(24).fill(0) });
}

const hhmm = (t) => new Date(t).toTimeString().slice(0, 5);
const world = () => (simulate ? demo : sessions);

// The display font is ASCII-only, so flatten everything we send.
function ascii(s, max, keepNewlines = false) {
  let out = String(s ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/…/g, '...').replace(/[–—]/g, '-');
  out = keepNewlines ? out.replace(/[^\S\n]+/g, ' ') : out.replace(/\s+/g, ' ');
  out = out.replace(/[^\x20-\x7e\n]/g, '?').trim();
  return max && out.length > max ? out.slice(0, max - 3) + '...' : out;
}

const clip = (s, max) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};

// One line for the activity list and the legacy "msg".
function toolSummary(name = 'tool', input = {}) {
  const base = (p) => path.basename(String(p || ''));
  switch (name) {
    case 'Bash': return `$ ${String(input.command || '').split('\n')[0]}`;
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit':
      return `${name} ${base(input.file_path)}`;
    case 'NotebookEdit': return `${name} ${base(input.notebook_path)}`;
    case 'Grep': case 'Glob': return `${name} ${input.pattern || ''}`;
    case 'WebFetch': try { return `fetch ${new URL(input.url).hostname}`; } catch { return 'fetch'; }
    case 'WebSearch': return `search ${input.query || ''}`;
    case 'Task': case 'Agent': return `agent: ${input.description || input.subagent_type || ''}`;
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return 'updating todos';
    case 'AskUserQuestion': return `asks: ${firstQuestion(input)}`;
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return mcp ? `${mcp[1]}: ${mcp[2]}` : name;
}

const firstQuestion = (input) => String(input?.questions?.[0]?.question || input?.question || 'a question');

// The same thing as a verb, an object and an icon: how the buddy and the app show an action.
// Icons: run edit read find web agent todo think mcp (drawn in the firmware).
function toolAction(name = 'tool', input = {}) {
  const base = (p) => path.basename(String(p || ''));
  const act = (verb, obj, icon) => ({ verb, obj: clip(obj, 200), icon });
  switch (name) {
    case 'Bash': return act('Run', String(input.command || '').split('\n')[0], 'run');
    case 'Read': return act('Read', base(input.file_path), 'read');
    case 'Write': return act('Write', base(input.file_path), 'edit');
    case 'Edit': case 'MultiEdit': return act('Edit', base(input.file_path), 'edit');
    case 'NotebookEdit': return act('Edit', base(input.notebook_path), 'edit');
    case 'Grep': return act('Search', input.pattern || '', 'find');
    case 'Glob': return act('Find', input.pattern || '', 'find');
    case 'ToolSearch': return act('Find', input.query || 'tools', 'find');
    case 'WebFetch': try { return act('Fetch', new URL(input.url).hostname, 'web'); } catch { return act('Fetch', '', 'web'); }
    case 'WebSearch': return act('Search', input.query || '', 'web');
    case 'Task': case 'Agent': return act('Agent', input.description || input.subagent_type || '', 'agent');
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': case 'TaskList': case 'TaskGet':
      return act('Plan', 'updating the todo list', 'todo');
    case 'ExitPlanMode': return act('Plan', 'the plan is ready for you', 'todo');
    case 'AskUserQuestion': return act('Answer', firstQuestion(input), 'think');
    case 'Skill': return act('Skill', input.skill || '', 'mcp');
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return mcp ? act('Tool', `${mcp[1]}: ${mcp[2]}`, 'mcp') : act('Tool', name, 'mcp');
}

const THINKING = { verb: 'Thinking', obj: '', icon: 'think' };
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

function addEntry(project, text) {
  entries.unshift({ at: Date.now(), text: `${project}: ${text}` });
  entries.length = Math.min(entries.length, 20);
}

function newSession(map, id, project) {
  // two sessions in one project: the second is "project #2" (the lowest free number, kept for life)
  const taken = new Set([...map.values()].filter((s) => s.project === project).map((s) => s.n));
  let n = 1;
  while (taken.has(n)) n++;
  const now = Date.now();
  return {
    id, project, n,
    status: 'idle',          // idle | busy | waiting
    detail: 'ready',         // one line, for lists
    verb: '', obj: '', icon: '',  // the current action (or the request, while waiting)
    prompt: '',              // your last prompt
    startedAt: now, updatedAt: now,
    since: now,              // when the current status began: the turn (busy), the request (waiting), the rest (idle)
    asks: [],                // what it is asking you now, oldest first (patience.js)
    steps: [],               // ... and its latest tool calls, to tell which of them a request is for
    turnStart: 0,            // when the turn in progress began (0 = none)
    tools: 0,                // tool calls this turn
    files: new Set(),        // files written this turn
    todos: null,             // { done, total, task } from TodoWrite / TaskCreate / TaskUpdate
    tasks: new Map(),        // TaskCreate / TaskUpdate bookkeeping
    result: null,            // how the last turn ended: 'done' | 'error'
    lastDuration: 0,         // ... and how long it took, ms
    mode: '',                // permission mode: default | plan | acceptEdits | ...
    title: '',               // Claude Code's name for the session, once it has one (see readTitle)
    titles: { ai: '', custom: '' },
    transcript: null,        // its transcript, where that name is kept
    titleAt: 0,              // how far into the transcript readTitle has looked, bytes
    titleBusy: false,
    answeredAt: 0,           // when you last answered it
  };
}

// ------------------------------------------------------------------ sessions Claude Code says are open
// Hooks say what a session does, but a session only appears with its first hook: after the bridge
// restarts, one that sits quietly (waiting for your next prompt) would stay missing. Claude Code's
// own list of open sessions (claude-sessions.js) fills that in, keeps a quiet session for as long as
// it is open, and says when one has gone without a SessionEnd (a window closed, a crash).
const OPEN_SYNC_MS = 15_000;
let openIds = null;              // ids on Claude Code's list at the last look (null: there is no list)
let openList = new Map();        // ... and what it said about them
let openAt = 0;                  // when that look was
const missing = new Map();       // id -> looks in a row it was missing from the list
const openStatus = (id) => openList.get(id)?.status;

async function syncOpenSessions() {
  const { ok, sessions: open, at } = await claudeSessions();
  if (at === openAt) return;   // the same look as last time: it doesn't count twice
  openAt = at;
  if (!ok) { openIds = null; openList = new Map(); return; }
  openList = open;
  let changed = false;
  const now = Date.now();
  for (const [id, r] of open) {
    missing.delete(id);
    const known = sessions.get(id);
    if (known && listSays(known, r, now)) changed = true;
    if (!isOpenSession(r) || known) continue;
    const s = newSession(sessions, id, path.basename(r.cwd) || 'claude');
    s.startedAt = r.startedAt || now;
    s.since = r.since || now;
    if (r.status === 'busy') {
      s.status = 'busy'; s.turnStart = s.since; s.detail = 'thinking...'; setAction(s, THINKING);
    } else if (r.status === 'waiting') {
      // it asked before this bridge started: the phones can't answer it (Claude Code asks once)
      s.status = 'waiting'; s.detail = 'waiting for you'; s.macWhy = 'restart';
    } else {
      s.detail = 'idle';
      s.updatedAt = Math.min(now, s.since);   // quiet since then, not since we looked: the archive goes by it
    }
    s.transcript = await findTranscript(id, r.cwd);
    if (!s.transcript && r.nameSource === 'user') s.title = cleanTitle(r.name);
    if (sessions.has(id)) continue;            // a hook got there while we looked
    if (s.status === 'waiting') s.asks = [newAsk(s.since)];
    sessions.set(id, s);
    readTitle(s);
    changed = true;
  }
  // gone from the list twice in a row (once could be a file being rewritten): Claude Code has exited
  if (openIds) {
    for (const id of openIds) {
      if (open.has(id)) continue;
      if (!sessions.has(id)) { missing.delete(id); continue; }   // it ended the usual way
      const n = (missing.get(id) || 0) + 1;
      missing.set(id, n);
      if (n < 2) continue;
      missing.delete(id);
      sessions.delete(id);
      if (settings.focus?.id === id) { settings.focus = null; saveSettings(); }
      changed = true;
    }
  }
  openIds = new Set([...open.keys(), ...missing.keys()]);
  if (changed) push();
}

// Claude Code's list says "waiting" while a dialog is open, and since when. That tells two things no
// hook does: that you said no at the computer, and that you said yes to a command that still runs.
// (A subagent's dialog counts only if the list has shown one since: the session can look busy all along.)
function listSays(s, r, now) {
  if (r.status === 'waiting') for (const a of s.asks) a.seen = true;
  if (s.status === 'waiting' && ['busy', 'idle'].includes(r.status)) {
    const over = take(s, (a) => r.since > a.at + 1000 && (!a.agent || a.seen));
    if (!over.length) return false;
    if (!s.asks.length) {
      if (r.status === 'idle') { endTurn(s, null, r.since); s.since = r.since; s.detail = 'idle'; } else goOn(s, r.since);
    }
    answered(s, over, r.since);
    return true;
  }
  // we thought it was answered, and it wasn't (tools that ran at the same time can look like that)
  if (s.status === 'busy' && r.status === 'waiting' && now - Math.max(s.updatedAt, s.answeredAt) > LOOK_MS) {
    s.asks = [newAsk(r.since)];
    showAsk(s);
    return true;
  }
  return false;
}

// A session's transcript: ~/.claude/projects/<its folder, with every other character a dash>/<id>.jsonl,
// or wherever that id turns up under ~/.claude/projects.
async function findTranscript(id, cwd) {
  const name = `${id}.jsonl`;
  const exists = async (p) => { try { return (await stat(p)).isFile(); } catch { return false; } };
  if (cwd) {
    const guess = path.join(PROJECTS_DIR, cwd.replace(/[^A-Za-z0-9]/g, '-'), name);
    if (await exists(guess)) return guess;
  }
  let dirs = [];
  try { dirs = await readdir(PROJECTS_DIR); } catch { return null; }
  for (const d of dirs) if (await exists(path.join(PROJECTS_DIR, d, name))) return path.join(PROJECTS_DIR, d, name);
  return null;
}

// What a session is called: Claude Code's name for it, as soon as it has one; until then its
// project folder, and "project #2" for a second session there.
const label = (s) => s.title || (s.n > 1 ? `${s.project} #${s.n}` : s.project);

// ------------------------------------------------------------------ session names
// Claude Code names each session: it starts with the first prompt or a placeholder, and soon writes
// a name of its own ("ai-title" in the transcript), which it may change later; a name you give it
// (/rename, or the desktop app) is a "custom-title" and comes first, as in Claude Code. The bridge
// reads those two kinds of record from the transcript and nothing else, only the part written since
// it last looked (at most the last MiB), whenever the session reports and every few seconds while it
// is active. Claude Code repeats the latest name every few turns, so a look at the end finds it.
const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const TITLE_TAIL = 1024 * 1024;
const TITLE_ACTIVE_MS = 10 * 60_000;   // keep looking this long after the session last reported

// The transcript a hook names, if it is one of Claude Code's (a .jsonl under ~/.claude/projects).
function transcriptOf(ev) {
  if (typeof ev.transcript_path !== 'string' || !ev.transcript_path) return null;
  const p = path.resolve(ev.transcript_path);
  return p.endsWith('.jsonl') && p.startsWith(PROJECTS_DIR + path.sep) ? p : null;
}

const cleanTitle = (t) => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim().slice(0, 80) : '');

async function readTitle(s) {
  if (!s.transcript || s.titleBusy) return;
  s.titleBusy = true;
  let fh = null;
  try {
    const { size } = await stat(s.transcript);
    if (size < s.titleAt) s.titleAt = 0;   // not the file it was
    if (size === s.titleAt) return;
    const from = Math.max(s.titleAt, size - TITLE_TAIL);
    const buf = Buffer.alloc(size - from);
    fh = await openFile(s.transcript, 'r');
    const { bytesRead } = await fh.read(buf, 0, buf.length, from);
    const end = buf.subarray(0, bytesRead).lastIndexOf(10);  // the last complete line
    if (end < 0) return;
    // after a jump ahead, the first line is a piece of one: skip it
    const start = from > s.titleAt ? buf.indexOf(10) + 1 : 0;
    s.titleAt = from + end + 1;
    for (const line of buf.subarray(start, end).toString('utf8').split('\n')) {
      if (!line.includes('"aiTitle"') && !line.includes('"customTitle"')) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (rec?.type === 'ai-title' && cleanTitle(rec.aiTitle)) s.titles.ai = cleanTitle(rec.aiTitle);
      if (rec?.type === 'custom-title' && cleanTitle(rec.customTitle)) s.titles.custom = cleanTitle(rec.customTitle);
    }
  } catch { /* gone, or not readable: keep the name it has */
  } finally {
    s.titleBusy = false;
    await fh?.close().catch(() => {});
  }
  const title = s.titles.custom || s.titles.ai;
  if (title !== s.title && sessions.get(s.id) === s) {
    s.title = title;
    push();
  }
}

function setStatus(s, status, at = Date.now()) {
  if (s.status !== status) s.since = at;
  if (status !== 'waiting') s.macWhy = '';
  s.status = status;
}

function setAction(s, a) {
  s.verb = a.verb; s.obj = a.obj; s.icon = a.icon;
}

// What it asks is what the session shows, for as long as that's open, whatever else it reports.
function showAsk(s) {
  const a = s.asks[0];
  if (!a) return;
  s.status = 'waiting'; s.since = a.at;
  if (a.detail) s.detail = a.detail;
  if (a.action) setAction(s, a.action);
}

// It was answered: back to the turn. What it asked about runs now (no hook says so until it's done).
function goOn(s, at, denied = false) {
  if (s.status === 'waiting') { setStatus(s, 'busy', at); s.since = s.turnStart || at; }
  if (denied) { s.detail = 'thinking...'; setAction(s, THINKING); }
}

// You answered these (off the list already), at `at`: the meter counts it, and once the session asks
// nothing more, the buddy hears how long it took (it makes something of the long ones).
function answered(s, asks, at = Date.now()) {
  if (!asks.length) return;
  s.answeredAt = Date.now();
  if (settings.away) return;
  for (const a of asks) if (!a.away) meter.answered(at - a.at);
  const waited = Math.round((at - Math.min(...asks.map((a) => a.at))) / 1000);
  if (!s.asks.length && !simulate && waited > 0) send({ evt: 'answered', name: ascii(label(s), 26), waited });
}

// A turn ended (or we gave up on it): count the time, remember how it went.
function endTurn(s, result, at = Date.now()) {
  if (s.turnStart) {
    s.lastDuration = Math.max(0, at - s.turnStart);
    today.workMs += s.lastDuration;
    s.turnStart = 0;
  }
  if (result) s.result = result;
  setStatus(s, 'idle', at);
  setAction(s, { verb: '', obj: '', icon: '' });
}

function readTodos(s, name, input = {}) {
  if (name === 'TodoWrite' && Array.isArray(input.todos)) {
    const list = input.todos;
    const current = list.find((t) => t.status === 'in_progress');
    s.todos = list.length ? {
      done: list.filter((t) => t.status === 'completed').length,
      total: list.length,
      task: clip(current?.activeForm || current?.content || '', 120),
    } : null;
    return;
  }
  // TaskCreate / TaskUpdate (newer Claude Code): rebuild the same summary from single changes
  if (name === 'TaskCreate') {
    const id = String(s.tasks.size ? Math.max(...[...s.tasks.keys()].map(Number).filter(Number.isFinite), 0) + 1 : 1);
    s.tasks.set(id, { subject: input.subject || '', activeForm: input.activeForm || '', status: 'pending' });
  } else if (name === 'TaskUpdate') {
    const id = String(input.taskId ?? '');
    const t = s.tasks.get(id) || { subject: '', activeForm: '', status: 'pending' };
    if (input.status === 'deleted') s.tasks.delete(id);
    else s.tasks.set(id, { ...t, ...(input.subject ? { subject: input.subject } : {}), ...(input.activeForm ? { activeForm: input.activeForm } : {}), ...(input.status ? { status: input.status } : {}) });
  } else {
    return;
  }
  const list = [...s.tasks.values()];
  const current = list.find((t) => t.status === 'in_progress');
  s.todos = list.length ? {
    done: list.filter((t) => t.status === 'completed').length,
    total: list.length,
    task: clip(current?.activeForm || current?.subject || '', 120),
  } : null;
}

// Can a phone answer this session's approvals? Claude Code calls both of Blip's PermissionRequest
// hooks for each request, at the same moment: the async command that reports every event (/hook)
// and the HTTP hook a phone answers through (/hook/permission). Hooks installed by an older version
// lack the second, and a session keeps the hooks it started with. A request that comes only to
// /hook means it can be answered at the Mac alone: the session says so (macOnly), the phone shows it,
// and the menu offers to install the hook (approvalHook).
const APPROVAL_GRACE_MS = 4000;
const approvalSeen = new Map();   // session id -> when its last request came to /hook/permission
let saidShort = false;            // said in the log that a hook is from before requests could wait for hours
let approvalHook = null;          // null: no request since the bridge started; then, did the last one come with it

function approvalArrived(sid) {
  const now = Date.now();
  approvalSeen.set(sid, now);
  for (const [k, at] of approvalSeen) if (now - at > 3600_000) approvalSeen.delete(k);
  const s = sessions.get(sid);
  if (s) s.macWhy = '';
  if (approvalHook !== true || s?.macOnly) {
    approvalHook = true;
    if (s) s.macOnly = false;
    push();
  }
}

function checkApproval(sid, askedAt) {
  const missing = (approvalSeen.get(sid) || 0) < askedAt - APPROVAL_GRACE_MS;
  const s = sessions.get(sid);
  if (s && Boolean(s.macOnly) !== missing) s.macOnly = missing;
  if (approvalHook !== !missing && missing) {
    log('approvals: Claude Code asked without the phone\'s approval hook, so a phone can\'t answer it. '
      + 'Install it from Blip, then Phone Access (or node bridge/install-hooks.js), then start the session again');
  }
  approvalHook = !missing;
  push();
}

// ------------------------------------------------------------------ away mode (away.js)
// Turned on from the menu, the panel or a phone. What it answered, since it was turned on, is kept
// (in memory) to show when you're back.
const awayLog = [];      // [{ at, session, label, kind: 'tool' | 'question' | 'plan' | 'nudge', what }]
let awayHook = null;     // null: no Stop since the bridge started; then, did the last one come to /hook/stop

function setAway(on, by = 'mac') {
  if (Boolean(on) === Boolean(settings.away)) return;
  meter.look();   // up to here, under the old rule
  settings.away = on ? { since: Date.now() } : null;
  if (on) {
    for (const s of sessions.values()) for (const a of s.asks) a.away = true;   // these aren't how fast you answer
    awayLog.length = 0;
    // what's already waiting on a phone
    remote?.answerAll((r) => {
      noteAway({ session_id: r.session, tool_name: r.tool, tool_input: r.input }, kindOf(r.tool));
      return awayAnswer(r.tool);
    }, 'away');
  }
  log(`away mode ${on ? 'on' : 'off'} (${by})`);
  saveSettings();
  push();
}

function noteAway(ev, kind) {
  const s = sessions.get(String(ev.session_id || ''));
  awayLog.unshift({
    at: Date.now(), session: String(ev.session_id || ''), label: s ? label(s) : path.basename(ev.cwd || '') || 'claude', kind,
    what: kind === 'nudge' ? 'kept going' : toolSummary(ev.tool_name, ev.tool_input),
  });
  awayLog.length = Math.min(awayLog.length, 50);
}

function publicAway() {
  return { on: Boolean(settings.away), since: settings.away?.since || 0, hook: awayHook, log: awayLog.slice(0, 20) };
}

function onHook(ev) {
  if (!ev || typeof ev !== 'object' || !ev.hook_event_name) return;
  remote?.observe(ev);   // a request held for a phone may have been answered at the desk
  rollDay();
  const now = Date.now();
  lastHookAt = now;
  const id = String(ev.session_id || 'unknown');
  const project = path.basename(ev.cwd || '') || 'claude';
  let s = sessions.get(id);
  if (ev.hook_event_name === 'SessionEnd') {
    sessions.delete(id);
    if (settings.focus?.id === id) settings.focus = null;  // the session you picked is gone: follow again
    saveSettings();
    return push();
  }
  if (!s) {
    s = newSession(sessions, id, project);
    sessions.set(id, s);
  }
  s.project = project;
  if (typeof ev.cwd === 'string' && path.isAbsolute(ev.cwd)) s.cwd = ev.cwd;
  s.updatedAt = now;
  const transcript = transcriptOf(ev);
  if (transcript && transcript !== s.transcript) Object.assign(s, { transcript, titleAt: 0, titles: { ai: '', custom: '' } });
  readTitle(s);
  if (ev.permission_mode) s.mode = String(ev.permission_mode);
  let done = false;
  const turnStart = s.turnStart;
  const { asks: over, gone } = settle(s, ev, now, remote?.holds(id));

  switch (ev.hook_event_name) {
    case 'SessionStart':
      if (ev.source !== 'compact') { endTurn(s, null); s.detail = 'ready'; }
      break;
    case 'UserPromptSubmit':
      if (s.turnStart) endTurn(s, null);   // the last turn was interrupted
      setStatus(s, 'busy'); s.since = now; s.turnStart = now;
      s.detail = 'thinking...'; setAction(s, THINKING);
      s.prompt = clip(ev.prompt, 500);
      s.tools = 0; s.files = new Set(); s.result = null;
      if (s.todos && s.todos.done >= s.todos.total) { s.todos = null; s.tasks = new Map(); }  // a finished list is history
      today.prompts++; addEntry(project, 'prompt');
      followId = id;                       // you just talked to this one
      break;
    case 'PreToolUse': {
      if (!s.turnStart) { s.turnStart = now; s.since = now; s.tools = 0; s.files = new Set(); s.result = null; }
      s.detail = toolSummary(ev.tool_name, ev.tool_input);
      setAction(s, toolAction(ev.tool_name, ev.tool_input));
      // a question for you blocks the turn just like a permission prompt does
      if (ev.tool_name === 'AskUserQuestion' && !settings.away) ask(s, ev, { detail: s.detail, action: toolAction(ev.tool_name, ev.tool_input) }, now);
      setStatus(s, 'busy'); s.since = s.turnStart;
      s.tools++;
      if (EDIT_TOOLS.has(ev.tool_name)) s.files.add(String(ev.tool_input?.file_path || ev.tool_input?.notebook_path || ''));
      readTodos(s, ev.tool_name, ev.tool_input);
      today.tools++; today.hours[new Date().getHours()]++;
      addEntry(project, s.detail);
      break;
    }
    case 'PermissionRequest': // fires the moment Claude asks
      if (settings.away) { addEntry(project, `away: ${toolSummary(ev.tool_name, ev.tool_input)}`); break; }   // answered at once (awayRequest)
      ask(s, ev, { detail: toolSummary(ev.tool_name, ev.tool_input), action: toolAction(ev.tool_name, ev.tool_input) }, now);
      addEntry(project, `asks: ${toolSummary(ev.tool_name, ev.tool_input)}`);
      setTimeout(checkApproval, APPROVAL_GRACE_MS, id, now).unref();
      break;
    case 'PostToolUse':
    case 'PostToolUseFailure':
      if (s.status !== 'idle' || s.turnStart) {
        setStatus(s, 'busy'); s.since = s.turnStart || now;
        s.detail = 'thinking...'; setAction(s, THINKING);
      }
      break;
    case 'Notification':
      if (ev.notification_type === 'permission_prompt') {
        if (s.status !== 'waiting') {
          if (!s.obj) setAction(s, { verb: 'Allow', obj: clip(ev.message || '', 200), icon: '' });
          if (!s.asks.length) s.asks = [newAsk(now)];
        }
      } else if (ev.notification_type === 'idle_prompt') {
        endTurn(s, null); s.detail = 'waiting for you';
      }
      break;
    case 'Stop':
      endTurn(s, 'done'); s.detail = 'done'; done = true;
      addEntry(project, 'done');
      remote?.turnDone({ session: s.id, label: label(s), duration: turnStart ? now - turnStart : 0 });
      break;
    case 'StopFailure':
      endTurn(s, 'error'); s.detail = 'error';
      addEntry(project, 'error');
      remote?.turnDone({ session: s.id, label: label(s), duration: turnStart ? now - turnStart : 0, error: true });
      break;
    default:
      break;
  }
  showAsk(s);
  // a tool that has run says how long it took: you had answered before that
  if (!gone) answered(s, over, now - (Number(ev.duration_ms) > 0 ? Number(ev.duration_ms) : 0));
  saveSettings(15_000);  // today's counters
  push({ done: done ? label(s) : null });
}

// ------------------------------------------------------------------ the archive
// A session left open but quiet for 12 hours (a VS Code window from last week) goes to the archive:
// the buddy, "follow", the menu bar and the phone leave it out of their lists and counts, and the app
// and the panel keep it under "Archived". Nothing is deleted: its next hook brings it straight back,
// and so does picking it, for as long as it's the one you picked.
const isArchived = (s, now = Date.now()) =>
  s.status === 'idle' && now - s.updatedAt > ARCHIVE_AFTER_MS && s.id !== pinnedId();

// world() without the archive
function activeWorld() {
  const now = Date.now();
  return new Map([...world()].filter(([, s]) => !isArchived(s, now)));
}

// ------------------------------------------------------------------ focus: which session the buddy shows

// "Follow" goes where you'd look yourself: a session that needs you, else the one you last talked
// to while it works (and for a moment after, so you can read how it went), else whoever is busy.
function chooseFollow() {
  const map = activeWorld();
  const list = [...map.values()];
  if (!list.length) return null;
  const waiting = list.filter((s) => s.status === 'waiting').sort((a, b) => b.since - a.since);
  if (waiting.length) return waiting[0].id;
  const cur = map.get(followId);
  if (cur?.status === 'busy') return cur.id;
  if (cur?.status === 'idle' && cur.result && Date.now() - cur.since < FOLLOW_HOLD_MS) return cur.id;
  const busy = list.filter((s) => s.status === 'busy').sort((a, b) => b.since - a.since);
  if (busy.length) return busy[0].id;
  if (cur) return cur.id;
  return list.sort((a, b) => b.updatedAt - a.updatedAt)[0].id;
}

const pinnedId = () => (simulate ? demoPin : settings.focus?.id) ?? null;

// The session in focus right now: the one you picked if it's around, else the one we follow.
function focusState() {
  const map = world();
  followId = chooseFollow();
  const pin = pinnedId();
  const pinned = pin && map.has(pin);
  return {
    id: pinned ? pin : followId,
    following: !pinned,
    pinned: pin,                                    // may name a session that hasn't reported since a restart
    pinnedProject: simulate ? (map.get(pin)?.project ?? null) : (settings.focus?.project ?? null),
  };
}

function setFocus(id) {
  const map = world();
  if (id == null || id === 'follow' || id === 'auto') {
    if (simulate) demoPin = null; else settings.focus = null;
    return true;
  }
  const s = map.get(String(id));
  if (!s) return false;
  if (simulate) demoPin = s.id;
  else settings.focus = { id: s.id, project: label(s), at: Date.now() };
  return true;
}

// Step through: follow -> first session -> ... -> last session -> follow.
function cycleFocus(step) {
  const ids = [null, ...byStart(activeWorld()).map((s) => s.id)];
  const i = Math.max(0, ids.indexOf(pinnedId()));
  setFocus(ids[(i + (step < 0 ? ids.length - 1 : 1)) % ids.length]);
}

const byStart = (map) => [...map.values()].sort((a, b) => a.startedAt - b.startedAt);

// ------------------------------------------------------------------ what the buddy is told

// The status message the buddy renders. total/running/waiting/msg/entries are Anthropic's Hardware
// Buddy heartbeat; the rest (daily counters, "focus", "sess", "hours") is ours. See docs/02-bridge.md.
function heartbeat() {
  const now = Date.now();
  const map = activeWorld();
  const list = [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  const waiting = list.filter((s) => s.status === 'waiting');
  const busy = list.filter((s) => s.status === 'busy');
  const tag = (s) => (list.length > 1 ? `${label(s)}: ` : '');
  let msg;
  if (waiting.length) msg = `approve: ${tag(waiting[0])}${waiting[0].detail}`;
  else if (busy.length) msg = `${tag(busy[0])}${busy[0].detail}`;
  else if (list.length) msg = `${label(list[0])}: ${list[0].detail === 'done' ? 'done' : 'idle'}`;
  else msg = 'no sessions';

  const fs = focusState();
  const f = map.get(fs.id);
  const secs = (t) => Math.max(0, Math.round((now - t) / 1000));
  const st = (s) => s.status[0];  // b | w | i

  // the strip has room for a few pips: keep the ones that matter, in the order they were opened
  let shown = byStart(map);
  if (shown.length > MAX_DEVICE_SESSIONS) {
    const rank = (s) => (s.id === fs.id ? 0 : s.status === 'waiting' ? 1 : s.status === 'busy' ? 2 : 3);
    const keep = new Set([...shown].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt).slice(0, MAX_DEVICE_SESSIONS));
    shown = shown.filter((s) => keep.has(s));
  }

  const workMs = today.workMs + (simulate ? 0 : busyNowMs(now));
  const hb = {
    total: list.length,
    running: busy.length,
    waiting: waiting.length,
    msg: ascii(msg, 70),
    entries: entries.slice(0, 4).map((e) => ascii(`${hhmm(e.at)} ${e.text}`, 46)),
    prompts_today: today.prompts,
    tools_today: today.tools,
    work_today: Math.round(workMs / 1000),
    wait_today: Math.floor(meter.ms() / 1000),
    hours: today.hours,
    sess: shown.map((s) => [ascii(label(s), 18), st(s), s.id === fs.id ? 1 : 0, secs(s.since), ascii(s.verb, 10)]),
  };
  if (f) {
    hb.focus = {
      id: f.id.slice(0, 12),
      name: ascii(label(f), 26),
      st: f.status,
      pin: !fs.following,
      verb: ascii(f.verb, 14),
      obj: ascii(f.obj, 96),
      ic: f.icon,
      t: secs(f.since),
      tools: f.tools,
      files: f.files.size,
      ...(f.todos ? { todo: [f.todos.done, f.todos.total], task: ascii(f.todos.task, 60) } : {}),
      ...(settings.showPrompts && f.prompt ? { prompt: ascii(f.prompt, 110) } : {}),
      res: f.result || '',
      dur: Math.round(f.lastDuration / 1000),
    };
  }
  return hb;
}

// time spent in turns that are still running
function busyNowMs(now) {
  let ms = 0;
  for (const s of sessions.values()) if (s.turnStart) ms += now - s.turnStart;
  return ms;
}

// "Try the faces": a small pretend world, so every screen can be seen without waiting for Claude.
// waited: how long "waiting" has gone on, seconds
function buildDemo(kind, waited = DEMO_WAITED) {
  const now = Date.now();
  const map = new Map();
  const add = (id, project, ago, props) => {
    const s = newSession(map, id, project);
    Object.assign(s, { startedAt: now - ago * 1000, updatedAt: now }, props);
    map.set(id, s);
    return s;
  };
  if (kind === 'sleep') return map;
  const website = add('demo-website', 'website', 3600, {
    status: 'busy', since: now - 154_000, turnStart: now - 154_000,
    detail: 'Edit server.js', verb: 'Edit', obj: 'server.js', icon: 'edit',
    prompt: 'make the login tests pass', tools: 14, files: new Set(['server.js', 'auth.js', 'auth.test.js']),
    todos: { done: 3, total: 7, task: 'Fixing the auth tests' }, mode: 'acceptEdits',
  });
  if (kind === 'idle') {
    // finished a while ago, so the buddy is past its summary card and back to its idle face
    Object.assign(website, {
      status: 'idle', since: now - 600_000, turnStart: 0, detail: 'done', verb: '', obj: '', icon: '',
      result: 'done', lastDuration: 252_000, tools: 23, todos: { done: 7, total: 7, task: '' },
    });
    return map;
  }
  const api = add('demo-api', 'api', 2400, {
    status: 'idle', since: now - 720_000, detail: 'done', result: 'done', lastDuration: 95_000,
    prompt: 'add rate limiting to the public endpoints', tools: 9, files: new Set(['limits.ts', 'routes.ts']),
  });
  add('demo-docs', 'docs', 900, {
    status: 'busy', since: now - 31_000, turnStart: now - 31_000,
    detail: 'Read README.md', verb: 'Read', obj: 'README.md', icon: 'read',
    prompt: 'update the install guide for the new CLI', tools: 4,
  });
  if (kind === 'waiting') {
    Object.assign(api, {
      status: 'waiting', since: now - waited * 1000, turnStart: now - waited * 1000 - 53_000, result: null,
      detail: '$ git push origin main', verb: 'Run', obj: 'git push origin main', icon: 'run',
      prompt: 'ship the rate limiter',
    });
  }
  return map;
}

// How long to pretend you've kept it waiting: {"waited": seconds}, or {"stage"}, one of STAGES by
// name or number (0-5). undefined: not given, null: no such stage.
const DEMO_WAITED = 42;
function demoWaited(body) {
  if (body.waited !== undefined) {
    const n = Number(body.waited);
    return Number.isFinite(n) && n >= 0 && n <= 7 * 86_400 ? Math.round(n) : null;
  }
  if (body.stage === undefined) return undefined;
  const names = Object.keys(STAGES);
  const name = names.includes(body.stage) ? body.stage : names[body.stage];
  return name === undefined ? null : name === 'fine' ? DEMO_WAITED : STAGES[name];
}

// Which stage the demo is at (for the buttons in the panel)
function demoStage() {
  if (simulate !== 'waiting') return null;
  const secs = (Date.now() - demo.get('demo-api').since) / 1000;
  return Object.keys(STAGES).findLast((k) => secs >= STAGES[k]);
}

// ------------------------------------------------------------------ the buddy (USB serial), optional
//
// Three rules, because other people own Nano ESP32s that run other things:
//   1. A port is a buddy only after the firmware has said so: {"hello":"claude-buddy",...}. Until
//      then the only thing ever written to it is the question, {"cmd":"hello"}.
//   2. A port that doesn't answer within HANDSHAKE_MS is closed and left alone until it goes away
//      and comes back (replugged, reset, reflashed), or you ask for another look.
//   3. With BUDDY_DEVICE=off, or the "hardware" setting off, no serial port is listed or opened;
//      if the serialport module can't be loaded, the bridge runs without it.

let serialport;               // the module: undefined = not loaded yet, null = it can't be loaded
let port = null;
let opening = false;
const device = { connected: false, verified: false, path: null, fw: null };
const rejected = new Set();   // ports that did not answer as a buddy
const complained = new Set(); // ports we couldn't open: say so once

const hardwareOn = () => !HARDWARE_OFF && settings.hardware !== false && serialport !== null;

// The device as the app and the panel see it. They show hardware controls only when `verified`,
// a single "unplugged" line when `seen` but not verified, and nothing at all otherwise.
function publicDevice() {
  return {
    enabled: hardwareOn(),          // looking for a buddy at all
    off: HARDWARE_OFF ? 'env' : settings.hardware === false ? 'setting' : serialport === null ? 'no-serialport' : null,  // why not
    connected: device.verified,     // a buddy is plugged in and answering (kept for older apps: same as verified)
    verified: device.verified,
    checking: device.connected && !device.verified,  // a port is open and being asked who it is
    seen: Boolean(settings.buddy),  // a buddy has been connected before
    fw: device.fw,
    lastFw: settings.buddy?.fw ?? null,
    path: device.verified ? device.path : null,
  };
}

// The virtual buddy (virtual.js): the firmware running here. It is told everything the buddy is told,
// so it can take over the screen the moment the buddy is unplugged. null if it couldn't be loaded.
let vbuddy = null;

// Whose screen the app and the panel show: the buddy's, or the virtual buddy's when none is plugged in.
const screenSource = () => (device.verified ? 'buddy' : vbuddy ? 'virtual' : null);
const listening = () => screenSource() !== null;

function send(obj) {
  const line = JSON.stringify(obj) + '\n';
  if (device.verified && port?.isOpen) port.write(line);
  toVirtual(line);
  remote?.buddyLine(line);   // phones that show the buddy's screen run the same firmware
}

// Everything that brings a fresh buddy up to date (what sendFull sends), as lines: for a phone that
// starts showing the buddy's screen
function buddyLines() {
  const now = new Date();
  return [
    { time: [Math.floor(now.getTime() / 1000), -now.getTimezoneOffset() * 60] },
    { cmd: 'brightness', value: settings.brightness },
    { cmd: 'message', title: ascii(settings.message.title, 30), text: ascii(settings.message.text, 300, true) },
    timerMessage(),
    { cmd: 'mode', mode: settings.mode },
    heartbeat(),
    { usage: usageForDevice() },
  ].map((o) => JSON.stringify(o) + '\n');
}

function toVirtual(line) {
  if (!vbuddy) return;
  try {
    vbuddy.write(line);
  } catch (e) {
    log(`the virtual buddy stopped: ${e.message}`);
    vbuddy = null;
    runMirror();
    broadcast();
  }
}

function sendHeartbeat() {
  if (listening()) send(heartbeat());
}

function sendTime() {
  if (!listening()) return;
  const now = new Date();
  send({ time: [Math.floor(now.getTime() / 1000), -now.getTimezoneOffset() * 60] });
}

function timerMessage() {
  const t = settings.timer;
  const left = t ? Math.round((t.endsAt - Date.now()) / 1000) : 0;
  return { cmd: 'timer', left: Math.max(0, left), total: t?.total ?? 0, label: ascii(t?.label || 'focus', 18) };
}

function sendTimer() {
  send(timerMessage());
}

// The buddy's note (the "message" mode): from the panel, the app or a phone
function showMessage(title, text) {
  settings.message = { title: String(title ?? '').slice(0, 30), text: String(text ?? '').slice(0, 300) };
  settings.mode = 'message';
  send({ cmd: 'message', title: ascii(settings.message.title, 30), text: ascii(settings.message.text, 300, true) });
  send({ cmd: 'mode', mode: 'message' });
}

function sendSettings() {
  send({ cmd: 'brightness', value: settings.brightness });
  send({ cmd: 'led', value: settings.led });
  send({ cmd: 'message', title: ascii(settings.message.title, 30), text: ascii(settings.message.text, 300, true) });
  sendTimer();
  send({ cmd: 'mode', mode: settings.mode });
}

function celebrate(name = '') {
  doneAt = Date.now();
  send({ evt: 'done', name: ascii(name, 26) });
}

function sendFull() {
  sendTime();
  sendSettings();
  sendHeartbeat();
  sendUsage();
}

// ------------------------------------------------------------------ usage: plan limits and the week (usage.js)
// Kept next to the settings file. Changes go to the buddy and the open panels, at most once a second.
let usageTimer = null;
const usage = createUsage({
  file: path.join(path.dirname(STATE_FILE), path.basename(STATE_FILE).startsWith('.') ? '.usage.json' : 'usage.json'),
  log,
  onChange: () => {
    usageTimer ||= setTimeout(() => { usageTimer = null; sendUsage(); broadcast(); }, 1000);
  },
});

// Claude Code fetches the plan figures rarely; this asks it to, every 10 minutes while it works.
// BUDDY_USAGE_REFRESH=off turns it off for good (tests, throwaway bridges), the setting from the panel.
const REFRESH_OFF = /^(off|0|false|no)$/i.test(process.env.BUDDY_USAGE_REFRESH || '');
const planRefresh = createPlanRefresh({
  usage, log,
  enabled: () => !REFRESH_OFF && settings.usageRefresh !== false,
  lastActivity: () => lastHookAt,
});
const refreshStatus = () => ({ ...planRefresh.status(), off: REFRESH_OFF ? 'env' : settings.usageRefresh === false ? 'setting' : null });

// "resets Fri 03:00", "resets in 3h 20m": at most 16 characters, the width of the buddy's small print.
function resetText(l, now) {
  if (!l.resetsAt) return '';
  if (l.expired) return 'has reset';
  const mins = Math.max(1, Math.round((l.resetsAt - now) / 60_000));
  if (mins < 60) return `resets in ${mins}m`;
  if (mins < 24 * 60) return `resets in ${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
  const d = new Date(l.resetsAt);
  return `resets ${d.toLocaleDateString('en-US', { weekday: 'short' })} ${hhmm(l.resetsAt)}`;
}

// The buddy gets ready-made words for anything that needs a calendar, and plain numbers otherwise:
//   as    how old the plan figures are ("as of 21:56", or "3h ago" once stale)
//   lim   up to 3 limits, the one closest to running out first:
//         [label, percent used (-1 = unknown), percent of its window gone (-1 = unknown), reset text,
//          flags (1 = in force, 2 = nearly out), caption]
//   days  output tokens per day in thousands, oldest first, today last;  wd  today's weekday (0 = Sunday)
//   wk    how many of those days, counted from today, fall in the plan's current week (0 = unknown)
function usageForDevice(now = Date.now()) {
  const u = usage.view(now);
  const dayEnd = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d + 1).getTime(); };
  const msg = {
    as: '', stale: 0, lim: [],
    days: u.days.map((d) => Math.round(d.out / 1000)),
    wd: new Date(now).getDay(),
    wk: u.weekStart ? u.days.filter((d) => dayEnd(d.day) > u.weekStart).length : 0,
  };
  if (u.plan) {
    const age = now - u.plan.at;
    msg.stale = age > u.staleMs ? 1 : 0;
    const mins = Math.round(age / 60_000);
    msg.as = !msg.stale ? `as of ${hhmm(u.plan.at)}` : mins < 48 * 60 ? `${Math.round(mins / 60)}h ago` : `${Math.round(mins / 1440)}d ago`;
    msg.lim = u.plan.limits.slice(0, 3).map((l) => {
      const p = pace(l, now);
      return [ascii(l.label, 8), l.expired ? -1 : l.used, p === null ? -1 : Math.round(p * 100), ascii(resetText(l, now), 16),
        (l.active ? 1 : 0) | (l.low && !l.expired ? 2 : 0), ascii(l.caption, 17)];
    });
  }
  return msg;
}

function sendUsage() {
  if (listening()) send({ usage: usageForDevice() });
}

// Something changed: tell the buddy and the open control panels. A burst of hook events (parallel
// tools, subagents) becomes one message.
let pushTimer = null;
function push({ done = null } = {}) {
  if (done !== null) celebrate(done);
  lookAtMeter();
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    sendHeartbeat();
    broadcast();
    remote?.changed();
    stayAwake();
  }, 40);
}

// The waiting meter runs while anyone waits for you, and you're here to be waited for
function lookAtMeter() {
  meter.look(!settings.away && [...sessions.values()].some((s) => s.status === 'waiting'));
}

// "Keep the Mac awake while agents work" (Phone Access): no idle sleep while a session is busy or
// waiting, so a phone can keep up with it. Off again two minutes after the last one goes quiet. One
// that has waited a while counts only while a phone can still answer it: not for days.
const keepAwake = createKeepAwake({ log });
function stayAwake() {
  if (!remote) return;
  if (!remote.keepAwake()) return keepAwake.off();
  keepAwake.set([...activeWorld().values()].some((s) => s.status === 'busy'
    || (s.status === 'waiting' && (remote.holds(s.id) || Date.now() - s.since < STALE_BUSY_MS))));
}

// ------------------------------------------------------------------ timer

let timerEnd = null;
function armTimer() {
  clearTimeout(timerEnd);
  const t = settings.timer;
  if (!t) return;
  // when it's over (and the buddy has celebrated), go back to what was showing before
  timerEnd = setTimeout(() => {
    if (settings.mode === 'timer') {
      settings.mode = MODES.includes(t.backTo) && t.backTo !== 'timer' ? t.backTo : 'auto';
      send({ cmd: 'mode', mode: settings.mode });
    }
    settings.timer = null;
    sendTimer();
    saveSettings();
    broadcast();
  }, Math.max(0, t.endsAt - Date.now()) + TIMER_AFTERGLOW_MS);
}
armTimer();

function startTimer(minutes, text) {
  const total = Math.round(Math.max(0, Math.min(180, Number(minutes) || 0)) * 60);
  const backTo = settings.timer?.backTo ?? (settings.mode === 'timer' ? 'auto' : settings.mode);
  if (!total) {  // stop
    settings.timer = null;
    if (settings.mode === 'timer') settings.mode = MODES.includes(backTo) ? backTo : 'auto';
  } else {
    settings.timer = { endsAt: Date.now() + total * 1000, total, label: String(text || 'focus').slice(0, 18), backTo };
    settings.mode = 'timer';
  }
  sendTimer();
  send({ cmd: 'mode', mode: settings.mode });
  armTimer();
}

// The buddy's screen, from a phone: {mode} shows one of MODES (the timer starts with minutes), {minutes}
// starts a countdown (0 stops it). The note has its own message (setNote).
function setScreen({ mode, minutes, label: text } = {}) {
  if (minutes !== undefined) {
    const m = Number(minutes);
    if (!Number.isFinite(m) || m < 0 || m > 180) throw new Error('minutes must be 0 to 180');
    startTimer(m, text);
  } else if (MODES.includes(mode) && mode !== 'timer') {
    settings.mode = mode;
    send({ cmd: 'mode', mode });
  } else {
    throw new Error(`mode must be one of ${MODES.filter((m) => m !== 'timer').join(', ')}, or minutes for the timer`);
  }
  saveSettings();
  push();
}

async function loadSerial() {
  if (serialport === undefined) {
    try {
      serialport = await import('serialport');
    } catch (e) {
      serialport = null;
      log(`no serial port support (${String(e.message).split('\n')[0].split(' imported from')[0]}): running without the buddy hardware`);
      broadcast();
    }
  }
  return serialport;
}

// The port to try next, or null. Ports that went away are forgotten, so they get a new chance when they come back.
async function findDevice(sp) {
  let present;
  if (process.env.BUDDY_SERIAL) {
    present = existsSync(process.env.BUDDY_SERIAL) ? [process.env.BUDDY_SERIAL] : [];
  } else {
    present = (await sp.SerialPort.list())
      .filter((p) => p.vendorId?.toLowerCase() === NANO_ESP32.vendorId && p.productId?.toLowerCase() === NANO_ESP32.productId)
      .map((p) => p.path.replace('/dev/tty.', '/dev/cu.'));
  }
  for (const p of rejected) if (!present.includes(p)) rejected.delete(p);
  for (const p of complained) if (!present.includes(p)) complained.delete(p);
  return present.find((p) => !rejected.has(p)) ?? null;
}

let scanTimer = null;
function scheduleScan(ms = 2000) {
  clearTimeout(scanTimer);
  if (hardwareOn()) scanTimer = setTimeout(scan, ms);
}

// One look at the USB ports. Runs every 2 s while no buddy is connected (a list costs about 0.3 ms).
async function scan() {
  if (port || opening || !hardwareOn()) return;
  const sp = await loadSerial();
  if (!sp) return;
  let p = null;
  try { p = await findDevice(sp); } catch { /* ignore */ }
  if (port || opening || !hardwareOn()) return;
  if (!p) return scheduleScan();
  open(sp, p);
}

function open(sp, p) {
  const link = new sp.SerialPort({ path: p, baudRate: 115200, autoOpen: false });
  opening = true;
  link.open((err) => {
    opening = false;
    if (err) {
      if (!complained.has(p)) log(`can't open ${p}: ${err.message}`);
      complained.add(p);
      return scheduleScan(3000);
    }
    complained.delete(p);
    if (!hardwareOn()) return link.close();  // switched off while it was opening
    port = link;
    Object.assign(device, { connected: true, verified: false, path: p, fw: null });
    link.pipe(new sp.ReadlineParser({ delimiter: '\n' })).on('data', onDeviceLine);
    link.on('error', (e) => log(`serial error: ${e.message}`));

    // The handshake. The buddy says hello when it boots and when asked; it may have booted before
    // we opened the port, so ask. Nothing else is written until it has answered. (Asked three times:
    // on this setup an answer is only handed over when we next write, see nudgeMirror.)
    const ask = () => { if (port === link && link.isOpen && !device.verified) link.write('{"cmd":"hello"}\n'); };
    const asking = [300, 1200, 2100].map((ms) => setTimeout(ask, ms));
    const giveUp = setTimeout(() => {
      if (port !== link || device.verified) return;
      rejected.add(p);
      log(`${p} did not answer as a Blip: leaving it alone until it is plugged in again`);
      link.close();
    }, HANDSHAKE_MS);

    link.on('close', () => {
      for (const t of [...asking, giveUp]) clearTimeout(t);
      const was = device.verified;
      port = null;
      Object.assign(device, { connected: false, verified: false, path: null, fw: null });
      if (was) {
        lastFrame = null;
        if (!vbuddy) sendScreen({ fb: null });  // else the virtual buddy's screen takes over (runMirror)
        log('buddy disconnected');
        broadcast();
      }
      runMirror();
      scheduleScan(1000);
    });
  });
}

function onDeviceLine(line) {
  line = line.trim();
  if (!line) return;
  let msg;
  try { msg = JSON.parse(line); } catch { msg = null; }
  if (!device.verified) {
    // whatever this port says, only one line makes it a buddy
    if (msg?.hello !== 'claude-buddy') return;
    device.verified = true;
    device.fw = String(msg.fw ?? '');
    settings.buddy = { fw: device.fw, at: Date.now() };
    saveSettings();
    log(`buddy verified on ${device.path} (firmware ${device.fw})`);
    sendFull();
    runMirror();
    return broadcast();
  }
  if (!msg) return log(`buddy: ${line}`);
  if (msg.fb) {
    lastFrame = { fb: msg.fb, c: msg.c ?? 255, at: Date.now() };
    sendScreen(lastFrame);
  } else if (msg.hello) {  // it restarted without dropping off USB, or we asked twice
    if (msg.fw && msg.fw !== device.fw) {
      device.fw = String(msg.fw);
      settings.buddy = { fw: device.fw, at: Date.now() };
      saveSettings();
    }
    sendFull();
    runMirror();
    broadcast();
  } else if (msg.ack === 'status' && msg.data) {
    for (const done of statusWaiters.splice(0)) done(msg.data);
  } else if (msg.ack && msg.ok === false) {
    log(`buddy rejected "${msg.ack}"`);
  }
}

// The "hardware" setting: off closes the port and stops looking; on looks again, also at ports that were turned down.
function setHardware(on) {
  settings.hardware = Boolean(on);
  rejected.clear();
  complained.clear();
  if (hardwareOn()) return scheduleScan(0);
  clearTimeout(scanTimer);
  if (port) port.close();
  log('buddy hardware switched off: not looking at serial ports');
}

// Ask the buddy how it is doing: firmware, uptime, free heap, frame timing (GET /api/device).
const statusWaiters = [];
function deviceStatus(timeout = 1500) {
  return new Promise((resolve) => {
    if (!device.verified || !port?.isOpen) return resolve(null);
    const done = (data) => { clearTimeout(timer); resolve(data); };
    const timer = setTimeout(() => {
      const i = statusWaiters.indexOf(done);
      if (i >= 0) statusWaiters.splice(i, 1);
      resolve(null);
    }, timeout);
    statusWaiters.push(done);
    send({ cmd: 'status' });
  });
}

// ------------------------------------------------------------------ HTTP: control panel + hooks

const clients = new Set();

// A session as the app and the panel see it.
function publicSession(s, focusId) {
  return {
    id: s.id,
    project: s.project,
    label: label(s),
    status: s.status,
    detail: s.detail,
    verb: s.verb, obj: s.obj, icon: s.icon,
    prompt: settings.showPrompts ? s.prompt : '',
    startedAt: s.startedAt,
    updatedAt: s.updatedAt,
    since: s.since,
    tools: s.tools,
    files: s.files.size,
    todos: s.todos,
    result: s.result,
    lastDuration: s.lastDuration,
    mode: s.mode,
    macOnly: Boolean(s.macOnly || (s.status === 'waiting' && s.macWhy)),   // what it asks can be answered at the Mac only ...
    macWhy: s.macOnly ? 'hook' : s.status === 'waiting' ? s.macWhy || '' : '',   // ... because its approvals come without the phone's hook, or (see lapsed) 'timeout' or 'restart'
    focused: s.id === focusId,
    archived: isArchived(s),   // quiet for 12 h: kept out of the way (see isArchived)
  };
}

// Today's waiting, and a ready-made line about it
function publicWaits() {
  const w = { waitMs: Math.round(meter.ms()), usualMs: meter.usual() };
  return { ...w, waitLine: meterLine({ ...w, prompts: today.prompts }) };
}

function publicState() {
  const hb = heartbeat();  // also settles who "follow" is on
  const focus = focusState();
  const { today: _saved, answers: _answers, ...shownSettings } = settings;
  return {
    settings: shownSettings,
    device: publicDevice(),
    screen: screenSource(),  // 'buddy' | 'virtual' | null: whose screen GET /api/screen streams
    simulate,
    simulateStage: demoStage(),
    heartbeat: hb,
    focus,
    sessions: byStart(world()).map((s) => publicSession(s, focus.id)),   // in the order they were opened, so rows stay put
    entries: entries.slice(0, 10),
    today: { prompts: today.prompts, tools: today.tools, workMs: today.workMs + (simulate ? 0 : busyNowMs(Date.now())), hours: today.hours, ...publicWaits() },
    usage: { ...usage.view(), refresh: refreshStatus() },
    remote: remote ? remoteSummary() : null,
    away: publicAway(),
    lastHookAt,
    doneAt,
    now: Date.now(),
  };
}

// The menu bar's view of remote control: is it on, is it connected, who's paired, who's waiting.
function remoteSummary() {
  const r = remote.status();
  return {
    enabled: r.enabled, online: r.online, error: r.error, relay: r.relay,
    phones: r.devices.map((d) => ({ id: d.id, name: d.name, online: d.online, code: d.code, passkey: d.passkey })),
    pairing: r.pairing, pending: r.pending, waiting: r.waiting,
    conversations: r.conversations, startSessions: r.startSessions, keepAwake: r.keepAwake, check: r.check,
    approvalHook,   // false: Claude Code's last request came without the phone's hook (see checkApproval)
  };
}

// What a paired phone sees: the live sessions (never the demo), today, and the plan's limits.
function phoneSnapshot() {
  const focus = focusState();
  const plan = usage.view().plan;
  return {
    sessions: byStart(sessions).map((s) => publicSession(s, focus.id)),
    today: { prompts: today.prompts, tools: today.tools, workMs: today.workMs + busyNowMs(Date.now()), ...publicWaits() },
    usage: plan ? plan.limits.slice(0, 4).map((l) => ({ label: l.label, name: l.name, used: l.used, resetsAt: l.resetsAt })) : [],
    away: publicAway(),
    screen: { mode: settings.mode, timer: settings.timer ? { endsAt: settings.timer.endsAt, total: settings.timer.total, label: settings.timer.label } : null },
  };
}

// ------------------------------------------------------------------ screen mirror (GET /api/screen)
// While anyone watches, keep renewing the mirror lease of whichever buddy has the screen (screenSource):
// it sends a frame whenever the picture changes. The real one and the virtual one send the same frames,
// relayed as-is: {"fb": base64 of U8g2's 1024-byte buffer, "c": contrast}.

const screenClients = new Set();
let lastFrame = null;

function sendScreen(frame) {
  const data = `data: ${JSON.stringify(frame)}\n\n`;
  for (const res of screenClients) res.write(data);
}

function renewMirror() {
  if (!screenClients.size) return;
  const line = JSON.stringify({ cmd: 'mirror', fps: MIRROR_FPS, ms: 3000 }) + '\n';
  if (device.verified) { if (port?.isOpen) port.write(line); } else toVirtual(line);
}

// On this setup (Node 26, macOS 27, serialport 13) the serial port only hands over what the buddy
// sent at the moment we write to it: without this, frames arrive in one lump a second (measured).
// So while someone watches, nudge it with an empty line, which the buddy ignores.
function nudgeMirror() {
  if (device.verified && port?.isOpen) port.write('\n');
}

// The virtual buddy runs at the device's 30 frames a second while its screen is watched.
function runVirtual() {
  if (!vbuddy) return;
  try {
    vbuddy.run();
  } catch (e) {
    log(`the virtual buddy stopped: ${e.message}`);
    vbuddy = null;
    runMirror();
    broadcast();
  }
}

// What the virtual buddy prints. Only its screen matters; it says hello and acks like the real one.
function onVirtualLine(line) {
  if (line.startsWith('{"hello"')) return log(`virtual buddy running (firmware ${line.match(/"fw":"([^"]*)"/)?.[1] ?? '?'})`);
  if (device.verified || !line.startsWith('{"fb"')) return;
  try {
    const msg = JSON.parse(line);
    lastFrame = { fb: msg.fb, c: msg.c ?? 255, at: Date.now() };
    sendScreen(lastFrame);
  } catch { /* a cut-off line: the next frame follows */ }
}

// The mirror's timers run only while someone is watching: for the buddy, the lease and the nudge;
// for the virtual buddy, the lease and its frames.
let mirror = null;  // { source, timers }
function runMirror() {
  const source = screenClients.size ? screenSource() : null;
  if (mirror?.source === source) return;
  mirror?.timers.forEach(clearInterval);
  mirror = null;
  if (!source) return;
  const timers = [setInterval(renewMirror, 1000), source === 'buddy' ? setInterval(nudgeMirror, 40) : setInterval(runVirtual, 33)];
  mirror = { source, timers };
  renewMirror();
}

function broadcast() {
  if (!clients.size) return;
  const data = `data: ${JSON.stringify(publicState())}\n\n`;
  for (const res of clients) res.write(data);
}

const sendJson = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

function readJson(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

// Only this machine, and only our own page (blocks DNS rebinding and drive-by POSTs from websites).
const allowedHosts = new Set([`127.0.0.1:${HTTP_PORT}`, `localhost:${HTTP_PORT}`]);
const hostOk = (req) => allowedHosts.has(req.headers.host);
const originOk = (req) => !req.headers.origin || allowedHosts.has(req.headers.origin.replace(/^https?:\/\//, ''));

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req)) return sendJson(res, 403, { error: 'bad host' });
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === 'GET') {
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(await readFile(path.join(HERE, 'public', 'index.html')));
      }
      if (url.pathname === '/api/state') return sendJson(res, 200, publicState());
      if (url.pathname === '/api/remote') return sendJson(res, 200, remote.status());
      // is this the bridge? asked before anybody shows it the local key (control.js, proves)
      if (url.pathname === '/api/remote/proof') {
        const nonce = url.searchParams.get('nonce') || '';
        if (!control.NONCE.test(nonce)) return sendJson(res, 400, { error: 'this needs ?nonce= and 64 hex characters' });
        return sendJson(res, 200, { proof: control.proof(controlKey, nonce) });
      }
      if (url.pathname === '/api/device') return sendJson(res, 200, { ...publicDevice(), status: await deviceStatus() });
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify(publicState())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (url.pathname === '/api/screen') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        // the latest frame, if the mirror is already running (else it may be old: a new lease sends one at once)
        if (lastFrame && mirror?.source === screenSource() && Date.now() - lastFrame.at < 2000) res.write(`data: ${JSON.stringify(lastFrame)}\n\n`);
        if (!screenSource()) res.write(`data: ${JSON.stringify({ fb: null })}\n\n`);
        screenClients.add(res);
        runMirror();
        req.on('close', () => {
          screenClients.delete(res);
          if (!screenClients.size) send({ cmd: 'mirror', fps: 0 });
          runMirror();
        });
        return;
      }
      return sendJson(res, 404, { error: 'not found' });
    }

    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    if (!originOk(req)) return sendJson(res, 403, { error: 'cross-origin request refused' });
    // phone access is changed only by what can read the local key (control.js)
    const remotePath = url.pathname.startsWith('/api/remote');
    if (remotePath && !control.keyOk(controlKey, req.headers[control.HEADER])) {
      return sendJson(res, 403, { error: 'this needs the X-Blip-Key header, with the key in control.key next to the bridge\'s state file' });
    }
    const body = await readJson(req);

    // Claude Code's PermissionRequest HTTP hook: answered by remote.js, now or once the phone answers
    if (url.pathname === '/hook/permission') {
      if (body?.hook_event_name === 'PermissionRequest') approvalArrived(String(body.session_id || 'unknown'));
      if (settings.away && body?.hook_event_name === 'PermissionRequest') {
        noteAway(body, kindOf(body.tool_name));
        push();
        return sendJson(res, 200, awayAnswer(body.tool_name));
      }
      const s = sessions.get(String(body.session_id || ''));
      if (!url.searchParams.has('wait') && !saidShort) {
        saidShort = true;
        log('approvals: the hook is from an earlier version, so a phone has ten minutes to answer. Run install-hooks.js (or the installer) again to let requests wait up to 12 hours');
      }
      return remote.hold(body, req, res, { label: s ? label(s) : '', wait: url.searchParams.get('wait') });
    }
    // the optional PreToolUse hook that waits for an answer: it records the step like /hook, and
    // stops the session there if a phone asked it to
    if (url.pathname === '/hook/pretool') {
      onHook(body);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(remote.pretool(body) ? 'stop\n' : '');
    }
    // the Stop hook that waits for an answer (install-hooks.js): it records the end of the turn like
    // /hook, and, while you're away, asks the session to keep going (away.js)
    if (url.pathname === '/hook/stop') {
      if (body?.hook_event_name === 'Stop') awayHook = true;
      onHook(body);
      const more = Boolean(settings.away) && nudge(body);
      if (more) { noteAway(body, 'nudge'); push(); }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(more ? 'away\n' : '');
    }
    if (remotePath) return sendJson(res, 200, await remoteApi(url.pathname, body));

    switch (url.pathname) {
      case '/hook':
        if (body?.hook_event_name === 'Stop' && awayHook !== false) { awayHook = false; push(); }   // hooks from before away mode
        onHook(body);
        return sendJson(res, 200, { ok: true });

      case '/api/away':   // {"on": true} you're away: Claude doesn't wait for you (away.js)
        if (typeof body.on !== 'boolean') return sendJson(res, 400, { error: 'on must be true or false' });
        setAway(body.on);
        break;

      case '/api/mode':
        if (!MODES.includes(body.mode)) return sendJson(res, 400, { error: `mode must be one of ${MODES.join(', ')}` });
        settings.mode = body.mode;
        send({ cmd: 'mode', mode: settings.mode });
        break;

      case '/api/focus':   // {"session": "<id>"} picks one, {"session": null} follows, {"cycle": 1 | -1} steps through
        if (body.cycle) cycleFocus(Number(body.cycle));
        else if (!setFocus(body.session ?? null)) return sendJson(res, 404, { error: 'no such session' });
        break;

      case '/api/message':
        showMessage(body.title, body.text);
        break;

      case '/api/timer':   // {"minutes": 25, "label": "focus"} starts a countdown, {"minutes": 0} stops it
        startTimer(body.minutes, body.label);
        break;

      case '/api/settings':
        if (body.brightness !== undefined) {
          settings.brightness = Math.max(0, Math.min(255, Number(body.brightness) | 0));
          send({ cmd: 'brightness', value: settings.brightness });
        }
        if (body.led !== undefined) {
          settings.led = Math.max(0, Math.min(255, Number(body.led) | 0));
          send({ cmd: 'led', value: settings.led });
        }
        if (body.showPrompts !== undefined) settings.showPrompts = Boolean(body.showPrompts);
        if (body.usageRefresh !== undefined) {
          if (REFRESH_OFF && body.usageRefresh) return sendJson(res, 409, { error: 'switched off by BUDDY_USAGE_REFRESH=off' });
          settings.usageRefresh = Boolean(body.usageRefresh);
          if (settings.usageRefresh) planRefresh.poke();
        }
        break;

      case '/api/device':   // {"enabled": false} stops looking for the hardware, {"forget": true} forgets there ever was one, {"retry": true} looks again
        if (body.enabled !== undefined) {
          if (HARDWARE_OFF && body.enabled) return sendJson(res, 409, { error: 'switched off by BUDDY_DEVICE=off' });
          setHardware(body.enabled);
        }
        if (body.forget) {
          if (device.verified) return sendJson(res, 409, { error: 'the buddy is plugged in' });
          settings.buddy = null;
        }
        if (body.retry) { rejected.clear(); complained.clear(); scheduleScan(0); }
        break;

      case '/api/simulate':
        if (body.state === 'done') {
          // play the celebration; in a demo the session in focus finishes its turn, live stays live
          const f = simulate ? demo.get(focusState().id) : null;
          if (f && f.status !== 'idle') {
            f.lastDuration = Date.now() - (f.turnStart || f.since);
            Object.assign(f, { status: 'idle', since: Date.now(), turnStart: 0, result: 'done', detail: 'done', verb: '', obj: '', icon: '' });
            if (f.todos) f.todos = { done: f.todos.total, total: f.todos.total, task: '' };
          }
          if (simulate === 'busy' || simulate === 'waiting') simulate = 'idle';
          celebrate(f ? label(f) : simulate ? 'website' : '');
        } else if (body.state === 'answered') {
          // "finally!": you answer the demo's request, after as long as it has waited (or as given)
          const given = demoWaited(body);
          if (given === null) return sendJson(res, 400, { error: `waited must be seconds, stage one of ${Object.keys(STAGES).join(', ')}` });
          const waited = given ?? (simulate === 'waiting' ? Math.round((Date.now() - demo.get('demo-api').since) / 1000) : 2460);
          demo = buildDemo('waiting', waited);
          const api = demo.get('demo-api');
          setStatus(api, 'busy'); api.since = Date.now(); api.turnStart = api.since;
          simulate = 'busy';
          followId = api.id;
          send({ evt: 'answered', name: label(api), waited });
        } else if (body.state === 'peek') {
          send({ cmd: 'peek' });  // the clock's peeking buddy, now instead of in a few minutes
        } else if (body.state === null || body.state === 'live') {
          simulate = null;
          demoPin = null;
        } else if (SIMULATIONS.includes(body.state)) {
          const waited = demoWaited(body);
          if (waited === null) return sendJson(res, 400, { error: `waited must be seconds, stage one of ${Object.keys(STAGES).join(', ')}` });
          simulate = body.state;
          demo = buildDemo(simulate, waited);
          if (demoPin && !demo.has(demoPin)) demoPin = null;
          followId = 'demo-website';  // as if you had just prompted it
        } else {
          return sendJson(res, 400, { error: 'unknown state' });
        }
        break;

      default:
        return sendJson(res, 404, { error: 'not found' });
    }
    saveSettings();
    sendHeartbeat();
    broadcast();
    sendJson(res, 200, { ok: true });
  } catch (e) {
    sendJson(res, 400, { error: e.message });
  }
});

// All of these need the local key (control.js), checked before they get here.
// POST /api/remote             {"enabled": true, "relay": "wss://…", "name": "Studio"}
// POST /api/remote/pair        {} opens a pairing QR code (its link), {"close": true} closes it
// POST /api/remote/devices     {"approve": "<device id>"} a phone that waits for a yes,
//                              {"remove": "<device id>"} says no to it, or forgets a paired one
// POST /api/remote/check       {} checks the relay's web app again (bridge/relay-check.js)
async function remoteApi(pathname, body) {
  switch (pathname) {
    case '/api/remote': return remote.configure(body);
    case '/api/remote/check': await remote.recheck(); return remote.status();
    case '/api/remote/pair':
      if (body.close) { remote.closePairing(); return remote.status(); }
      return remote.openPairing();
    case '/api/remote/devices':
      if (body.approve) await remote.approveDevice(String(body.approve));
      else if (body.remove) await remote.removeDevice(String(body.remove));
      return remote.status();
    default: throw new Error('not found');
  }
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${HTTP_PORT} is busy: is the bridge already running?`);
  else console.error(e);
  process.exit(1);
});

try {
  vbuddy = await createVirtualBuddy({ file: path.join(HERE, 'buddy.wasm'), onLine: onVirtualLine });
  sendFull();
} catch (e) {
  log(`no virtual buddy (${e.message}): the app and the panel show the buddy's screen only while it is plugged in`);
}

// A request held for the phones is over (remote.js): answered on a phone or at the computer, or, with
// any other `how`, only let go, and its dialog may still be open
function onSettled(r, how, behavior) {
  const s = sessions.get(r.session);
  if (!s || !(how.startsWith('phone:') || ['desk', 'answered at the Mac', 'away'].includes(how))) return;
  const at = Date.now();
  const end = () => {
    if (sessions.get(r.session) !== s) return;   // it was closed, not answered
    const over = take(s, isFor(r));
    if (!over.length) return;
    if (s.asks.length) showAsk(s); else goOn(s, at, behavior === 'deny');
    if (how !== 'away') answered(s, over, at);
    push();
  };
  // a closed session drops its connection too, and its SessionEnd follows
  if (how === 'desk') setTimeout(end, 700); else end();
}

const controlKey = await control.ensureKey(STATE_FILE, log);
remote = await createRemote({
  stateFile: STATE_FILE, log, snapshot: phoneSnapshot, onChange: () => push(), buddyLines,
  session: (id) => {
    const s = sessions.get(id);
    return s ? { transcript: s.transcript, cwd: s.cwd, label: label(s), status: s.status } : null;
  },
  setNote: (title, text) => { showMessage(title, text); saveSettings(); push(); },
  setAway,
  setScreen,
  onSettled,
  // a request ran out on the phones, and the dialog at the Mac is still open: the session says so
  onLapsed: (id) => { const s = sessions.get(id); if (s?.status === 'waiting') { s.macWhy = 'timeout'; push(); } },
});

server.listen(HTTP_PORT, HOST, () => {
  log(`Blip bridge: http://${HOST}:${HTTP_PORT}`);
  if (HARDWARE_OFF) log('BUDDY_DEVICE=off: not looking for the buddy hardware');
  else if (settings.hardware === false) log('buddy hardware is switched off in the settings: not looking at serial ports');
  scan();
  usage.start();
  planRefresh.start();
  syncOpenSessions().catch(() => {});
  setInterval(() => syncOpenSessions().catch(() => {}), OPEN_SYNC_MS);
  if (REFRESH_OFF) log('BUDDY_USAGE_REFRESH=off: the plan figures come only from Claude Code\'s own fetches');
});

// keepalive heartbeat (the buddy treats 30 s of silence as "bridge offline"), clock resync, stale sessions
setInterval(sendHeartbeat, 10_000);
// SSE comments keep idle streams from timing out in clients
setInterval(() => { for (const res of [...clients, ...screenClients]) res.write(': ping\n\n'); }, 15_000);
setInterval(sendTime, 10 * 60_000);
setInterval(sendUsage, 60_000);  // its ages and countdowns are words, so they need refreshing
// Claude Code names a session a few seconds after its first prompt, often after the last hook of
// that turn: look again every few seconds while a session is active (a stat when nothing changed)
setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) if (s.transcript && now - s.updatedAt < TITLE_ACTIVE_MS) readTitle(s);
}, 5000);
// The meter, and while anyone waits, whether they still do
let shownMin = 0;
setInterval(() => {
  rollDay();
  lookAtMeter();
  if (![...sessions.values()].some((s) => s.status === 'waiting')) return;
  const min = Math.floor(meter.ms() / 60_000);
  if (min !== shownMin) { shownMin = min; push(); }   // the line in the app and on the phone keeps up
  saveSettings(60_000);
  syncOpenSessions().catch(() => {});
}, LOOK_MS);
// "follow" moves on by itself when a hold runs out
let lastFocusId = null;
// No hook for a while, and still at it: Claude Code's list says when a quiet session is working (a
// long command) or waiting for you, and a request held for the phones is waiting, however long.
// (And an open session is still open, however long it has been quiet.)
const stillGoing = (s) => remote.holds(s.id) || (openIds?.has(s.id) && ['busy', 'waiting'].includes(openStatus(s.id)));
let lastArchived = '';   // ids in the archive at the last sweep
setInterval(() => {
  const id = focusState().id;
  if (id !== lastFocusId) { lastFocusId = id; push(); }
}, 2000);
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const s of sessions.values()) {
    const stillOpen = openIds?.has(s.id) || remote.holds(s.id);
    if (s.status !== 'idle' && now - s.updatedAt > STALE_BUSY_MS && !stillGoing(s)) {
      endTurn(s, null, s.updatedAt); s.since = now; s.detail = 'idle'; changed = true;
    }
    if (now - s.updatedAt > FORGET_SESSION_MS && !stillOpen) { sessions.delete(s.id); changed = true; }
    if (s.status === 'idle') s.asks = [];   // given up on: not an answer
  }
  // a session crossing into the archive changes nothing else: say so
  const archived = [...sessions.values()].filter((s) => isArchived(s, now)).map((s) => s.id).sort().join(' ');
  if (archived !== lastArchived) { lastArchived = archived; changed = true; }
  // a session you picked that never came back after a restart
  const pin = settings.focus;
  if (pin && !sessions.has(pin.id) && now - Math.max(pin.at || 0, bootAt) > FORGET_SESSION_MS) { settings.focus = null; changed = true; saveSettings(); }
  rollDay();
  if (changed) push();
}, 30_000);
