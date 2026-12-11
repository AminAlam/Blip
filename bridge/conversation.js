// A session's conversation, for paired phones: read from Claude Code's own transcript
// (~/.claude/projects/<folder>/<session id>.jsonl) when a phone asks, and only while "Conversations
// on phones" is on (remote.js decides). Nothing here writes, and nothing is kept: each page is read,
// turned into the items below, and handed back.
//
// What a phone sees, as items (compact, a page at a time, newest last):
//   {id, k:'you', at, text, from?}          your prompt; `from` names another session (a peer message)
//   {id, k:'claude', at, text}              Claude's reply (Markdown)
//   {id, k:'think', at, text}               Claude's thinking, when the transcript has its text
//   {id, k:'tool', at, name, kind, ...}     a tool call, with what it was asked (see toolItem)
//   {id, k:'result', at, text, err}         a tool's output; `id` is its tool call's
//   {id, k:'note', at, text}                compacted, interrupted, and the like
// A long text is cut (`cut: true`); `full` reads that one item again, whole.
//
// Transcripts are large (tens of MB for a long session; single lines over a megabyte, mostly API
// records and tool outputs) and their format is Claude Code's own, undocumented, so:
//   - pages are read backwards from the end, a chunk at a time;
//   - a line is parsed only if its first bytes say it's a user, assistant or system record;
//   - anything unexpected is skipped, never fatal.
//
// Secrets: before anything leaves, well-known kinds of secret are blanked (redact).

import { open, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const PROJECTS_DIR = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

const CHUNK = 512 * 1024;
const PAGE_BYTES = 100_000;      // about this much JSON per page (the relay takes frames up to 256 KB)
const PAGE_ITEMS = 160;
const TEXT_MAX = 12_000;         // a reply or a prompt, before "show all"
const RESULT_HEAD = 2_200;       // a tool's output: its start and its end
const RESULT_TAIL = 900;
const INPUT_MAX = 3_000;         // a command, an edit's old and new text
const FULL_MAX = 150_000;        // "show all", at most

// ---------------------------------------------------------------- secrets

// Well-known kinds of secret, blanked in everything a phone is sent. Not a guarantee (a password in
// plain words looks like any other word), but the tokens and keys that end up in command output.
const SECRETS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, 'private key'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/g, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}/g, 'GitHub token'],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, 'GitLab token'],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/g, 'Anthropic key'],
  [/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g, 'API key'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, 'AWS key'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, 'Slack token'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, 'Google key'],
  [/\b(?:sk|rk|pk)_live_[0-9A-Za-z]{20,}/g, 'Stripe key'],
  [/\bnpm_[A-Za-z0-9]{36}\b/g, 'npm token'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, 'token'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g, 'token'], [/\bAuthorization:\s*Basic\s+[A-Za-z0-9+/=]{8,}/gi, 'token'],
  // the body of a key without its BEGIN line (a diff hunk that starts in the middle of one)
  [/(?:^[+\- ]?[A-Za-z0-9+/]{56,}={0,2}\r?\n){2,}/gm, 'key'],
  // user:password@ in a URL
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]{3,}(@)/gi, null],
  // KEY=value, "secret": "value", password: value
  [/((?:api[_-]?key|secret|token|passw(?:or)?d|access[_-]?key|private[_-]?key|client[_-]?secret|auth)["']?\s*[:=]\s*["']?)([^\s"',;]{8,})/gi, null],
];

export function redact(text) {
  let t = String(text ?? '');
  for (const [re, what] of SECRETS) {
    t = what ? t.replace(re, (m) => `[hidden ${what}]${m.endsWith('\n') ? '\n' : ''}`) : t.replace(re, (m, a, b) => (b === '@' ? `${a}[hidden]@` : `${a}[hidden]`));
  }
  return t;
}

// ---------------------------------------------------------------- finding a transcript

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isSessionId = (id) => SESSION_ID.test(String(id || ''));

// Claude Code names a project's folder after its path, every character other than a letter or a
// digit made a dash
const folderOf = (cwd) => String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-');

const found = new Map();  // session id -> path

// The transcript of a session: the one its hooks named (`known`), else <project>/<id>.jsonl, else a
// look through every project. Only ever a file under PROJECTS_DIR.
export async function transcriptFor(sessionId, { known = null, cwd = '' } = {}) {
  if (!isSessionId(sessionId)) return null;
  const inside = (p) => p && path.resolve(p).startsWith(PROJECTS_DIR + path.sep) && p.endsWith('.jsonl');
  const tries = [known, found.get(sessionId), cwd ? path.join(PROJECTS_DIR, folderOf(cwd), `${sessionId}.jsonl`) : null];
  for (const p of tries) {
    if (!inside(p)) continue;
    try { if ((await stat(p)).isFile()) { found.set(sessionId, p); return p; } } catch { /* not there */ }
  }
  let dirs = [];
  try { dirs = await readdir(PROJECTS_DIR, { withFileTypes: true }); } catch { return null; }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const p = path.join(PROJECTS_DIR, d.name, `${sessionId}.jsonl`);
    try { if ((await stat(p)).isFile()) { found.set(sessionId, p); return p; } } catch { /* not this one */ }
  }
  return null;
}

// ---------------------------------------------------------------- records into items

const clip = (s, n) => {
  const t = String(s ?? '');
  return t.length > n ? t.slice(0, n) : t;
};

// text, cut to `n`; `cut` says whether it was
function cutText(s, n = TEXT_MAX) {
  const t = redact(s);
  return t.length > n ? { text: t.slice(0, n), cut: true } : { text: t };
}

// a tool's output: the start and the end, which is where errors are
function cutResult(s) {
  const t = redact(s);
  if (t.length <= RESULT_HEAD + RESULT_TAIL + 200) return { text: t };
  return { text: `${t.slice(0, RESULT_HEAD)}\n…\n${t.slice(-RESULT_TAIL)}`, cut: true, size: t.length };
}

const stamp = (j) => {
  const t = Date.parse(j.timestamp || '');
  return Number.isFinite(t) ? t : 0;
};

// What you typed, as you'd recognise it: no reminders the app added, commands as you typed them
export function cleanPrompt(raw) {
  let t = String(raw ?? '');
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
  const cmd = /<command-name>([\s\S]*?)<\/command-name>/.exec(t);
  if (cmd) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1] || '';
    return `${cmd[1].trim()}${args.trim() ? ` ${args.trim()}` : ''}`;
  }
  if (/^\s*<local-command-(stdout|stderr)>/.test(t)) return '';
  t = t.replace(/<command-message>[\s\S]*?<\/command-message>/g, '');
  return t.trim();
}

// Claude Code wraps a message from another session (or the phone) in a preamble and a warning
// for Claude (measured on 2.1.339); the phone shows only the message
export function peerText(t) {
  return String(t ?? '')
    .replace(/^\s*Another Claude session sent a message:\s*\n/, '')
    .replace(/\n+This came from another Claude session\b[\s\S]*$/, '')
    .trim();
}

const blockText = (c) => {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.map((b) => (b?.type === 'text' ? b.text : b?.type === 'image' ? '[image]' : b?.type === 'document' ? '[document]' : '')).filter(Boolean).join('\n');
};

const KINDS = {
  Bash: 'run', BashOutput: 'run', KillShell: 'run', Monitor: 'run',
  Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit',
  Read: 'read', NotebookRead: 'read',
  Grep: 'find', Glob: 'find', LS: 'find', ToolSearch: 'find',
  WebFetch: 'web', WebSearch: 'web',
  Agent: 'agent', Task: 'agent', SendMessage: 'agent',
  TodoWrite: 'todo', TaskCreate: 'todo', TaskUpdate: 'todo',
  AskUserQuestion: 'ask', ExitPlanMode: 'plan', EnterPlanMode: 'plan',
};

// /Users/you/code/x as ~/code/x
export const shortPath = (p) => {
  const s = String(p || '');
  const home = os.homedir();
  return s.startsWith(home + path.sep) ? `~${s.slice(home.length)}` : s;
};

// A tool call: its name, a kind for the icon, a one-line title, and what the card shows
function toolItem(b, at) {
  const name = String(b.name || 'tool').slice(0, 120);
  const inp = b.input && typeof b.input === 'object' ? b.input : {};
  const kind = KINDS[name] || (name.startsWith('mcp__') ? 'mcp' : 'other');
  const it = { id: String(b.id || ''), k: 'tool', at, name, kind };
  const str = (v, n = INPUT_MAX) => cutText(typeof v === 'string' ? v : '', n);
  switch (name) {
    case 'Bash': {
      const c = str(inp.command);
      Object.assign(it, { title: clip(inp.description || c.text.split('\n')[0], 160), cmd: c.text, cut: c.cut });
      if (inp.run_in_background) it.bg = true;
      break;
    }
    case 'Edit': case 'MultiEdit': {
      const edits = name === 'MultiEdit' && Array.isArray(inp.edits) ? inp.edits : [inp];
      it.file = shortPath(inp.file_path);
      it.title = it.file;
      it.edits = edits.slice(0, 8).map((e) => {
        const o = str(e?.old_string, INPUT_MAX);
        const n = str(e?.new_string, INPUT_MAX);
        return { old: o.text, new: n.text, cut: Boolean(o.cut || n.cut) };
      });
      break;
    }
    case 'Write': {
      const c = str(inp.content, 1500);
      Object.assign(it, { file: shortPath(inp.file_path), title: shortPath(inp.file_path), text: c.text, cut: c.cut, lines: String(inp.content || '').split('\n').length });
      break;
    }
    case 'Read': case 'NotebookRead':
      it.file = shortPath(inp.file_path || inp.notebook_path);
      it.title = it.file + (inp.offset ? ` (from line ${inp.offset})` : '');
      break;
    case 'Grep': case 'Glob':
      it.title = clip(`${inp.pattern || ''}${inp.path ? ` in ${shortPath(inp.path)}` : ''}${inp.glob ? ` (${inp.glob})` : ''}`, 200);
      break;
    case 'WebFetch':
      it.title = clip(redact(inp.url || ''), 300);
      break;
    case 'WebSearch':
      it.title = clip(inp.query || '', 200);
      break;
    case 'TodoWrite':
      it.title = 'Tasks';
      it.todos = (Array.isArray(inp.todos) ? inp.todos : []).slice(0, 40).map((t) => ({ text: clip(t?.content || t?.activeForm || '', 200), st: String(t?.status || '') }));
      break;
    case 'TaskCreate': case 'TaskUpdate':
      it.title = clip(inp.subject || inp.description || inp.status || name, 200);
      break;
    case 'Agent': case 'Task': {
      const p = str(inp.prompt, 1500);
      Object.assign(it, { title: clip(inp.description || 'A subagent', 200), agent: clip(inp.subagent_type || '', 60), text: p.text, cut: p.cut });
      break;
    }
    case 'AskUserQuestion':
      it.title = 'A question for you';
      it.questions = (Array.isArray(inp.questions) ? inp.questions : []).slice(0, 4).map((q) => clip(q?.question || '', 300));
      break;
    case 'ExitPlanMode': {
      const p = str(inp.plan, 6000);
      Object.assign(it, { title: 'The plan', text: p.text, cut: p.cut });
      break;
    }
    default: {
      const args = redact(JSON.stringify(inp));
      it.title = name.startsWith('mcp__') ? name.split('__').slice(1).join(' · ') : name;
      if (args && args !== '{}') { it.args = args.slice(0, 600); if (args.length > 600) it.cut = true; }
    }
  }
  return it;
}

// Every string in an item, through redact: whatever field a secret lands in (a Grep pattern, a
// search query, a task's name), it doesn't leave the Mac
function redactAll(v) {
  if (typeof v === 'string') return redact(v);
  if (Array.isArray(v)) return v.map(redactAll);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = k === 'id' || k === 'k' || k === 'kind' ? x : redactAll(x);
    return o;
  }
  return v;
}

// One transcript record into the items it shows as (often none), secrets hidden
export function itemsOf(j) {
  return itemsOfRecord(j).map(redactAll);
}

function itemsOfRecord(j) {
  if (!j || typeof j !== 'object' || j.isSidechain) return [];
  const at = stamp(j);
  const id = String(j.uuid || '');
  if (j.type === 'system') {
    if (j.subtype === 'compact_boundary') return [{ id, k: 'note', at, text: 'The conversation was compacted: earlier messages were summarized.' }];
    if (j.subtype === 'informational' && typeof j.content === 'string' && j.content.trim()) return [{ id, k: 'note', at, ...cutText(j.content.trim(), 400) }];
    return [];
  }
  if (j.type === 'user') {
    if (j.isCompactSummary) return [];
    const c = j.message?.content;
    const out = [];
    // a message from another session (or from the phone, through the session's inbox)
    if (j.origin?.kind === 'peer') {
      // a subagent's report to the session that started it: Claude's next reply says what it found
      if (j.origin.handback) return [{ id, k: 'note', at, text: `${clip(j.origin.name || 'A subagent', 60)} reported back.` }];
      const text = peerText(cleanPrompt(typeof j.origin.body === 'string' ? j.origin.body : blockText(c)));
      if (text) out.push({ id, k: 'you', at, from: clip(j.origin.name || j.origin.from || 'another session', 60), ...cutText(text) });
      return out;
    }
    if (j.origin?.kind && j.origin.kind !== 'human') return [];  // task notifications, handbacks
    if (j.isMeta) return [];
    if (Array.isArray(c)) {
      c.forEach((b, i) => {
        if (b?.type !== 'tool_result') return;
        const text = blockText(b.content);
        out.push({ id: String(b.tool_use_id || `${id}.${i}`), k: 'result', at, ...cutResult(text), ...(b.is_error ? { err: true } : {}) });
      });
    }
    const prompt = cleanPrompt(Array.isArray(c) ? c.filter((b) => b?.type !== 'tool_result').map((b) => blockText([b])).join('\n') : blockText(c));
    if (prompt) {
      if (/^\[Request interrupted by user/.test(prompt)) out.push({ id, k: 'note', at, text: 'Stopped.' });
      else out.push({ id, k: 'you', at, ...cutText(prompt) });
    }
    return out;
  }
  if (j.type === 'assistant') {
    const c = Array.isArray(j.message?.content) ? j.message.content : [];
    const out = [];
    c.forEach((b, i) => {
      const bid = c.length > 1 ? `${id}.${i}` : id;
      if (b?.type === 'text' && b.text?.trim()) out.push({ id: bid, k: 'claude', at, ...cutText(b.text) });
      else if (b?.type === 'thinking' && b.thinking?.trim()) out.push({ id: bid, k: 'think', at, ...cutText(b.thinking, 6000) });
      else if (b?.type === 'tool_use') out.push(toolItem(b, at));
    });
    return out;
  }
  return [];
}

// Is this line worth parsing? User and system records name their type in their first ~200 bytes;
// assistant records put the message first (its role near the start) and their type near the end.
// The heavy ones (API records, attachments, snapshots) are skipped unread.
const WANTED = /"type":"(user|system)"/;
function wanted(buf, start, end) {
  const head = buf.toString('latin1', start, Math.min(end, start + 600));
  if (WANTED.test(head)) return true;
  return /"role":"assistant"/.test(head) && buf.toString('latin1', Math.max(start, end - 3000), end).includes('"type":"assistant"');
}

function parse(buf, start, end) {
  if (end <= start || !wanted(buf, start, end)) return null;
  try { return JSON.parse(buf.toString('utf8', start, end)); } catch { return null; }
}

const sizeOf = (it) => JSON.stringify(it).length;

// ---------------------------------------------------------------- reading a page

// The page before byte `before` (default: the end), newest last. `from` is where the page begins:
// pass it as `before` for the page before it (0: the start of the conversation). `to` is where the
// page ends: pass it to readAfter for what comes next.
export async function readPage(file, { before = Infinity, budget = PAGE_BYTES, maxItems = PAGE_ITEMS } = {}) {
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    let end = Math.min(Number.isInteger(before) && before >= 0 ? before : size, size);
    // the last line may still be being written: leave it for next time
    if (end === size && size > 0) end = await lastLineEnd(fh, size);
    const to = end;
    const groups = [];   // items per record, newest first
    let used = 0;
    let count = 0;
    let from = end;
    let pos = end;
    let carry = Buffer.alloc(0);
    while (pos > 0 && used < budget && count < maxItems) {
      const start = Math.max(0, pos - CHUNK);
      const buf = Buffer.alloc(pos - start);
      await fh.read(buf, 0, buf.length, start);
      const data = carry.length ? Buffer.concat([buf, carry]) : buf;
      // complete lines are those after the first newline (or all, at the start of the file)
      const first = start === 0 ? 0 : data.indexOf(10) + 1;
      if (start > 0 && first === 0) { carry = data; pos = start; continue; }  // one long line: read on
      let lineEnd = data.length;
      // walk the lines backwards
      while (lineEnd > first && used < budget && count < maxItems) {
        let lineStart = data.lastIndexOf(10, lineEnd - 2) + 1;
        if (lineStart < first) lineStart = first;
        const j = parse(data, lineStart, data[lineEnd - 1] === 10 ? lineEnd - 1 : lineEnd);
        const items = j ? itemsOf(j) : [];
        if (items.length) {
          groups.push(items);
          count += items.length;
          used += items.reduce((n, it) => n + sizeOf(it), 0);
        }
        from = start + lineStart;
        lineEnd = lineStart;
      }
      carry = data.subarray(0, first);
      pos = start;
      if (lineEnd > first) break;  // stopped for the budget
    }
    return { items: groups.reverse().flat(), from, to };
  } finally {
    await fh.close();
  }
}

async function lastLineEnd(fh, size) {
  const n = Math.min(size, 64 * 1024);
  const buf = Buffer.alloc(n);
  await fh.read(buf, 0, n, size - n);
  if (buf[n - 1] === 10) return size;
  const nl = buf.lastIndexOf(10);
  if (nl >= 0) return size - n + nl + 1;
  return size > n ? lastLineEnd(fh, size - n) : 0;
}

// What was added after byte `from`, up to `maxBytes`: complete lines only. `to` is where to go on.
export async function readAfter(file, from, { maxBytes = 4 * 1024 * 1024 } = {}) {
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (size < from) return { items: [], to: size, reset: true };   // not the file it was
    if (size === from) return { items: [], to: from };
    const n = Math.min(size - from, maxBytes);
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, from);
    const last = buf.subarray(0, bytesRead).lastIndexOf(10);
    if (last < 0) {
      // one line longer than maxBytes: skip it whole rather than stall on it
      return n === size - from ? { items: [], to: from } : { items: [], to: from + bytesRead, skipped: true };
    }
    const items = [];
    let s = 0;
    while (s <= last) {
      const e = buf.indexOf(10, s);
      const j = parse(buf, s, e);
      if (j) items.push(...itemsOf(j));
      s = e + 1;
    }
    return { items, to: from + last + 1 };
  } finally {
    await fh.close();
  }
}

// ---------------------------------------------------------------- one item, whole

// "Show all": the item `id` again, without the cut. Looks back from the end for the record that
// holds it (a reply's record id, a tool call's or a tool result's id).
export async function readFull(file, id, kind) {
  const key = String(id || '');
  if (!/^[A-Za-z0-9_.:-]{6,80}$/.test(key)) throw new Error('no such item');
  const base = key.replace(/\.\d+$/, '');
  const needle = Buffer.from(kind === 'result' ? `"tool_use_id":"${base}"` : kind === 'tool' ? `"id":"${base}"` : `"uuid":"${base}"`);
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    let pos = size;
    let carry = Buffer.alloc(0);
    while (pos > 0) {
      const start = Math.max(0, pos - CHUNK);
      const buf = Buffer.alloc(pos - start);
      await fh.read(buf, 0, buf.length, start);
      const data = carry.length ? Buffer.concat([buf, carry]) : buf;
      const first = start === 0 ? 0 : data.indexOf(10) + 1;
      if (start > 0 && first === 0) { carry = data; pos = start; continue; }
      // the id also turns up in records that aren't read (API records): try each, newest first
      for (let hit = data.lastIndexOf(needle); hit >= first; hit = hit > 0 ? data.lastIndexOf(needle, hit - 1) : -1) {
        const ls = data.lastIndexOf(10, hit) + 1;
        let le = data.indexOf(10, hit);
        if (le < 0) le = data.length;
        const j = parse(data, ls, le);
        if (j && (j.type === 'user' || j.type === 'assistant')) {
          const r = fullFrom(j, key, base, kind);
          if (r) return r;
        }
      }
      carry = data.subarray(0, first + needle.length);
      pos = start;
    }
    throw new Error('no such item');
  } finally {
    await fh.close();
  }
}

function fullFrom(j, key, base, kind) {
  const c = j.message?.content;
  const cap = (t) => {
    const r = redact(t);
    return r.length > FULL_MAX ? { text: r.slice(0, FULL_MAX), cut: true } : { text: r };
  };
  if (kind === 'result') {
    const b = Array.isArray(c) ? c.find((x) => x?.type === 'tool_result' && x.tool_use_id === base) : null;
    return b ? cap(blockText(b.content)) : null;
  }
  if (kind === 'tool') {
    const b = Array.isArray(c) ? c.find((x) => x?.type === 'tool_use' && x.id === base) : null;
    if (!b) return null;
    const inp = b.input || {};
    if (typeof inp.old_string === 'string' || Array.isArray(inp.edits)) {
      const edits = Array.isArray(inp.edits) ? inp.edits : [inp];
      return { edits: edits.slice(0, 40).map((e) => ({ old: redact(e?.old_string || '').slice(0, FULL_MAX / 4), new: redact(e?.new_string || '').slice(0, FULL_MAX / 4) })) };
    }
    if (typeof inp.command === 'string') return cap(inp.command);
    if (typeof inp.content === 'string') return cap(inp.content);
    if (typeof inp.prompt === 'string') return cap(inp.prompt);
    if (typeof inp.plan === 'string') return cap(inp.plan);
    return cap(JSON.stringify(inp, null, 2));
  }
  if (j.origin?.kind === 'peer' && typeof j.origin.body === 'string') return cap(cleanPrompt(j.origin.body));
  const i = /\.(\d+)$/.exec(key) ? Number(/\.(\d+)$/.exec(key)[1]) : -1;
  if (Array.isArray(c)) {
    const blocks = i >= 0 ? [c[i]] : c;
    const b = blocks.find((x) => x?.type === 'text' || x?.type === 'thinking');
    if (b) return cap(b.type === 'thinking' ? b.thinking : b.text);
    return cap(cleanPrompt(blockText(c.filter((x) => x?.type !== 'tool_result'))));
  }
  return cap(cleanPrompt(blockText(c)));
}

// ---------------------------------------------------------------- summaries

// The last thing Claude said, for "finished" notifications and the summary
export async function lastReply(file) {
  try {
    const { items } = await readPage(file, { budget: 40_000, maxItems: 60 });
    for (let i = items.length - 1; i >= 0; i--) if (items[i].k === 'claude') return items[i].text;
  } catch { /* none */ }
  return '';
}

// What a session did since `since` (ms): prompts, tool calls, files changed, its last reply. Reads
// back from the end until the records are older than that (at most `maxBytes`).
export async function activity(file, since, { maxBytes = 16 * 1024 * 1024 } = {}) {
  const out = { prompts: 0, tools: 0, files: [], last: '', lastAt: 0, firstAt: 0 };
  const files = new Set();
  let before = Infinity;
  let read = 0;
  try {
    for (;;) {
      const { items, from, to } = await readPage(file, { before, budget: 400_000, maxItems: 2000 });
      read += (Number.isFinite(before) ? before : to) - from;
      let older = false;
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        if (it.at && it.at < since) { older = true; continue; }
        if (it.k === 'you') { out.prompts++; out.firstAt = it.at || out.firstAt; }
        if (it.k === 'tool') { out.tools++; if (it.kind === 'edit' && it.file) files.add(it.file); }
        if (it.k === 'claude' && !out.last) { out.last = it.text; out.lastAt = it.at; }
      }
      if (older || from === 0 || read > maxBytes) break;
      before = from;
    }
  } catch { /* what we have */ }
  out.files = [...files].slice(0, 30);
  return out;
}

// ---------------------------------------------------------------- folders, for new sessions

// The folders Claude Code has worked in (from each project's newest transcript), newest first.
// Only folders that still exist.
let foldersCache = { at: 0, list: [] };
export async function folders({ maxAge = 60_000, limit = 40 } = {}) {
  if (Date.now() - foldersCache.at < maxAge) return foldersCache.list;
  let dirs = [];
  try { dirs = await readdir(PROJECTS_DIR, { withFileTypes: true }); } catch { return []; }
  const found = [];
  await Promise.all(dirs.filter((d) => d.isDirectory()).map(async (d) => {
    const dir = path.join(PROJECTS_DIR, d.name);
    let newest = null;
    try {
      for (const f of await readdir(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const st = await stat(path.join(dir, f));
        if (!newest || st.mtimeMs > newest.at) newest = { file: path.join(dir, f), at: st.mtimeMs };
      }
    } catch { return; }
    if (!newest) return;
    const cwd = await cwdOf(newest.file);
    if (!cwd || !path.isAbsolute(cwd)) return;
    try { if (!(await stat(cwd)).isDirectory()) return; } catch { return; }
    found.push({ cwd, at: newest.at });
  }));
  const seen = new Set();
  const list = found.sort((a, b) => b.at - a.at).filter((f) => !seen.has(f.cwd) && seen.add(f.cwd)).slice(0, limit)
    .map((f) => ({ cwd: f.cwd, name: path.basename(f.cwd) || f.cwd, path: shortPath(f.cwd), at: Math.round(f.at) }));
  foldersCache = { at: Date.now(), list };
  return list;
}

// The folder a transcript was written in: the `cwd` of its first records
export async function cwdOf(file) {
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return '';
  try {
    const buf = Buffer.alloc(256 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const m = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(buf.toString('utf8', 0, bytesRead));
    return m ? JSON.parse(`"${m[1]}"`) : '';
  } catch {
    return '';
  } finally {
    await fh.close();
  }
}

// ---------------------------------------------------------------- search

// Your prompts and Claude's replies that contain `q` (case ignored), in the conversations changed in
// the last `days`, newest first. Stops at `limit` hits or after `ms`; says how far it got.
export async function search(q, { days = 30, limit = 40, ms = 4000, titleOf = () => '' } = {}) {
  const query = String(q || '').trim();
  if (query.length < 2) throw new Error('type at least two letters');
  if (query.length > 100) throw new Error('too long');
  const began = Date.now();
  const lower = query.toLowerCase();
  // one case-blind test per chunk, on its bytes as Latin-1 (fast); the lines of a chunk that passes
  // are then read properly. Letters outside ASCII match as typed.
  const probe = new RegExp(Buffer.from(query).toString('latin1').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const since = Date.now() - days * 86_400_000;
  let files = [];
  try {
    for (const d of await readdir(PROJECTS_DIR, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      for (const f of await readdir(path.join(PROJECTS_DIR, d.name)).catch(() => [])) {
        if (!f.endsWith('.jsonl') || !isSessionId(f.slice(0, -6))) continue;
        const p = path.join(PROJECTS_DIR, d.name, f);
        const st = await stat(p).catch(() => null);
        if (st && st.mtimeMs >= since) files.push({ p, at: st.mtimeMs, size: st.size });
      }
    }
  } catch { /* nothing */ }
  files = files.sort((a, b) => b.at - a.at);
  const hits = [];
  let searched = 0;
  for (const f of files) {
    if (hits.length >= limit || Date.now() - began > ms) break;
    searched++;
    const session = path.basename(f.p, '.jsonl');
    let fh;
    try {
      fh = await open(f.p, 'r');
      let pos = 0;
      let carry = Buffer.alloc(0);
      while (pos < f.size && hits.length < limit && Date.now() - began <= ms) {
        const buf = Buffer.alloc(Math.min(CHUNK * 2, f.size - pos));
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
        pos += bytesRead;
        const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
        const last = data.lastIndexOf(10);
        const whole = last >= 0 ? data.subarray(0, last + 1) : Buffer.alloc(0);
        carry = last >= 0 ? data.subarray(last + 1) : data;
        if (!probe.test(whole.toString('latin1'))) continue;
        let s = 0;
        while (s < whole.length && hits.length < limit) {
          const e = whole.indexOf(10, s);
          const j = parse(whole, s, e);
          s = e + 1;
          if (!j || (j.type !== 'user' && j.type !== 'assistant')) continue;
          for (const it of itemsOf(j)) {
            if ((it.k !== 'you' && it.k !== 'claude') || !it.text) continue;
            const at = it.text.toLowerCase().indexOf(lower);
            if (at < 0) continue;
            const a = Math.max(0, at - 70);
            const snippet = `${a > 0 ? '…' : ''}${it.text.slice(a, at + query.length + 110).replace(/\s+/g, ' ')}${at + query.length + 110 < it.text.length ? '…' : ''}`;
            hits.push({ session, id: it.id, who: it.k, at: it.at, snippet, title: titleOf(session) || '', folder: path.basename(String(j.cwd || '')) });
            break;
          }
        }
      }
    } catch { /* the next */ } finally { await fh?.close().catch(() => {}); }
  }
  hits.sort((a, b) => b.at - a.at);
  return { hits, searched, of: files.length, done: searched === files.length && Date.now() - began <= ms };
}

// ---------------------------------------------------------------- recent conversations, to resume

// The name Claude Code gave a conversation (or you did, with /rename): the last ai-title or
// custom-title record near its end
export async function titleOf(file, { tail = 512 * 1024 } = {}) {
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return '';
  try {
    const { size } = await fh.stat();
    const from = Math.max(0, size - tail);
    const buf = Buffer.alloc(size - from);
    const { bytesRead } = await fh.read(buf, 0, buf.length, from);
    const text = buf.toString('utf8', 0, bytesRead);
    let custom = '';
    let ai = '';
    for (const m of text.matchAll(/"(customTitle|aiTitle)":"((?:[^"\\]|\\.){1,400})"/g)) {
      try {
        const t = JSON.parse(`"${m[2]}"`).replace(/\s+/g, ' ').trim().slice(0, 80);
        if (m[1] === 'customTitle') custom = t; else ai = t;
      } catch { /* a cut-off one */ }
    }
    return custom || ai;
  } catch {
    return '';
  } finally {
    await fh.close();
  }
}

// The conversations changed in the last `days`, newest first: { session, title, folder, at }
export async function recent({ days = 14, limit = 30 } = {}) {
  const since = Date.now() - days * 86_400_000;
  const files = [];
  try {
    for (const d of await readdir(PROJECTS_DIR, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      for (const f of await readdir(path.join(PROJECTS_DIR, d.name)).catch(() => [])) {
        if (!f.endsWith('.jsonl') || !isSessionId(f.slice(0, -6))) continue;
        const p = path.join(PROJECTS_DIR, d.name, f);
        const st = await stat(p).catch(() => null);
        if (st && st.mtimeMs >= since && st.size > 0) files.push({ p, at: st.mtimeMs });
      }
    }
  } catch { /* none */ }
  const top = files.sort((a, b) => b.at - a.at).slice(0, limit);
  return Promise.all(top.map(async (f) => {
    const cwd = await cwdOf(f.p);
    return { session: path.basename(f.p, '.jsonl'), title: await titleOf(f.p), folder: path.basename(cwd) || '', at: Math.round(f.at) };
  }));
}
