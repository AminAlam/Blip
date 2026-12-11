// What a phone can do on the Mac beyond answering and messaging (remote.js decides who may):
//
//   start a session    `claude --bg` in a folder Claude Code has already worked in, with a
//                      permission mode that always asks or plans first; never one that skips prompts
//   resume one         `claude --bg --resume <id>`, in the folder it ran in
//   stop one           `claude stop` for a background session (interactive ones are asked to stop
//                      at their next step, in remote.js)
//   what changed       the project's `git diff`, read-only, with git's hooks and outside programs off
//   photos             saved in a private folder for Claude to read, deleted after a day
//   keep awake         `caffeinate -i` while a session works (macOS)
//
// Every program is run directly (no shell), with fixed options, and only the phone's text as the
// prompt, after `--`.

import { execFile, spawn } from 'node:child_process';
import { mkdir, writeFile, readdir, stat, lstat, unlink, chmod, realpath } from 'node:fs/promises';
import { statSync } from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

// The permission modes a phone may start a session in: Claude still asks (manual), or asks for
// anything but edits (acceptEdits), or plans first (plan). Never bypassPermissions, dontAsk or auto.
export const START_MODES = { ask: 'manual', edits: 'acceptEdits', plan: 'plan' };

// Claude Code's own variables, from a bridge started inside a session, would confuse the new one
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k];
  return env;
}

// late: it ran out of time (and was killed); missing: there's no such program
function run(bin, args, { cwd, timeout = 20_000, max = 512 * 1024, env = cleanEnv() } = {}) {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, timeout, maxBuffer: max, env, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(stdout || ''), err: String(stderr || ''), cut: err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        late: Boolean(err?.killed && err.signal), missing: err?.code === 'ENOENT' });
    });
  });
}

const NAME = /^[A-Za-z0-9][\w .'()-]{0,59}$/;

// A new background session. Returns { id } (the short id `claude --bg` prints).
export async function startSession(claude, { cwd, prompt, name = '', mode = 'ask' }) {
  if (!claude) throw new Error('the claude command was not found on this Mac');
  const perm = START_MODES[mode];
  if (!perm) throw new Error('unknown mode');
  const text = String(prompt || '').trim();
  if (!text) throw new Error('write what the session should do');
  if (text.length > 8000) throw new Error('too long');
  const args = ['--bg', '--permission-mode', perm];
  const n = String(name || '').trim();
  if (n) {
    if (!NAME.test(n)) throw new Error('a name of letters, digits, spaces and . - _ only');
    args.push('--name', n);
  }
  args.push('--', text);
  const r = await run(claude, args, { cwd, timeout: 30_000 });
  const id = /backgrounded\s*·\s*([0-9a-f]{6,12})\b/.exec(r.out)?.[1] || /\b([0-9a-f]{8})\b/.exec(r.out)?.[1] || '';
  if (r.code !== 0 || !id) throw new Error(`claude didn't start the session${r.err ? `: ${r.err.trim().split('\n')[0].slice(0, 200)}` : ''}`);
  return { id };
}

// An ended (or archived) session, again, in the background
export async function resumeSession(claude, { sessionId, cwd, mode = 'ask' }) {
  if (!claude) throw new Error('the claude command was not found on this Mac');
  const perm = START_MODES[mode];
  if (!perm) throw new Error('unknown mode');
  const r = await run(claude, ['--bg', '--permission-mode', perm, '--resume', sessionId], { cwd, timeout: 30_000 });
  const id = /backgrounded\s*·\s*([0-9a-f]{6,12})\b/.exec(r.out)?.[1] || '';
  if (r.code !== 0) throw new Error(`claude didn't resume it${r.err ? `: ${r.err.trim().split('\n')[0].slice(0, 200)}` : ''}`);
  return { id, copy: /copy/i.test(r.out) };
}

// Stops a background session (its conversation is kept)
export async function stopBackground(claude, sessionId) {
  if (!claude) throw new Error('the claude command was not found on this Mac');
  let id = String(sessionId).slice(0, 8);
  const list = await run(claude, ['agents', '--json', '--all'], { timeout: 15_000 });
  try {
    const hit = JSON.parse(list.out).find((a) => a?.sessionId === sessionId);
    if (hit?.id && /^[0-9a-f]{4,16}$/.test(hit.id)) id = hit.id;
  } catch { /* the default */ }
  const r = await run(claude, ['stop', id], { timeout: 20_000 });
  if (r.code !== 0) throw new Error(`claude couldn't stop it${r.err ? `: ${r.err.trim().split('\n')[0].slice(0, 200)}` : ''}`);
  return { stopped: true };
}

// ---------------------------------------------------------------- what changed

const GIT_SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', '-c', 'color.ui=false',
  '-c', 'diff.external=', '-c', 'core.quotePath=false', '-c', 'status.showUntrackedFiles=normal'];
const FILE_DIFF_MAX = 14_000;
const DIFF_TOTAL = 100_000;

// Which git to run. Apple's /usr/bin/git is only a stub without the developer tools, and asks to
// install them in a window: use it only when they're there.
function gitBins() {
  const bins = ['/opt/homebrew/bin/git', '/usr/local/bin/git'];
  const appleTools = ['/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app/Contents/Developer/usr/bin/git'];
  for (const p of [...bins, ...appleTools]) { try { if (statSync(p).isFile()) return [p]; } catch { /* not here */ } }
  return process.platform === 'darwin' ? [] : ['git'];
}

const gitEnv = () => ({ ...cleanEnv(), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' });

// Whether a folder is in a git repository: { ok, bin, top, prefix, common } (prefix: the folder's
// path from the top, "" or "app/"; common: the real path of the repository's own folder, the same
// for all its worktrees), or { ok: false, reason, why } with what went wrong. `reason` is one word
// for the app to put in its own words: gone (no such folder), not-folder, denied (the Mac won't let
// Blip read it), no-git, timeout, not-repo (git's own "not a git repository", and only that), or git
// (anything else git said: `why` has its first line, as git wrote it).
export async function gitTop(cwd) {
  const bins = gitBins();
  if (!bins.length) return { ok: false, reason: 'no-git', why: 'git is not installed' };
  try {
    if (!(await stat(cwd)).isDirectory()) return { ok: false, reason: 'not-folder', why: 'not a folder' };
  } catch (e) {
    if (e.code === 'EACCES' || e.code === 'EPERM') return { ok: false, reason: 'denied', why: 'the Mac did not let Blip open the folder' };
    return { ok: false, reason: 'gone', why: 'the folder is not there any more' };
  }
  let first = null;
  for (const b of bins) {
    const r = await run(b, [...GIT_SAFE, '-C', cwd, 'rev-parse', '--show-toplevel', '--show-prefix', '--git-common-dir'], { env: gitEnv(), timeout: 8000 });
    if (r.code === 0) {
      const [top, prefix = '', dir = ''] = r.out.split('\n').map((l) => l.trim());
      // relative to the folder asked about (".git", "../.git") in the main checkout
      const common = dir ? await realpath(path.resolve(cwd, dir)).catch(() => path.resolve(cwd, dir)) : '';
      return { ok: true, bin: b, top, prefix, common };
    }
    if (!r.missing) first ||= r;
  }
  if (!first) return { ok: false, reason: 'no-git', why: 'git is not installed' };
  if (first.late) return { ok: false, reason: 'timeout', why: 'git took too long' };
  const said = first.err.split('\n').map((l) => l.trim()).find(Boolean) || `git exited with ${first.code}`;
  if (/^fatal: not a git repository\b/.test(said)) return { ok: false, reason: 'not-repo', why: 'not a git repository' };
  return { ok: false, reason: 'git', why: said.slice(0, 300) };
}

// The project's uncommitted changes: { git, branch, root, files: [{ path, st, add, del, diff, cut }], cut },
// or { git: false, reason, why } (gitTop)
export async function gitChanges(cwd, { redact = (t) => t } = {}) {
  const env = gitEnv();
  const top = await gitTop(cwd);
  if (!top.ok) return { git: false, reason: top.reason, why: top.why };
  const bin = top.bin;
  const git = (args, max) => run(bin, [...GIT_SAFE, '-C', cwd, ...args], { env, timeout: 12_000, max });
  const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim();
  const hasHead = (await git(['rev-parse', '--verify', '-q', 'HEAD'])).code === 0;
  const base = hasHead ? ['HEAD'] : ['--cached'];
  // without renames, like the diff below: a rename is a file gone and a new one (and -z would
  // otherwise add the old name as an entry of its own)
  const status = await git(['status', '--porcelain=v1', '-z', '--no-renames'], 256 * 1024);
  const numstat = await git(['diff', ...base, '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--no-renames'], 256 * 1024);
  const patch = await git(['diff', ...base, '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '-U3'], 2 * 1024 * 1024);

  const files = new Map();
  const entries = status.out.split('\0').filter(Boolean);
  for (const e of entries) {
    const st = e.slice(0, 2);
    const p = e.slice(3);
    if (!p) continue;
    files.set(p, { path: p, st: st.trim() || 'M', add: 0, del: 0, diff: '' });
  }
  // numstat -z: "add\tdel\tpath\0"
  for (const line of numstat.out.split('\0').filter(Boolean)) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(line);
    if (!m) continue;
    const f = files.get(m[3]) || { path: m[3], st: 'M', diff: '' };
    f.add = m[1] === '-' ? 0 : Number(m[1]);
    f.del = m[2] === '-' ? 0 : Number(m[2]);
    f.binary = m[1] === '-';
    files.set(m[3], f);
  }
  let total = 0;
  let cut = Boolean(patch.cut);
  for (const chunk of patch.out.split(/^(?=diff --git )/m)) {
    const m = /^diff --git a\/(.*?) b\/(.*)$/m.exec(chunk);
    if (!m) continue;
    const f = files.get(m[2]) || files.get(m[1]);
    if (!f) continue;
    // the hunks only: from the first @@
    const at = chunk.indexOf('\n@@');
    // secrets hidden before the cut, so a cut can't leave half of one showing
    let body = at >= 0 ? redact(chunk.slice(at + 1)) : '';
    if (body.length > FILE_DIFF_MAX) { body = body.slice(0, FILE_DIFF_MAX); f.cut = true; }
    if (total + body.length > DIFF_TOTAL) { f.cut = true; cut = true; continue; }
    total += body.length;
    f.diff = body;
  }
  const list = [...files.values()].sort((a, b) => (a.st === '??') - (b.st === '??') || a.path.localeCompare(b.path)).slice(0, 300);
  return { git: true, branch, root: top.top, files: list, cut: cut || files.size > 300 };
}

// What git says of each changed path under a folder, for the files a phone looks at:
// { branch, prefix, files: [{ path, st }] }, paths from that folder (a folder git doesn't track yet
// ends in "/"), or null when the folder isn't in a repository
export async function gitStatus(cwd) {
  const top = await gitTop(cwd);
  if (!top.ok) return null;
  const r = await run(top.bin, [...GIT_SAFE, '-C', cwd, 'status', '--porcelain=v1', '-z', '--no-renames', '-b'], { env: gitEnv(), timeout: 12_000, max: 1024 * 1024 });
  if (r.code !== 0) return null;
  let branch = '';
  const files = [];
  for (const e of r.out.split('\0').filter(Boolean)) {
    // "## main...origin/main [ahead 1]", "## No commits yet on main", "## HEAD (no branch)"
    if (e.startsWith('## ')) { branch = /^## (?:No commits yet on |Initial commit on )?(.*?)(?:\.\.\.| \[|$)/.exec(e)?.[1] || ''; continue; }
    const p = e.slice(3);
    if (!p.startsWith(top.prefix) || p.length === top.prefix.length) continue;
    files.push({ path: p.slice(top.prefix.length), st: e.slice(0, 2).trim() || 'M' });
  }
  return { branch, prefix: top.prefix, files };
}

// ---------------------------------------------------------------- photos

// per user: /tmp is shared on Linux
const PHOTO_DIR = path.join(os.tmpdir(), `blip-photos-${typeof process.getuid === 'function' ? process.getuid() : 'u'}`);
const PHOTO_MAX = 6 * 1024 * 1024;
const PHOTO_DAYS = 1;
const PHOTO_TOTAL = 200 * 1024 * 1024;   // at most this much kept: the oldest go first

const KINDS = [
  { ext: 'jpg', ok: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', ok: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'webp', ok: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
  { ext: 'gif', ok: (b) => b.toString('latin1', 0, 4) === 'GIF8' },
];

// A picture from the phone: checked to be one (by its first bytes), saved where only this user can
// read it. Returns its path.
export async function savePhoto(data, { dir = PHOTO_DIR } = {}) {
  if (!Buffer.isBuffer(data) || data.length < 16) throw new Error('not a picture');
  if (data.length > PHOTO_MAX) throw new Error('too big (6 MB at most)');
  const kind = KINDS.find((k) => k.ok(data));
  if (!kind) throw new Error('only JPEG, PNG, WebP or GIF pictures');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // ours alone: a real folder (not a link), owned by this user, that nobody else can open
  const st = await lstat(dir);
  if (!st.isDirectory() || (typeof process.getuid === 'function' && st.uid !== process.getuid())) throw new Error("the Mac's folder for pictures isn't safe to use");
  if ((st.mode & 0o077) !== 0) await chmod(dir, 0o700);
  await tidyPhotos(dir).catch(() => {});
  const stampStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(dir, `phone-${stampStr}-${crypto.randomBytes(3).toString('hex')}.${kind.ext}`);
  await writeFile(file, data, { mode: 0o600, flag: 'wx' });
  return file;
}

async function tidyPhotos(dir) {
  const old = Date.now() - PHOTO_DAYS * 86_400_000;
  const kept = [];
  for (const f of await readdir(dir)) {
    if (!/^phone-[\w-]+\.(jpg|png|webp|gif)$/.test(f)) continue;
    const p = path.join(dir, f);
    const st = await lstat(p);
    if (st.mtimeMs < old) await unlink(p).catch(() => {});
    else kept.push({ p, at: st.mtimeMs, size: st.size });
  }
  let total = kept.reduce((n, k) => n + k.size, 0);
  for (const k of kept.sort((a, b) => a.at - b.at)) {
    if (total <= PHOTO_TOTAL - PHOTO_MAX) break;
    await unlink(k.p).catch(() => {});
    total -= k.size;
  }
}

// ---------------------------------------------------------------- keep awake

// `caffeinate -i` while wanted, tied to this process (-w) so it never outlives the bridge. Let go two
// minutes after the last session stops working.
export function createKeepAwake({ bin = process.env.BUDDY_CAFFEINATE || '/usr/bin/caffeinate', log = () => {}, graceMs = 120_000 } = {}) {
  let child = null;
  let offTimer = null;
  const supported = process.platform === 'darwin' || Boolean(process.env.BUDDY_CAFFEINATE);
  function on() {
    clearTimeout(offTimer);
    offTimer = null;
    if (child || !supported) return;
    try {
      child = spawn(bin, ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
      child.on('exit', () => { child = null; });
      child.on('error', () => { child = null; });
      log('keep awake: on, while agents work');
    } catch { child = null; }
  }
  function off(now = false) {
    if (!child) return;
    if (now) { clearTimeout(offTimer); offTimer = null; child.kill(); child = null; log('keep awake: off'); return; }
    if (offTimer) return;
    offTimer = setTimeout(() => { offTimer = null; if (child) { child.kill(); child = null; log('keep awake: off'); } }, graceMs);
  }
  return { set: (want) => (want ? on() : off()), off: () => off(true), get on() { return Boolean(child); }, supported };
}
