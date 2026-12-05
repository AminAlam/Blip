// Claude Code's own list of open sessions: ~/.claude/sessions/<pid>.json, one file per running
// Claude Code (in a terminal, in VS Code, in the desktop app), removed when it exits. The bridge
// reads it to show sessions that are open but quiet (after the bridge restarts, or hours without a
// hook), to let go of sessions whose process has gone, and, for phone access, to find each
// session's inbox. Only the fields below are taken; the .key files next to them are never opened.
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');

const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const ms = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

let cache = { at: 0, ok: false, sessions: new Map() };

// {ok, sessions}: ok is false when there is no such list (an older Claude Code, or none at all), so
// a session missing from it means nothing. Read at most every `maxAge` ms.
export async function claudeSessions({ maxAge = 3000 } = {}) {
  if (Date.now() - cache.at < maxAge) return cache;
  let names;
  try {
    names = await readdir(SESSIONS_DIR);
  } catch {
    cache = { at: Date.now(), ok: false, sessions: new Map() };
    return cache;
  }
  const sessions = new Map();
  await Promise.all(names.filter((n) => /^\d+\.json$/.test(n)).map(async (n) => {
    try {
      const j = JSON.parse(await readFile(path.join(SESSIONS_DIR, n), 'utf8'));
      if (!j?.sessionId) return;
      const pid = Number(j.pid);
      try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return; }   // gone without tidying up
      sessions.set(String(j.sessionId), {
        pid,
        cwd: str(j.cwd, 1000),
        status: str(j.status, 20),                 // busy | idle | (waiting)
        since: ms(j.statusUpdatedAt) || ms(j.startedAt),
        startedAt: ms(j.startedAt),
        name: str(j.name, 200),
        nameSource: str(j.nameSource, 20),         // user (you named it) | derived (from the folder) | ...
        socket: typeof j.messagingSocketPath === 'string' ? j.messagingSocketPath : null,
        entrypoint: str(j.entrypoint, 40),         // cli | claude-vscode | claude-desktop | sdk-cli | ...
        kind: str(j.kind, 20),
      });
    } catch { /* being written: next time */ }
  }));
  cache = { at: Date.now(), ok: true, sessions };
  return cache;
}

// A session someone has open, rather than a program driving Claude Code (the SDK, `claude -p`,
// including the bridge's own usage refresh): those come and go, and show up through hooks if at all.
export const isOpenSession = (r) => !/^sdk/.test(r.entrypoint);
