// How long Claude waits for you: what each session is asking right now, and the waiting meter.
//
// What a session asks ("asks")
//   A session waits from the moment Claude asks (a permission, a question, a plan) until you answer.
//   The hooks say when it asks, not when you answer, and a session can do other things meanwhile: a
//   tool that ran in parallel finishes, a subagent goes on. So each request is kept until something
//   shows that it was answered (settle, below, and Claude Code's own list of sessions, server.js),
//   and the session waits for as long as one is open.
//
// The meter
//   "Claude waited for you 14 min today": time on the clock during which at least one session was
//   waiting for an answer from you. Two sessions waiting for the same five minutes make five. Only
//   while the bridge runs and the computer is awake, and not while away mode is on. Midnight splits
//   it. "You usually answer in 40 s": the median, from request to answer, of your last 50 answers.
//   docs/02-bridge.md ("The waiting meter") has the whole definition. It is numbers only, it stays
//   in the settings file, and goes nowhere but the buddy, the app, the panel and paired phones.

import crypto from 'node:crypto';

// Blip loses its patience in steps, seconds since the request: the firmware's WAIT_FROM, in buddy.ino.
// Only for "Try the faces" (/api/simulate): the buddy works them out itself.
export const STAGES = { fine: 0, watch: 120, drum: 300, sigh: 900, web: 1800, bones: 7200 };

// ---------------------------------------------------------------- what a session asks

const SAME_STEP_MS = 1500;      // tool calls of one message start this close together: later ones mean Claude went on
const LINK_MS = 5000;           // the hooks are async: a tool call can be reported this long after the request for it
const PROMPT_GRACE_MS = 2000;   // ... and so can the prompt that led to the request

const keyOf = (input) => { try { return crypto.createHash('sha256').update(JSON.stringify(input ?? {})).digest('base64'); } catch { return ''; } };
const idOf = (ev) => (typeof ev.tool_use_id === 'string' ? ev.tool_use_id : '');
const agentOf = (ev) => String(ev.agent_id || '');

// s.asks: the open requests of a session, oldest first. look: { detail, action }, how it is shown
export const newAsk = (at, look = {}, of = {}) => ({ at, tool: '', key: '', id: '', agent: '', ...of, ...look });

// A request came (PermissionRequest, or the tool call of a question, which comes as both).
export function ask(s, ev, look, at) {
  const of = { tool: String(ev.tool_name || ''), key: keyOf(ev.tool_input), agent: agentOf(ev) };
  const step = s.steps.findLast((x) => x.tool === of.tool && x.key === of.key && x.agent === of.agent);
  of.id = idOf(ev) || step?.id || '';
  const same = s.asks.find((a) => a.tool === of.tool && a.key === of.key && a.agent === of.agent && (!a.id || !of.id || a.id === of.id));
  if (same) { same.id ||= of.id; return; }
  // the dialog was reported before the request itself (Notification): it's the same one
  s.asks = s.asks.filter((a) => a.tool || at - a.at > LINK_MS);
  s.asks.push(newAsk(at, look, of));
}

// Takes the requests that `test` picks off the list, and returns them. Their tool calls are done with:
// the same command asked about again is another one.
export function take(s, test) {
  const out = s.asks.filter(test);
  if (out.length) {
    s.asks = s.asks.filter((a) => !out.includes(a));
    s.steps = s.steps.filter((x) => !x.id || !out.some((a) => a.id === x.id));
  }
  return out;
}

// A request held for the phones was settled (remote.js): which of the session's it is.
export const isFor = (r) => (a) => a.tool === r.tool && a.agent === r.agent && a.key === keyOf(r.input);

// What a hook event says about the open requests: [those it shows were answered], or with `gone`,
// those that went away without an answer. held: a phone can still answer this session, so a guess
// (Claude went on, so it must have been answered) doesn't count.
export function settle(s, ev, at, held = false) {
  const id = idOf(ev);
  const agent = agentOf(ev);
  const of = { tool: String(ev.tool_name || ''), key: keyOf(ev.tool_input) };
  switch (ev.hook_event_name) {
    case 'PreToolUse': {
      const mine = s.asks.find((a) => !a.id && a.tool === of.tool && a.key === of.key && a.agent === agent && at - a.at < LINK_MS);
      if (mine && id) mine.id = id;
      s.steps = [...s.steps.slice(-19), { id, agent, ...of }];
      if (held) return { asks: [] };
      // the same agent takes another step: it isn't waiting any more
      return { asks: take(s, (a) => a !== mine && a.agent === agent && at - a.at > SAME_STEP_MS && !(id && a.id === id)) };
    }
    case 'PostToolUse':
    case 'PostToolUseFailure':
      s.steps = s.steps.filter((x) => !id || x.id !== id);
      return { asks: take(s, (a) => (a.id && id ? a.id === id : a.tool ? a.tool === of.tool && a.key === of.key : at - a.at > SAME_STEP_MS)) };
    case 'UserPromptSubmit':
      return { asks: take(s, (a) => at - a.at > PROMPT_GRACE_MS) };
    case 'Stop':
    case 'StopFailure':
      return { asks: take(s, () => true) };
    case 'SubagentStop':
      return { asks: take(s, (a) => agent && a.agent === agent) };
    case 'SessionStart':
      return ev.source === 'compact' ? { asks: [] } : { asks: take(s, () => true), gone: true };
    case 'Notification':
      return ev.notification_type === 'idle_prompt' ? { asks: take(s, () => true), gone: true } : { asks: [] };
    default:
      return { asks: [] };
  }
}

// ---------------------------------------------------------------- the meter

const GAP_MS = 60_000;    // no look for this long: the computer slept, and nobody kept anybody waiting
const ANSWERS = 50;       // "usually" is the median of this many, and takes at least ...
const ENOUGH = 5;         // ... this many to say

const midnight = (t) => new Date(t).setHours(0, 0, 0, 0);

// waitMs: today's, from before a restart; answers: how long the last ones took, ms, oldest first
export function createMeter({ now = Date.now, waitMs = 0, answers = [] } = {}) {
  let ms = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : 0;
  let took = (Array.isArray(answers) ? answers : []).filter((x) => Number.isFinite(x) && x >= 0).slice(-ANSWERS);
  let last = now();
  let on = false;

  // Is anyone waiting, from now on? Called on every change and every few seconds; what has passed
  // since the last look counts as it was then.
  function look(waiting = on) {
    const t = now();
    const day = midnight(t);
    if (last < day) ms = 0;                           // yesterday's
    const gap = t - last;
    if (on && gap > 0 && gap < GAP_MS) ms += t - Math.max(last, day);
    last = t;
    on = Boolean(waiting);
    return ms;
  }

  return {
    look,
    ms: () => look(),
    answered(t) { took = [...took, Math.max(0, Math.round(t))].slice(-ANSWERS); },
    answers: () => took,
    usual() {
      if (took.length < ENOUGH) return null;
      const x = [...took].sort((a, b) => a - b);
      const i = x.length >> 1;
      return x.length % 2 ? x[i] : Math.round((x[i - 1] + x[i]) / 2);
    },
  };
}

// 40 s, 14 min, 2 h 5 min
export function span(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

// The line under today's numbers, in the app, the panel and on the phone. Nothing on a day without work.
export function meterLine({ waitMs, usualMs, prompts }) {
  if (waitMs < 1000) return prompts ? "Claude hasn't had to wait for you today." : '';
  return `Claude waited for you ${span(waitMs)} today.${usualMs === null ? '' : ` You usually answer in ${span(usualMs)}.`}`;
}
