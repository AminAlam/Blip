// Adds (or removes) the Blip hooks in ~/.claude/settings.json.
//
//   node install-hooks.js              add hooks (idempotent; backs the file up first)
//   node install-hooks.js --uninstall  remove only our hooks
//   node install-hooks.js --dry-run    print the resulting settings.json without writing it
//   node install-hooks.js --check      say whether they are installed. Exit 0: yes. 1: no. Installed
//                                      by an earlier version, and still working: 3, without away
//                                      mode's Stop hook; 4, with an approval hook that gives phones
//                                      only ten minutes; 5, both
//   node install-hooks.js --stop-hook  also let a phone stop a session before its next step (below);
//                                      it stays on through later runs until --no-stop-hook
//
// Each hook pipes the event JSON Claude Code gives it to the local bridge with curl. They're
// async (never slow Claude down) and fail silently when the bridge isn't running. These
// user-level settings are shared by the CLI, the VS Code extension and the desktop app.
//
// One more, for phone access: an HTTP hook on PermissionRequest that lets a paired phone answer
// (bridge/remote.js). Claude Code shows its own dialog at the same time and takes whichever answer
// comes first, so it never holds you up; with phone access off the bridge answers at once, with
// no decision, and with the bridge stopped the dialog simply carries on (measured, Claude Code 2.1.337).
// Its timeout is how long a request can wait on the phone (waits.js), and its address tells the
// bridge the same number, since a session keeps the hooks it started with.
//
// One more, for away mode (bridge/away.js): Stop as a command that Claude Code waits for, in place of
// the async one. The bridge records the end of the turn as usual and answers at once, "away" when
// you're away and the turn hasn't been kept going already; only then does the command print its one
// fixed answer, which asks the session to carry on with what it can do without you. So whatever
// answers on the bridge's port can keep a turn going once, never say what to do.
//
// And one only with --stop-hook: PreToolUse as a command that Claude Code waits for, in place of the
// async one. The bridge records the step as usual and answers at once, "stop" when a phone has asked
// that session to stop; only then does the command print its one fixed answer, which ends the turn.
// So whatever answers on the bridge's port can stop a tool call, never allow or change one. It
// costs each tool call a local round trip.
// BUDDY_PORT moves the bridge's address, as it does for the bridge.
//
// Nothing is written when nothing would change: running it twice makes no second backup.

import { readFile, writeFile, copyFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WAIT_S, waitPath } from './waits.js';

const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
// for messages: ~/.claude/settings.json rather than /Users/you/.claude/settings.json
const shown = (p) => (p.startsWith(os.homedir() + path.sep) ? `~${p.slice(os.homedir().length)}` : p);
const PORT = Number(process.env.BUDDY_PORT || 7337);
const MARK = `127.0.0.1:${PORT}/hook`;
const COMMAND = `curl -s -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- http://${MARK} >/dev/null 2>&1 || true`;
// our command for any port, so a reinstall on another port replaces it and --uninstall finds it
const OURS = /^curl -s -m 2 -X POST -H 'Content-Type: application\/json' --data-binary @- http:\/\/127\.0\.0\.1:\d+\/hook >\/dev\/null 2>&1 \|\| true$/;
// the phone's approval hook: Claude Code waits this long for it while its dialog is open. Before
// `wait` it was the same address without it, and 600 seconds.
const APPROVAL = { type: 'http', url: `http://127.0.0.1:${PORT}${waitPath}`, timeout: WAIT_S };
const OURS_HTTP = /^http:\/\/127\.0\.0\.1:\d+\/hook\/(permission(\?wait=\d+)?|pretool)$/;
const APPROVAL_ANY = new RegExp(`^http://127\\.0\\.0\\.1:${PORT}/hook/permission(\\?wait=\\d+)?$`);
// the phone's stop hook (--stop-hook): PreToolUse, answered at once by the bridge
const STOPPED = '{"continue":false,"stopReason":"Stopped from the phone.","hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Stopped from the phone."}}';
const STOP_COMMAND = `curl -s -m 4 -X POST -H 'Content-Type: application/json' --data-binary @- http://${MARK}/pretool 2>/dev/null | grep -qx stop && printf '%s' '${STOPPED}'; exit 0`;
const STOP_HOOK = { type: 'command', command: STOP_COMMAND, timeout: 5 };
const OURS_STOP = /^curl -s -m 4 -X POST -H 'Content-Type: application\/json' --data-binary @- http:\/\/127\.0\.0\.1:\d+\/hook\/pretool 2>\/dev\/null \| grep -qx stop && printf '%s' '\{[^']*\}'; exit 0$/;
// (an earlier build made it an HTTP hook: still recognised, and replaced)
// away mode's Stop hook. Its note is fixed here, and has no ' in it (it sits in a shell string).
const AWAY_NOTE = JSON.stringify({
  decision: 'block',
  reason: 'The user is away from the computer and cannot answer right now (Blip away mode). Do not wait for them. '
    + 'If there is more you can do on your own toward what they asked, keep going with it. Leave anything that needs '
    + 'their approval or a decision from them, and list it at the end for when they are back. If nothing is left, '
    + 'stop with a short summary of what is waiting for them.',
});
const AWAY_COMMAND = `curl -s -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- http://${MARK}/stop 2>/dev/null | grep -qx away && printf '%s' '${AWAY_NOTE}'; exit 0`;
const AWAY_HOOK = { type: 'command', command: AWAY_COMMAND, timeout: 5 };
const OURS_AWAY = /^curl -s -m 2 -X POST -H 'Content-Type: application\/json' --data-binary @- http:\/\/127\.0\.0\.1:\d+\/hook\/stop 2>\/dev\/null \| grep -qx away && printf '%s' '\{[^']*\}'; exit 0$/;
const isStopHook = (h) => (h?.type === 'command' && typeof h.command === 'string' && OURS_STOP.test(h.command))
  || (h?.type === 'http' && typeof h.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+\/hook\/pretool$/.test(h.url));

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
for (const a of args) {
  if (!['--uninstall', '--dry-run', '--check', '--stop-hook', '--no-stop-hook'].includes(a)) {
    console.error(`unknown option ${a}`);
    process.exit(2);
  }
}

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

// the stop hook stays once it's on, until --no-stop-hook
const hadStopHook = (Array.isArray(settings.hooks?.PreToolUse) ? settings.hooks.PreToolUse : []).some((g) => (g.hooks || []).some(isStopHook));
const stopHook = args.has('--stop-hook') || (hadStopHook && !args.has('--no-stop-hook'));

const isOurs = (h) => (typeof h?.command === 'string' && (h.command.includes(MARK) || OURS.test(h.command) || OURS_STOP.test(h.command) || OURS_AWAY.test(h.command)))
  || (h?.type === 'http' && typeof h.url === 'string' && OURS_HTTP.test(h.url));

if (check) {
  const events = Object.keys(EVENTS);
  const groups = (event) => (Array.isArray(settings.hooks?.[event]) ? settings.hooks[event] : []);
  // the Stop hook before away mode: the async one, which still reports
  const oldStop = groups('Stop').some((g) => (g.hooks || []).some((h) => h.command === COMMAND));
  const have = events.filter((e) => groups(e).some((g) => (g.hooks || []).some((h) => h.command === COMMAND
    || (e === 'PreToolUse' && h.command === STOP_COMMAND) || (e === 'Stop' && h.command === AWAY_COMMAND))));
  const approvals = groups('PermissionRequest').flatMap((g) => g.hooks || []).filter((h) => h?.type === 'http' && APPROVAL_ANY.test(h.url));
  const approval = approvals.length > 0;
  // how long a phone gets: Claude Code stops waiting at the timeout (600 s unless it says), the bridge at `wait`
  const gives = Math.max(...approvals.map((h) => Math.min(Number(h.timeout) || 600, Number(/wait=(\d+)/.exec(h.url)?.[1]) || 600)));
  const shortWait = approval && gives < WAIT_S;
  const other = events.filter((e) => !have.includes(e) && groups(e).some((g) => (g.hooks || []).some(isOurs)));
  if (have.length === events.length && approval && !oldStop && !shortWait) {
    console.log(`Blip hooks: installed for all ${events.length} events, reporting to http://${MARK}${hadStopHook ? ', with the phone\'s stop hook' : ''}`);
    process.exit(0);
  }
  if (have.length === events.length && !approval) {
    console.log('Blip hooks: installed, but without the phone\'s approval hook (added in a later version); run the installer again');
    process.exit(1);
  }
  if (have.length === events.length) {
    const lacks = [
      oldStop && 'without away mode\'s Stop hook',
      shortWait && `with an approval hook that gives a phone ${Math.round(gives / 60)} minutes to answer, not ${WAIT_S / 3600} hours (it is from an earlier version, or was changed)`,
    ].filter(Boolean);
    console.log(`Blip hooks: installed, but ${lacks.join(', and ')}; run the installer again`);
    process.exit(oldStop && shortWait ? 5 : shortWait ? 4 : 3);
  }
  const ports = [...new Set(other.flatMap((e) => groups(e).flatMap((g) => (g.hooks || []).filter(isOurs)))
    .map((h) => /127\.0\.0\.1:(\d+)\/hook/.exec(h.command)?.[1]).filter(Boolean))];
  if (have.length) console.log(`Blip hooks: only ${have.length} of ${events.length} events report to http://${MARK}; run the installer again`);
  else if (ports.length) {
    console.log(`Blip hooks: installed, reporting to port ${ports.join(', ')}, not ${PORT}. `
      + `To check those: BUDDY_PORT=${ports[0]} node ${path.relative(process.cwd(), process.argv[1]) || 'install-hooks.js'} --check`);
  } else console.log(`Blip hooks: not installed in ${shown(SETTINGS)}`);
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
    const hook = event === 'PreToolUse' && stopHook ? { ...STOP_HOOK }
      : event === 'Stop' ? { ...AWAY_HOOK }
        : { type: 'command', command: COMMAND, async: true, timeout: 5 };
    const group = { hooks: [hook] };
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
    ? `No Blip hooks in ${shown(SETTINGS)}: nothing to remove.`
    : `The Blip hooks in ${shown(SETTINGS)} are already up to date: nothing changed.`);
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
  ? `Removed the Blip hooks from ${shown(SETTINGS)}.`
  : `Added Blip hooks for ${Object.keys(EVENTS).length} events to ${shown(SETTINGS)}.\n`
    + 'New Claude Code sessions (terminal, VS Code, desktop app) will report to the bridge.');
