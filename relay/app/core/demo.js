// Pretend sessions on a pretend Mac: what the app looks like before you pair. The same as the
// iPhone app's Demo.swift. A classic script; it adds Blip.demoState.

(function (root) {
  'use strict';
  const Blip = root.Blip || (root.Blip = {});

  Blip.demoState = function demoState(t = Date.now()) {
    const min = 60_000;
    const session = (id, label, project, status, since, surface, more = {}) => ({
      id, project, label, status, detail: null, verb: null, obj: null, icon: null, prompt: null,
      startedAt: t - 90 * min, updatedAt: t - since / 2, since: t - since, tools: 0, files: 0, todos: null,
      result: null, lastDuration: null, mode: 'default', inbox: true, surface, archived: false, ...more,
    });
    return {
      mac: 'Demo Mac',
      now: t,
      sessions: [
        session('api', 'Rate limits for the public API', 'website', 'waiting', 1 * min, 'vscode', {
          verb: 'Run', obj: 'npm run migrate -- --env staging', icon: 'run', prompt: 'add rate limiting to the public endpoints',
          todos: { done: 2, total: 5, task: 'Writing the migration' }, tools: 14, files: 3,
        }),
        session('oled', 'Faster screen redraw', 'buddy-firmware', 'busy', 6 * min, 'terminal', {
          verb: 'Edit', obj: 'display.cpp', icon: 'edit', prompt: 'only redraw the parts of the screen that changed',
          todos: { done: 3, total: 4, task: 'Measuring the frame time' }, tools: 31, files: 2,
        }),
        session('cache', 'Pick a cache', 'website', 'waiting', 2 * min, 'desktop', {
          verb: 'Answer', obj: 'Which cache should the sessions use?', icon: 'think', prompt: 'sessions are slow, add a cache',
        }),
        session('notes', 'Release notes for 0.4', 'docs', 'idle', 14 * min, 'terminal', {
          prompt: 'write the release notes for 0.4', result: 'done', lastDuration: 9 * min,
        }),
        session('redirect', 'Fix the login redirect', 'website', 'idle', 26 * 60 * min, 'vscode', {
          prompt: 'the login page sends you back to /home', result: 'done', lastDuration: 4 * min, archived: true,
        }),
        session('deps', 'Update the dependencies', 'buddy-firmware', 'idle', 50 * 60 * min, 'terminal', {
          prompt: "update everything that's out of date", result: 'done', lastDuration: 11 * min, archived: true,
        }),
      ],
      requests: [
        {
          id: 'r1', session: 'api', label: 'Rate limits for the public API', at: t - 1 * min, expiresAt: t + 719 * min,
          canAlways: true, tool: 'Bash', kind: 'permission', title: 'Run a command', risky: false,
          command: 'npm run migrate -- --env staging', description: 'Apply the new rate_limits table on staging',
          always: [{ i: 0, text: 'Allow Bash(npm run migrate:*) in this project, for you' }],
        },
        {
          id: 'r2', session: 'cache', label: 'Pick a cache', at: t - 2 * min, expiresAt: t + 718 * min,
          canAlways: false, tool: 'AskUserQuestion', kind: 'question', title: 'Claude has a question',
          questions: [{
            question: 'Which cache should the sessions use?', header: 'Cache', multiSelect: false,
            options: [
              { label: 'Redis', description: 'Shared by every server; one more thing to run' },
              { label: 'In memory', description: 'Fastest, but each server has its own' },
              { label: 'SQLite', description: 'On disk, no new service' },
            ],
          }],
        },
      ],
      today: { prompts: 23, tools: 412, workMs: 3.2 * 60 * min, waitMs: 14 * min, usualMs: 40_000, waitLine: 'Claude waited for you 14 min today. You usually answer in 40 s.' },
      features: { conversations: true, start: true, held: false, awake: false },
      away: { on: false, since: 0, hook: true, log: [] },
      screen: { mode: 'auto', timer: null },
      you: { passkey: null, prefs: { remind: true, done: true, usage: true, digest: false, quick: ['Continue', 'Commit it'] } },
      usage: [
        { label: '5h', name: 'This session', used: 38, resetsAt: t + 140 * min },
        { label: 'week', name: 'This week, all models', used: 61, resetsAt: t + 3 * 24 * 60 * min },
      ],
    };
  };

  // A pretend conversation, for the demo's sessions
  // the summary's last word from each session, in the order of state.sessions
  const DIGEST = [
    ['routes/limits.js', 'Which window should the limit use: a minute or an hour?'],
    ['display.cpp', 'Done: the redraw takes 9 ms now, down from 31.8.'],
    ['cache.js', 'I need you to pick the cache before I wire it in.'],
    ['CHANGELOG.md', 'The 0.4 notes are in CHANGELOG.md, ready for a review.'],
  ];

  function demoChat(session, t) {
    const min = 60_000;
    const at = (m) => t - m * min;
    const by = {
      oled: [
        { id: 'o1', k: 'you', at: at(7), text: 'only redraw the parts of the screen that changed' },
        { id: 'o2', k: 'think', at: at(7), text: 'The display is redrawn in full every frame. U8g2 can update single tile rows; I should find which rows change.' },
        { id: 'o3', k: 'claude', at: at(7), text: "I'll look at how the screen is drawn now, then send only the **tile rows** that changed." },
        { id: 'o4', k: 'tool', at: at(6.5), name: 'Read', kind: 'read', title: 'firmware/buddy/display.cpp', file: 'firmware/buddy/display.cpp' },
        { id: 'o4', k: 'result', at: at(6.5), text: '1\t#include "display.h"\n2\t\n3\tvoid Display::frame() {\n4\t  u8g2.clearBuffer();\n5\t  draw();\n6\t  u8g2.sendBuffer();\n7\t}' },
        { id: 'o5', k: 'tool', at: at(6), name: 'Bash', kind: 'run', title: 'Measure the frame time', cmd: 'make bench' },
        { id: 'o5', k: 'result', at: at(5.5), text: 'frame: 31.8 ms (full redraw)\n30 frames, 954 ms' },
        { id: 'o6', k: 'claude', at: at(5), text: 'A full redraw takes **31.8 ms**. Most frames change only the face, which is 4 of the 8 tile rows.\n\nThe plan:\n1. Keep the last frame.\n2. Compare each tile row.\n3. Send only the rows that differ with `updateDisplayArea()`.' },
        { id: 'o7', k: 'tool', at: at(4), name: 'Edit', kind: 'edit', title: 'firmware/buddy/display.cpp', file: 'firmware/buddy/display.cpp',
          edits: [{ old: '  u8g2.clearBuffer();\n  draw();\n  u8g2.sendBuffer();', new: '  u8g2.clearBuffer();\n  draw();\n  for (uint8_t row = 0; row < 8; row++) {\n    if (changed(row)) u8g2.updateDisplayArea(0, row, 16, 1);\n  }\n  keep();' }] },
        { id: 'o7', k: 'result', at: at(4), text: 'The file firmware/buddy/display.cpp has been updated.' },
        { id: 'o8', k: 'tool', at: at(3), name: 'Bash', kind: 'run', title: 'Measure again', cmd: 'make bench' },
      ],
      api: [
        { id: 'a1', k: 'you', at: at(20), text: 'add rate limiting to the public endpoints' },
        { id: 'a2', k: 'claude', at: at(19), text: "I'll add a token bucket per API key, stored in a new `rate_limits` table, and a migration for it." },
        { id: 'a3', k: 'tool', at: at(12), name: 'Write', kind: 'edit', title: 'migrations/0042_rate_limits.sql', file: 'migrations/0042_rate_limits.sql', text: 'CREATE TABLE rate_limits (\n  key_id TEXT PRIMARY KEY,\n  tokens REAL NOT NULL,\n  updated_at INTEGER NOT NULL\n);', lines: 5 },
        { id: 'a3', k: 'result', at: at(12), text: 'File created successfully.' },
        { id: 'a4', k: 'claude', at: at(2), text: 'The code is ready. Next I need to apply the migration on staging.' },
        { id: 'a5', k: 'tool', at: at(1), name: 'Bash', kind: 'run', title: 'Apply the new rate_limits table on staging', cmd: 'npm run migrate -- --env staging' },
      ],
    };
    return by[session] || [
      { id: 'n1', k: 'you', at: at(30), text: 'write the release notes for 0.4' },
      { id: 'n2', k: 'claude', at: at(21), text: 'Done: **RELEASE-0.4.md** lists the new screens, the faster redraw and two fixes.' },
    ];
  }

  // What the demo Mac answers to the requests beyond approving and writing
  Blip.demoAnswer = function demoAnswer(body, state, link) {
    const t = link.macTime();
    switch (body.t) {
      case 'history': { const items = demoChat(body.session, t); return { session: body.session, items, from: 0, to: 1000 }; }
      case 'watch': case 'unwatch': case 'screen': case 'visible': case 'note': return {};
      case 'full': return { text: 'The whole text, as the Mac has it.' };
      case 'stop': return { how: 'asked' };
      case 'show': {   // the demo buddy on the home screen follows, as a real one would
        const lines = [];
        if (body.minutes !== undefined) {
          const secs = Math.round(Number(body.minutes) * 60);
          const back = state.screen.mode === 'timer' ? 'auto' : state.screen.mode;
          state.screen = secs ? { mode: 'timer', timer: { endsAt: t + secs * 1000, total: secs, label: body.label || 'focus' } } : { mode: back, timer: null };
          lines.push({ cmd: 'timer', left: secs, total: secs, label: body.label || 'focus' });
        } else {
          state.screen = { ...state.screen, mode: body.mode };
        }
        lines.push({ cmd: 'mode', mode: state.screen.mode });
        setTimeout(() => link.emit('buddy', { t: 'buddy', lines: lines.map((o) => JSON.stringify(o)) }), 0);
        return {};
      }
      case 'away':
        state.away = body.on ? { on: true, since: t, hook: true, log: [
          { at: t, session: 'd2', label: 'buddy-firmware', kind: 'tool', what: '$ pio run -t upload' },
          { at: t, session: 'd1', label: 'website', kind: 'nudge', what: 'kept going' },
        ] } : { ...state.away, on: false };
        if (body.on) state.requests = [];   // what was waiting got away mode's answer
        return {};
      case 'prefs': state.you = { ...state.you, prefs: { ...state.you.prefs, ...body } }; delete state.you.prefs.t; delete state.you.prefs.n; return { prefs: state.you.prefs };
      case 'diff': return {
        git: true, branch: 'faster-redraw', root: '~/code/buddy-firmware', files: [
          { path: 'firmware/buddy/display.cpp', st: 'M', add: 6, del: 1, diff: '@@ -3,5 +3,9 @@ void Display::frame() {\n   u8g2.clearBuffer();\n   draw();\n-  u8g2.sendBuffer();\n+  for (uint8_t row = 0; row < 8; row++) {\n+    if (changed(row)) u8g2.updateDisplayArea(0, row, 16, 1);\n+  }\n+  keep();\n }' },
          { path: 'firmware/buddy/display.h', st: 'M', add: 3, del: 0, diff: '@@ -10,6 +10,9 @@ class Display {\n   void frame();\n+ private:\n+  uint8_t last[1024];\n+  bool changed(uint8_t row);\n };' },
        ],
      };
      case 'search': return { hits: [{ session: 'oled', id: 'o6', who: 'claude', at: t - 5 * 60_000, snippet: `…takes 31.8 ms. Most frames change only the face (${body.q})…`, title: 'Faster screen redraw', folder: 'buddy-firmware' }], searched: 12, of: 12, done: true };
      case 'digest': return { since: body.since, full: true, sessions: state.sessions.slice(0, 4).map((x, i) => ({ ...x, prompts: 2, tools: x.tools || 8, files: [DIGEST[i][0]], last: DIGEST[i][1], lastAt: t - (i + 1) * 600_000 })) };
      case 'folders': return { folders: [{ cwd: '/Users/you/code/website', name: 'website', path: '~/code/website', at: t }, { cwd: '/Users/you/code/buddy-firmware', name: 'buddy-firmware', path: '~/code/buddy-firmware', at: t - 3600_000 }] };
      case 'recent': return { recent: state.sessions.map((x) => ({ session: x.id, title: x.label, folder: x.project, at: x.updatedAt, open: !x.archived })) };
      case 'start': case 'resume': return { id: 'demo' };
      default: return null;
    }
  };
})(typeof self !== 'undefined' ? self : globalThis);
