// The pretend computer behind the public page: three sessions that take turns to need something.
// It runs inside the phone app's page (build.mjs puts it between the app's core and app.js), on top
// of the app's own demo (core/demo.js), and it is the one source of truth: the phone shows its
// sessions, and the buddy's firmware gets the lines the bridge would send (heartbeat() in
// bridge/server.js), both the small one on the phone and the big one on the page around it.
//
// The page around it (site.js) talks to Blip.story: on(fn), ask(), go(), wait(), awake().
// Nothing here opens a connection, and nothing is kept: the app's storage is a stub.

(function (root) {
  'use strict';
  const Blip = root.Blip;
  const { Link } = Blip;
  const framed = root.parent !== root;
  const MIN = 60_000;

  // no pairing, no service worker, nothing kept (app.js reads both when it loads)
  Blip.showcase = { home: framed ? null : '../' };
  Blip.store = { macs: async () => [], putMac: async () => {}, deleteMac: async () => {}, get: async () => undefined, set: async () => {} };

  // ---------------------------------------------------------------- what happens
  // Each scene: who asks, what was going on before, the question, and how it goes on from there.

  const you = (text) => ({ k: 'you', text });
  const says = (text) => ({ k: 'claude', text });
  const does = (verb, obj, icon, more = {}) => ({ k: 'tool', verb, obj, icon, ...more });

  const SCENES = [
    {
      session: 'website',
      before: [you('sessions are slow, add a cache'), does('Read', 'sessions.js', 'read')],
      ask: {
        tool: 'AskUserQuestion', kind: 'question', title: 'Claude has a question',
        questions: [{
          question: 'Which cache should the sessions use?', header: 'Cache', multiSelect: false,
          options: [
            { label: 'Redis', description: 'Shared by every server; one more thing to run' },
            { label: 'In memory', description: 'Fastest, but each server has its own' },
            { label: 'SQLite', description: 'On disk, no new service' },
          ],
        }],
      },
      yes: (pick) => [says(`${pick} it is.`), does('Edit', 'cache.js', 'edit', { new: `import { ${pick === 'Redis' ? 'redis' : pick === 'SQLite' ? 'sqlite' : 'memory'} } from './stores.js';\n\nexport const sessions = cached(loadSession);` }),
        says('Done. Sessions load from the cache now.')],
      no: [says("I'll carry on without a cache until you're at your desk.")],
    },
    {
      session: 'api',
      before: [you('add rate limiting to the public endpoints'), does('Write', 'rate_limits.sql', 'edit', { new: 'CREATE TABLE rate_limits (\n  key_id TEXT PRIMARY KEY,\n  tokens REAL NOT NULL\n);' })],
      ask: {
        tool: 'Bash', kind: 'permission', title: 'Run a command', risky: false, canAlways: true,
        command: 'npm run migrate -- --env staging', description: 'Apply the new rate_limits table on staging',
        always: [{ i: 0, text: 'Allow Bash(npm run migrate:*) in this project, for you' }],
      },
      yes: () => [does('Run', 'npm run migrate', 'run'), says('Done. Staging has its limits, and so do we all.')],
      no: [says("Understood. I'll leave staging alone.")],
    },
    {
      session: 'docs',
      before: [you('make the README shorter'), does('Read', 'README.md', 'read')],
      ask: {
        tool: 'ExitPlanMode', kind: 'plan', title: 'Claude finished a plan',
        plan: '## Make the README shorter\n\n1. Read all of it.\n2. Cut what nobody needs.\n3. Put back the one thing somebody needed.\n\nOnly `README.md` changes.',
      },
      yes: () => [does('Edit', 'README.md', 'edit', { new: '# Blip\n\nKnow which Claude Code session needs you.' }), says('Done. Half as long. Step 3 took the longest.')],
      no: [says('Back to the plan, then.')],
    },
    {
      session: 'website',
      before: [you('the login fix is ready, ship it'), does('Run', 'npm test', 'run')],
      ask: {
        tool: 'AskUserQuestion', kind: 'question', title: 'Claude has a question',
        questions: [{
          question: "It's Friday, 17:42. Deploy now?", header: 'Deploy', multiSelect: false,
          options: [
            { label: 'Monday', description: 'Nobody gets paged' },
            { label: 'Now', description: 'Somebody might get paged' },
          ],
        }],
      },
      yes: (pick) => (pick === 'Now' ? [does('Run', './deploy.sh', 'run'), says("Deployed. I'd cross my fingers, but.")]
        : [does('Write', 'monday.md', 'edit', { new: '- [ ] Deploy the login fix' }), says('Done. It can wait till Monday.')]),
      no: [says("I'll leave it for you, then.")],
    },
    {
      session: 'api',
      before: [you("the build is broken and I don't know why"), does('Run', 'npm run build', 'run')],
      ask: {
        tool: 'Bash', kind: 'permission', title: 'Run a command', risky: true, canAlways: false,
        command: 'rm -rf node_modules && npm install', description: 'Turn it off and on again',
      },
      yes: () => [does('Run', 'npm install', 'run'), says('Fixed. We may never know why.')],
      no: [says("Fair. I'll look for the real reason.")],
    },
  ];

  // and what had been said before you came
  const PAST = {
    website: [
      you('after logging in you land on /home, whatever page you came from'),
      does('Read', 'login.js', 'read'),
      says('The redirect ignores `next`. I\'ll pass it through.'),
      does('Edit', 'login.js', 'edit', { old: "  redirect('/home');", new: "  const next = safePath(query.next);\n  redirect(next || '/home');" }),
      does('Run', 'npm test', 'run', { out: '42 passed' }),
      says('Fixed: you land **where you were going**. The tests pass.'),
    ],
    api: [you('what does /v1/legacy do?'), does('Read', 'legacy.js', 'read'), says('It returns the weather. The git history doesn\'t say why.')],
    docs: [you('fix the typo in the FAQ'), does('Edit', 'FAQ.md', 'edit', { old: 'How do I pubilsh?', new: 'How do I publish?' }), says('Fixed. It had been there for two years.')],
  };

  // ---------------------------------------------------------------- the pretend computer

  let link = null;        // the app's link to it
  let skew = 0;           // how far its clock has been pushed ahead, in ms
  let scene = -1;
  let pending = null;     // the scene that's waiting for an answer, with askedAt
  let awake = !framed;    // somebody is looking
  let next = null;        // what happens next: { at, fn }
  let lag = 0;            // how long a message is on its way, for the page's little envelope
  let nextId = 1;
  const listeners = new Set();
  const now = () => Date.now() + skew;
  const emit = (what, data) => { for (const fn of listeners) { try { fn(what, data); } catch (e) { console.error(e); } } };
  const ascii = (s, n) => String(s || '').replace(/[^\x20-\x7e]/g, '').slice(0, n);

  const world = { sessions: [], requests: [], chats: {}, more: {} };
  const session = (id) => world.sessions.find((x) => x.id === id);

  const inDemo = Blip.demoState;
  Blip.demoState = function demoState(t = Date.now()) {
    const base = inDemo(t);
    const open = (id, surface, since, more) => ({
      id, project: id, label: id, status: 'idle', detail: null, verb: null, obj: null, icon: null, prompt: null,
      startedAt: t - 90 * MIN, updatedAt: t - since, since: t - since, tools: 0, files: 0, todos: null,
      result: null, lastDuration: null, mode: 'default', inbox: true, surface, archived: false, ...more,
    });
    world.sessions = [
      open('website', 'vscode', 4 * MIN, { prompt: 'sessions are slow, add a cache' }),
      open('api', 'terminal', 21 * MIN, { prompt: 'add rate limiting to the public endpoints' }),
      open('docs', 'desktop', 48 * MIN, { prompt: 'make the README shorter' }),
    ];
    world.chats = {};
    for (const x of world.sessions) PAST[x.id].forEach((item, i) => keep(x.id, item, x.since - (PAST[x.id].length - i) * 20_000));
    world.more = { ...base, away: { ...base.away, log: [] }, today: { prompts: 23, tools: 412, workMs: 3 * 60 * MIN }, screen: { mode: 'claude', timer: null } };
    return view();
  };

  const view = () => structuredClone({ ...world.more, mac: 'Pretend Mac', now: now(), sessions: world.sessions, requests: world.requests });

  // to the phone
  let showing = 0;
  let shownAt = 0;
  function show() {
    if (!link) return;
    shownAt = Date.now();
    link.clockOffset = skew;
    link.state = view();
    // the app draws the screen anew: stay where the page was scrolled to
    const y = gliding ?? scrollY;
    link.changed();
    requestAnimationFrame(() => requestAnimationFrame(() => { if (Math.abs(scrollY - (gliding ?? y)) > 1) scrollTo(0, gliding ?? y); }));
  }

  // to the buddies: the lines the bridge sends its buddy
  function lines() {
    const t = now();
    const secs = (x) => Math.max(0, Math.round((t - x) / 1000));
    const open = world.sessions.filter((x) => !x.archived);
    const rank = (x) => (x.status === 'waiting' ? 0 : x.status === 'busy' ? 1 : 2);
    const f = [...open].sort((a, b) => rank(a) - rank(b) || b.since - a.since)[0];
    const st = (x) => x.status[0];
    const { prompts, tools, workMs } = world.more.today;
    return [
      { time: [Math.floor(t / 1000), -new Date().getTimezoneOffset() * 60] },
      {
        total: open.length, running: open.filter((x) => x.status === 'busy').length, waiting: open.filter((x) => x.status === 'waiting').length,
        msg: '', entries: [], prompts_today: prompts, tools_today: tools, work_today: Math.round(workMs / 1000), wait_today: 1860,
        hours: [0, 0, 0, 0, 0, 0, 0, 0, 6, 14, 31, 22, 3, 18, 40, 28, 36, 17, 5, 0, 0, 0, 0, 0],
        sess: open.map((x) => [ascii(x.label, 18), st(x), x === f ? 1 : 0, secs(x.since), ascii(x.verb, 10)]),
        ...(f ? { focus: {
          id: f.id, name: ascii(f.label, 26), st: f.status, pin: false, verb: ascii(f.verb, 14), obj: ascii(f.obj, 96), ic: f.icon || '',
          t: secs(f.since), tools: f.tools, files: f.files, prompt: ascii(f.prompt, 110), res: f.result || '', dur: Math.round((f.lastDuration || 0) / 1000),
        } } : {}),
      },
    ];
  }
  const USAGE = { usage: { as: 'just now', stale: 0, lim: [['week', 61, 57, 'resets Fri 03:00', 1, 'left this week'], ['5h', 38, 53, 'resets 19:20', 0, 'left: session']], days: [820, 640, 910, 1210, 480, 90, 730], wd: new Date().getDay(), wk: 3 } };

  function tell(extra = []) {
    if (!link) return;
    link.emit('buddy', { t: 'buddy', lines: [...lines(), ...extra].map((o) => JSON.stringify(o)) });
  }
  setInterval(() => { if (awake) tell(); }, 5000);

  const after = (ms, fn) => { next = { at: Date.now() + ms, fn }; };
  setInterval(() => {
    if (!next || !awake || Date.now() < next.at) return;
    const { fn } = next;
    next = null;
    fn();
  }, 100);

  // one line of a conversation: the phone's chat and the page's terminal both show it
  function keep(id, item, at) {
    const n = `s${nextId++}`;
    const items = item.k === 'tool'
      ? [{ id: n, k: 'tool', at, name: item.verb, kind: item.icon, title: item.obj, ...(item.icon === 'run' ? { cmd: item.obj } : { file: item.obj }), ...(item.new ? { edits: [{ old: item.old || '', new: item.new }] } : {}) },
        { id: n, k: 'result', at, text: item.out || (item.icon === 'run' ? 'ok' : '') }]
      : [{ id: n, k: item.k, at, text: item.text, ...(item.from ? { from: item.from } : {}) }];
    (world.chats[id] ||= []).push(...items);
    return items;
  }
  function say(id, item) {
    const items = keep(id, item, now());
    link?.emit('chat', { t: 'chat', session: id, items });
    emit('line', { session: id, item });
  }

  function set(id, change) {
    const x = session(id);
    if (!x) return;
    if (change.status && change.status !== x.status) x.since = now();
    Object.assign(x, change, { updatedAt: now() });
  }

  function work(id, item) {
    say(id, item);
    if (item.k === 'tool') {
      const x = session(id);
      set(id, { status: 'busy', verb: item.verb, obj: item.obj, icon: item.icon, tools: (x?.tools || 0) + 1, files: (x?.files || 0) + (item.icon === 'edit' ? 1 : 0), result: null });
      world.more.today.tools++;
    } else if (item.k === 'you') {
      set(id, { status: 'busy', verb: 'Thinking', obj: null, icon: 'think', prompt: item.text, tools: 0, files: 0, result: null });
      world.more.today.prompts++;
    }
    show();
    tell();
  }

  // the steps of a scene, one after the other, then `end`
  function play(id, items, end) {
    if (!items.length) return end();
    work(id, items[0]);
    after(items[0].k !== 'tool' ? 1000 : items.length > 1 ? 2600 : 1500, () => play(id, items.slice(1), end));
  }

  function nextScene() {
    if (pending) return;
    if (world.more.away.on) return after(4000, nextScene);
    scene = (scene + 1) % SCENES.length;
    const s = SCENES[scene];
    if (!session(s.session)) return nextScene();
    if (world.more.screen.mode === 'message') mode('claude');
    play(s.session, s.before, () => ask(s));
  }

  function mode(m) {
    world.more.screen = { mode: m, timer: null };
    tell([{ cmd: 'mode', mode: m }]);
  }

  function ask(s) {
    const { ask: q } = s;
    const at = now();
    const text = q.command || q.questions?.[0].question || 'make the README shorter';
    set(s.session, { status: 'waiting', verb: { question: 'Answer', plan: 'Plan', permission: 'Run' }[q.kind], obj: text, icon: 'think' });
    const r = { canAlways: false, ...q, id: `q${nextId++}`, session: s.session, label: s.session, at, expiresAt: at + 365 * 24 * 60 * MIN };
    pending = { scene: s, id: r.id, at };
    tell();
    emit('ask', { session: s.session, kind: q.kind, text, options: q.questions?.[0].options.map((o) => o.label) });
    setTimeout(() => {
      if (pending?.id !== r.id) return;
      world.requests = [r];
      show();
      look();
    }, lag);
  }

  // Scrolls the phone, and keeps to it when the screen is drawn anew on the way
  let gliding = null;
  function glide(to) {
    const from = scrollY;
    const start = performance.now();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return scrollTo(0, to);
    const stop = () => { gliding = null; removeEventListener('wheel', stop); removeEventListener('touchstart', stop); };
    addEventListener('wheel', stop, { passive: true });
    addEventListener('touchstart', stop, { passive: true });
    gliding = from;
    const step = (t) => {
      if (gliding === null) return;
      const p = Math.min(1, Math.max(0, (t - start) / 480));
      gliding = from + (to - from) * (1 - (1 - p) ** 3);
      scrollTo(0, gliding);
      if (p < 1) requestAnimationFrame(step); else stop();
    };
    requestAnimationFrame(step);
  }

  // the card that just came, in view (as if the notification had opened the app)
  let touched = 0;
  addEventListener('pointerdown', () => { touched = Date.now(); }, true);
  function look() {
    if (!/^(#\/)?$/.test(location.hash)) {
      if (Date.now() - touched < 12_000) return;
      location.hash = '#/';
    }
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(() => {
      const card = document.querySelector('main article.card');
      if (!card) return;
      const r = card.getBoundingClientRect();
      const to = r.top + scrollY - (innerHeight < 640 ? 96 : 136);   // a short phone: no room for the heading
      // and if the card's buttons would be under the edge, it goes a little further, for those
      glide(Math.max(0, to, Math.min(to + 64, r.bottom + scrollY + 14 - innerHeight)));
      if (!still) card.animate([{ transform: 'translateY(18px) scale(.94)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, easing: 'cubic-bezier(.2, 1.4, .4, 1)' });
    }, 80);
  }

  function answered(body) {
    const p = pending;
    if (!p) return;
    pending = null;
    world.requests = [];
    const waited = now() - p.at;
    const yes = body.behavior === 'allow';
    const pick = yes && body.answers ? [].concat(Object.values(body.answers)[0]).join(', ') : '';
    const id = p.scene.session;
    // the clock goes back to now: nothing here may be in the future
    skew = 0;
    for (const x of world.sessions) for (const k of ['since', 'updatedAt', 'startedAt']) x[k] = Math.min(x[k], Date.now());
    const reply = pick || (yes ? 'Yes' : 'No');
    emit('answer', { session: id, yes, reply, waited });
    setTimeout(() => {
      set(id, { status: 'busy', verb: 'Thinking', obj: null, icon: 'think' });
      say(id, { k: 'you', text: reply, from: 'phone' });
      show();
      tell([{ evt: 'answered', name: id, waited: Math.round(waited / 1000) }]);
      after(900, () => play(id, yes ? p.scene.yes(pick) : p.scene.no, () => finish(id)));
    }, lag);
    if (!/^#\/s\//.test(location.hash)) setTimeout(() => glide(0), 500);
  }

  function finish(id) {
    set(id, { status: 'idle', verb: null, obj: null, icon: null, result: 'done', lastDuration: 9000 });
    show();
    tell([{ evt: 'done', name: id }]);
    emit('done', { session: id });
    // the summary has been read: the face grows back
    after(5200, () => {
      set(id, { result: null });
      show();
      tell();
      after(6500, nextScene);
    });
  }

  // ---------------------------------------------------------------- what the phone asks of it

  const find = (q) => Object.entries(world.chats).flatMap(([id, items]) => items.filter((i) => i.text && i.k !== 'result' && i.text.toLowerCase().includes(q.toLowerCase()))
    .map((i) => ({ session: id, id: i.id, who: i.k, at: i.at, snippet: i.text, title: id, folder: id })));
  const patch = (e) => {
    const del = e.old ? e.old.split('\n') : [];
    const add = e.new.split('\n');
    return { add: add.length, del: del.length, diff: [`@@ -12,${del.length} +12,${add.length} @@`, ...del.map((l) => `-${l}`), ...add.map((l) => `+${l}`)].join('\n') };
  };
  const last = (id, k) => [...(world.chats[id] || [])].reverse().find((i) => i.k === k);

  const answers = {
    history: (b) => ({ session: b.session, items: world.chats[b.session] || [], from: 0, to: 1 }),
    note: (b) => {
      tell([{ cmd: 'message', title: ascii(b.title, 30) || 'note', text: ascii(b.text, 300) }]);
      mode('message');
      return {};
    },
    search: (b) => ({ hits: find(b.q), searched: 3, of: 3, done: true }),
    digest: (b) => ({ since: b.since, full: true, sessions: world.sessions.map((x) => ({ ...x, prompts: 1, tools: x.tools, files: [], last: last(x.id, 'claude')?.text || 'Nothing yet.', lastAt: x.updatedAt })) }),
    folders: () => ({ folders: ['website', 'api', 'docs'].map((n) => ({ cwd: `/Users/you/code/${n}`, name: n, path: `~/code/${n}`, at: now() })) }),
    diff: (b) => ({ git: true, branch: 'main', root: `~/code/${b.session}`, files: (world.chats[b.session] || []).filter((i) => i.edits).slice(-3).reverse().map((i) => ({
      path: i.file, st: 'M', ...patch(i.edits[0]) })) }),
    start: (b) => {
      const id = `new${nextId++}`;
      const name = `${String(b.cwd).split('/').pop()} #2`;
      world.sessions.push({ ...structuredClone(session('website') || world.sessions[0]), id, label: name, project: name, surface: 'terminal', startedAt: now(), status: 'idle' });
      work(id, you(b.prompt));
      setTimeout(() => { say(id, says('I would, gladly. But this is a pretend computer, and I have a pretend job.')); set(id, { status: 'idle', verb: null, obj: null, result: 'done', lastDuration: 4000 }); show(); tell([{ evt: 'done', name }]); }, 4000);
      return { id };
    },
    prompt: (b) => {
      // it's waiting for an answer: the message keeps until then
      if (pending?.scene.session === b.session) { say(b.session, { ...you(b.text), from: 'phone' }); return {}; }
      work(b.session, { ...you(b.text), from: 'phone' });
      setTimeout(() => { say(b.session, says("Got it. I'm the pretend one, so I'll only nod. The real Claude would be halfway through by now.")); set(b.session, { status: 'idle', verb: null, obj: null }); show(); tell(); }, 2600);
      return {};
    },
    stop: (b) => { if (pending?.scene.session === b.session) { pending = null; world.requests = []; after(8000, nextScene); } set(b.session, { status: 'idle', verb: null, obj: null }); show(); tell(); return { how: 'stopped' }; },
  };

  const makeDemo = Link.demo;
  Link.demo = function demo(state) {
    link = makeDemo.call(Link, state);
    const usual = link.demoAnswer;
    link.demoAnswer = async function demoAnswer(body) {
      if (answers[body.t]) {
        await new Promise((r) => setTimeout(r, 250));
        return { n: body.n, ok: true, ...answers[body.t](body) };
      }
      const out = await usual.call(link, body);
      // what the app's own demo changed, kept here too
      for (const k of ['away', 'screen', 'you']) world.more[k] = structuredClone(link.state[k]);
      if (body.t === 'decide') answered(body);
      if (body.t === 'away' && body.on) {
        world.more.away.log = pending ? [{ at: now(), session: pending.scene.session, label: pending.scene.session, kind: pending.scene.ask.kind === 'permission' ? 'tool' : pending.scene.ask.kind, what: `$ ${pending.scene.ask.command || ''}` }] : [];
        if (pending) answered({ behavior: 'deny' });
        show();
      }
      return out;
    };
    link.on('buddy', (m) => emit('lines', m.lines));
    after(1500, nextScene);
    setTimeout(tell, 0, [{ cmd: 'mode', mode: 'claude' }, USAGE]);
    emit('ready', null);
    return link;
  };

  // The firmware is next to the page, not at the root. The app gives its demo buddy a few lines of
  // its own to start with: these sessions' lines instead.
  const makeBuddy = Blip.Buddy.create;
  Blip.Buddy.create = async (o) => {
    const b = await makeBuddy({ ...o, url: '../buddy.wasm' });
    const feed = b.feed;
    let first = true;
    b.feed = (l) => { feed(first ? hello() : l); first = false; };
    return b;
  };
  const hello = () => [...lines(), { cmd: 'mode', mode: world.more.screen?.mode || 'claude' }, USAGE].map((o) => JSON.stringify(o));

  if (!framed) document.addEventListener('visibilitychange', () => { awake = document.visibilityState === 'visible'; });

  // ---------------------------------------------------------------- for the page around it

  Blip.story = {
    on(fn) {
      listeners.add(fn);
      if (link) fn('ready', null);
      for (const item of PAST.website.slice(-3)) fn('line', { session: 'website', item: { ...item, old: true } });
      return () => listeners.delete(fn);
    },
    get pending() { return pending ? { session: pending.scene.session, kind: pending.scene.ask.kind } : null; },
    // the pretend clock, which runs ahead while Claude is kept waiting
    get now() { return now(); },
    // seconds the open question has waited, on the pretend clock
    get waited() { return pending ? (now() - pending.at) / 1000 : 0; },
    set lag(ms) { lag = ms; },
    awake(on) { if (on && !awake && next) next.at = Math.max(next.at, Date.now() + 600); awake = on; if (on) tell(); },
    hello,
    // ask now: the next scene, or the next one of a kind ('question', 'permission', 'plan')
    ask(kind) {
      location.hash = '#/';
      if (pending && (!kind || pending.scene.ask.kind === kind)) return look();
      if (pending) { set(pending.scene.session, { status: 'idle', verb: null, obj: null, result: null }); pending = null; world.requests = []; skew = 0; show(); }
      let i = 1;
      while (kind && SCENES[(scene + i) % SCENES.length].ask.kind !== kind) i++;
      scene = (scene + i) % SCENES.length;
      world.more.away = { ...world.more.away, on: false };
      const s = SCENES[scene];
      next = null;
      for (const x of s.before) say(s.session, x);
      set(s.session, { prompt: s.before[0].text });
      ask(s);
    },
    // the question has waited this long: the pretend clock jumps ahead. The other sessions finish.
    wait(seconds) {
      if (!pending) return;
      skew = Math.max(0, skew + (seconds * 1000 - (now() - pending.at)));
      tell();
      // the phone rounds to minutes, and drawing it anew would stop it scrolling
      clearTimeout(showing);
      showing = setTimeout(show, Math.max(0, Math.min(400, shownAt + 400 - Date.now())));
    },
    go(hash) { touched = Date.now(); location.hash = hash; },
    press(label) { location.hash = '#/'; setTimeout(() => { scrollTo(0, 0); document.querySelector(`[aria-label="${label}"]`)?.click(); }, 120); },
  };
})(self);
