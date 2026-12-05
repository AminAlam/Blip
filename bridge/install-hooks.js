// Adds (or removes) the Claude Buddy hooks in ~/.claude/settings.json.
//
//   node install-hooks.js              add hooks (idempotent; backs the file up first)
//   node install-hooks.js --uninstall  remove only our hooks
//   node install-hooks.js --dry-run    print the resulting settings.json without writing it
//   node install-hooks.js --check      say whether they are installed (exit 0: yes, 1: no)
//
// Each hook pipes the event JSON Claude Code gives it to the local bridge with curl. They're
// async (never slow Claude down) and fail silently when the bridge isn't running. These
// user-level settings are shared by the CLI, the VS Code extension and the desktop app.
//
// One more, for phone access: an HTTP hook on PermissionRequest that lets a paired phone answer
// (bridge/remote.js). Claude Code shows its own dialog at the same time and takes whichever answer
// comes first, so it never holds you up; with phone access off the bridge answers at once, with
// no decision, and with the bridge stopped the dialog simply carries on (measured, Claude Code 2.1.337).
// BUDDY_PORT moves the bridge's address, as it does for the bridge.
//
// Nothing is written when nothing would change: running it twice makes no second backup.

import { readFile, writeFile, copyFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
// for messages: ~/.claude/settings.json rather than /Users/you/.claude/settings.json
const shown = (p) => (p.startsWith(os.homedir() + path.sep) ? `~${p.slice(os.homedir().length)}` : p);
const PORT = Number(process.env.BUDDY_PORT || 7337);
const MARK = `127.0.0.1:${PORT}/hook`;
const COMMAND = `curl -s -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- http://${MARK} >/dev/null 2>&1 || true`;
// our command for any port, so a reinstall on another port replaces it and --uninstall finds it
const OURS = /^curl -s -m 2 -X POST -H 'Content-Type: application\/json' --data-binary @- http:\/\/127\.0\.0\.1:\d+\/hook >\/dev\/null 2>&1 \|\| true$/;
// the phone's approval hook: Claude Code waits up to 10 minutes for it while its dialog is open
const APPROVAL = { type: 'http', url: `http://127.0.0.1:${PORT}/hook/permission`, timeout: 600 };
const OURS_HTTP = /^http:\/\/127\.0\.0\.1:\d+\/hook\/permission$/;

// event -> uses a tool matcher?
const EVENTS = {
  SessionStart: false,
  SessionEnd: false,
  UserPromptSubmit: false,
  PreToolUse: true,
  PostToolUse: true,
  PostToolUseFailure: true,
  PermissionRequest: true,
  Notification: false,
  Stop: false,
  StopFailure: false,
};

const args = new Set(process.argv.slice(2));
const uninstall = args.has('--uninstall');
const dryRun = args.has('--dry-run');
const check = args.has('--check');

let text = null;
let settings = {};
try {
  text = await readFile(SETTINGS, 'utf8');
  settings = JSON.parse(text);
} catch (e) {
  if (e.code !== 'ENOENT') {
    console.error(`Can't read ${shown(SETTINGS)}: ${e.message}. Fix or remove it, then retry.`);
    process.exit(1);
  }
}

const isOurs = (h) => (typeof h?.command === 'string' && (h.command.includes(MARK) || OURS.test(h.command)))
  || (h?.type === 'http' && typeof h.url === 'string' && OURS_HTTP.test(h.url));

if (check) {
  const events = Object.keys(EVENTS);
  const groups = (event) => (Array.isArray(settings.hooks?.[event]) ? settings.hooks[event] : []);
  const have = events.filter((e) => groups(e).some((g) => (g.hooks || []).some((h) => h.command === COMMAND)));
  const approval = groups('PermissionRequest').some((g) => (g.hooks || []).some((h) => h.type === 'http' && h.url === APPROVAL.url));
  const other = events.filter((e) => !have.includes(e) && groups(e).some((g) => (g.hooks || []).some(isOurs)));
  if (have.length === events.length && approval) {
    console.log(`Claude Buddy hooks: installed for all ${events.length} events, reporting to http://${MARK}`);
    process.exit(0);
  }
  if (have.length === events.length) {
    console.log('Claude Buddy hooks: installed, but without the phone\'s approval hook (added in this version); run the installer again');
    process.exit(1);
  }
  const ports = [...new Set(other.flatMap((e) => groups(e).flatMap((g) => (g.hooks || []).filter(isOurs)))
    .map((h) => /127\.0\.0\.1:(\d+)\/hook/.exec(h.command)?.[1]).filter(Boolean))];
  if (have.length) console.log(`Claude Buddy hooks: only ${have.length} of ${events.length} events report to http://${MARK}; run the installer again`);
  else if (ports.length) {
    console.log(`Claude Buddy hooks: installed, reporting to port ${ports.join(', ')}, not ${PORT}. `
      + `To check those: BUDDY_PORT=${ports[0]} node ${path.relative(process.cwd(), process.argv[1]) || 'install-hooks.js'} --check`);
  } else console.log(`Claude Buddy hooks: not installed in ${shown(SETTINGS)}`);
  process.exit(1);
}

settings.hooks ??= {};

// always strip our old entries first, so re-running updates them cleanly
for (const [event, groups] of Object.entries(settings.hooks)) {
  if (!Array.isArray(groups)) continue;
  const kept = groups
    .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurs(h)) }))
    .filter((g) => g.hooks.length > 0);
  if (kept.length) settings.hooks[event] = kept;
  else delete settings.hooks[event];
}

if (!uninstall) {
  for (const [event, usesMatcher] of Object.entries(EVENTS)) {
    const group = { hooks: [{ type: 'command', command: COMMAND, async: true, timeout: 5 }] };
    if (event === 'PermissionRequest') group.hooks.push({ ...APPROVAL });
    if (usesMatcher) group.matcher = '*';
    (settings.hooks[event] ??= []).push(group);
  }
}
if (!Object.keys(settings.hooks).length) delete settings.hooks;

const out = JSON.stringify(settings, null, 2) + '\n';
if (dryRun) {
  process.stdout.write(out);
  process.exit(0);
}

// nothing to do: leave the file (and its formatting) alone
const unchanged = text === null ? uninstall : JSON.stringify(JSON.parse(text), null, 2) + '\n' === out;
if (unchanged) {
  console.log(uninstall
    ? `No Claude Buddy hooks in ${shown(SETTINGS)}: nothing to remove.`
    : `The Claude Buddy hooks in ${shown(SETTINGS)} are already up to date: nothing changed.`);
  process.exit(0);
}

await mkdir(path.dirname(SETTINGS), { recursive: true });
if (text !== null) {
  const backup = `${SETTINGS}.claude-buddy-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  await copyFile(SETTINGS, backup);
  console.log(`Backed up the old settings to ${shown(backup)}`);
}
await writeFile(SETTINGS, out);
console.log(uninstall
  ? `Removed the Claude Buddy hooks from ${shown(SETTINGS)}.`
  : `Added Claude Buddy hooks for ${Object.keys(EVENTS).length} events to ${shown(SETTINGS)}.\n`
    + 'New Claude Code sessions (terminal, VS Code, desktop app) will report to the bridge.');
