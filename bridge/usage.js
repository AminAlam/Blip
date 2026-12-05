// Usage: how much of the Claude plan is left, and how much Claude wrote on each of the last 7 days.
//
// Two local sources, both read-only, nothing leaves the machine:
//
//  1. Plan limits: Claude Code caches what its /usage screen shows in ~/.claude.json, under
//     "cachedUsageUtilization". That is an internal cache, not an API: we cut that one value out of
//     the file, keep a whitelist of numbers and labels from it, and ignore everything else in the
//     file (it also holds account details, which are never parsed, stored, logged or passed on).
//     Anything unexpected means "keep the last good figures". Claude Code refreshes that cache
//     only now and then; plan-refresh.js asks it to, and hands over what it answered.
//
//  2. The week: token counts from the session transcripts in ~/.claude/projects/**/*.jsonl. Only the
//     usage numbers, the timestamp, the model and the project folder are taken from a line; message
//     content is never kept. Files are read incrementally (only bytes appended since last time).
//
// See docs/02-bridge.md ("Usage") for the shapes this module hands out.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CLAUDE_JSON = path.join(os.homedir(), '.claude.json');
const PROJECTS = path.join(os.homedir(), '.claude', 'projects');

export const DAYS = 7;                    // today and the six days before it, by local date
export const STALE_MS = 2 * 60 * 60_000;  // plan figures older than this are marked stale
const PLAN_POLL_MS = 20_000;              // look at ~/.claude.json's mtime this often
const SWEEP_MS = 60_000;                  // look for appended transcript bytes this often
const SAVE_MS = 5 * 60_000;               // write our own state at most this often
const CHUNK = 1 << 20;                    // read transcripts a megabyte at a time, yielding in between
const MAX_LINE = 64 << 20;                // give up on a "line" longer than this
const NL = 10;

const NEEDLE_USAGE = Buffer.from('"usage"');
const NEEDLE_ASSISTANT = Buffer.from('"type":"assistant"');

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// The local dates in the window, oldest first.
function windowKeys(now = Date.now()) {
  const noon = new Date(now); noon.setHours(12, 0, 0, 0);
  const keys = [];
  for (let i = DAYS - 1; i >= 0; i--) { const d = new Date(noon); d.setDate(noon.getDate() - i); keys.push(dayKey(d.getTime())); }
  return keys;
}
function windowStart(now = Date.now()) {
  const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (DAYS - 1));
  return d.getTime();
}

const emptyDay = () => ({ out: 0, input: 0, cacheWrite: 0, cacheRead: 0, messages: 0, models: {}, projects: {} });
const tick = () => new Promise((resolve) => setImmediate(resolve));

// ------------------------------------------------------------------ plan limits

// Cut the value of a top-level-looking key out of JSON text without parsing the rest of the file.
function sliceObject(text, key) {
  const at = text.indexOf(`"${key}"`);
  if (at === -1) return null;
  let i = at + key.length + 2;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] !== ':') return null;
  i++;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] !== '{') return null;
  let depth = 0, inString = false;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (inString) {
      if (c === '\\') j++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(i, j + 1);
  }
  return null;
}

const str = (v, max = 24) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const pct = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v * 10) / 10)) : null);
const when = (v) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : 0; };

const WEEK = 7 * 86400, FIVE_HOURS = 5 * 3600;

// One limit, in our own words. `label` and `caption` are for the buddy (short), `name` for the Mac.
function limit(key, label, name, used, resetsAt, windowSec, active, severity) {
  if (used === null) return null;
  const caption = label === 'week' ? 'left this week' : label === '5h' ? 'left this session' : windowSec === WEEK ? `left: ${label} week` : `left: ${label}`;
  return { key, label, name, caption: caption.slice(0, 17), used, resetsAt, windowSec, active, severity };
}

// The whitelist: everything we take from the cache passes through here.
function normalizePlan(cache) {
  const at = Number(cache?.fetchedAtMs);
  const u = cache?.utilization;
  if (!Number.isFinite(at) || at <= 0 || !u || typeof u !== 'object') return null;
  const limits = [];
  if (Array.isArray(u.limits) && u.limits.length) {
    for (const l of u.limits.slice(0, 8)) {
      if (!l || typeof l !== 'object') continue;
      const kind = str(l.kind, 32), group = str(l.group, 32);
      const model = str(l.scope?.model?.display_name, 14);
      const what = `${kind} ${group}`;
      const weekly = /week|seven_day/.test(what), session = /five_hour|session/.test(what);
      const span = weekly ? 'week' : session ? '5h' : str((group || kind).replace(/_/g, ' '), 8) || 'limit';
      const spanName = weekly ? 'This week' : session ? 'This session (5 h)' : str((kind || group).replace(/_/g, ' '), 24) || 'Limit';
      limits.push(limit(kind || group || `limit${limits.length}`, model || span, model ? `${spanName}, ${model}` : weekly ? 'This week, all models' : spanName,
        pct(l.percent_precise ?? l.percent), when(l.resets_at), weekly ? WEEK : session ? FIVE_HOURS : 0,
        l.is_active !== false, str(l.severity, 12) || 'normal'));
    }
  } else {
    // the older shape: one object per limit
    const old = (key, label, name, windowSec) => {
      const l = u[key];
      if (l && typeof l === 'object') limits.push(limit(key, label, name, pct(l.utilization_precise ?? l.utilization), when(l.resets_at), windowSec, true, 'normal'));
    };
    old('five_hour', '5h', 'This session (5 h)', FIVE_HOURS);
    old('seven_day', 'week', 'This week, all models', WEEK);
    old('seven_day_opus', 'Opus', 'This week, Opus', WEEK);
    old('seven_day_sonnet', 'Sonnet', 'This week, Sonnet', WEEK);
  }
  const breakdown = [];
  if (Array.isArray(u.seven_day_breakdown?.rows)) {
    for (const r of u.seven_day_breakdown.rows.slice(0, 8)) {
      const name = str(r?.display_name), percent = pct(r?.percent);
      if (name && percent !== null) breakdown.push({ name, percent });
    }
  }
  return { at, limits: limits.filter(Boolean), breakdown };
}

// ------------------------------------------------------------------ the module

export function createUsage({ file, log = () => {}, onChange = () => {} }) {
  // What we keep on disk: the plan figures as normalized above, and for the transcripts the byte
  // offset reached in each file, the totals per day and the message ids already counted.
  const store = { v: 1, plan: null, refreshes: [], files: {}, days: {}, ids: {} };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved?.v === 1) Object.assign(store, saved);
  } catch { /* first run */ }

  let planMtime = 0;
  let scanning = false, scannedAt = 0, firstScan = true;
  let dirty = false, touched = false, lastSave = Date.now();
  let cache = null;  // the days as others see them, rebuilt when something changed

  const changed = () => { cache = null; dirty = true; onChange(); };

  async function save(force = false) {
    if (!dirty || (!force && Date.now() - lastSave < SAVE_MS)) return;
    dirty = false; lastSave = Date.now();
    try {
      await fsp.writeFile(`${file}.tmp`, JSON.stringify(store));
      await fsp.rename(`${file}.tmp`, file);
    } catch (err) { log(`usage: could not save (${err.code || err.message})`); }
  }

  // ---- plan

  // Figures in the cache's shape ({fetchedAtMs, utilization}), from the cache or straight from
  // Claude Code: taken if usable and newer than ours. `quiet` when plan-refresh.js asked for them
  // (it logs for itself), so a refresh every few minutes doesn't fill the log.
  function offerPlan(raw, { quiet = false } = {}) {
    const plan = normalizePlan(raw);
    if (!plan || !plan.limits.length) return false;            // nothing usable: keep what we have
    if (store.plan && plan.at <= store.plan.at) return false;  // not newer
    store.plan = plan;
    store.refreshes = [...store.refreshes, plan.at].slice(-40);
    const hm = new Date(plan.at);
    if (!quiet) log(`usage: plan figures refreshed (fetched ${pad(hm.getHours())}:${pad(hm.getMinutes())})`);
    changed();
    save(true);
    return true;
  }

  async function pollPlan({ force = false, quiet = false } = {}) {
    try {
      const st = await fsp.stat(CLAUDE_JSON);
      if (st.mtimeMs === planMtime && !force) return;
      planMtime = st.mtimeMs;
      const slice = sliceObject(await fsp.readFile(CLAUDE_JSON, 'utf8'), 'cachedUsageUtilization');
      if (slice) offerPlan(JSON.parse(slice), { quiet });
    } catch { /* missing, half-written or not JSON: keep the last good figures */ }
  }

  // ---- transcripts

  function count(text, startMs) {
    let o;
    try { o = JSON.parse(text); } catch { return; }
    if (o?.type !== 'assistant') return;
    const m = o.message, u = m?.usage;
    if (!u || typeof u !== 'object') return;
    const t = Date.parse(o.timestamp);
    if (!Number.isFinite(t) || t < startMs) return;
    const id = typeof m.id === 'string' ? m.id : typeof o.requestId === 'string' ? o.requestId : null;
    if (!id) return;
    const n = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
    const out = n(u.output_tokens);
    const key = dayKey(t);
    const day = store.days[key] || (store.days[key] = emptyDay());
    const ids = store.ids[key] || (store.ids[key] = {});
    const model = modelName(m.model), project = str(path.basename(String(o.cwd || '')), 32) || '?';
    let add = out;
    if (id in ids) {                     // the same message is written once per content block
      if (out <= ids[id]) return;
      add = out - ids[id];               // rarely a later copy carries the final, larger count
    } else {
      day.messages++;
      day.input += n(u.input_tokens);
      day.cacheWrite += n(u.cache_creation_input_tokens);
      day.cacheRead += n(u.cache_read_input_tokens);
    }
    ids[id] = out;
    day.out += add;
    if (add) {
      day.models[model] = (day.models[model] || 0) + add;
      day.projects[project] = (day.projects[project] || 0) + add;
    }
    cache = null; dirty = true; touched = true;
  }

  // Lines that can matter contain "usage" and "type":"assistant": find those in the raw bytes and
  // only turn those lines into text.
  function takeLines(buf, startMs) {
    let from = 0;
    while (from < buf.length) {
      const hit = buf.indexOf(NEEDLE_USAGE, from);
      if (hit === -1) return;
      const start = Math.max(from, buf.lastIndexOf(NL, hit) + 1);
      let end = buf.indexOf(NL, hit);
      if (end === -1) end = buf.length;
      const line = buf.subarray(start, end);
      if (line.indexOf(NEEDLE_ASSISTANT) !== -1) count(line.toString('utf8'), startMs);
      from = end + 1;
    }
  }

  async function scanFile(name, size, startMs) {
    const rec = store.files[name] || (store.files[name] = { off: 0 });
    if (size < rec.off) rec.off = 0;  // replaced by a shorter file: read it again (ids stop double counting)
    if (size === rec.off) return;
    const fh = await fsp.open(name, 'r');
    try {
      const buf = Buffer.allocUnsafe(CHUNK);
      let pos = rec.off, carry = [], carried = 0;
      while (pos < size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, size - pos), pos);
        if (!bytesRead) break;
        pos += bytesRead;
        const chunk = buf.subarray(0, bytesRead);
        const lastNl = chunk.lastIndexOf(NL);
        if (lastNl === -1) {             // still inside one long line
          carry.push(Buffer.from(chunk)); carried += bytesRead;
          if (carried > MAX_LINE) { carry = []; carried = 0; rec.off = pos; }
          continue;
        }
        takeLines(carried ? Buffer.concat([...carry, chunk.subarray(0, lastNl + 1)]) : chunk.subarray(0, lastNl + 1), startMs);
        const rest = chunk.subarray(lastNl + 1);
        carry = rest.length ? [Buffer.from(rest)] : []; carried = rest.length;
        rec.off = pos - carried;         // a line without its newline yet is read again next time
        await tick();                    // let hooks and the serial port through
      }
    } finally {
      await fh.close();
    }
  }

  async function sweep() {
    if (scanning) return;
    scanning = true;
    const began = Date.now();
    try {
      const startMs = windowStart(began);
      const keep = new Set(windowKeys(began));
      for (const k of Object.keys(store.days)) if (!keep.has(k)) { delete store.days[k]; cache = null; dirty = true; }
      for (const k of Object.keys(store.ids)) if (!keep.has(k)) delete store.ids[k];

      let names = [];
      try { names = await fsp.readdir(PROJECTS, { recursive: true }); } catch { /* no transcripts */ }
      const seen = new Set();
      let read = 0;
      for (const rel of names) {
        if (!rel.endsWith('.jsonl')) continue;
        const name = path.join(PROJECTS, rel);
        let st;
        try { st = await fsp.stat(name); } catch { continue; }
        if (st.mtimeMs < startMs) continue;   // nothing from the window in there
        seen.add(name);
        if (store.files[name]?.off === st.size) continue;
        try { await scanFile(name, st.size, startMs); read++; } catch { /* unreadable right now: next time */ }
      }
      for (const name of Object.keys(store.files)) if (!seen.has(name)) delete store.files[name];
      scannedAt = Date.now();
      if (touched) { touched = false; onChange(); }
      if (firstScan) log(`usage: transcripts read (${seen.size} files in the window, ${read} had new lines, ${Date.now() - began} ms)`);
      save(firstScan);
      firstScan = false;
    } finally {
      scanning = false;
    }
  }

  // ---- what others see

  function view(now = Date.now()) {
    if (!cache || cache.day !== dayKey(now)) {
      const top = (o, n) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n));
      cache = {
        day: dayKey(now),
        days: windowKeys(now).map((day) => {
          const d = store.days[day] || emptyDay();
          return { day, out: d.out, input: d.input, cacheWrite: d.cacheWrite, cacheRead: d.cacheRead, messages: d.messages, models: top(d.models, 6), projects: top(d.projects, 6) };
        }),
      };
    }
    const limits = store.plan ? orderLimits(store.plan.limits, now) : [];
    const weekly = limits.find((l) => l.windowSec === WEEK && !l.expired && l.resetsAt);
    return {
      plan: store.plan ? { ...store.plan, limits } : null,
      weekStart: weekly ? weekly.resetsAt - WEEK * 1000 : 0,   // when the plan's current week began (0 = unknown)
      staleMs: STALE_MS,
      metric: 'output_tokens',   // what `out` and the bars count
      days: cache.days,          // oldest first, today last
      scannedAt,
    };
  }

  function start() {
    pollPlan();
    setInterval(pollPlan, PLAN_POLL_MS);
    setTimeout(sweep, 1500);
    setInterval(sweep, SWEEP_MS);
  }

  return {
    start, view, offerPlan,
    checkPlan: pollPlan,                    // read the cache now ({force: true}: even if its mtime didn't change)
    planAt: () => store.plan?.at ?? 0,      // when the figures we have were fetched (0 = none)
    refreshes: () => store.refreshes,
  };
}

// "claude-opus-4-5-20251101" -> "Opus"
function modelName(model) {
  const m = String(model || '').toLowerCase();
  for (const family of ['opus', 'sonnet', 'haiku', 'fable']) if (m.includes(family)) return family[0].toUpperCase() + family.slice(1);
  return str(m.replace(/^claude-/, '').replace(/[<>]/g, ''), 16) || 'other';
}

// The limit to lead with is the one closest to running out among the ones in force; a limit whose
// reset time has passed has an unknown figure until Claude Code fetches again.
export function orderLimits(limits, now = Date.now()) {
  const rank = (l) => (expired(l, now) ? -1000 : (l.active ? 0 : -200) + l.used);
  return [...limits].sort((a, b) => rank(b) - rank(a)).map((l) => {
    const left = Math.round((100 - l.used) * 10) / 10;
    return { ...l, left, expired: expired(l, now), low: left <= 10 || !['normal', ''].includes(l.severity) };
  });
}
const expired = (l, now) => Boolean(l.resetsAt) && l.resetsAt <= now;

// How far through its window a limit is, 0..1 (for the "even pace" mark), or null.
export function pace(l, now = Date.now()) {
  if (!l.windowSec || !l.resetsAt || l.resetsAt <= now) return null;
  const k = 1 - (l.resetsAt - now) / (l.windowSec * 1000);
  return k >= 0 && k <= 1 ? k : null;
}
