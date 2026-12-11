// Blip, the web app: what needs you, then every session on every paired Mac. The same screens as the
// iPhone app (ios/AgentBuddy/UI), in plain DOM. The connection and the crypto are in core/; the
// notifications are in sw.js. docs/05-phone.md has the design.
//
// Everything on screen is built with createElement and text nodes, never from HTML strings: what a
// Mac sends (commands, file names, plans) can't become markup. The relay's Content-Security-Policy
// allows scripts from this origin only.

(function () {
  'use strict';
  const { e2e, Link, store } = Blip;
  const SVG = 'http://www.w3.org/2000/svg';
  const VERSION = 'web 1';
  const DOCS = 'https://github.com/AminAlam/Blip/blob/main/docs/05-phone.md';
  const SOURCE = 'https://github.com/AminAlam/Blip';
  // set by the public page (site/), which shows this app with its pretend Mac and nothing else: no
  // pairing, no service worker, nothing kept or sent. { home: where its banner's link leads, or null }
  const showcase = Blip.showcase || null;

  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const stillFaces = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DEVICE = /iPad/.test(ua) || (isIOS && !/iPhone|iPod/.test(ua)) ? 'iPad (web app)' : isIOS ? 'iPhone (web app)'
    : isAndroid ? 'Android (web app)' : /Mac OS X/.test(ua) ? 'Mac browser' : /Windows/.test(ua) ? 'Windows browser' : 'Browser';

  // ---------------------------------------------------------------- state

  const app = {
    links: [],
    pairing: null,          // a Link while pairing
    pairError: '',
    prefs: { confirmAll: false, buddy: true, lockAfter: 5 },
    passkey: null,          // { id, alg, publicKey } once this phone locks Blip with a passkey
    locked: false,          // the lock screen is up
    hiddenAt: 0,            // when the app last went to the background
    awaySince: 0,           // for "While you were away"
    shared: null,           // what another app shared to Blip (Android)
    push: null,             // { web: { endpoint, p256dh, auth } } while notifications are on
    pushState: 'off',       // off | on | denied | install (iOS: add to Home Screen first) | unsupported | busy
    installPrompt: null,    // Android's beforeinstallprompt event
    failed: '',             // the app couldn't start (no storage)
  };
  // what's open, picked or typed on screen, by request or session
  const ui = { expanded: {}, picked: {}, sending: {}, errors: {}, archived: false, pushError: '', diffs: {}, lists: {}, digest: null, search: null, newSession: {}, gen: 0 };
  // something drawn from data that isn't in the redraw key (a list that just came): redraw
  const bump = () => { ui.gen++; render(); };

  // ---------------------------------------------------------------- small helpers

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    set(el, props);
    add(el, kids);
    return el;
  }

  function s(tag, props, ...kids) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(props || {})) if (v != null && v !== false) el.setAttribute(k, v);
    add(el, kids);
    return el;
  }

  function set(el, props) {
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }

  function add(el, kids) {
    for (const k of kids.flat(Infinity)) {
      if (k == null || k === false || k === '') continue;
      el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
  }

  // Icons: a few strokes on a 24-unit grid
  const ICONS = {
    gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
    back: 'M15 5l-7 7 7 7',
    right: 'M9 6l6 6-6 6',
    down: 'M6 9l6 6 6-6',
    archive: 'M3.5 5h17v4h-17zM5.5 9v10h13V9M10 13h4',
    more: 'M6 12h.01M12 12h.01M18 12h.01',
    up: 'M12 19V5M6 11l6-6 6 6',
    check: 'M5 12.5l4.5 4.5L19 7',
    warn: 'M12 3.5l9 16h-18zM12 10v4.5M12 17.2v.01',
    shield: 'M12 3l7.5 3v5.5c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V6zM12 8.5v4.5M12 16v.01',
    scan: 'M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5M4 12h16',
    folder: 'M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z',
    x: 'M6 6l12 12M18 6L6 18',
    plus: 'M12 5v14M5 12h14',
    bell: 'M6.5 16.5v-5.5a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5h-14zM10 20.5a2 2 0 0 0 4 0',
    share: 'M12 3.5v11M8 7.5l4-4 4 4M7.5 10.5H6v10h12v-10h-1.5',
    sparkles: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
    terminal: 'M4 5h16v14H4zM7.5 9.5l3 2.5-3 2.5M12.5 15h4',
    vscode: 'M9 7l-5 5 5 5M15 7l5 5-5 5',
    desktop: 'M3.5 5h17v13h-17zM3.5 9h17',
    jetbrains: 'M5 19l8.5-8.5M12 5.5l6.5 6.5-2.5 2.5-6.5-6.5z',
    send: 'M4.5 12L20 4.5 14.5 20l-2.8-6.2z',
    stop: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM9.5 9.5h5v5h-5z',
    note: 'M4.5 5h15v11h-9l-4.5 3.5V16h-1.5z',
    seal: 'M12 3l2.2 1.6 2.7-.1.8 2.6 2.2 1.6-.9 2.6.9 2.6-2.2 1.6-.8 2.6-2.7-.1L12 21l-2.2-1.6-2.7.1-.8-2.6-2.2-1.6.9-2.6-.9-2.6 2.2-1.6.8-2.6 2.7.1zM8.8 12.2l2.2 2.2 4.2-4.4',
    minus: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM8 12h8',
    doc: 'M6.5 3.5h7.5l4 4v13h-11.5zM14 3.5v4h4',
    install: 'M12 4v11M7.5 10.5l4.5 4.5 4.5-4.5M5 20h14',
    pencil: 'M4.5 19.5h4l10.5-10.5-4-4-10.5 10.5zM13 7l4 4',
    search: 'M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM19.5 19.5l-4.7-4.7',
    globe: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c3.2 3.4 3.2 13.6 0 17M12 3.5c-3.2 3.4-3.2 13.6 0 17',
    people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c.5-3.5 3-5.5 6-5.5s5.5 2 6 5.5M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.8c1.7.7 2.8 2.5 3 5.2',
    list: 'M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2',
    dots: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z',
    circle: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z',
    radio: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
    box: 'M5.5 4.5h13a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z',
    boxcheck: 'M5.5 4.5h13a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1zM8 12.5l3 3 5-6',
    moon: 'M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z',
    speaker: 'M4.5 9.5h3.5l4.5-4v13l-4.5-4h-3.5zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11',
    copy: 'M8.5 8.5h11v11h-11zM15.5 8.5v-4h-11v11h4',
    photo: 'M3.5 6.5h17v13h-17zM8 11a1.5 1.5 0 1 0 0-.01M20.5 16l-5-5-8.5 8.5',
    lock: 'M6 10.5h12v9.5h-12zM8.5 10.5v-3a3.5 3.5 0 0 1 7 0v3M12 14.5v2',
    play: 'M8 5.5v13l10.5-6.5z',
    refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4',
    branch: 'M7 4.5v15M7 9.5c0 3 2 4 5 4h2.5M17 11.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7 4.5a.01.01 0 1 0 0 .01',
    chat: 'M4.5 5.5h15v10h-8l-4.5 3.5v-3.5h-2.5z',
    diff: 'M8 4.5v8M4 8.5h8M12 17.5h8M15.5 3.5l-7 17',
    screen: 'M3.5 5.5h17v11.5h-17zM8.5 20.5h7M12 17v3.5',
    clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2',
    bars: 'M5 19.5v-6M10 19.5v-11M15 19.5v-8M20 19.5v-14',
    gauge: 'M4.5 17a8 8 0 1 1 15 0M12 13l3.5-4',
    timer: 'M12 6.5a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM12 10v3.5M10 3.5h4',
    face: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM9 10v.01M15 10v.01M8.5 14.5c2 1.8 5 1.8 7 0',
    link: 'M10.5 13.5a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M13.5 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2',
  };
  const icon = (name, cls = 'icon') => s('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor',
    'stroke-width': name === 'more' ? 3.2 : 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, s('path', { d: ICONS[name] || ICONS.circle }));

  const SURFACES = { vscode: ['vscode', 'VS Code'], desktop: ['desktop', 'Desktop'], jetbrains: ['jetbrains', 'JetBrains'], terminal: ['terminal', 'Terminal'] };
  const TOOL_ICONS = { run: 'terminal', edit: 'pencil', read: 'doc', find: 'search', web: 'globe', agent: 'people', todo: 'list', think: 'sparkles', mcp: 'seal' };
  const MODES = { plan: 'Plan mode', acceptEdits: 'Accepting edits', bypassPermissions: 'Bypassing prompts', auto: 'Auto mode', dontAsk: "Don't ask" };

  // "3 min", "1 h 4 min": how long something has been going (Theme.swift elapsed)
  function elapsed(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    if (sec < 60) return `${sec} s`;
    const m = Math.floor(sec / 60);
    if (m < 60) return `${m} min`;
    if (m >= 48 * 60) return `${Math.floor(m / 1440)} days`;
    if (m >= 24 * 60) return `${Math.floor(m / 60)} h`;
    return m % 60 === 0 ? `${m / 60} h` : `${Math.floor(m / 60)} h ${m % 60} min`;
  }
  const spaced = (code) => (code && code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code || '');
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  const isWaiting = (x) => x.status === 'waiting';
  const isBusy = (x) => x.status === 'busy';
  const isArchived = (x) => x.archived === true;
  function action(x) {
    const v = x.verb || '';
    const o = x.obj || '';
    if (!v) return x.detail || '';
    return o ? `${v} ${o}` : v;
  }
  const moodOf = (x) => (isWaiting(x) ? 'waiting' : isBusy(x) ? 'busy' : isArchived(x) ? 'sleep' : x.result === 'done' ? 'done' : 'idle');

  // ---------------------------------------------------------------- the face (Face.swift, in SVG)

  const MOOD_LABEL = { idle: 'idle', busy: 'working', waiting: 'needs you', done: 'done', sleep: 'asleep', offline: 'offline' };

  function face(mood, size, { animated = true, seed = 0 } = {}) {
    const still = !animated || stillFaces;
    const svg = s('svg', { viewBox: '0 0 18 18', width: size, height: size, class: `face ${mood}${still ? ' still' : ''}`, role: 'img', 'aria-label': MOOD_LABEL[mood] });
    // one clock for every face, so redrawing a face doesn't restart its blink
    if (!still) svg.style.setProperty('--t', `${(-(performance.now() / 1000) - seed).toFixed(3)}s`);
    const ant = s('g', { class: 'ant anim' },
      s('line', { x1: 12.2, y1: 4.4, x2: 12.2, y2: 2.4, class: 'c-line', 'stroke-width': 1.1 }),
      s('circle', { cx: 12.2, cy: 1.7, r: mood === 'waiting' ? 1.6 : 1.35, class: 'c-fill' }));
    svg.append(ant, s('rect', { x: 1.7, y: 4.4, width: 14.6, height: 12.4, rx: 4.2, class: 'head' }));
    const fill = mood === 'waiting' ? 'f-fill' : 'c-fill';
    const line = mood === 'waiting' ? 'f-line' : 'c-line';
    const eyes = s('g', { class: 'eyes anim' });
    for (const cx of [6.4, 11.6]) {
      const cy = 9.7;
      if (mood === 'sleep') eyes.append(s('path', { d: `M${cx - 1.4} ${cy + 0.7}Q${cx} ${cy + 1.8} ${cx + 1.4} ${cy + 0.7}`, class: line, 'stroke-width': 1.1 }));
      else if (mood === 'done') eyes.append(s('path', { d: `M${cx - 1.5} ${cy + 1}L${cx} ${cy - 0.7}L${cx + 1.5} ${cy + 1}`, class: line, 'stroke-width': 1.2 }));
      else if (mood === 'waiting') eyes.append(s('ellipse', { cx, cy, rx: 1.5, ry: 1.9, class: fill }));
      else if (mood === 'offline') eyes.append(s('circle', { cx, cy, r: 0.9, class: fill }));
      else eyes.append(s('rect', { x: cx - 1.1, y: cy - 1.5, width: 2.2, height: 3, rx: 1.1, class: `${fill} eye anim` }));
    }
    svg.append(eyes);
    if (mood === 'idle' || mood === 'done') {
      const w = mood === 'done' ? 2.6 : 1.8;
      const d = mood === 'done' ? 2.4 : 1.4;
      svg.append(s('path', { d: `M${9 - w} 13C${9 - w / 2} ${13 + d} ${9 + w / 2} ${13 + d} ${9 + w} 13`, class: line, 'stroke-width': 1.1 }));
    } else if (mood === 'busy') {
      [6.9, 9, 11.1].forEach((x, i) => svg.append(s('circle', { cx: x, cy: 13.6, r: 0.85, class: `${fill} dot anim d${i + 1}` })));
    } else if (mood === 'waiting') {
      svg.append(s('ellipse', { cx: 9, cy: 13.65, rx: 0.9, ry: 1.05, class: fill }));
    } else if (mood === 'sleep') {
      svg.append(s('text', { x: 15.2, y: 4.2, 'font-size': 4, 'font-weight': 700, class: 'c-fill zz', 'font-family': 'ui-rounded, system-ui, sans-serif' }, 'z'));
    }
    return svg;
  }

  // ---------------------------------------------------------------- what to show

  // What a Mac has waiting that can still be answered here. Not what has run out (after hours without
  // a connection, the last state is old), and nothing while the Mac is out of reach: it may have been
  // answered there since, and if Blip has started again its requests are gone (bridge/remote.js).
  // It sends what's still waiting the moment it's back.
  const REACHABLE = ['ready', 'idle', 'connecting', 'handshaking'];
  const waitingOn = (l) => (REACHABLE.includes(l.phase) ? (l.state?.requests || []).filter((r) => !(r.expiresAt <= l.macTime())) : []);
  const requests = () => app.links.flatMap((l) => waitingOn(l).map((r) => ({ link: l, r }))).sort((a, b) => a.r.at - b.r.at);
  const sessions = () => app.links.flatMap((l) => (l.state?.sessions || []).map((x) => ({ link: l, s: x })));
  const anyConnected = () => app.links.some((l) => l.phase === 'ready');
  const isDemo = () => app.links.some((l) => l.isDemo);
  function sortedSessions() {
    const rank = (x) => (isWaiting(x) ? 0 : isBusy(x) ? 1 : 2);
    return sessions().sort((a, b) => rank(a.s) - rank(b.s) || (b.s.updatedAt ?? b.s.since) - (a.s.updatedAt ?? a.s.since));
  }
  const linkById = (id) => app.links.find((l) => l.id === id);

  // ---------------------------------------------------------------- drawing

  const root = document.getElementById('app');
  let raf = 0;
  let holding = false;
  let pending = false;
  let lastKey = '';
  let dockKey = '';
  let lastRoute = '';

  function route() {
    const p = location.hash.replace(/^#/, '') || '/';
    // a session: its conversation, what changed, a folder of its project or a file in it
    const m = /^\/s\/([^/]+)\/([^/]+)(?:\/(changes|files|file)((?:\/[^/]+)*))?$/.exec(p);
    if (m) {
      try {
        const where = m[3] === 'files' || m[3] === 'file' ? { path: (m[4] || '').split('/').filter(Boolean).map(decodeURIComponent).join('/') } : {};
        if (m[3] === 'file' && !where.path) return { name: 'home' };
        return { name: 'session', mac: decodeURIComponent(m[1]), id: decodeURIComponent(m[2]), tab: m[3] || 'chat', ...where };
      } catch { return { name: 'home' }; }
    }
    if (p === '/settings') return { name: 'settings' };
    if (p === '/pair' && !showcase) return { name: 'pair' };
    if (p === '/new') return { name: 'new' };
    if (p === '/search') return { name: 'search' };
    if (p === '/digest') return { name: 'digest' };
    return { name: 'home' };
  }

  function render() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      // a redraw under a finger would swallow the tap: wait for it to lift
      if (holding) { pending = true; return; }
      draw();
    });
  }
  document.addEventListener('pointerdown', () => { holding = true; }, true);
  const lift = () => { holding = false; if (pending) { pending = false; setTimeout(render, 0); } };
  document.addEventListener('pointerup', lift, true);
  document.addEventListener('pointercancel', lift, true);

  // a field in the page has the keyboard: a redraw would take it away, so wait until it's let go
  function typing() {
    const a = document.activeElement;
    return Boolean(a && root.querySelector('main')?.contains(a)
      && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes(a.type))));
  }
  document.addEventListener('focusout', () => setTimeout(() => {
    if (pending && !typing()) { pending = false; render(); }
    if (dockWaits && !writing()) { dockWaits = false; lastKey = ''; render(); }
  }, 0), true);

  // the composer has the keyboard: a new one (other quick replies, another placeholder) waits for it
  let dockWaits = false;
  const writing = () => document.activeElement?.tagName === 'TEXTAREA' && Boolean(root.querySelector('.dock')?.contains(document.activeElement));

  // What a redraw would lose: where the page and the boxes in it are scrolled to, and which button has
  // the keyboard's focus. Called before the screen is built; the function it returns puts them back.
  // It has to be before: building takes what outlives a redraw (the buddy's screen, a conversation)
  // out of the live page, which is that much shorter until the new one is in, and the browser moves
  // the page to fit the next time anything asks for its layout. Asking for scrollY is enough.
  function keepPlace() {
    const y = scrollY;
    // an element's stand-in after a rebuild: the same kind, with the same words (or link), in the same
    // request's card. None is better than a wrong one: Allow must never become another request's Allow.
    const again = (el) => {
      const name = (x) => JSON.stringify([x.closest('[data-key]')?.dataset.key,
        x.getAttribute('href') || x.getAttribute('aria-label') || (x.closest('label') || x).textContent]);
      const n = name(el);
      const alike = () => [...root.querySelectorAll(el.tagName)].filter((x) => name(x) === n);
      const i = alike().indexOf(el);
      return () => (el.isConnected ? el : alike()[i]);
    };
    const a = document.activeElement;
    const focused = a && root.contains(a) && !a.closest('.dock') ? again(a) : null;
    const inner = [...root.querySelectorAll(INNER)].filter((el) => el.scrollTop || el.scrollLeft)
      .map((el) => ({ find: again(el), top: el.scrollTop, left: el.scrollLeft }));
    return () => {
      for (const { find, top, left } of inner) { const el = find(); if (el) { el.scrollTop = top; el.scrollLeft = left; } }
      const el = focused?.();
      if (el && el !== document.activeElement) el.focus({ preventScroll: true });
      if (scrollY !== y) scrollTo(0, y);
    };
  }
  const INNER = '.code.out, .diff, .md .table, .fcode';   // what scrolls inside the page (app.css)

  function draw() {
    if (app.follow) {
      const f = app.follow;
      const l = app.links.find((x) => x.id === f.mac);
      const s = l?.state?.sessions?.find((x) => String(x.id).startsWith(f.short));
      if (s || Date.now() > f.until) app.follow = null;
      if (s && route().name === 'home') { location.hash = sessionHref(l, s.id); return; }
    }
    const r = route();
    const rk = JSON.stringify(r);
    if (typing() && rk === lastRoute) { pending = true; return; }
    // rebuild only when something shown changed (a rebuild would drop focus and selection)
    // ("3 min ago" changes with time on the home and session screens only)
    const clock = (r.name === 'home' || r.name === 'session') && app.links.length ? Math.floor(Date.now() / 15000) : 0;
    const key = JSON.stringify([rk, app.links.map((l) => [l.id, l.phase, l.error, l.name, l.state]), app.pairing?.phase, app.pairing?.error, app.pairing?.isWaiting, app.pairing?.code,
      app.pairError, app.pushState, app.prefs, Boolean(app.installPrompt), app.failed, ui, clock, app.locked, Boolean(app.passkey), Boolean(app.shared)]);
    if (key === lastKey) return;
    lastKey = key;
    const putBack = rk === lastRoute ? keepPlace() : null;
    const scrolled = scrollY > 4;
    let screen;
    if (app.failed) screen = failedScreen();
    else if (app.locked) screen = lockScreen();
    else if (r.name === 'session') screen = sessionScreen(r);
    else if (r.name === 'settings') screen = settingsScreen();
    else if (r.name === 'new') screen = newScreen();
    else if (r.name === 'search') screen = searchScreen();
    else if (r.name === 'digest') screen = digestScreen();
    else if (r.name === 'pair' || !app.links.length) screen = pairScreen(app.links.some((l) => !l.isDemo));
    else screen = homeScreen();
    // leaving a conversation: the Mac stops sending it
    const chatKey = screen.chat ? screen.chat.key : '';
    if (openChat && openChat.key !== chatKey) { chatUI().close(openChat); openChat = null; }

    const bar = h('header', { class: `bar${scrolled ? ' scrolled' : ''}` },
      h('div', { class: 'left' }, screen.left || null),
      screen.title ? h('h1', {}, screen.title) : null,
      h('div', { class: 'right' }, screen.right || null));
    const main = h('main', { class: screen.dock ? 'with-dock' : screen.banner ? 'with-banner' : '' }, screen.body);
    const oldMain = root.querySelector('main');
    if (oldMain) {
      root.querySelector('.bar').replaceWith(bar);
      oldMain.replaceWith(main);
    } else {
      root.replaceChildren(bar, main);
    }
    // the composer stays put while the rest redraws, so typing isn't interrupted
    const dk = screen.dock ? screen.dockKey : '';
    if (dk !== dockKey && putBack && dk && writing()) {
      dockWaits = true;
    } else if (dk !== dockKey) {
      dockKey = dk;
      root.querySelector('.dock')?.remove();
      if (screen.dock) root.append(screen.dock());
    }
    root.querySelector('.banner')?.remove();
    if (screen.banner) root.append(screen.banner);
    putBack?.();
    if (rk !== lastRoute) {
      if (lastRoute) scrollTo(0, 0);
      lastRoute = rk;
      screen.shown?.();
    }
    if (screen.chat && !openChat && !app.locked) {
      openChat = screen.chat;
      chatUI().open(openChat);
      if (openChat.started) requestAnimationFrame(() => scrollTo(0, document.documentElement.scrollHeight));
    }
  }
  let openChat = null;
  let chatModule = null;
  const chatUI = () => chatModule || (chatModule = Blip.makeChat({ h, icon, toast, elapsed }));
  addEventListener('scroll', () => {
    root.querySelector('.bar')?.classList.toggle('scrolled', scrollY > 4);
    // where you are in a folder of a project's files, for when you come back up to it
    const r = route();
    if (r.tab === 'files') { const d = folderCache.get(`${r.mac}/${r.id}\n${r.path}`); if (d) d.y = scrollY; }
  }, { passive: true });
  addEventListener('hashchange', () => { lastKey = ''; render(); });
  setInterval(render, 15000);

  const back = (to = '#/') => h('a', { class: 'iconbtn', href: to, 'aria-label': 'Back' }, icon('back'));

  // ---------------------------------------------------------------- home

  function homeScreen() {
    const reqs = requests();
    const body = [buddyCard() || fleetHeader()];
    const acts = homeActions();
    if (acts) body.push(acts);
    if (reqs.length) {
      body.push(h('section', { class: 'stack' }, sectionTitle('Needs you', reqs.length), reqs.map(({ link, r }) => requestCard(link, r, true))));
    }
    for (const l of app.links) {
      const n = l.phase === 'macAway' ? (l.state?.requests || []).length : 0;
      if (n) {
        body.push(h('div', { class: 'card quiet' }, h('div', { class: 'sub dim' },
          `${l.name} is asleep or offline. ${n === 1 ? 'A request was' : `${n} requests were`} waiting: what still needs an answer shows up again when it's back.`)));
      }
    }
    const note = notifyNotice();
    if (note) body.push(note);
    body.push(sessionsSection(), todayCard());
    return {
      title: 'Blip',
      right: h('a', { class: 'iconbtn', href: '#/settings', 'aria-label': 'Settings' }, icon('gear')),
      body,
      banner: isDemo() && (!showcase || showcase.home) ? demoBanner() : null,
    };
  }

  function sectionTitle(text, count) {
    return h('div', { class: 'section-title' }, text, count > 0 ? h('span', { class: 'count' }, count) : null);
  }

  function fleetHeader() {
    const reqs = requests().length;
    const all = sessions();
    const busy = all.filter((x) => isBusy(x.s)).length;
    const active = all.filter((x) => !isArchived(x.s)).length;
    const mood = reqs ? 'waiting' : !anyConnected() ? 'offline' : busy ? 'busy' : active === 0 ? 'sleep' : 'idle';
    let headline;
    if (!anyConnected()) {
      headline = app.links.some((l) => l.phase === 'connecting' || l.phase === 'handshaking') ? 'Connecting…'
        : app.links.some((l) => l.phase === 'elsewhere') ? 'Open in another window' : 'Not connected';
    } else {
      const parts = [];
      if (reqs) parts.push(`${reqs} need${reqs === 1 ? 's' : ''} you`);
      if (busy) parts.push(`${busy} working`);
      headline = parts.length ? parts.join(' · ') : active === 0 ? 'No sessions' : 'All done';
    }
    return h('div', { class: 'fleet' },
      h('div', { class: `halo ${mood}` }, face(mood, 76)),
      h('div', { class: 'grow' }, h('h2', {}, headline), h('div', { class: 'chips' }, app.links.map(macChip))));
  }

  const PHASES = { ready: '', idle: 'paused', connecting: 'connecting', handshaking: 'saying hello', macAway: 'asleep or offline', elsewhere: 'open in another window', failed: "can't connect", removed: 'removed this phone' };
  function macChip(l) {
    const led = l.phase === 'ready' ? 'green' : l.phase === 'connecting' || l.phase === 'handshaking' ? 'orange' : l.phase === 'removed' || l.phase === 'failed' ? 'red' : '';
    return h('div', { class: 'chip' }, h('span', { class: `led ${led}` }), h('b', { class: 'clip' }, l.name),
      h('span', { class: 'dim clip' }, l.isDemo ? 'demo' : PHASES[l.phase] || ''));
  }

  function sessionsSection() {
    const all = sortedSessions();
    const list = all.filter((x) => !isArchived(x.s));
    const archived = all.filter((x) => isArchived(x.s));
    const out = h('section', { class: 'stack tight' }, sectionTitle('Sessions', list.length));
    if (!list.length) {
      const connected = anyConnected();
      out.append(h('div', { class: 'card' }, h('div', { class: 'row' }, face(connected ? 'sleep' : 'offline', 44),
        h('div', { class: 'grow' },
          h('div', { class: 'headline' }, connected ? 'All quiet' : 'Not connected'),
          h('div', { class: 'sub dim' }, !connected ? "Your Mac shows up when it's awake and Blip is running."
            : archived.length ? 'Nothing is going on. The quiet sessions are in the archive.'
              : 'Sessions you start in the terminal, VS Code or the desktop app show up here.')))));
    } else {
      out.append(h('div', { class: 'card flush' }, list.map((x) => sessionRow(x.link, x.s))));
    }
    if (archived.length) {
      out.append(h('button', {
        class: 'toggle', 'aria-expanded': String(ui.archived), 'aria-label': `Archived, ${plural(archived.length, 'session')}, quiet for 12 hours`,
        onclick: () => { ui.archived = !ui.archived; render(); },
      }, icon('archive'), 'Archived', h('span', { class: 'faint num' }, archived.length), h('span', { class: 'grow' }), icon('down', 'icon turn')));
      if (ui.archived) out.append(h('div', { class: 'card flush archived-list' }, archived.map((x) => sessionRow(x.link, x.s))));
    }
    return out;
  }

  // Claude is asking at the Mac, and this session can't send its approvals to the phone: it started
  // without Blip's approval hook (the bridge's macOnly)
  const macOnlyNow = (link, x) => isWaiting(x) && x.macOnly && !(link.state?.requests || []).some((q) => q.session === x.id);

  // ... or the phone could have answered, and can't any more (macWhy)
  const MAC_WHY = {
    timeout: 'It waited here as long as a request can: 12 hours, or ten minutes for a program that runs Claude by itself or when the hooks on the Mac are from an older Blip. Claude is still asking there.',
    restart: 'Blip started again on the Mac while Claude was asking, and Claude asks only once. What it asks next can be answered here.',
  };
  function macOnlyNotice(x) {
    return h('div', { class: 'card quiet' }, h('div', { class: 'notice' }, icon('warn'),
      h('div', { class: 'grow' }, h('div', { class: 'headline' }, 'Answer this one at your Mac'),
        h('div', { class: 'sub dim' }, MAC_WHY[x.macWhy] || "Claude is asking there, and this session can't send its approvals to the phone: Blip's approval hook wasn't installed when it started. "
          + 'On the Mac, choose Blip, then Phone Access, then Let Phones Answer Approvals. Sessions you start after that can be answered here.'))));
  }

  function sessionLine(x) {
    if (isWaiting(x)) return action(x) || 'Waiting for you';
    if (isBusy(x)) return action(x) || 'Working';
    if (x.result === 'error') return 'Stopped with an error';
    return x.prompt ? `“${x.prompt}”` : 'Ready';
  }

  function sessionRow(link, x) {
    const sf = SURFACES[x.surface];
    const t = x.todos;
    return h('a', { class: 'srow', href: `#/s/${encodeURIComponent(link.id)}/${encodeURIComponent(x.id)}` },
      face(moodOf(x), 40, { animated: isBusy(x), seed: x.id.length }),
      h('div', { class: 'grow' },
        h('div', { class: 'row' }, h('span', { class: 'strong clip' }, x.label), isWaiting(x) ? h('span', { class: 'pill' }, macOnlyNow(link, x) ? 'at the Mac' : 'needs you') : null),
        h('div', { class: 'sub dim clip' }, sessionLine(x)),
        t && t.total > 0 && isBusy(x) ? progress(t.done / t.total) : null),
      h('div', { class: 'meta' }, h('span', { class: 'tiny dim num' }, elapsed(link.macTime() - x.since)), sf ? h('span', { class: 'dim', title: sf[1] }, icon(sf[0])) : null),
      icon('right', 'chev'));
  }

  function progress(frac, tone = '') {
    const bar = h('div');
    bar.style.width = `${Math.round(Math.min(1, Math.max(0, frac)) * 100)}%`;
    return h('div', { class: `progress ${tone}`, role: 'progressbar', 'aria-valuenow': Math.round(frac * 100), 'aria-valuemin': 0, 'aria-valuemax': 100 }, bar);
  }

  function todayCard() {
    const todays = app.links.map((l) => l.state?.today).filter(Boolean);
    if (!todays.length) return null;
    const limits = app.links.flatMap((l) => l.state?.usage || []);
    const sum = (k) => todays.reduce((n, t) => n + (Number(t[k]) || 0), 0);
    // 42m, 3h12: what fits in a third of the card, as in the panel
    const hm = (ms) => { const m = Math.floor(ms / 60_000); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`; };
    const stat = (v, label) => h('div', { class: 'stat' }, h('b', {}, v), h('span', { class: 'tiny dim' }, label));
    // "Claude waited for you 14 min today." The bridge writes the line (patience.js); each Mac has its own
    const waits = app.links.filter((l) => l.state?.today?.waitLine);
    return h('section', { class: 'stack tight' }, sectionTitle('Today'),
      h('div', { class: 'card' },
        h('div', { class: 'stats' }, stat(sum('prompts'), 'prompts'), stat(sum('tools'), 'tool calls'), stat(hm(sum('workMs')), 'working')),
        waits.map((l) => h('p', { class: 'waited small dim' }, waits.length > 1 ? `${l.state.mac}: ` : '',
          (String(l.state.today.waitLine).match(/[^.]+\.?\s*/g) || []).map((x) => h('span', {}, x)))),   // breaks between the sentences
        limits.length ? h('div', { class: 'stack tight' }, limits.map((l) => {
          const used = Number(l.used) || 0;
          return h('div', { class: 'limit' },
            h('div', { class: 'row small' }, h('span', { class: 'grow' }, l.name || l.label || 'Limit'), h('span', { class: 'dim num' }, `${Math.round(used)}% used`)),
            progress(used / 100, used > 85 ? 'red' : used > 60 ? '' : 'green'));
        })) : null));
  }

  function demoBanner() {
    return h('div', { class: 'banner', role: 'status' },
      icon('sparkles'), h('span', { class: 'strong grow' }, 'This is a demo.'),
      showcase ? h('a', { class: 'link', href: showcase.home }, 'Get Blip') : [
        h('a', { class: 'link', href: '#/pair' }, 'Pair your Mac'),
        h('button', { class: 'iconbtn', 'aria-label': 'End the demo', onclick: stopDemo }, icon('x'))]);
  }

  // ---------------------------------------------------------------- a request (RequestCard.swift)

  function codeBox(text, lines, key) {
    const long = text.split('\n').length > lines || text.length > lines * 44;
    const open = Boolean(ui.expanded[key]);
    const pre = h('pre', { class: `code${long && !open ? ' clamp' : ''}` }, text);
    if (long && !open) pre.style.webkitLineClamp = String(lines);
    return h('div', { class: 'codebox' }, pre,
      long ? h('button', { class: 'link', onclick: () => { ui.expanded[key] = !open; render(); } }, open ? 'Show less' : 'Show all of it') : null);
  }

  const warn = (text) => h('div', { class: 'warn' }, icon('warn'), h('span', {}, text));

  function requestCard(link, r, showSession) {
    const key = `${link.id}/${r.id}`;
    const session = link.state?.sessions?.find((x) => x.id === r.session);
    // no buttons to press until the Mac is there to hear them
    const sending = Boolean(ui.sending[key]) || link.phase !== 'ready';
    const age = h('span', { class: 'tiny dim num' }, `${elapsed(link.macTime() - r.at)} ago`);
    const card = h('article', { class: `card ${r.risky ? 'risky' : 'accent'}`, 'data-key': key });
    if (showSession) {
      const sf = SURFACES[session?.surface];
      card.append(h('div', { class: 'req-head' }, face('waiting', 30, { animated: false }),
        h('div', { class: 'grow' },
          h('div', { class: 'sub strong clip' }, r.label),
          h('div', { class: 'tiny dim row' }, app.links.length > 1 ? h('span', {}, link.name) : null, sf ? h('span', { class: 'row' }, icon(sf[0]), sf[1]) : null)),
        age));
    }
    const titleRow = () => h('div', { class: 'req-title' }, h('h3', { class: 'title' }, r.title),
      r.risky ? h('span', { class: 'pill red' }, icon('shield'), 'Careful') : null,
      !showSession ? h('span', { class: 'grow' }) : null, !showSession ? age : null);

    if (r.trimmed) add(card, [titleRow(), trimmedBody(link, r, key, sending)]);
    else if (r.kind === 'question') add(card, questionBody(link, r, key, sending));
    else if (r.kind === 'plan') add(card, [titleRow(), planBody(link, r, key, sending)]);
    else add(card, [titleRow(), permissionBody(link, r, key, sending)]);
    if (ui.errors[key]) card.append(h('div', { class: 'error' }, icon('warn'), h('span', {}, ui.errors[key])));
    const left = r.expiresAt - link.macTime();
    if (link.phase !== 'ready') card.append(h('div', { class: 'tiny dim' }, `Connecting to ${link.name}…`));
    else if (left < 30 * 60_000) card.append(h('div', { class: 'tiny dim num' }, `${elapsed(left)} left to answer it here. After that, only at your Mac.`));
    return card;
  }

  // So much is waiting that this one came with its start only (bridge/remote.js publicRequests): it
  // comes whole once others are answered
  function trimmedBody(link, r, key, sending) {
    const start = r.command || r.plan || r.questions?.[0]?.question || r.file || '';
    return [start ? codeBox(start, 8, `${key}:cmd`) : null,
      warn('Too much is waiting to show all of this one. Answer others first and it comes whole, or answer it at your Mac.'),
      h('div', { class: 'btns' }, h('button', { class: 'btn', disabled: sending, onclick: () => run(key, () => link.deny(r)) }, 'Deny'))];
  }

  function permissionBody(link, r, key, sending) {
    const out = [];
    if (r.description) out.push(h('div', { class: 'sub dim' }, r.description));
    if (r.file) out.push(h('div', { class: 'row small', title: r.file }, icon('doc'), h('span', { class: 'clip', dir: 'rtl' }, `‎${r.file}`)));
    const cmdKey = `${key}:cmd`;
    if (r.command) out.push(codeBox(r.command, 8, cmdKey));
    if (r.preview) out.push(codeBox(r.preview, 10, `${key}:preview`));
    if (r.hidden) out.push(warn("This had invisible characters. They're spelled out above, like ⟨U+202E⟩. Read it carefully."));
    if (r.commandCut) out.push(warn("Too long to show in full here, so it can't be allowed from the phone. Answer it at your Mac, or deny it."));
    else if (r.cut) out.push(warn(`Only the start is shown${r.length ? `, of ${r.length} characters` : ''}. Allowing approves all of it.`));

    // a command longer than its box must be read in full before Allow
    const mustExpand = r.command && !ui.expanded[cmdKey] && (r.command.split('\n').length > 8 || r.command.length > 8 * 44);
    const allow = h('button', {
      class: `btn ${r.risky ? 'danger' : 'primary'}`, disabled: sending || r.commandCut,
      onclick: () => {
        if (mustExpand) { ui.expanded[cmdKey] = true; render(); return; }
        const careful = r.risky || r.cut || app.prefs.confirmAll;
        run(key, () => allowSigned(link, r), careful ? {
          title: r.risky ? 'Allow a risky command?' : 'Allow this?',
          message: r.risky ? 'Blip flagged this one. Read it once more before you allow it.' : r.cut ? 'Only the start was shown. Allowing approves all of it.' : '',
          code: r.command || r.file || r.title, confirm: 'Allow', danger: Boolean(r.risky),
        } : null);
      },
    }, icon(mustExpand ? 'search' : r.risky ? 'shield' : 'check'), mustExpand ? 'Read it all' : 'Allow');
    out.push(h('div', { class: 'btns' },
      h('button', { class: 'btn', disabled: sending, onclick: () => run(key, () => link.deny(r)) }, 'Deny'),
      allow,
      h('button', { class: 'btn square', disabled: sending, 'aria-label': 'More', onclick: () => moreMenu(link, r, key) }, icon('more'))));
    return out;
  }

  async function moreMenu(link, r, key) {
    const items = [];
    if (r.canAlways && r.always?.length && !r.commandCut) items.push({ value: 'always', label: "Allow, and don't ask again…", icon: 'seal' });
    items.push({ value: 'note', label: 'Deny with a note…', icon: 'note' });
    items.push({ value: 'stop', label: 'Deny and stop Claude', icon: 'stop', danger: true });
    const pick = await menuSheet(items);
    if (pick === 'always') {
      const ok = await sheet({
        title: "Don't ask again",
        body: [h('ul', { class: 'rules' }, r.always.map((a) => h('li', {}, a.text)))],
        actions: [{ value: 'yes', label: 'Allow, and remember', kind: 'primary' }, { value: null, label: 'Cancel' }],
      });
      if (ok === 'yes') run(key, () => allowSigned(link, r, r.always.map((a) => a.i)));
    } else if (pick === 'note') {
      const res = await noteSheet('Tell Claude why', [
        { value: 'deny', label: 'Deny', kind: 'primary' }, { value: 'stop', label: 'Deny and stop Claude', kind: 'danger' }, { value: null, label: 'Cancel' }]);
      if (res) run(key, () => link.deny(r, { message: res.text, interrupt: res.value === 'stop' }));
    } else if (pick === 'stop') {
      run(key, () => link.deny(r, { message: 'Stopped from the phone.', interrupt: true }));
    }
  }

  function questionBody(link, r, key, sending) {
    const picked = ui.picked[key] || (ui.picked[key] = {});
    const qs = r.questions || [];
    const out = qs.map((q) => {
      const chosen = picked[q.question] || [];
      return h('div', { class: 'stack tight' },
        q.header ? h('div', { class: 'q-head' }, q.header) : null,
        h('div', { class: 'headline' }, q.question),
        h('div', { class: 'stack tight', role: q.multiSelect ? 'group' : 'radiogroup' }, (q.options || []).map((o) => {
          const on = chosen.includes(o.label);
          return h('button', {
            class: 'opt', role: q.multiSelect ? 'checkbox' : 'radio', 'aria-checked': String(on),
            onclick: () => {
              picked[q.question] = q.multiSelect ? (on ? chosen.filter((x) => x !== o.label) : [...chosen, o.label]) : [o.label];
              render();
            },
          }, icon(q.multiSelect ? (on ? 'boxcheck' : 'box') : on ? 'radio' : 'circle', 'mark'),
          h('span', { class: 'grow' }, h('div', { class: 'strong' }, o.label), o.description ? h('div', { class: 'small dim' }, o.description) : null));
        })));
    });
    const complete = qs.every((q) => (picked[q.question] || []).length);
    out.push(h('div', { class: 'btns' },
      h('button', { class: 'btn', disabled: sending, onclick: () => run(key, () => link.deny(r, { message: "I'll answer at my desk." })) }, 'Skip'),
      h('button', {
        class: 'btn primary', disabled: sending || !complete,
        onclick: () => {
          const answers = {};
          for (const q of qs) {
            const p = (q.options || []).map((o) => o.label).filter((l) => (picked[q.question] || []).includes(l));
            if (p.length) answers[q.question] = q.multiSelect ? p : p[0];
          }
          run(key, async () => link.answer(r, answers, await signFor(link, 'decide', r.id)), app.prefs.confirmAll ? { title: 'Send these answers?', confirm: 'Answer' } : null);
        },
      }, icon('send'), 'Answer')));
    return out;
  }

  // Headings, **bold** and `code` in a plan; everything else as plain text
  function rich(text) {
    return String(text).split('\n').map((line, i) => {
      const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
      const parts = (heading ? heading[1] : line).split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((part) => {
        if (/^\*\*[^*]+\*\*$/.test(part)) return h('strong', {}, part.slice(2, -2));
        if (/^`[^`]+`$/.test(part)) return h('code', {}, part.slice(1, -1));
        return part;
      });
      return [i ? '\n' : '', heading ? h('strong', {}, parts) : parts];
    });
  }

  function planBody(link, r, key, sending) {
    const text = r.plan || '';
    const div = h('div', { class: 'plan clamp rich' }, rich(text));
    div.style.webkitLineClamp = '12';
    const long = text.split('\n').length > 12 || text.length > 700;
    return [div,
      long ? h('button', {
        class: 'link',
        onclick: () => sheet({ title: 'The plan', body: [h('div', { class: 'full rich' }, rich(text))], actions: [{ value: null, label: 'Done' }] }),
      }, 'Read the whole plan') : null,
      h('div', { class: 'btns' },
        h('button', {
          class: 'btn', disabled: sending,
          onclick: async () => {
            const res = await noteSheet('What should change?', [{ value: 'keep', label: 'Keep planning', kind: 'primary' }, { value: null, label: 'Cancel' }]);
            if (res) run(key, () => link.deny(r, { message: res.text || 'Keep planning.' }));
          },
        }, 'Keep planning'),
        h('button', { class: 'btn primary', disabled: sending, onclick: () => run(key, () => approvePlan(link, r), app.prefs.confirmAll ? { title: 'Approve the plan?', message: 'Claude still asks before it edits files or runs commands.', confirm: 'Approve' } : null) },
          icon('check'), 'Approve')),
      // the terminal's "Yes, and auto-accept edits": always asked, since it changes how the session works
      h('button', {
        class: 'btn wide', disabled: sending,
        onclick: () => run(key, () => approvePlan(link, r, 'acceptEdits'), {
          title: 'Approve and accept edits?',
          message: 'Claude edits files in this session without asking from now on. It still asks before it runs commands.',
          confirm: 'Approve',
        }),
      }, icon('pencil'), 'Approve and accept edits')];
  }

  const approvePlan = async (link, r, mode = null) => link.approvePlan(r, await signFor(link, 'decide', r.id), mode);

  async function run(key, work, confirm = null) {
    ui.errors[key] = '';
    if (confirm) {
      const ok = await sheet({
        title: confirm.title,
        message: confirm.message,
        body: confirm.code ? [h('pre', { class: 'code' }, confirm.code)] : [],
        actions: [{ value: 'yes', label: confirm.confirm, kind: confirm.danger ? 'danger' : 'primary' }, { value: null, label: 'Cancel' }],
      });
      if (ok !== 'yes') { render(); return; }
    }
    ui.sending[key] = true;
    render();
    try {
      await work();
      navigator.vibrate?.(12);
    } catch (e) {
      ui.errors[key] = e.message || String(e);
    } finally {
      delete ui.sending[key];
      render();
    }
  }

  // ---------------------------------------------------------------- dialogs

  // A sheet from the bottom. Resolves with the chosen action's value (null for cancel or a tap outside).
  function sheet({ title, message = '', body = [], actions = [] }) {
    return new Promise((resolve) => {
      let chosen = null;
      const dlg = h('dialog', { class: 'sheet' });
      const close = (v) => { chosen = v; dlg.close(); };
      // the sheet itself takes the focus, not its first button
      dlg.append(h('div', { class: 'panel', tabindex: '-1', autofocus: true },
        title ? h('h3', {}, title) : null,
        message ? h('p', {}, message) : null,
        body,
        actions.length ? h('div', { class: 'actions' }, actions.map((a) => h('button', {
          class: `btn wide ${a.kind || ''}`, onclick: () => close(typeof a.value === 'function' ? a.value() : a.value),
        }, a.label))) : null));
      dlg.addEventListener('click', (e) => { if (e.target === dlg) close(null); });
      dlg.addEventListener('close', () => { dlg.remove(); resolve(chosen); });
      document.body.append(dlg);
      dlg.showModal();
    });
  }

  function menuSheet(items) {
    return new Promise((resolve) => {
      let chosen = null;
      const dlg = h('dialog', { class: 'sheet' });
      dlg.append(h('div', { class: 'panel', tabindex: '-1', autofocus: true },
        h('div', { class: 'menu' }, items.map((it) => h('button', { class: it.danger ? 'danger' : '', onclick: () => { chosen = it.value; dlg.close(); } }, icon(it.icon), it.label))),
        h('button', { class: 'btn wide', onclick: () => dlg.close() }, 'Cancel')));
      dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
      dlg.addEventListener('close', () => { dlg.remove(); resolve(chosen); });
      document.body.append(dlg);
      dlg.showModal();
    });
  }

  async function noteSheet(title, actions) {
    const box = h('textarea', { class: 'field', placeholder: 'Optional', rows: 3, maxlength: 2000 });
    const v = await sheet({ title, body: [box], actions: actions.map((a) => ({ ...a, value: a.value === null ? null : () => ({ value: a.value, text: box.value.trim() }) })) });
    return v;
  }

  let toastTimer = 0;
  function toast(text) {
    document.querySelector('.toast')?.remove();
    const t = h('div', { class: 'toast', role: 'status' }, text);
    document.body.append(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), 3200);
  }

  // ---------------------------------------------------------------- one session (SessionView.swift)

  const features = (link) => link?.state?.features || {};
  const sessionHref = (link, id, tab = '') => `#/s/${encodeURIComponent(link.id)}/${encodeURIComponent(id)}${tab ? `/${tab}` : ''}`;

  function sessionScreen(r) {
    const link = linkById(r.mac);
    const x = link?.state?.sessions?.find((z) => z.id === r.id);
    const f = features(link);
    if (link && link.phase === 'ready' && !x && f.conversations) return closedScreen(link, r);
    if (!link || !x) {
      return {
        title: 'Session', left: back(),
        body: [h('div', { class: 'hero' }, face(link && link.phase !== 'ready' ? 'offline' : 'sleep', 96),
          h('h3', { class: 'title' }, link && link.phase !== 'ready' ? 'Not connected' : 'This session has ended'),
          h('p', {}, link && link.phase !== 'ready' ? 'Waiting for the Mac to answer.' : 'It closed, or its Mac went to sleep.'))],
      };
    }
    const since = elapsed(link.macTime() - x.since);
    const sf = SURFACES[x.surface] || (x.surface === 'background' ? ['moon', 'Background'] : null);
    const statusLine = isWaiting(x) ? `Waiting for you · ${since}` : isBusy(x) ? `Working · ${since}`
      : x.result === 'error' ? `Stopped with an error · ${since} ago`
        : x.result === 'done' && x.lastDuration > 0 ? `Done in ${elapsed(x.lastDuration)} · ${since} ago` : `Ready · ${since}`;
    const t = x.todos;
    const mine = waitingOn(link).filter((q) => q.session === x.id);
    const head = h('div', { class: 's-head compact' }, face(moodOf(x), 44, { seed: x.id.length }),
      h('div', { class: 'grow' },
        h('div', { class: `headline${isWaiting(x) ? ' orange' : ''}` }, statusLine),
        h('div', { class: 'tags' },
          h('span', {}, icon('folder'), x.project),
          sf ? h('span', {}, icon(sf[0]), sf[1]) : null,
          x.mode && x.mode !== 'default' ? h('span', { class: 'pill quiet' }, MODES[x.mode] || x.mode) : null,
          app.links.length > 1 ? h('span', {}, link.name) : null),
        t && t.total > 0 ? h('div', { class: 'stack tight' },
          h('div', { class: 'row sub' }, h('span', { class: 'grow clip' }, t.task || 'Tasks'), h('span', { class: 'tiny dim num' }, `${t.done} of ${t.total}`)),
          progress(t.done / t.total)) : null));
    const stop = isBusy(x) || isWaiting(x)
      ? h('button', { class: 'iconbtn', 'aria-label': 'Stop', title: 'Stop', onclick: () => stopSession(link, x) }, icon('stop')) : null;

    // conversations off on this Mac: what's going on, without the conversation
    if (!f.conversations) {
      const status = h('div', { class: 'card' },
        (isBusy(x) || isWaiting(x)) && action(x) ? h('div', { class: 'row sub' }, icon(TOOL_ICONS[x.icon] || 'circle'), h('span', { class: 'clip' }, action(x))) : h('div', { class: 'sub dim' }, 'Nothing going on.'),
        isBusy(x) && x.tools > 0 ? h('div', { class: 'tiny dim' }, `${plural(x.tools, 'tool call')}${x.files > 0 ? `, ${plural(x.files, 'file')} changed` : ''} this turn`) : null);
      return {
        title: x.label, left: back(), right: stop,
        body: [head, status, macOnlyNow(link, x) ? macOnlyNotice(x) : null, mine.map((q) => requestCard(link, q, false)),
          x.prompt ? h('div', { class: 'stack tight' }, sectionTitle('Your last message'), h('div', { class: 'bubble' }, x.prompt)) : null,
          conversationsNotice(f)],
        dock: () => composer(link, x, null),
        dockKey: `${link.id}/${x.id}/${x.inbox !== false}/plain`,
      };
    }

    const tabs = h('div', { class: 'tabs', role: 'tablist' },
      h('a', { role: 'tab', href: sessionHref(link, x.id), 'aria-selected': String(r.tab === 'chat') }, icon('chat'), 'Chat'),
      h('a', { role: 'tab', href: sessionHref(link, x.id, 'changes'), 'aria-selected': String(r.tab === 'changes') }, icon('diff'), 'Changes'),
      h('a', { role: 'tab', href: filesHref(link, x.id, 'files', r.tab === 'files' ? r.path : filesPlace.get(`${link.id}/${x.id}`) || ''), 'aria-selected': String(r.tab === 'files' || r.tab === 'file') }, icon('folder'), 'Files'));
    if (r.tab === 'changes') {
      return { title: x.label, left: back(), right: stop, body: [head, tabs, changesView(link, x.id)] };
    }
    if (r.tab === 'files' || r.tab === 'file') {
      const v = r.tab === 'file' ? fileView(link, x, r.path) : folderView(link, x, r.path);
      return { title: x.label, left: back(v.up), right: stop, body: [head, tabs, v.el], shown: v.shown };
    }
    const chat = chatUI().chatFor(link, x.id);
    return {
      title: x.label, left: back(), right: stop,
      body: [head, tabs, chat.el, chatUI().liveLine(x, link), macOnlyNow(link, x) ? macOnlyNotice(x) : null, mine.map((q) => requestCard(link, q, false))],
      chat,
      dock: () => composer(link, x, chat),
      dockKey: `${link.id}/${x.id}/${x.inbox !== false}/chat/${(link.state.you?.prefs?.quick || []).join('|')}/${isBusy(x) || isWaiting(x)}`,
    };
  }

  // A conversation that isn't open on the Mac any more: read it, and pick it up again
  function closedScreen(link, r) {
    const f = features(link);
    const chat = chatUI().chatFor(link, r.id);
    const title = ui.lists[`recent:${link.id}`]?.find((x) => x.session === r.id)?.title || 'Conversation';
    return {
      title, left: back(),
      body: [h('div', { class: 'card' }, h('div', { class: 'row' }, face('sleep', 40, { animated: false }),
        h('div', { class: 'grow' }, h('div', { class: 'headline' }, "This conversation isn't open"),
          h('div', { class: 'sub dim' }, f.start ? 'Read it here, or pick it up again: it continues in the background on your Mac.' : 'Read it here. To continue it from the phone, turn on Start Sessions from Phones on the Mac.')))),
      chat.el],
      chat,
      dock: f.start ? () => h('div', { class: 'dock' }, h('button', { class: 'btn primary wide', onclick: () => resume(link, r.id) }, icon('play'), 'Pick it up again')) : null,
      dockKey: `${link.id}/${r.id}/closed/${Boolean(f.start)}`,
    };
  }

  function conversationsNotice(f) {
    return h('div', { class: 'card quiet' }, h('div', { class: 'notice' }, icon('chat'),
      h('div', { class: 'grow' }, h('div', { class: 'headline' }, f.held ? 'The conversation is held back' : 'See the whole conversation'),
        h('div', { class: 'sub dim' }, f.held
          ? "Your Mac checked this relay's web app and it isn't the version it expects, so it doesn't send conversations or changes. Update the relay, or see Blip, then Phone Access, on the Mac."
          : 'Turn on Conversations on Phones on your Mac (Blip, then Phone Access) to read Claude\'s replies and tool calls here, what changed, and the project\'s files.'))));
  }

  async function stopSession(link, x) {
    const ok = await sheet({
      title: `Stop ${x.label}?`,
      message: x.bg ? 'It runs in the background: it stops now.' : 'It stops before its next step. Anything running finishes first.',
      actions: [{ value: 'yes', label: 'Stop', kind: 'danger' }, { value: null, label: 'Cancel' }],
    });
    if (ok !== 'yes') return;
    try {
      const r = await link.stop(x.id);
      toast(r.how === 'stopped' ? 'Stopped' : r.how === 'idle' ? "It isn't doing anything" : 'Asked it to stop');
      navigator.vibrate?.(12);
    } catch (e) { toast(e.message || String(e)); }
  }

  // ---- what changed (git)

  // Why there's nothing to compare (bridge/workspace.js gitTop), in plain words
  function noChanges(r) {
    switch (r.reason) {
      case 'not-repo': return "This folder isn't a git repository, so there's nothing to compare.";
      case 'gone': return "The session's folder isn't there any more: it was moved or deleted.";
      case 'not-folder': return "The session's folder isn't a folder any more.";
      case 'denied': return "The Mac didn't let Blip open the session's folder. On the Mac, allow Blip in System Settings, Privacy & Security, Files and Folders.";
      case 'timeout': return 'git took too long to answer in this folder. Try again in a moment.';
      case 'no-git': return "git isn't installed on the Mac (on macOS, it comes with the Command Line Tools: xcode-select --install).";
      case 'git': return /dubious ownership/.test(r.why || '')
        ? `git won't read this repository: it belongs to another user of the Mac. git said: ${r.why}`
        : `git couldn't read this folder. It said: ${r.why}`;
      default: return r.why === 'not a git repository' ? "This folder isn't a git repository, so there's nothing to compare." : `Can't see the changes: ${r.why}.`;
    }
  }

  function changesView(link, id) {
    const key = `${link.id}/${id}`;
    const d = ui.diffs[key] || (ui.diffs[key] = { loading: false, data: null, error: '', open: {} });
    const load = () => {
      d.loading = true; d.error = ''; bump();
      link.diff(id).then((r) => { d.data = r; d.at = Date.now(); }).catch((e) => { d.error = e.message || String(e); })
        .finally(() => { d.loading = false; bump(); });
    };
    if (!d.data && !d.loading && !d.error) setTimeout(load, 0);
    const out = h('section', { class: 'stack tight' });
    const r = d.data;
    out.append(h('div', { class: 'row' },
      h('div', { class: 'grow tiny dim' }, r?.git ? [icon('branch'), ` ${r.branch || 'no branch'} · ${plural(r.files.length, 'file')} changed`] : ''),
      h('button', { class: 'btn small', disabled: d.loading, onclick: load }, icon('refresh'), d.loading ? 'Looking…' : 'Refresh')));
    if (d.error) out.append(h('div', { class: 'error' }, icon('warn'), h('span', {}, d.error)));
    if (!r) return out;
    if (!r.git) {
      out.append(h('div', { class: 'card' }, h('div', { class: 'row top' }, icon(r.reason === 'not-repo' ? 'folder' : 'warn', 'icon dim'),
        h('div', { class: 'grow stack tight' }, h('div', { class: 'sub' }, noChanges(r)), r.folder ? h('div', { class: 'tiny faint clip', dir: 'rtl' }, `‎${r.folder}`) : null))));
      return out;
    }
    if (!r.files.length) { out.append(h('div', { class: 'card' }, h('div', { class: 'row' }, face('done', 40, { animated: false }), h('div', { class: 'sub dim grow' }, 'No uncommitted changes.')))); return out; }
    // from a git badge in Files: that change, open, on screen
    const focus = changeFocus?.key === key ? changeFocus.path : null;
    if (focus) changeFocus = null;
    out.append(h('div', { class: 'card flush' }, r.files.map((f) => {
      const el = changeRow(f);
      if (f.path === focus) requestAnimationFrame(() => { if (el.isConnected) el.scrollIntoView({ block: 'start' }); });
      return el;
    })));
    if (r.cut) out.append(h('div', { class: 'foot' }, 'Some changes are too big to show on the phone.'));
    return out;

    function changeRow(f) {
      const open = Boolean(d.open[f.path]);
      const st = { M: 'M', A: 'A', D: 'D', '??': 'new', R: 'R' }[f.st] || f.st;
      const row = h('button', { class: 'frow', 'aria-expanded': String(open), onclick: () => { d.open[f.path] = !open; bump(); } },
        h('span', { class: `st st-${f.st === '??' ? 'new' : f.st[0]}` }, st),
        h('span', { class: 'grow clip', dir: 'rtl' }, `‎${f.path}`),
        f.binary ? h('span', { class: 'tiny dim' }, 'binary') : h('span', { class: 'num tiny' }, h('span', { class: 'add-n' }, `+${f.add}`), ' ', h('span', { class: 'del-n' }, `−${f.del}`)),
        icon('down', 'icon turn'));
      if (!open) return row;
      const lines = String(f.diff || '').split('\n').map((l) => h('div', { class: l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : '' }, l || ' '));
      return h('div', { class: 'fopen' }, row,
        f.diff ? h('pre', { class: 'diff' }, lines) : h('div', { class: 'tiny dim pad' }, f.st === '??' ? 'A new file git isn\'t tracking yet.' : f.binary ? 'A binary file.' : 'Too big to show here.'),
        f.cut && f.diff ? h('div', { class: 'tiny faint pad' }, 'Cut: the rest is on the Mac.') : null);
    }
  }

  // ---- the project's files (bridge/files.js): read-only

  // #/s/<mac>/<session>/files/<folder> and .../file/<path>: each name in the path encoded
  const filesHref = (link, id, kind, p = '') => `${sessionHref(link, id, kind)}${p ? `/${p.split('/').map(encodeURIComponent).join('/')}` : ''}`;
  const parentOf = (p) => p.split('/').slice(0, -1).join('/');
  const folderCache = new Map();   // "<mac>/<session>\n<folder>" -> { loading, data, error, at, filter, found, asked, el, y }
  const fileCache = new Map();     // "<mac>/<session>\n<path>" -> { loading, data, text, url, error, el, mode, wrap }
  const filesPlace = new Map();    // "<mac>/<session>" -> the folder last looked in (the Files tab goes back to it)
  let changeFocus = null;          // { key, path }: the change a git badge leads to, to show in Changes

  // the newest `max` kept: a picture's blob URL goes with it
  function remember(map, k, make, max) {
    let v = map.get(k);
    if (v) map.delete(k);
    else v = make();
    map.set(k, v);
    while (map.size > max) {
      const [old, o] = map.entries().next().value;
      map.delete(old);
      if (o.url) URL.revokeObjectURL(o.url);
    }
    return v;
  }

  // A name as it's shown: characters that hide, or turn the text around, spelled out. A file named
  // "photo<U+202E>gpj.exe" would otherwise show as "photoexe.jpg".
  const HIDDEN = /[\u0000-\u001f\u007f-\u009f­؜ᅟᅠ᠎​-‏‪-‮⁠-⁤⁦-⁯ㅤ﻿￹-￻]/g;
  const spell = (c) => `⟨U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`;
  const plainName = (n) => String(n).replace(HIDDEN, spell);
  // in a file's text, the ones that turn it around or hide (tabs and new lines stay)
  const plainText = (t) => t.replace(/[؜​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, spell);

  function sizeText(n) {
    if (!(n >= 0)) return '';
    if (n < 1024) return `${n} bytes`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }
  function ageText(link, at) {
    const ms = link.macTime() - at;
    if (ms > 60 * 86_400_000) return new Date(at).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
    return ms < 60_000 ? 'just now' : `${elapsed(ms)} ago`;
  }

  const PICTURE_NAME = /\.(png|jpe?g|gif|webp)$/i;
  const MARKDOWN_NAME = /\.(md|markdown|mdown|mkd)$/i;
  const entryIcon = (e) => (e.lock ? 'lock' : e.type === 'dir' || e.to === 'dir' ? 'folder' : e.type === 'link' && !e.to ? 'link' : PICTURE_NAME.test(e.name) ? 'photo' : 'doc');

  // git's letter for it, which leads to the change in Changes
  function changeBadge(link, id, gitPath, st) {
    const key = `${link.id}/${id}`;
    const label = { M: 'M', A: 'A', D: 'D', '??': 'new', R: 'R' }[st] || st;
    return h('a', {
      class: `st st-${st === '??' ? 'new' : st[0]}`, href: sessionHref(link, id, 'changes'),
      'aria-label': st === '??' ? 'New: see it in Changes' : 'Changed: see the change',
      onclick: () => {
        const d = ui.diffs[key] || (ui.diffs[key] = { loading: false, data: null, error: '', open: {} });
        d.open[gitPath] = true;
        if (d.data && Date.now() - (d.at || 0) > 30_000) d.data = null;   // what the badge said, not what was there a while ago
        changeFocus = { key, path: gitPath };
      },
    }, label);
  }

  // where you are: the project folder, then each folder down to it
  function crumbs(link, id, root, p, isFile) {
    const parts = p ? p.split('/') : [];
    const out = [h('a', { class: 'crumb', href: filesHref(link, id, 'files') }, icon('folder'), plainName(root || 'Project'))];
    parts.forEach((name, i) => {
      out.push(h('span', { class: 'sep', 'aria-hidden': 'true' }, '/'));
      const last = i === parts.length - 1;
      out.push(last ? h('span', { class: 'crumb here', 'aria-current': 'page' }, plainName(name))
        : h('a', { class: 'crumb', href: filesHref(link, id, 'files', parts.slice(0, i + 1).join('/')) }, plainName(name)));
    });
    const el = h('nav', { class: 'crumbs', 'aria-label': isFile ? 'Where this file is' : 'Where this folder is' }, out);
    // a long path shows its end, and fades where it's cut
    const fade = () => el.classList.toggle('cut', el.scrollLeft > 2);
    el.addEventListener('scroll', fade, { passive: true });
    requestAnimationFrame(() => { el.scrollLeft = el.scrollWidth; fade(); });
    return el;
  }

  function entryRow(link, id, folder, e, prefix) {
    const rel = folder ? `${folder}/${e.name}` : e.name;
    const isDir = e.type === 'dir' || (e.type === 'link' && e.to === 'dir');
    const meta = [];
    if (e.lock) meta.push('May hold secrets: open it on the Mac');
    else if (e.outside) meta.push('A link out of the project: not followed');
    else if (e.broken) meta.push('A link to nothing');
    else if (e.type === 'other') meta.push('Not a file');
    else {
      if (e.type === 'link') meta.push(isDir ? 'Link to a folder' : 'Link');
      if (!isDir && e.size >= 0) meta.push(sizeText(e.size));
      if (e.at) meta.push(ageText(link, e.at));
    }
    const open = !e.lock && !e.outside && !e.broken && e.type !== 'other';
    const body = [icon(entryIcon(e), `icon ${e.lock ? 'locked' : isDir ? 'dir' : 'dim'}`),
      h('span', { class: 'grow ename' }, h('span', { class: 'clip' }, plainName(e.name)), h('span', { class: 'tiny dim clip' }, meta.join(' · ')))];
    // the whole row opens it; the git badge on it leads to Changes
    const main = open ? h('a', { class: 'emain', href: filesHref(link, id, isDir ? 'files' : 'file', rel) }, body) : h('div', { class: 'emain off' }, body);
    const badge = e.st ? changeBadge(link, id, `${prefix}${e.via || rel}`, e.st)
      : e.changes ? h('a', { class: 'st st-M', href: sessionHref(link, id, 'changes'), 'aria-label': `${plural(e.changes, 'change')} in it: see them` }, String(e.changes)) : null;
    return h('div', { class: 'erow', 'data-name': e.name.toLowerCase() }, main, badge, open && isDir ? icon('right', 'icon faint go') : null);
  }

  function folderView(link, x, p) {
    const key = `${link.id}/${x.id}`;
    filesPlace.set(key, p);
    const d = remember(folderCache, `${key}\n${p}`, () => ({ loading: false, data: null, error: '', at: 0, filter: '', found: null, asked: '', el: null, y: 0 }), 40);
    const load = () => {
      d.loading = true; d.error = ''; bump();
      link.files(x.id, p).then((r) => { d.data = r; d.at = Date.now(); d.found = null; d.asked = ''; d.el = null; })
        .catch((e) => { d.error = e.message || String(e); })
        .finally(() => { d.loading = false; bump(); });
    };
    if (!d.data && !d.loading && !d.error) setTimeout(load, 0);
    const r = d.data;
    const out = h('section', { class: 'stack tight files' });
    out.append(h('div', { class: 'row' }, crumbs(link, x.id, r?.root, p, false),
      h('button', { class: 'iconbtn mini', 'aria-label': 'Refresh', title: 'Refresh', disabled: d.loading, onclick: load }, d.loading ? h('span', { class: 'spin' }) : icon('refresh'))));
    if (d.error) {
      out.append(h('div', { class: 'card' }, h('div', { class: 'row top' }, icon(/secrets/.test(d.error) ? 'lock' : 'warn', 'icon dim'), h('div', { class: 'sub grow' }, d.error))));
      return { el: out, up: p ? filesHref(link, x.id, 'files', parentOf(p)) : '#/' };
    }
    if (!r) return { el: out, up: p ? filesHref(link, x.id, 'files', parentOf(p)) : '#/' };

    // the list, kept between redraws (a busy session redraws the screen often); its ages, a minute
    const minute = Math.floor(Date.now() / 60_000);
    if (d.el && d.minute !== minute && !d.el.contains(document.activeElement)) d.el = null;
    if (!d.el) {
      d.minute = minute;
      const list = h('div', { class: 'card flush elist' });
      const none = h('div', { class: 'tiny dim pad', hidden: true });
      const more = h('div', { class: 'foot' });
      const fill = () => {
        const src = d.found && d.asked === d.filter.trim().toLowerCase() ? d.found : r;
        list.replaceChildren(...src.entries.map((e) => entryRow(link, x.id, p, e, r.git?.prefix || '')));
        if (!src.entries.length) list.append(h('div', { class: 'tiny dim pad' }, d.filter ? '' : 'Nothing in this folder.'));
        const left = src.more || 0;
        more.textContent = left ? (src === r ? `${plural(left, 'more name')} not shown: filter to find one.` : `${plural(left, 'more name')} with these letters.`) : '';
        more.hidden = !left;
        apply();
      };
      let asking = 0;
      const apply = () => {
        const q = d.filter.trim().toLowerCase();
        let shown = 0;
        for (const row of list.querySelectorAll('.erow')) { const hit = !q || row.dataset.name.includes(q); row.hidden = !hit; shown += hit; }
        none.hidden = !q || shown > 0 || (r.more > 0 && d.asked !== q);
        none.textContent = `No names with “${d.filter.trim()}” here.`;
        list.hidden = Boolean(q) && !shown;
        // the Mac has more than it sent: it looks through them all
        clearTimeout(asking);
        if (r.more > 0 && q && d.asked !== q) {
          asking = setTimeout(() => link.files(x.id, p, q).then((f) => {
            if (d.filter.trim().toLowerCase() !== q) return;
            d.found = f; d.asked = q; fill();
          }).catch((e) => toast(e.message || String(e))), 450);
        } else if (!q && d.found) { d.found = null; d.asked = ''; fill(); }
      };
      const box = h('input', { class: 'field words', type: 'search', placeholder: 'Filter this folder', 'aria-label': 'Filter this folder', enterkeyhint: 'search', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
      box.value = d.filter;
      box.addEventListener('input', () => { d.filter = box.value; apply(); });
      const branch = r.git?.branch ? h('div', { class: 'tiny dim row' }, icon('branch'), h('span', { class: 'clip' }, r.git.branch)) : null;
      d.el = h('div', { class: 'stack tight' }, branch, r.total > 8 || d.filter ? box : null, none, list, more);
      fill();
    }
    out.append(d.el);
    return {
      el: out,
      up: p ? filesHref(link, x.id, 'files', parentOf(p)) : '#/',
      // back in a folder: where you were in it, and what's new in it if it's been a while
      shown: () => {
        if (d.y) scrollTo(0, d.y);
        if (d.data && !d.loading && Date.now() - d.at > 60_000) load();
      },
    };
  }

  // A picture's kind from its first bytes: only these four become a blob the page shows
  function pictureType(b) {
    if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
    if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
    return '';
  }

  // a picture, as big as the screen: a tap shows it at its own size, to scroll around
  function zoom(url, name) {
    const img = h('img', { src: url, alt: plainName(name) });
    const dlg = h('dialog', { class: 'zoom' },
      h('button', { class: 'iconbtn close', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('x')),
      h('div', { class: 'zoom-in', onclick: (e) => { if (e.target === img) dlg.classList.toggle('actual'); else dlg.close(); } }, img));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  // numbered lines beside the text; long lines scroll sideways, or wrap
  function codeView(text, name, f) {
    const body = text.endsWith('\n') ? text.slice(0, -1) : text;
    const n = body.split('\n').length;
    let numbers = '';
    for (let i = 1; i <= n; i++) numbers += i === n ? `${i}` : `${i}\n`;
    return h('div', { class: `fcode${f.wrap ? ' wrap' : ''}`, role: 'region', 'aria-label': plainName(name), tabindex: '0' },
      h('pre', { class: 'gutter', 'aria-hidden': 'true' }, numbers),
      h('pre', { class: 'ftext' }, plainText(body)));
  }

  function fileView(link, x, p) {
    const key = `${link.id}/${x.id}`;
    const name = p.split('/').pop() || '';
    const up = filesHref(link, x.id, 'files', parentOf(p));
    const f = remember(fileCache, `${key}\n${p}`, () => ({ loading: false, data: null, text: null, url: '', error: '', el: null, mode: 'rendered', wrap: false, bar: null }), 6);
    const load = () => {
      f.loading = true; f.error = ''; f.bar = null; bump();
      link.openFile(x.id, p, { onProgress: (v) => { if (f.bar) f.bar.style.width = `${Math.round(v * 100)}%`; } }).then((r) => {
        if (f.url) URL.revokeObjectURL(f.url);
        r.got = r.bytes.length;
        f.url = ''; f.text = null; f.el = null;
        if (r.kind === 'text') f.text = new TextDecoder().decode(r.bytes);
        else if (r.kind === 'picture' && r.bytes.length) {
          const type = pictureType(r.bytes);
          if (type) f.url = URL.createObjectURL(new Blob([r.bytes], { type }));
        }
        delete r.bytes;
        f.data = r;
        f.wrap = f.text != null && f.text.split('\n', 2000).some((l) => l.length > 400);
        // let go of meanwhile (six others opened): its picture goes too
        if (f.url && ![...fileCache.values()].includes(f)) { URL.revokeObjectURL(f.url); f.url = ''; }
      }).catch((e) => { f.error = e.message || String(e); }).finally(() => { f.loading = false; bump(); });
    };
    if (!f.data && !f.loading && !f.error) setTimeout(load, 0);
    const r = f.data;
    const out = h('section', { class: 'stack tight files' });
    out.append(h('div', { class: 'row' }, crumbs(link, x.id, r?.root || folderCache.get(`${key}\n`)?.data?.root, p, true),
      h('button', { class: 'iconbtn mini', 'aria-label': 'Refresh', title: 'Refresh', disabled: f.loading, onclick: load }, f.loading ? h('span', { class: 'spin' }) : icon('refresh'))));
    if (f.error) {
      const locked = /secrets/.test(f.error);
      out.append(h('div', { class: 'card' }, h('div', { class: 'row top' }, icon(locked ? 'lock' : 'warn', 'icon dim'),
        h('div', { class: 'grow stack tight' }, h('div', { class: 'sub' }, locked ? 'This may hold secrets, so Blip leaves it on the Mac.' : f.error),
          locked ? h('div', { class: 'tiny dim' }, 'Open it on the Mac to see it.') : null))));
      return { el: out, up };
    }
    if (!r) {
      const bar = h('div');
      f.bar = bar;
      out.append(h('div', { class: 'card' }, h('div', { class: 'row' }, h('span', { class: 'spin' }), h('span', { class: 'sub dim grow clip' }, `Opening ${plainName(name)}…`)), h('div', { class: 'progress' }, bar)));
      return { el: out, up };
    }
    if (!f.el) f.el = fileBody(link, x, r, f);
    out.append(f.el);
    return { el: out, up };
  }

  function fileBody(link, x, r, f) {
    const isMd = r.kind === 'text' && MARKDOWN_NAME.test(r.name);
    const isSvg = r.kind === 'text' && /\.svg$/i.test(r.name);
    const facts = [r.kind === 'picture' && r.w ? `${r.w} × ${r.h}` : null, sizeText(r.size), r.at ? ageText(link, r.at) : null].filter(Boolean).join(' · ');
    const head = h('div', { class: 'row' }, icon(r.kind === 'picture' ? 'photo' : 'doc', 'icon dim'),
      h('div', { class: 'grow ename' }, h('span', { class: 'strong clip' }, plainName(r.name)), h('span', { class: 'tiny dim' }, facts)),
      r.st ? changeBadge(link, x.id, `${r.git?.prefix || ''}${r.via || r.path}`, r.st) : null);
    const out = h('div', { class: 'stack tight' });
    if (r.kind === 'text') {
      const text = f.text || '';
      const view = h('div');
      const showText = () => view.replaceChildren(isMd && f.mode === 'rendered' ? h('div', { class: 'card md fmd' }, chatUI().md(text)) : codeView(text, r.name, f));
      const tools = h('div', { class: 'row ftools' });
      if (isMd) {
        const seg = (mode, label) => h('button', { class: 'seg', 'aria-pressed': String(f.mode === mode), onclick: (e) => {
          f.mode = mode;
          for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
          wrap.hidden = mode === 'rendered';
          showText();
        } }, label);
        tools.append(h('div', { class: 'segs', role: 'group', 'aria-label': 'Show' }, seg('rendered', 'Rendered'), seg('source', 'Source')));
      }
      const wrap = h('button', { class: 'chip-btn', 'aria-pressed': String(f.wrap), onclick: () => {
        f.wrap = !f.wrap;
        wrap.setAttribute('aria-pressed', String(f.wrap));
        view.querySelector('.fcode')?.classList.toggle('wrap', f.wrap);
      } }, 'Wrap lines');
      wrap.hidden = isMd && f.mode === 'rendered';
      tools.append(h('span', { class: 'grow' }), wrap, h('button', { class: 'chip-btn', onclick: () => {
        if (!navigator.clipboard) { toast("This browser can't copy here."); return; }
        navigator.clipboard.writeText(text).then(() => toast('Copied'), () => toast("Couldn't copy it."));
      } }, icon('copy'), ' Copy'));
      out.append(h('div', { class: 'card' }, head, tools));
      if (isSvg) out.append(h('div', { class: 'foot' }, 'An SVG picture, shown as its text: the app never draws SVG.'));
      if (r.encoding) out.append(h('div', { class: 'foot' }, `Read as ${r.encoding}.`));
      showText();
      out.append(view);
      if (r.cut) out.append(h('div', { class: 'foot' }, `Only its first ${sizeText(r.got)} are here: the rest is on the Mac.`));
    } else if (r.kind === 'picture' && f.url) {
      const img = h('img', { class: 'fpic', src: f.url, alt: plainName(r.name) });
      out.append(h('div', { class: 'card' }, head,
        h('button', { class: 'picture', 'aria-label': 'Show it bigger', onclick: () => zoom(f.url, r.name) }, img),
        r.scaled ? h('div', { class: 'tiny dim' }, `Made smaller on the Mac, to ${r.scaled.w} × ${r.scaled.h}.`) : null));
    } else if (r.kind === 'picture') {
      out.append(h('div', { class: 'card' }, head, h('div', { class: 'row top' }, icon('photo', 'icon dim'),
        h('div', { class: 'sub dim grow' }, r.big ? 'Too big to send to the phone: open it on the Mac.' : "The phone can't show this picture: open it on the Mac."))));
    } else {
      out.append(h('div', { class: 'card' }, head, h('div', { class: 'row top' }, icon('doc', 'icon dim'),
        h('div', { class: 'grow stack tight' }, h('div', { class: 'sub' }, r.what || 'A binary file'), h('div', { class: 'tiny dim' }, 'Blip shows text and pictures here: open this one on the Mac.')))));
    }
    return out;
  }


  // ---- writing to it

  const drafts = {};
  function composer(link, x, chat) {
    const key = `${link.id}/${x.id}`;
    if (x.inbox === false) {
      return h('div', { class: 'dock' }, h('div', { class: 'row small dim' }, icon('minus'),
        h('span', {}, "This session can't take messages: it needs Claude Code 2.1.224 or later.")));
    }
    const box = h('textarea', { rows: 1, maxlength: 8000, 'aria-label': 'Message', enterkeyhint: 'send' });
    box.value = drafts[key] || '';
    box.placeholder = isBusy(x) ? 'Add to what Claude is doing…' : `Message ${x.label}…`;
    const send = h('button', { class: 'send', 'aria-label': 'Send' }, icon('up'));
    const err = h('div', { class: 'error', hidden: true });
    const grow = () => { box.style.height = 'auto'; box.style.height = `${Math.min(140, box.scrollHeight + 2)}px`; };
    const update = () => { drafts[key] = box.value; send.disabled = !box.value.trim(); grow(); };
    const fail = (e) => { err.replaceChildren(icon('warn'), h('span', {}, e.message || String(e))); err.hidden = false; };
    box.addEventListener('input', update);
    const deliver = async (text) => {
      err.hidden = true;
      const mark = chat ? chatUI().echo(chat, text) : null;
      try {
        await link.send(text, x.id);
        mark?.sent();
        navigator.vibrate?.(12);
        if (!chat) toast('Sent');
        return true;
      } catch (e) {
        mark?.failed(e.message || String(e));
        fail(e);
        return false;
      }
    };
    send.addEventListener('click', async () => {
      const text = box.value.trim();
      if (!text) return;
      send.disabled = true;
      if (await deliver(text)) { box.value = ''; drafts[key] = ''; box.blur(); }
      update();
    });

    // a picture: made smaller on the phone (which also drops where it was taken), then sent in parts
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      file.value = '';
      if (f) sendPicture(link, x, chat, f, box.value.trim(), () => { box.value = ''; drafts[key] = ''; update(); }).catch(fail);
    });
    const photo = chat ? h('button', { class: 'iconbtn', 'aria-label': 'Send a picture', onclick: () => file.click() }, icon('photo')) : null;
    // something shared to Blip (any web page could post one): shown whole, and used only on a tap
    if (chat && app.shared) {
      const shared = app.shared;
      app.shared = null;
      setTimeout(async () => {
        const text = shared.text || '';
        const ok = await sheet({
          title: shared.file ? `Send the picture to ${x.label}?` : `Use what you shared in ${x.label}?`,
          message: text ? `${text.length.toLocaleString()} character${text.length === 1 ? '' : 's'} of text${shared.file ? ', with the picture' : ''}:` : '',
          body: text ? [h('pre', { class: 'code shared-text' }, text)] : [],
          actions: [{ value: 'yes', label: shared.file ? 'Send it' : 'Put it in the message', kind: 'primary' }, { value: null, label: 'Cancel' }],
        });
        if (ok !== 'yes') return;
        if (shared.file) sendPicture(link, x, chat, shared.file, text, () => {}).catch(fail);
        else { box.value = text; update(); box.focus(); }
      }, 0);
    }

    // quick replies, when it's waiting for you
    const quick = chat && !isBusy(x) ? (link.state.you?.prefs?.quick || []) : [];
    const chips = quick.length ? h('div', { class: 'quick' }, quick.map((q) => h('button', { class: 'chip-btn', onclick: () => deliver(q) }, q))) : null;

    requestAnimationFrame(update);
    return h('div', { class: 'dock' }, err, chips, h('div', { class: 'composer' }, photo, file, box, send),
      chat ? null : h('div', { class: 'hint tiny faint' }, 'Claude gets it as a message from your phone, like one from another session.'));
  }

  async function sendPicture(link, x, chat, f, text, done) {
    const bytes = await shrink(f);
    const mark = chat ? chatUI().echo(chat, `${text ? `${text}\n` : ''}📷 a picture`) : null;
    try {
      await link.upload(x.id, bytes, text);
      mark?.sent();
      done();
      toast('Picture sent');
    } catch (e) {
      mark?.failed(e.message || String(e));
      throw e;
    }
  }

  // At most 1600 pixels on a side, as JPEG: smaller to send, and without the photo's location
  async function shrink(file) {
    if (!/^image\//.test(file.type)) throw new Error('That isn\'t a picture.');
    const bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp) throw new Error("Couldn't open that picture.");
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    if (!blob) throw new Error("Couldn't prepare that picture.");
    return new Uint8Array(await blob.arrayBuffer());
  }

  // ---------------------------------------------------------------- the buddy's screen

  // The buddy's own firmware runs here (core/buddy.js) on the lines the Mac sends its buddy, so this
  // shows what the buddy on the desk shows, animations and all. One per Mac, kept across redraws.
  const buddies = new Map();
  const OLED_ON_TOP = [255, 216, 74];   // the screen's top 16 rows are yellow, the rest blue (the Mac app's colours)
  const OLED_ON = [94, 200, 255];
  const OLED_OFF = [7, 9, 12];

  function demoBuddyLines() {
    const now = new Date();
    const hm = (m) => { const d = new Date(Date.now() - m * 60_000); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
    return [
      { time: [Math.floor(now.getTime() / 1000), -now.getTimezoneOffset() * 60] },
      { cmd: 'mode', mode: 'auto' },
      { total: 4, running: 1, waiting: 2, msg: 'approve: website: npm run migrate', entries: [`${hm(1)} asks: npm run migrate`, `${hm(3)} Edit display.cpp`, `${hm(6)} prompt`] },
    ].map((o) => JSON.stringify(o));
  }

  function buddyFor(l) {
    let b = buddies.get(l.id);
    if (b && b.link === l) return b;
    b?.off?.();
    const canvas = h('canvas', { width: 128, height: 64, class: 'oled', role: 'img', 'aria-label': "The buddy's screen" });
    b = { link: l, canvas, runner: null, queue: [], failed: false, running: false, lastSeen: 0 };
    b.el = h('div', { class: 'bezel' }, canvas);
    buddies.set(l.id, b);
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(128, 64);
    const paint = (fb, c) => {
      const px = Blip.Buddy.pixels(fb);
      const k = 0.5 + 0.5 * Math.min(255, Number(c) || 0) / 255;
      const d = img.data;
      for (let i = 0; i < px.length; i++) {
        const on = px[i];
        const col = on ? (i < 16 * 128 ? OLED_ON_TOP : OLED_ON) : OLED_OFF;
        const m = on ? k : 1;
        d[i * 4] = col[0] * m; d[i * 4 + 1] = col[1] * m; d[i * 4 + 2] = col[2] * m; d[i * 4 + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
    };
    b.off = l.on('buddy', (m) => {
      const lines = Array.isArray(m.lines) ? m.lines.filter((x) => typeof x === 'string') : [];
      if (b.runner) b.runner.feed(lines); else b.queue.push(...lines.slice(-60));
    });
    Blip.Buddy.create({ onFrame: paint }).then((r) => {
      b.runner = r;
      r.feed(l.isDemo ? demoBuddyLines() : b.queue);
      b.queue = [];
      keepBuddy(b);
    }).catch(() => { b.failed = true; b.el.classList.add('failed'); });
    return b;
  }

  // Runs while it's on screen; the Mac stops sending lines a while after it isn't
  function keepBuddy(b) {
    b.lastSeen = Date.now();
    if (!b.link.isDemo && !b.link.screenOn) b.link.screen(true);
    if (b.running || !b.runner) return;
    b.running = true;
    const tick = () => {
      if (b.canvas.isConnected && document.visibilityState === 'visible') {
        b.lastSeen = Date.now();
        b.runner.run();
      } else if (Date.now() - b.lastSeen > 15_000) {
        b.running = false;
        if (!b.link.isDemo) b.link.screen(false);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function buddyCard() {
    if (app.prefs.buddy === false) return null;
    const l = app.links.find((x) => x.phase === 'ready' && !x.isDemo) || app.links.find((x) => x.isDemo);
    if (!l || typeof WebAssembly === 'undefined') return null;
    const b = buddyFor(l);
    if (b.failed) return null;
    keepBuddy(b);
    const fleet = fleetHeader();
    fleet.classList.add('under');
    return h('section', { class: 'buddy-card' }, b.el,
      h('div', { class: 'row' }, h('div', { class: 'grow' }, fleet),
        l.state?.screen
          ? h('button', { class: 'iconbtn', 'aria-label': 'Change what the buddy shows', title: 'Screens', onclick: () => screenSheet(l) }, icon('screen'))
          : h('button', { class: 'iconbtn', 'aria-label': 'Leave a note on the buddy', title: 'Note', onclick: () => leaveNote(l) }, icon('note'))));
  }

  // What the buddy shows: the screens of the control panel (MODES in bridge/server.js)
  const SCREENS = [
    { mode: 'auto', name: 'Auto', line: 'Claude at work, the clock when quiet', icon: 'sparkles' },
    { mode: 'claude', name: 'Claude', line: 'The session in focus', icon: 'face' },
    { mode: 'sessions', name: 'Sessions', line: 'Every session at a glance', icon: 'list' },
    { mode: 'clock', name: 'Clock', line: 'A big clock', icon: 'clock' },
    { mode: 'stats', name: 'Today', line: 'Prompts and time worked', icon: 'bars' },
    { mode: 'usage', name: 'Usage', line: "What's left of your plan", icon: 'gauge' },
    { mode: 'message', name: 'Note', line: 'Your own words', icon: 'note' },
  ];
  const TIMERS = [5, 15, 25, 50];

  function screenSheet(l) {
    const dlg = h('dialog', { class: 'sheet' });
    const done = () => dlg.close();
    const pick = async (fn, said) => {
      done();
      try { await fn(); toast(said); } catch (e) { toast(e.message || String(e)); }
    };
    const scr = l.state?.screen || { mode: 'auto', timer: null };
    const t = scr.mode === 'timer' ? scr.timer : null;
    const left = t ? Math.max(0, t.endsAt - l.macTime()) : 0;
    dlg.append(h('div', { class: 'panel', tabindex: '-1', autofocus: true },
      h('h3', {}, 'On the buddy'),
      h('div', { class: 'tiles' }, SCREENS.map((x) => h('button', {
        class: 'tile', 'aria-pressed': String(scr.mode === x.mode),
        onclick: () => (x.mode === 'message' ? (done(), leaveNote(l)) : pick(() => l.show(x.mode), `Showing ${x.name}`)),
      }, icon(x.icon), h('b', {}, x.name), h('span', {}, x.line)))),
      h('div', { class: `timer-row${t ? ' on' : ''}` },
        h('div', { class: 'timer-head' }, icon('timer'),
          h('div', { class: 'grow' }, h('b', {}, 'Timer'), h('div', {}, t ? h('span', { class: 'dim num' }, `${Math.ceil(left / 60_000)} min left`) : h('span', { class: 'dim' }, 'Counts down, then goes back'))),
          t ? h('button', { class: 'mins stop', onclick: () => pick(() => l.timer(0), 'Timer stopped') }, 'Stop') : null),
        h('div', { class: 'pills' },
          TIMERS.map((m) => h('button', { class: 'mins', onclick: () => pick(() => l.timer(m), `${m} minute timer`) }, `${m} min`)))),
      h('button', { class: 'btn wide', onclick: done }, 'Close')));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) done(); });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  async function leaveNote(l) {
    const title = h('input', { class: 'field', placeholder: 'Title', maxlength: 30 });
    const text = h('textarea', { class: 'field', placeholder: 'Back at 3, tests first', rows: 3, maxlength: 300 });
    const v = await sheet({ title: 'A note on the buddy', message: 'It shows on the buddy (and on this screen) until you pick another screen.', body: [title, text],
      actions: [{ value: () => 'ok', label: 'Show it', kind: 'primary' }, { value: null, label: 'Cancel' }] });
    if (v !== 'ok' || !(title.value.trim() || text.value.trim())) return;
    try { await l.note(title.value.trim(), text.value.trim()); toast('On the buddy'); } catch (e) { toast(e.message || String(e)); }
  }

  // ---------------------------------------------------------------- home: what else you can do

  function homeActions() {
    const ready = app.links.filter((l) => l.phase === 'ready');
    const conv = ready.some((l) => features(l).conversations);
    const start = ready.some((l) => features(l).start);
    const held = ready.filter((l) => features(l).held);
    const awayable = ready.filter((l) => l.state?.away);   // bridges with away mode
    const away = awayable.filter((l) => l.state.away.on);
    const out = [];
    if (away.length) out.push(awayCard(away));
    if (conv || start || (awayable.length && !away.length)) {
      out.push(h('div', { class: 'acts' },
        awayable.length && !away.length ? h('button', { class: 'act', onclick: () => goAway(awayable) }, icon('moon'), 'Away') : null,
        start ? h('a', { class: 'act', href: '#/new' }, icon('plus'), 'New session') : null,
        conv ? h('a', { class: 'act', href: '#/digest' }, icon('list'), 'While away') : null,
        conv ? h('a', { class: 'act', href: '#/search' }, icon('search'), 'Search') : null));
    }
    if (held.length) out.push(conversationsNotice({ held: true }));
    if (app.shared && !location.hash.startsWith('#/s/')) {
      out.push(h('div', { class: 'card accent' }, h('div', { class: 'notice' }, icon('share'),
        h('div', { class: 'grow' }, h('div', { class: 'headline' }, 'Shared with Blip'), h('div', { class: 'sub dim clip' }, app.shared.file ? 'A picture. Pick a session to send it to.' : `“${app.shared.text}”: pick a session to send it to.`)),
        h('button', { class: 'iconbtn', 'aria-label': 'Never mind', onclick: () => { app.shared = null; render(); } }, icon('x')))));
    }
    return out.length ? h('div', { class: 'stack tight' }, out) : null;
  }

  // ---------------------------------------------------------------- away mode (bridge/away.js)
  // While it's on, the Mac answers Claude for you: a "no" to each approval, question and plan, with
  // a note to carry on with what it can do without you; and at the end of a turn, "keep going".

  async function goAway(links) {
    const ok = await sheet({
      title: 'Turn on away mode?',
      message: `Claude won't wait for you. Your Mac${links.length === 1 ? '' : 's'} will say no to every approval, question and plan, and tell Claude to carry on with whatever it can do without you. Nothing comes here to answer until you're back.`,
      actions: [{ value: 'on', label: 'Turn on', kind: 'primary' }, { value: null, label: 'Cancel' }],
    });
    if (ok !== 'on') return;
    await setAway(links, true);
  }

  async function setAway(links, on) {
    try {
      for (const l of links) {
        const r = await l.setAway(on);
        if (r && r.ok === false) throw new Error(r.error || "The Mac didn't take it");
      }
      toast(on ? 'Away mode on' : 'Welcome back');
    } catch (e) { toast(e.message || String(e)); }
  }

  const AWAY_WHAT = { nudge: () => 'asked to keep going', plan: () => 'plan kept for later', question: () => 'question left to Claude', tool: (e) => `declined: ${e.what}` };
  function awayCard(links) {
    const log = links.flatMap((l) => l.state.away.log.map((e) => ({ ...e, mac: l.name }))).sort((a, b) => b.at - a.at);
    const since = Math.min(...links.map((l) => l.state.away.since || Date.now()));
    const n = log.length;
    const noHook = links.some((l) => l.state.away.hook === false);
    return h('div', { class: 'card accent' },
      h('div', { class: 'notice' }, icon('moon'),
        h('div', { class: 'grow' },
          h('div', { class: 'headline' }, 'Away mode is on'),
          h('div', { class: 'sub dim' }, `Since ${new Date(since).toTimeString().slice(0, 5)}. Claude carries on without you${n ? `: ${plural(n, 'time')} so far` : ''}.`,
            noHook ? ' Sessions stop at the end of a turn: their Stop hook is older.' : '')),
        h('button', { class: 'btn small primary', onclick: () => setAway(links, false) }, "I'm back")),
      n ? h('button', {
        class: 'link small',
        onclick: () => sheet({
          title: 'While you were away',
          body: [h('ul', { class: 'rules' }, log.slice(0, 20).map((e) => h('li', {},
            h('b', {}, e.label), ` ${(AWAY_WHAT[e.kind] || AWAY_WHAT.tool)(e)}`, h('span', { class: 'dim' }, ` · ${new Date(e.at).toTimeString().slice(0, 5)}`))))],
          actions: [{ value: null, label: 'Done' }],
        }),
      }, 'What happened') : null);
  }

  // ---------------------------------------------------------------- a new session

  function listOf(key, load) {
    const v = ui.lists[key];
    if (v === undefined && !ui.lists[`${key}:busy`]) {
      ui.lists[`${key}:busy`] = true;
      load().then((r) => { ui.lists[key] = r; }).catch((e) => { ui.lists[key] = { error: e.message || String(e) }; })
        .finally(() => { delete ui.lists[`${key}:busy`]; bump(); });
    }
    return v;
  }
  const refreshList = (key) => { delete ui.lists[key]; bump(); };

  const START_MODES = [['ask', 'Ask first', 'Claude asks before it edits or runs anything'], ['edits', 'Accept edits', 'Edits files without asking; still asks to run commands'], ['plan', 'Plan first', 'Makes a plan for you to approve']];

  function newScreen() {
    const ready = app.links.filter((l) => l.phase === 'ready' && features(l).start);
    if (!ready.length) {
      return { title: 'New session', left: back(), body: [h('div', { class: 'hero' }, face('sleep', 80),
        h('h3', { class: 'title' }, 'Starting sessions is off'),
        h('p', {}, 'On your Mac, open Blip, then Phone Access, and turn on Start Sessions from Phones. Sessions start in folders Claude Code has worked in, and never with permission prompts off.'))] };
    }
    const ns = ui.newSession;
    const link = ready.find((l) => l.id === ns.mac) || ready[0];
    const folders = listOf(`folders:${link.id}`, () => link.folders().then((r) => r.folders || []));
    const recent = listOf(`recent:${link.id}`, () => link.recent().then((r) => r.recent || []));
    if (!ns.mode) ns.mode = 'ask';
    const body = [];
    if (ready.length > 1) {
      body.push(h('div', { class: 'chips' }, ready.map((l) => h('button', { class: `chip${l === link ? ' on' : ''}`, onclick: () => { ns.mac = l.id; ns.cwd = ''; render(); } }, h('b', {}, l.name)))));
    }
    body.push(h('section', { class: 'stack tight' }, sectionTitle('Folder'),
      Array.isArray(folders) ? h('div', { class: 'card flush list' }, folders.length ? folders.slice(0, 12).map((f) => h('button', {
        class: 'li', role: 'radio', 'aria-checked': String(ns.cwd === f.cwd), onclick: () => { ns.cwd = f.cwd; render(); },
      }, icon(ns.cwd === f.cwd ? 'radio' : 'circle', 'mark'), h('span', { class: 'grow' }, h('div', { class: 'strong clip' }, f.name), h('div', { class: 'tiny dim clip' }, f.path)))) : h('div', { class: 'li dim' }, 'No folders yet: Claude Code hasn\'t worked anywhere on this Mac.'))
        : folders?.error ? h('div', { class: 'error' }, icon('warn'), h('span', {}, folders.error)) : h('div', { class: 'card' }, h('div', { class: 'tiny faint' }, 'Loading…')),
      h('div', { class: 'foot' }, 'Only folders Claude Code has worked in on this Mac.')));
    body.push(h('section', { class: 'stack tight' }, sectionTitle('How careful'),
      h('div', { class: 'card flush list' }, START_MODES.map(([v, label, hint]) => h('button', {
        class: 'li', role: 'radio', 'aria-checked': String(ns.mode === v), onclick: () => { ns.mode = v; render(); },
      }, icon(ns.mode === v ? 'radio' : 'circle', 'mark'), h('span', { class: 'grow' }, h('div', { class: 'strong' }, label), h('div', { class: 'tiny dim' }, hint)))))));
    if (Array.isArray(recent) && recent.length) {
      const closed = recent.filter((r) => !r.open).slice(0, 12);
      if (closed.length) {
        body.push(h('section', { class: 'stack tight' }, sectionTitle('Or pick one up again'),
          h('div', { class: 'card flush' }, closed.map((r) => h('a', { class: 'srow', href: sessionHref(link, r.session) },
            face('sleep', 32, { animated: false }),
            h('div', { class: 'grow' }, h('div', { class: 'strong clip' }, r.title || 'Untitled'), h('div', { class: 'tiny dim clip' }, `${r.folder} · ${elapsed(link.macTime() - r.at)} ago`)),
            icon('right', 'chev'))))));
      }
    }
    return {
      title: 'New session', left: back(), body,
      dock: () => startDock(link),
      dockKey: `new/${link.id}`,
    };
  }

  function startDock(link) {
    const ns = ui.newSession;
    const box = h('textarea', { rows: 2, maxlength: 8000, 'aria-label': 'What should Claude do?', placeholder: 'What should Claude do?' });
    box.value = ns.prompt || '';
    const go = h('button', { class: 'send', 'aria-label': 'Start' }, icon('up'));
    const err = h('div', { class: 'error', hidden: true });
    const update = () => { ns.prompt = box.value; go.disabled = !box.value.trim(); box.style.height = 'auto'; box.style.height = `${Math.min(160, box.scrollHeight + 2)}px`; };
    box.addEventListener('input', update);
    go.addEventListener('click', async () => {
      err.hidden = true;
      if (!ns.cwd) { err.replaceChildren(icon('warn'), h('span', {}, 'Pick a folder first.')); err.hidden = false; return; }
      go.disabled = true;
      try {
        const pk = await signFor(link, 'start', ns.cwd);
        const r = await link.start({ cwd: ns.cwd, prompt: box.value.trim(), mode: ns.mode, pk });
        ui.newSession = { mac: ns.mac };
        toast('Started: it shows up in a moment');
        navigator.vibrate?.(12);
        follow(link, r?.id);
        location.hash = '#/';
      } catch (e) {
        err.replaceChildren(icon('warn'), h('span', {}, e.message || String(e)));
        err.hidden = false;
      }
      update();
    });
    requestAnimationFrame(update);
    return h('div', { class: 'dock' }, err, h('div', { class: 'composer' }, box, go),
      h('div', { class: 'hint tiny faint' }, 'It runs in the background on your Mac. Open it there with claude agents.'));
  }

  // A session started or picked up from here: open it as soon as the Mac lists it. Claude Code
  // answers with a short id, the start of the session's own (a resumed one gets a new one).
  function follow(link, short) {
    app.follow = /^[0-9a-f]{6,12}$/.test(String(short || '')) ? { mac: link.id, short: String(short), until: Date.now() + 30_000 } : null;
  }

  async function resume(link, id) {
    try {
      const pk = await signFor(link, 'resume', id);
      const r = await link.resume(id, { pk });
      toast('Picked up: it continues in the background');
      follow(link, r?.id);
      location.hash = '#/';
    } catch (e) { toast(e.message || String(e)); }
  }

  // ---------------------------------------------------------------- search

  function searchScreen() {
    const ready = app.links.filter((l) => l.phase === 'ready' && features(l).conversations);
    const st = ui.search || (ui.search = { q: '', typed: '', busy: false, results: null, error: '' });
    const input = h('input', { class: 'field', type: 'search', placeholder: 'A word from a conversation', value: st.typed, oninput: () => { st.typed = input.value; }, enterkeyhint: 'search', 'aria-label': 'Search' });
    const go = async () => {
      const q = input.value.trim();
      if (q.length < 2) return;
      Object.assign(st, { q, busy: true, error: '' });
      bump();
      const all = await Promise.all(ready.map((l) => l.search(q).then((r) => (r.hits || []).map((x) => ({ ...x, link: l.id }))).catch((e) => { st.error = e.message || String(e); return []; })));
      st.results = all.flat().sort((a, b) => b.at - a.at);
      st.busy = false;
      bump();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); go(); } });
    const body = [h('div', { class: 'row' }, h('div', { class: 'grow' }, input), h('button', { class: 'btn primary', onclick: go, disabled: st.busy }, icon('search'), 'Search'))];
    if (!ready.length) body.push(conversationsNotice({}));
    if (st.error) body.push(h('div', { class: 'error' }, icon('warn'), h('span', {}, st.error)));
    if (st.busy) body.push(h('div', { class: 'tiny faint center' }, 'Searching the last 30 days…'));
    else if (st.results) {
      body.push(st.results.length ? h('div', { class: 'card flush' }, st.results.map((x) => {
        const l = linkById(x.link);
        return h('a', { class: 'hit', href: l ? sessionHref(l, x.session) : '#/' },
          h('div', { class: 'row' }, h('span', { class: 'strong clip grow' }, x.title || x.folder || 'Conversation'), h('span', { class: 'tiny dim num' }, l ? `${elapsed(l.macTime() - x.at)} ago` : '')),
          h('div', { class: 'small dim' }, x.who === 'you' ? 'You: ' : 'Claude: ', x.snippet),
          x.folder ? h('div', { class: 'tiny faint' }, x.folder) : null);
      })) : h('div', { class: 'card' }, h('div', { class: 'sub dim' }, `Nothing with “${st.q}” in the last 30 days.`)));
    }
    return { title: 'Search', left: back(), body, shown: () => { if (!st.results) setTimeout(() => input.focus(), 50); } };
  }

  // ---------------------------------------------------------------- while you were away

  function digestScreen() {
    const ready = app.links.filter((l) => l.phase === 'ready');
    // since you last left Blip (or the last 12 hours), fixed while this screen is open
    const since = app.awaySince && Date.now() - app.awaySince < 7 * 86_400_000 ? app.awaySince : (ui.digestFrom ||= Date.now() - 12 * 3600_000);
    const d = ui.digest;
    if (!d || d.since !== since || d.macs !== ready.map((l) => l.id).join()) {
      ui.digest = { since, macs: ready.map((l) => l.id).join(), busy: true, results: [] };
      Promise.all(ready.map((l) => l.digest(l.macTime(since)).then((r) => ({ link: l.id, ...r })).catch((e) => ({ link: l.id, error: e.message }))))
        .then((all) => { if (ui.digest?.since === since) { ui.digest.results = all; ui.digest.busy = false; bump(); } });
    }
    const dd = ui.digest;
    const body = [h('div', { class: 'sub dim' }, `Since ${new Date(since).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`)];
    if (dd.busy) body.push(h('div', { class: 'tiny faint center' }, 'Asking your Macs…'));
    for (const r of dd.results) {
      const l = linkById(r.link);
      if (!l) continue;
      if (r.error) { body.push(h('div', { class: 'error' }, icon('warn'), h('span', {}, `${l.name}: ${r.error}`))); continue; }
      const list = (r.sessions || []).filter((x) => !x.archived || x.updatedAt >= since);
      if (!list.length) { body.push(h('div', { class: 'card' }, h('div', { class: 'row' }, face('sleep', 40, { animated: false }), h('div', { class: 'sub dim grow' }, `${l.name}: nothing happened.`)))); continue; }
      if (ready.length > 1) body.push(sectionTitle(l.name));
      for (const x of list) {
        const mood = x.status === 'waiting' ? 'waiting' : x.status === 'busy' ? 'busy' : x.result === 'error' ? 'offline' : 'done';
        body.push(h('a', { class: 'card digest', href: sessionHref(l, x.id) },
          h('div', { class: 'row' }, face(mood, 36, { animated: false }), h('div', { class: 'grow' },
            h('div', { class: 'strong clip' }, x.label), h('div', { class: 'tiny dim' },
              x.status === 'waiting' ? 'Needs you' : x.status === 'busy' ? 'Still working' : x.result === 'error' ? 'Stopped with an error' : 'Finished',
              r.full ? ` · ${plural(x.prompts || 0, 'prompt')}, ${plural(x.tools || 0, 'tool call')}${x.files?.length ? `, ${plural(x.files.length, 'file')} edited` : ''}` : ''))),
          x.last ? h('div', { class: 'md small clamp4' }, chatUI().md(x.last)) : null));
      }
    }
    return { title: 'While you were away', left: back(), body };
  }

  // ---------------------------------------------------------------- passkeys

  // Signs what a Mac wants signed, when this phone gave that Mac a passkey (null otherwise)
  async function signFor(link, purpose, ref) {
    if (link.isDemo || !link.state?.you?.passkey) return null;
    if (!app.passkey || app.passkey.id !== link.state.you.passkey.id) {
      throw new Error("This Mac wants this phone's passkey, and Blip here doesn't have it. On the Mac, remove this phone and pair again.");
    }
    const { nonce } = await link.challenge(purpose, ref);
    return { nonce, ...(await assertion(`${purpose}:${ref}:${nonce}`)) };
  }

  async function assertion(text) {
    if (!navigator.credentials?.get) throw new Error("This browser can't use passkeys.");
    const cred = await navigator.credentials.get({ publicKey: {
      challenge: e2e.utf8(text), rpId: location.hostname, userVerification: 'required', timeout: 60_000,
      allowCredentials: [{ type: 'public-key', id: e2e.unb64u(app.passkey.id) }],
    } }).catch((e) => { throw new Error(e?.name === 'NotAllowedError' ? 'Cancelled.' : `The passkey didn't work (${e.message || e}).`); });
    const r = cred.response;
    return { id: e2e.b64u(new Uint8Array(cred.rawId)), authenticatorData: e2e.b64u(new Uint8Array(r.authenticatorData)), clientDataJSON: e2e.b64u(new Uint8Array(r.clientDataJSON)), signature: e2e.b64u(new Uint8Array(r.signature)) };
  }

  async function makePasskey() {
    if (!window.PublicKeyCredential || !navigator.credentials?.create) throw new Error("This browser can't make passkeys.");
    const cred = await navigator.credentials.create({ publicKey: {
      rp: { id: location.hostname, name: 'Blip' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `Blip on ${DEVICE}`, displayName: 'Blip' },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
      attestation: 'none', timeout: 60_000,
    } }).catch((e) => { throw new Error(e?.name === 'NotAllowedError' ? 'Cancelled.' : `Couldn't make a passkey (${e.message || e}).`); });
    const pub = cred.response.getPublicKey?.();
    if (!pub) throw new Error("This browser's passkeys don't give Blip what it needs.");
    app.passkey = { id: e2e.b64u(new Uint8Array(cred.rawId)), alg: cred.response.getPublicKeyAlgorithm(), publicKey: e2e.b64u(new Uint8Array(pub)) };
    await store.set('passkey', app.passkey);
  }

  // Gives a Mac this phone's passkey: it checks it with a signature first
  async function givePasskey(link) {
    const body = { key: app.passkey };
    if (link.state.you?.passkey) {
      if (link.state.you.passkey.id === app.passkey.id) return;
      body.pk = await signFor(link, 'passkey', 'change');
    }
    const { nonce } = await link.challenge('passkey', 'add');
    body.proof = { nonce, ...(await assertion(`passkey:add:${nonce}`)) };
    await link.setPasskey(body);
  }

  async function takePasskey(link) {
    if (!link.state.you?.passkey) return;
    const pk = await signFor(link, 'passkey', 'change');
    await link.setPasskey({ remove: true, pk });
  }

  async function lockOn() {
    try {
      if (!app.passkey) await makePasskey();
      app.prefs = { ...app.prefs, lock: true };
      await store.set('prefs', app.prefs);
      render();
      for (const l of app.links.filter((x) => x.phase === 'ready' && !x.isDemo && x.state?.you?.passkey?.id !== app.passkey.id)) {
        const ok = await sheet({ title: `Use it with ${l.name}?`, message: 'Your Mac will want it before every approval and every new session from this phone.',
          actions: [{ value: 'yes', label: 'Confirm with the passkey', kind: 'primary' }, { value: null, label: 'Not now' }] });
        if (ok === 'yes') await givePasskey(l);
      }
      toast('Blip locks with your passkey');
    } catch (e) { toast(e.message || String(e)); }
    render();
  }

  async function lockOff() {
    try {
      for (const l of app.links.filter((x) => x.phase === 'ready' && !x.isDemo && x.state?.you?.passkey)) {
        const ok = await sheet({ title: `Stop using it with ${l.name}?`, message: 'Confirm with the passkey once more.',
          actions: [{ value: 'yes', label: 'Confirm', kind: 'primary' }, { value: null, label: 'Keep it there' }] });
        if (ok === 'yes') await takePasskey(l);
      }
      app.prefs = { ...app.prefs, lock: false };
      await store.set('prefs', app.prefs);
    } catch (e) { toast(e.message || String(e)); }
    render();
  }

  function lockScreen() {
    return {
      title: 'Blip',
      body: [h('div', { class: 'hero' }, face('sleep', 96), h('h3', { class: 'title' }, 'Blip is locked'),
        h('p', {}, 'Unlock with your passkey: Face ID, a fingerprint or the phone\'s code.'),
        h('button', { class: 'btn primary', onclick: unlock }, icon('lock'), 'Unlock'))],
    };
  }

  async function unlock() {
    try {
      await assertion(`unlock:${e2e.b64u(crypto.getRandomValues(new Uint8Array(16)))}`);
      app.locked = false;
      render();
    } catch (e) { toast(e.message || String(e)); }
  }

  // with a passkey, this Mac wants it for every approval from this phone (signFor: null without one)
  const allowSigned = async (link, r, always = []) => link.allow(r, always, await signFor(link, 'decide', r.id));

  // ---------------------------------------------------------------- pairing (PairView.swift)

  // The Mac has checked the code, and asks whoever sits at it: until the yes, this phone gets nothing.
  // Both ends work out the six digits from the two keys, so they match only if this is the phone asking.
  function waitingScreen(p) {
    const until = new Date(p.waitUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return {
      title: '', left: null,
      body: [h('div', { class: 'hero' }, face('waiting', 112),
        h('h2', {}, 'Say yes at the computer'),
        h('p', {}, `Blip on ${p.name} is asking whether to pair this phone. Check that it shows these six digits:`)),
      h('div', { class: 'card' }, h('div', { class: 'code-big', 'aria-label': p.code ? p.code.split('').join(' ') : null }, spaced(p.code) || '··· ···')),
      h('div', { class: 'card' },
        h('div', { class: 'notice' }, icon('check'), h('div', { class: 'grow' }, 'The same digits: choose ', h('b', {}, 'Pair'), ' there.')),
        h('div', { class: 'notice' }, icon('x'), h('div', { class: 'grow' }, 'Different digits: another phone is asking. Choose ', h('b', {}, "Don't Pair"), '.'))),
      h('p', { class: 'small dim center' }, p.phase === 'waiting' ? `Blip doesn't let strangers in, however nicely they scan. It waits until ${until}.` : `Reaching ${p.name} again…`),
      h('button', { class: 'link center', onclick: cancelPairing }, 'Cancel')],
    };
  }

  function pairScreen(another) {
    const p = app.pairing?.phase === 'failed' ? null : app.pairing;
    if (p?.isWaiting) return waitingScreen(p);
    const body = [h('div', { class: 'hero' }, face(p ? 'busy' : 'idle', 112),
      h('h2', {}, another ? 'Pair another Mac' : 'Your agents, in your pocket'),
      h('p', {}, 'See every Claude Code session on your Mac, in the terminal, VS Code or the desktop app. Answer its questions and approve its commands from here.'))];
    const hint = installHint();
    if (hint) body.push(hint);
    if (p) {
      const steps = { connecting: 'Reaching the relay', macAway: 'Waiting for your Mac to answer', handshaking: 'Checking keys', ready: 'Saying hello' };
      body.push(h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'spinner' }),
        h('div', { class: 'grow' }, h('div', { class: 'headline' }, `Pairing with ${p.name}…`), h('div', { class: 'sub dim' }, steps[p.phase] || '')),
        h('button', { class: 'link', onclick: cancelPairing }, 'Cancel'))));
    } else {
      const step = (n, ...text) => h('div', { class: 'step' }, h('span', { class: 'n' }, n), h('span', {}, text));
      body.push(h('div', { class: 'card' },
        step(1, 'On your Mac, click Blip in the menu bar.'),
        step(2, 'Turn on ', h('b', {}, 'Phone access'), ', then choose ', h('b', {}, 'Pair a Phone…')),
        step(3, 'Scan the code it shows, from here.'),
        step(4, 'Say yes there, once both show the same six digits.')));
      body.push(h('button', { class: 'btn primary wide', onclick: scan }, icon('scan'), 'Scan the code'));
      const field = h('input', {
        class: 'field', type: 'text', placeholder: 'agentbuddy://pair/…', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
        'aria-label': 'Pairing link', value: pasted,
        oninput: () => { pasted = field.value; }, onkeydown: (e) => { if (e.key === 'Enter') pair(field.value); },
      });
      body.push(h('div', { class: 'stack tight' }, h('div', { class: 'small dim' }, 'Or paste the pairing link (Copy Link, on the Mac)'),
        h('div', { class: 'paste' }, field, h('button', { class: 'btn small', onclick: () => pair(field.value) }, 'Pair'))));
    }
    const failure = app.pairError || (p ? '' : app.pairing?.error);
    if (failure) body.push(h('div', { class: 'error' }, icon('warn'), h('span', {}, failure)));
    if (!another && !isDemo()) body.push(h('button', { class: 'link dim center', onclick: startDemo }, 'Look around first, with a demo'));
    body.push(h('p', { class: 'tiny faint center' }, "Messages between your phone and your Mac are end-to-end encrypted. The relay that carries them can't read them."));
    return { title: another ? 'Pair a Mac' : '', left: app.links.length ? back(another ? '#/settings' : '#/') : null, body };
  }

  let pasted = '';

  function installHint() {
    if (standalone) return null;
    if (isIOS) {
      return h('div', { class: 'card accent' }, h('div', { class: 'notice' }, icon('share'),
        h('div', { class: 'grow' }, h('div', { class: 'headline' }, 'Add Blip to your Home Screen first'),
          h('div', { class: 'sub dim' }, 'In Safari, tap Share, then Add to Home Screen, and open Blip from there to pair. Notifications work only there, and it keeps its keys apart from Safari.'))));
    }
    if (app.installPrompt) {
      return h('div', { class: 'card accent' }, h('div', { class: 'notice' }, icon('install'),
        h('div', { class: 'grow' }, h('div', { class: 'headline' }, 'Install Blip'), h('div', { class: 'sub dim' }, 'It opens like an app, from your home screen.')),
        h('button', { class: 'btn primary small', onclick: install }, 'Install')));
    }
    return null;
  }

  async function install() {
    const e = app.installPrompt;
    if (!e) return;
    app.installPrompt = null;
    e.prompt();
    await e.userChoice.catch(() => {});
    render();
  }

  // ---------------------------------------------------------------- scanning the Mac's code

  async function scan() {
    app.pairError = '';
    const video = h('video', { playsinline: true, muted: true, autoplay: true });
    video.muted = true;
    const say = h('div', { class: 'say' }, 'Point at the code on your Mac');
    let stream = null;
    let done = false;
    const overlay = h('div', { class: 'scanner', role: 'dialog', 'aria-label': 'Scan the pairing code' }, video, h('div', { class: 'frame' }), say,
      h('button', { class: 'iconbtn close', 'aria-label': 'Close', onclick: () => stop() }, icon('x')));
    function stop() {
      done = true;
      stream?.getTracks().forEach((t) => t.stop());
      overlay.remove();
    }
    document.body.append(overlay);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    } catch (e) {
      stop();
      app.pairError = `Blip can't use the camera (${e.name === 'NotAllowedError' ? 'not allowed' : e.message || e.name}). Paste the link instead: Copy Link, on the Mac.`;
      return render();
    }
    if (done) return stream.getTracks().forEach((t) => t.stop());
    video.srcObject = stream;
    await video.play().catch(() => {});
    let detector = null;
    if ('BarcodeDetector' in window) {
      try { if ((await BarcodeDetector.getSupportedFormats()).includes('qr_code')) detector = new BarcodeDetector({ formats: ['qr_code'] }); } catch { /* use jsQR */ }
    }
    if (!detector) await loadScript('/vendor/jsQR.js').catch(() => {});
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    while (!done) {
      await new Promise((res) => setTimeout(res, 140));
      if (done || video.readyState < 2) continue;
      let text = '';
      try {
        if (detector) {
          text = (await detector.detect(video))[0]?.rawValue || '';
        } else if (window.jsQR) {
          const k = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
          canvas.width = Math.round(video.videoWidth * k);
          canvas.height = Math.round(video.videoHeight * k);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          text = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data || '';
        }
      } catch { /* the next frame */ }
      if (!text) continue;
      if (text.includes('agentbuddy://pair/')) {
        stop();
        navigator.vibrate?.(20);
        return pair(text);
      }
      say.textContent = /^https?:/.test(text) ? "That's the code that opens the app. Scan the pairing code next to it." : "That isn't a pairing code from Blip.";
    }
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const el = h('script', { src });
      el.onload = resolve;
      el.onerror = () => reject(new Error(`couldn't load ${src}`));
      document.head.append(el);
    });
  }

  // ---------------------------------------------------------------- pairing, keys, links

  function makeLink(rec) {
    const l = new Link({
      pairing: { id: rec.id, name: rec.name, relay: rec.relay, roomSecret: rec.roomSecret, macKey: rec.macKey, addedAt: rec.addedAt },
      key: { priv: rec.priv, pub: rec.pub }, deviceName: DEVICE, push: app.push,
    });
    l.onChange = changed;
    return l;
  }

  async function pair(text) {
    app.pairError = '';
    let info;
    try {
      info = e2e.parseLink(text);
    } catch (e) {
      app.pairError = e.message;
      return render();
    }
    const relayHost = new URL(info.relay).host;
    if (relayHost !== location.host) {
      app.pairError = `This code is for the relay at ${relayHost}. Open Blip from https://${relayHost} and pair there.`;
      return render();
    }
    const id = await e2e.roomId(info.roomSecret);
    const known = app.links.find((l) => l.id === id);
    if (known) {
      app.pairError = `This phone is already paired with ${known.name}.`;
      return render();
    }
    let key;
    try {
      key = await e2e.newKey();
    } catch (e) {
      app.pairError = `Couldn't make a key for this Mac: ${e.message}`;
      return render();
    }
    const rec = { id, name: info.name, relay: info.relay, roomSecret: e2e.b64u(info.roomSecret), macKey: e2e.b64u(info.macKey), addedAt: Date.now() };
    const l = new Link({ pairing: rec, key, psk: info.psk, deviceName: DEVICE, push: app.push });
    l.onChange = () => render();
    l.pairCode().then((c) => { l.code = c; render(); }).catch(() => {});   // for the waiting screen
    l.onPaired = (done) => paired(done, { ...rec, name: done.pairing.name, pub: key.pub, priv: key.priv });
    app.pairing?.close();
    app.pairing = l;
    render();
    l.open();
  }

  function cancelPairing() {
    app.pairing?.close();
    app.pairing = null;
    render();
  }

  async function paired(l, rec) {
    try {
      await store.putMac(rec);
    } catch (e) {
      l.close();
      app.pairing = null;
      app.pairError = `Paired, but this browser wouldn't keep the key (${e.message}). Make a new code and try again.`;
      return render();
    }
    navigator.storage?.persist?.().catch(() => {});
    app.pairing = null;
    pasted = '';
    app.links = app.links.filter((x) => !x.isDemo);
    l.onChange = changed;
    app.links.push(l);
    if (location.hash !== '#/') location.hash = '#/';
    render();
    const canAsk = app.pushState === 'off';
    const pick = await sheet({
      title: `Paired with ${l.name}`,
      message: 'This phone now sees your sessions and can answer Claude. To take that back, remove it on the computer: Blip, then Phone Access.',
      // pushOn runs inside the tap itself: browsers ask for permission only from one
      actions: canAsk ? [{ value: () => { pushOn(); return 'push'; }, label: 'Turn on notifications', kind: 'primary' }, { value: null, label: 'Not now' }]
        : [{ value: null, label: 'OK', kind: 'primary' }],
    });
    return pick;
  }

  async function forget(l) {
    const ok = await sheet({
      title: `Forget ${l.name}?`,
      message: "You'll need a new pairing code to connect again. This doesn't remove this phone from the Mac: there, use Blip → Phone access → Phones.",
      actions: [{ value: 'yes', label: 'Forget', kind: 'danger' }, { value: null, label: 'Cancel' }],
    });
    if (ok !== 'yes') return;
    l.close();
    if (!l.isDemo) await store.deleteMac(l.id).catch(() => {});
    app.links = app.links.filter((x) => x !== l);
    render();
  }

  function startDemo() {
    if (isDemo()) return;
    const l = Link.demo(Blip.demoState(Date.now()));
    l.onChange = () => render();
    app.links.push(l);
    location.hash = '#/';
    render();
  }

  function stopDemo() {
    app.links = app.links.filter((l) => !l.isDemo);
    render();
  }

  // a Mac's state changed: redraw, and tidy the notifications and the badge
  let tidyTimer = 0;
  function changed(l) {
    render();
    clearTimeout(tidyTimer);
    tidyTimer = setTimeout(tidyNotifications, 800);
    if (l && !l.isDemo && l.state?.mac && l.state.mac !== l.pairing.name) {
      l.pairing.name = l.state.mac;
      store.macs().then((all) => {
        const rec = all.find((m) => m.id === l.id);
        if (rec && rec.name !== l.state.mac) store.putMac({ ...rec, name: l.state.mac });
      }).catch(() => {});
    }
  }

  // Notifications for requests that were answered (here, at the desk, or on another phone) go away
  async function tidyNotifications() {
    if (document.visibilityState !== 'visible') return;
    const live = new Set();
    const fresh = new Set();
    for (const l of app.links) {
      if (l.isDemo || l.phase !== 'ready' || !l.state) continue;
      fresh.add(l.id);
      for (const r of l.state.requests) live.add(`r:${r.id}`);
    }
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      for (const n of (await reg?.getNotifications()) || []) {
        if (n.tag?.startsWith('r:') && fresh.has(n.data?.mac) && !live.has(n.tag)) n.close();
      }
    } catch { /* not supported here */ }
    if (navigator.setAppBadge) (live.size ? navigator.setAppBadge(live.size) : navigator.clearAppBadge()).catch(() => {});
  }

  // ---------------------------------------------------------------- notifications (Web Push)

  const pushReady = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  const subToPush = (sub) => Blip.Link.webPush(sub);

  async function vapidKey() {
    const res = await fetch('/v1/vapid', { cache: 'no-store' });
    if (!res.ok) throw new Error("this relay can't send notifications to the web app (update it)");
    return e2e.unb64u((await res.json()).key);
  }

  const sameKey = (a, b) => a && b && a.byteLength === b.byteLength && new Uint8Array(a).every((x, i) => x === b[i]);

  async function subscription(create) {
    const reg = await Promise.race([navigator.serviceWorker.ready,
      new Promise((_, no) => setTimeout(() => no(new Error("the app's service worker didn't start")), 8000))]);
    const key = await vapidKey();
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options?.applicationServerKey, key)) { await sub.unsubscribe().catch(() => {}); sub = null; }
    if (!sub && create) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    return sub;
  }

  async function initPush() {
    if (!pushReady()) {
      app.pushState = isIOS && !standalone ? 'install' : 'unsupported';
      return;
    }
    if (Notification.permission === 'denied') { app.pushState = 'denied'; return; }
    const wanted = await store.get('pushOn').catch(() => false);
    if (!wanted || Notification.permission !== 'granted') { app.pushState = 'off'; return; }
    try {
      const sub = await subscription(true);
      app.push = subToPush(sub);
      app.pushState = 'on';
    } catch {
      app.pushState = 'off';
    }
  }

  // from a tap: the browser asks for permission only from one
  function pushOn() {
    if (!pushReady()) return;
    ui.pushError = '';
    app.pushState = 'busy';
    render();
    Notification.requestPermission().then(async (perm) => {
      if (perm !== 'granted') {
        app.pushState = perm === 'denied' ? 'denied' : 'off';
        return render();
      }
      try {
        const sub = await subscription(true);
        app.push = subToPush(sub);
        await store.set('pushOn', true);
        app.pushState = 'on';
        for (const l of app.links) l.updatePush(app.push);
        toast('Notifications are on');
      } catch (e) {
        app.pushState = 'off';
        ui.pushError = `This browser couldn't turn them on (${e.message || e}).`;
      }
      render();
    });
  }

  async function pushOff() {
    app.pushState = 'busy';
    render();
    try { await (await subscription(false))?.unsubscribe(); } catch { /* gone already */ }
    await store.set('pushOn', false).catch(() => {});
    app.push = null;
    app.pushState = 'off';
    for (const l of app.links) l.updatePush(null);
    render();
  }

  function notifyNotice() {
    if (isDemo() || !app.links.length || app.pushState !== 'off') return null;
    return h('div', { class: 'card' }, h('div', { class: 'notice' }, icon('bell'),
      h('div', { class: 'grow' }, h('div', { class: 'headline' }, 'Know when a session needs you'),
        h('div', { class: 'sub dim' }, 'A notification when Claude asks, with what it wants to do.')),
      h('button', { class: 'btn primary small', onclick: pushOn }, 'Turn on')));
  }

  // ---------------------------------------------------------------- settings (SettingsView.swift)

  const codes = new WeakMap();

  function settingsScreen() {
    const macs = h('div', { class: 'card flush list' }, app.links.map((l) => {
      const host = (() => { try { return new URL(l.pairing.relay).host; } catch { return l.pairing.relay; } })();
      const detail = l.isDemo ? 'Demo, no Mac needed' : l.phase === 'ready' ? `Connected via ${host}` : l.phase === 'macAway' ? `Asleep or offline · ${host}`
        : l.phase === 'elsewhere' ? 'Connected in another window of Blip' : l.phase === 'removed' ? 'This Mac removed this phone' : l.phase === 'failed' ? l.error : host;
      const code = h('div', { class: 'tiny dim num' }, codes.has(l) ? `Code ${spaced(codes.get(l))}` : '',
        app.prefs.lock && l.phase === 'ready' && !l.isDemo ? (l.state?.you?.passkey ? ' · passkey on' : [' · ', h('button', { class: 'link small', onclick: () => givePasskey(l).then(() => toast('Done'), (e) => toast(e.message || String(e))) }, 'use the passkey here')]) : null);
      if (!l.isDemo && !codes.has(l)) l.pairCode().then((c) => { codes.set(l, c); code.textContent = `Code ${spaced(c)}`; });
      return h('div', { class: 'li' }, face(l.phase === 'ready' ? 'idle' : 'offline', 34, { animated: false }),
        h('div', { class: 'grow' }, h('div', { class: 'strong clip' }, l.name), h('div', { class: 'tiny dim clip' }, detail), code),
        showcase ? null : h('button', { class: 'iconbtn', 'aria-label': `Forget ${l.name}`, onclick: () => forget(l) }, icon('minus')));
    }), showcase ? null : h('a', { class: 'li', href: '#/pair' }, icon('plus'), 'Pair a Mac'));

    const toggle = (label, checked, onchange, disabled = false) => h('label', { class: 'li' }, h('span', { class: 'grow' }, label),
      h('span', { class: 'switch' }, h('input', { type: 'checkbox', role: 'switch', checked, disabled, onchange }), h('span')));

    const pushText = {
      on: 'On. Claude\'s questions and requests show up here, even with Blip closed.',
      off: 'Off.',
      busy: 'One moment…',
      denied: 'Blocked. Allow notifications for Blip in your settings, then come back.',
      install: 'Add Blip to your Home Screen first (Safari: Share, then Add to Home Screen), and turn them on there.',
      unsupported: "This browser can't show notifications from a web app.",
    }[app.pushState];
    const notif = h('div', { class: 'card flush list' },
      app.pushState === 'on' || app.pushState === 'off' || app.pushState === 'busy'
        ? toggle('Notifications', app.pushState === 'on', (e) => (e.target.checked ? pushOn() : pushOff()), app.pushState === 'busy')
        : h('div', { class: 'li' }, icon('bell'), h('span', { class: 'grow' }, 'Notifications')));

    return {
      title: 'Settings', left: back(),
      body: [
        h('section', { class: 'stack tight' }, sectionTitle('Macs'), macs,
          h('div', { class: 'foot' }, showcase ? 'A pretend Mac. Nothing in this demo is sent anywhere.'
            : "Forgetting a Mac here doesn't remove this phone from it. On the Mac: Blip → Phone access → Phones.")),
        showcase ? null : h('section', { class: 'stack tight' }, sectionTitle('Notifications'), notif,
          h('div', { class: 'foot' }, pushText, ui.pushError ? ` ${ui.pushError}` : ''), installHint()),
        macPrefs(toggle),
        h('section', { class: 'stack tight' }, sectionTitle('Buddy'),
          h('div', { class: 'card flush list' }, toggle("Show the buddy's screen", app.prefs.buddy !== false, async (e) => {
            app.prefs = { ...app.prefs, buddy: e.target.checked };
            await store.set('prefs', app.prefs).catch(() => {});
            render();
          })),
          h('div', { class: 'foot' }, "At the top of the home screen: the buddy's own firmware, running on this phone, showing what the one on your desk shows. It works without a buddy too.")),
        showcase ? null : h('section', { class: 'stack tight' }, sectionTitle('Lock'),
          h('div', { class: 'card flush list' },
            toggle('Lock Blip with a passkey', Boolean(app.prefs.lock), (e) => (e.target.checked ? lockOn() : lockOff())),
            app.prefs.lock ? h('label', { class: 'li' }, h('span', { class: 'grow' }, 'Lock after'),
              h('select', { class: 'select', onchange: async (e) => { app.prefs = { ...app.prefs, lockAfter: Number(e.target.value) }; await store.set('prefs', app.prefs).catch(() => {}); render(); } },
                [[0, 'Right away'], [1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [60, '1 hour']].map(([v, t]) => h('option', { value: v, selected: Number(app.prefs.lockAfter ?? 5) === v }, t)))) : null),
          h('div', { class: 'foot' }, 'Face ID, a fingerprint or the phone\'s code to open Blip. Your Macs also want it for every approval and every new session from this phone, so code that isn\'t this app can\'t do those without you. Notifications then have no buttons.')),
        h('section', { class: 'stack tight' }, sectionTitle('Approvals'),
          h('div', { class: 'card flush list' }, toggle('Confirm every approval', app.prefs.confirmAll, async (e) => {
            app.prefs = { ...app.prefs, confirmAll: e.target.checked };
            await store.set('prefs', app.prefs).catch(() => {});
            render();
          })),
          h('div', { class: 'foot' }, 'Risky commands (rm -rf, sudo, force-pushes, piping downloads into a shell…) and "don\'t ask again" always ask you to confirm. With this on, notifications have no Allow button.')),
        h('section', { class: 'stack tight' }, sectionTitle('About'),
          h('div', { class: 'card flush list' },
            h('div', { class: 'li' }, h('span', { class: 'grow' }, 'This phone'), h('span', { class: 'dim small' }, DEVICE)),
            h('div', { class: 'li' }, h('span', { class: 'grow' }, 'Version'), h('span', { class: 'dim small' }, VERSION)),
            h('a', { class: 'li', href: DOCS, target: '_blank', rel: 'noopener noreferrer' }, h('span', { class: 'grow' }, 'How it works'), icon('right', 'chev')),
            h('a', { class: 'li', href: SOURCE, target: '_blank', rel: 'noopener noreferrer' }, h('span', { class: 'grow' }, 'Source code'), icon('right', 'chev'))),
          h('div', { class: 'foot' }, "Blip is an independent project. It isn't made or endorsed by Anthropic.")),
      ],
    };
  }

  // What each Mac does for this phone: notifications beyond approvals, and the quick replies
  function macPrefs(toggle) {
    const ready = app.links.filter((l) => l.phase === 'ready' && !l.isDemo && l.state?.you?.prefs);
    const demo = app.links.find((l) => l.isDemo);
    const first = ready[0] || demo;
    const p = first?.state?.you?.prefs;
    if (!p) return null;
    const setAll = async (change) => {
      for (const l of ready.length ? ready : [demo]) await l.setPrefs(change).catch((e) => toast(e.message || String(e)));
    };
    const quick = [0, 1, 2].map((i) => {
      const f = h('input', { class: 'field words', value: (p.quick || [])[i] || '', maxlength: 60, placeholder: ['Continue', 'Commit it', 'Run the tests'][i], 'aria-label': `Quick reply ${i + 1}` });
      f.addEventListener('change', () => setAll({ quick: quickFields.map((x) => x.value.trim()).filter(Boolean) }));
      return f;
    });
    const quickFields = quick;
    return [
      showcase ? null : h('section', { class: 'stack tight' }, sectionTitle('Also tell me'),
        h('div', { class: 'card flush list' },
          p.remind === undefined ? null : toggle('A reminder after 15 minutes', p.remind, (e) => setAll({ remind: e.target.checked }), app.pushState !== 'on'),
          toggle('When a long task finishes', p.done !== false, (e) => setAll({ done: e.target.checked }), app.pushState !== 'on'),
          toggle('When plan usage reaches 90%', p.usage !== false, (e) => setAll({ usage: e.target.checked }), app.pushState !== 'on'),
          toggle('A summary in the morning', Boolean(p.digest), (e) => setAll({ digest: e.target.checked }), app.pushState !== 'on')),
        h('div', { class: 'foot' }, app.pushState === 'on' ? 'The reminder is for a request nobody answered: once, in place of the first notification. A long task took a minute or more, or you started it from here. Nothing while Blip is open on screen.' : 'Turn notifications on first.')),
      h('section', { class: 'stack tight' }, sectionTitle('Quick replies'),
        h('div', { class: 'card stack tight' }, quick),
        h('div', { class: 'foot' }, 'One tap under a conversation, and on "finished" notifications where the phone shows buttons.')),
    ];
  }

  function failedScreen() {
    return {
      title: 'Blip',
      body: [h('div', { class: 'hero' }, face('offline', 96), h('h3', { class: 'title' }, "Blip can't start here"), h('p', {}, app.failed))],
    };
  }

  // ---------------------------------------------------------------- lifecycle

  // In front: connect to every Mac. Behind: let go (the browser would freeze the sockets anyway,
  // and the service worker may need the line to answer a notification).
  function activate() {
    if (app.prefs.lock && app.passkey && app.hiddenAt && Date.now() - app.hiddenAt >= (Number(app.prefs.lockAfter ?? 5)) * 60_000) app.locked = true;
    for (const l of app.links) {
      if (l.isDemo) continue;
      l.visible = true;
      if (l.wanted) l.wake(); else l.open();
    }
    if (app.pairing?.isWaiting) app.pairing.wake();   // back from a look at the computer
    tidyNotifications();
    takeShared();
  }
  function deactivate() {
    app.hiddenAt = Date.now();
    app.awaySince = Date.now();
    store.set('awaySince', app.awaySince).catch(() => {});
    for (const l of app.links) { l.visible = false; l.close(); }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (updated && !app.pairing) return location.reload();
      activate();
      render();
    } else {
      deactivate();
    }
  });
  addEventListener('pageshow', (e) => { if (e.persisted) activate(); });
  // Blip open in two windows (a computer): the one you use takes the line back from the other
  addEventListener('focus', () => {
    for (const l of app.links) if (l.phase === 'elsewhere') l.wake();
  });

  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    app.installPrompt = e;
    render();
  });
  addEventListener('appinstalled', () => { app.installPrompt = null; render(); });

  // a new version of the app: take it the next time it comes to the front
  let updated = false;
  async function serviceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) updated = true; });
    navigator.serviceWorker.addEventListener('message', (e) => {
      const m = e.data || {};
      if (m.t === 'open' && typeof m.url === 'string' && m.url.startsWith('/#/')) location.hash = m.url.slice(1);
      if (m.t === 'shared') takeShared();
    });
    try { await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }); } catch { /* no notifications, no offline start */ }
  }

  // What another app shared to Blip (Android's share sheet; sw.js keeps it): send it to a session
  async function takeShared() {
    const v = await store.get('shared').catch(() => null);
    if (!v) return;
    await store.set('shared', null).catch(() => {});
    if (Date.now() - (v.at || 0) > 10 * 60_000) return;
    app.shared = { text: [v.title, v.text, v.url].filter(Boolean).join('\n').slice(0, 8000), file: v.file || null };
    location.hash = '#/';
    render();
  }

  async function start() {
    if (showcase) return startDemo();
    serviceWorker();
    let macs = [];
    try {
      app.prefs = { confirmAll: false, buddy: true, lockAfter: 5, ...((await store.get('prefs')) || {}) };
      app.passkey = (await store.get('passkey')) || null;
      app.awaySince = Number(await store.get('awaySince')) || 0;
      app.locked = Boolean(app.prefs.lock && app.passkey);
      await store.set('deviceName', DEVICE);
      macs = await store.macs();
    } catch (e) {
      app.failed = `This browser won't let Blip keep its keys (${e.message || e}). A private window can't; try a normal one.`;
      return render();
    }
    await initPush();
    app.links = macs.map(makeLink);
    if (document.visibilityState === 'visible') activate();
    render();
  }

  start();
})();
