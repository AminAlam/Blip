// Fresh plan figures. Claude Code fetches its usage figures rarely (around when a session starts,
// and when you open /usage): with sessions that stay open for days they go a day old. So now and
// then the bridge asks Claude Code for them the way Claude Code's own SDK does: it runs `claude -p`
// and sends one `get_usage` control request. Claude Code fetches the figures with its own login,
// exactly as /usage does, rewrites the cache that usage.js reads, and answers with the figures.
//
// The bridge itself still makes no network call and never sees a credential. The headless Claude
// Code sends no prompt (no tokens used), saves no session, and runs with hooks off (it would
// otherwise show up as a session), no settings files, no MCP servers and no slash commands.
//
// When: figures older than 10 minutes are refreshed if Claude Code did something since they were
// fetched, or once a limit's reset time has passed; otherwise once an hour (the plan is shared with
// claude.ai and other machines). See docs/02-bridge.md ("Usage").
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const EVERY_MS = 10 * 60_000;      // while you work, the figures are at most this old
export const IDLE_MS = 60 * 60_000;       // when nothing happened since the last figures
const FIRST_MS = 30_000;                  // after the bridge starts: Claude Code may be fetching anyway
const TICK_MS = 60_000;
const TIMEOUT_MS = 30_000;                // an answer takes under two seconds
const UNAVAILABLE_MS = 6 * 60 * 60_000;   // no plan limits on this login (an API key): look again this rarely
const MAX_OUT = 1 << 20;

const CLAUDE_JSON = path.join(os.homedir(), '.claude.json');

const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--no-session-persistence', '--setting-sources', 'local', '--settings', '{"disableAllHooks":true}',
  '--strict-mcp-config', '--disable-slash-commands'];

const isExecutable = (p) => {
  try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; }
};

// Where `claude` is. The menu bar app and the service start the bridge with a short PATH, so look in
// the usual install places too. BUDDY_CLAUDE names it outright.
export function findClaude(env = process.env) {
  if (env.BUDDY_CLAUDE) return isExecutable(env.BUDDY_CLAUDE) ? env.BUDDY_CLAUDE : null;
  const home = os.homedir();
  const dirs = [
    ...(env.PATH || '').split(path.delimiter),
    path.join(home, '.local', 'bin'),          // the native installer
    path.join(home, '.claude', 'local'),       // the older local install
    '/opt/homebrew/bin', '/usr/local/bin',
    path.dirname(process.execPath),            // npm -g, with the bridge's own node
    path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.volta', 'bin'),
  ];
  for (const dir of dirs) {
    if (dir && path.isAbsolute(dir) && isExecutable(path.join(dir, 'claude'))) return path.join(dir, 'claude');
  }
  return null;
}

// One question to Claude Code. Resolves once it has exited (so its cache is written) to
// {ok: true, available, utilization} or {ok: false, why}.
export function askClaude(claude, { timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, DISABLE_AUTOUPDATER: '1' };
    delete env.CLAUDECODE;                     // a bridge started from a session: this is not its child
    delete env.CLAUDE_CODE_ENTRYPOINT;
    const id = `buddy-usage-${Date.now().toString(36)}`;
    let child;
    try {
      child = spawn(claude, ARGS, { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ ok: false, why: e.code || e.message });
    }
    let out = '', err = '', size = 0, answer = null, failed = null, settled = false;
    const settle = (r) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
    const stop = (why) => { failed ||= why; child.kill('SIGKILL'); };
    const timer = setTimeout(() => stop(`no answer in ${Math.round(timeoutMs / 1000)} s`), timeoutMs);

    child.on('error', (e) => {
      failed ||= e.code === 'ENOENT' ? 'claude not found' : e.code || e.message;
      if (child.pid === undefined) settle({ ok: false, why: failed });   // never started: no 'close' to wait for
    });
    child.stdin.on('error', () => {});         // it may exit before reading
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.stdout.on('data', (d) => {
      size += d.length;
      if (size > MAX_OUT) return stop('too much output');
      out += d;
      let nl;
      while ((nl = out.indexOf('\n')) !== -1) {
        const line = out.slice(0, nl);
        out = out.slice(nl + 1);
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        const r = o?.type === 'control_response' ? o.response : null;
        if (!r || (r.request_id !== undefined && r.request_id !== id)) continue;
        if (r.subtype === 'success') {
          const u = r.response || {};
          answer = { ok: true, available: u.rate_limits_available !== false, utilization: u.rate_limits ?? null };
        } else {
          failed ||= `Claude Code said: ${String(r.error || r.subtype || 'error').split('\n')[0].slice(0, 120)}`;
        }
        child.stdin.end();                     // nothing more to ask: it exits
      }
    });
    child.on('close', (code) => {
      if (answer && !failed) return settle(answer);
      const said = err.trim().split('\n').filter(Boolean).pop();
      settle({ ok: false, why: failed || (said ? `claude exited (${code}): ${said.slice(0, 120)}` : `claude exited (${code}) without an answer`) });
    });
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'get_usage', skip_behaviors: true } }) + '\n');
  });
}

// usage: from usage.js. enabled(): the setting. lastActivity(): when Claude Code last did something
// on this machine (the last hook), in ms.
export function createPlanRefresh({ usage, log = () => {}, enabled = () => true, lastActivity = () => 0, ask = askClaude, find = findClaude }) {
  let claude = null, lookedAt = 0;
  let running = false, notBefore = Date.now() + FIRST_MS, failures = 0, worked = false;
  let lastTry = 0, lastOk = 0, error = null, unavailable = false, loggedWhy = null;

  // Figures under 10 minutes old are never refreshed: Claude Code would answer from its cache.
  function due(now, soon) {
    const plan = usage.view(now).plan;
    const at = plan?.at ?? 0;
    if (now - at < EVERY_MS) return false;
    return soon || lastActivity() > at || now - at >= IDLE_MS || Boolean(plan?.limits.some((l) => l.expired));
  }

  function fail(why, now) {
    failures++;
    error = why;
    const wait = Math.min(EVERY_MS * 2 ** (failures - 1), IDLE_MS);
    notBefore = now + wait;
    if (why !== loggedWhy) {
      loggedWhy = why;
      log(`usage: could not get fresh plan figures from Claude Code (${why}); trying again in ${Math.round(wait / 60_000)} min`);
    }
  }

  // soon: now rather than on the schedule (the setting was just turned on)
  async function tick({ soon = false } = {}) {
    const now = Date.now();
    if (running || !enabled() || (!soon && now < notBefore)) return;
    if (!fs.existsSync(CLAUDE_JSON)) return;   // no Claude Code in this home: nothing to refresh
    if (!due(now, soon)) return;
    if (!claude) {
      if (lookedAt && now - lookedAt < IDLE_MS && !soon) return;
      lookedAt = now;
      claude = find();
      if (!claude) return fail('the claude command was not found; set BUDDY_CLAUDE to its path', now);
    }
    running = true;
    lastTry = now;
    const before = usage.planAt();
    let r;
    try { r = await ask(claude); } finally { running = false; }
    const done = Date.now();
    if (!r.ok) {
      if (r.why === 'claude not found') claude = null;   // moved or uninstalled: look again next time
      return fail(r.why, done);
    }
    if (!r.available) {
      // an API key or a cloud provider: there are no plan limits to show
      unavailable = true; error = null; failures = 0; notBefore = done + UNAVAILABLE_MS;
      if (loggedWhy !== 'unavailable') { loggedWhy = 'unavailable'; log('usage: Claude Code has no plan limits on this login; looking again in 6 h'); }
      return;
    }
    unavailable = false;
    // Claude Code has rewritten its cache: read it, so the figures come by the usual way. If it
    // didn't (a version that no longer does), take them from the answer.
    await usage.checkPlan({ force: true, quiet: true });
    if (usage.planAt() <= before && r.utilization) usage.offerPlan({ fetchedAtMs: now, utilization: r.utilization }, { quiet: true });
    if (usage.planAt() <= before) return fail('Claude Code answered without newer figures', done);
    if (!worked || error) log(`usage: fresh plan figures from Claude Code (${claude}), every ${EVERY_MS / 60_000} min while it works`);
    worked = true; failures = 0; error = null; loggedWhy = null; lastOk = done; notBefore = 0;
  }

  return {
    start() { setInterval(() => tick().catch(() => {}), TICK_MS); },
    tick,
    poke() { notBefore = 0; tick({ soon: true }).catch(() => {}); },
    status: () => ({ on: enabled(), everyMs: EVERY_MS, idleMs: IDLE_MS, running, lastTry, lastOk, error, unavailable }),
  };
}
