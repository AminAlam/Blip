// The public page: a big Blip, running the robot's real firmware (app/core/buddy.js and buddy.wasm),
// and the real phone app in a frame beside it. What happens is decided in the phone's page
// (demo/story.js): this file draws Blip, moves its head, flies the envelope between the two, and
// turns the knobs. Nothing is loaded from, or sent to, anywhere but this page's own files.

(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const blip = $('blip');
  const frame = $('app');
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let calm = reduced.matches;
  let story = null;

  // ---------------------------------------------------------------- the screen
  // 128 x 64 pixels, each drawn as a small square with a gap, as on the glass. The top 16 rows are
  // yellow and the rest blue, as on the real display. Only the pixels that changed are redrawn.

  const oled = $('oled');
  const ctx = oled.getContext('2d', { alpha: false });
  const bloom = $('bloom').getContext('2d');
  const YELLOW = [255, 216, 74];
  const BLUE = [94, 200, 255];
  let cell = 6;
  let shown = new Uint8Array(128 * 64).fill(2);
  let shownLight = -1;
  let last = null;        // the last frame: { px, light }
  let shift = [0, 0];     // the big face leans towards the pointer, in pixels

  function sizeScreen() {
    // Blip a little larger or smaller than the layout says, so that each of its pixels covers a whole
    // number of the display's own: the grid stays even. 32.6 / 46: the screen's share of its width.
    root.style.removeProperty('--b');
    const b = blip.clientWidth;
    const want = clamp(Math.round((b * 32.6 * devicePixelRatio) / 46 / 128), 1, 12);
    const even = (want * 128 * 46) / 32.6 / devicePixelRatio;
    if (even > b * 0.86 && even < b * 1.09) root.style.setProperty('--b', `${even.toFixed(3)}px`);
    if (want === cell && oled.width === 128 * want) return;
    cell = want;
    oled.width = 128 * cell;
    oled.height = 64 * cell;
    shownLight = -1;
    if (last) draw(last.px, last.light);
  }

  function draw(px, light) {
    last = { px, light };
    const all = light !== shownLight;
    const k = 0.45 + 0.55 * (light / 255);
    const css = (c, m) => `rgb(${c.map((v) => Math.round(v * m)).join(' ')})`;
    const on = [css(YELLOW, k), css(BLUE, k)];
    const soft = k * (cell < 6 ? 0.8 : 0.66);   // between the pixels: darker, not black, and less so when they're small
    const rim = [css(YELLOW, soft), css(BLUE, soft)];
    const gap = cell > 3 ? 1 : 0;
    const [dx, dy] = shift;
    if (all) { ctx.fillStyle = '#07090c'; ctx.fillRect(0, 0, oled.width, oled.height); }
    for (const lit of [0, 1]) {
      for (let y = 0; y < 64; y++) {
        ctx.fillStyle = lit ? on[y < 16 ? 0 : 1] : '#07090c';
        for (let x = 0; x < 128; x++) {
          const i = y * 128 + x;
          let v = px[i];
          if (y >= 16 && (dx || dy)) {
            const sx = x - dx;
            const sy = y - dy;
            v = sx >= 0 && sx < 128 && sy >= 16 && sy < 64 ? px[sy * 128 + sx] : 0;
          }
          if (v !== lit || (!all && shown[i] === v) || (all && !v)) continue;
          if (lit && gap) {
            ctx.fillStyle = rim[y < 16 ? 0 : 1];
            ctx.fillRect(x * cell, y * cell, cell, cell);
            ctx.fillStyle = on[y < 16 ? 0 : 1];
          }
          ctx.fillRect(x * cell, y * cell, cell - gap * lit, cell - gap * lit);
          shown[i] = v;
        }
      }
    }
    if (all) { shown = shown.map((_, i) => at(px, i)); shownLight = light; }
    bloom.clearRect(0, 0, 64, 32);
    bloom.drawImage(oled, 0, 0, 64, 32);
  }
  function at(px, i) {
    const y = i >> 7;
    const x = i & 127;
    const [dx, dy] = y >= 16 ? shift : [0, 0];
    const sx = x - dx;
    const sy = y - dy;
    return sx >= 0 && sx < 128 && sy >= (y >= 16 ? 16 : 0) && sy < 64 ? px[sy * 128 + sx] : 0;
  }

  let buddy = null;
  let queue = [];
  const feed = (objs) => { const l = objs.map((o) => (typeof o === 'string' ? o : JSON.stringify(o))); if (buddy) buddy.feed(l); else queue.push(...l); };
  Blip.Buddy.create({ url: 'buddy.wasm', onFrame: (fb, light) => draw(Blip.Buddy.pixels(fb), Number(light) || 0) })
    .then((b) => { buddy = b; feed(queue.splice(0)); })
    .catch((e) => { console.warn('Blip is asleep:', e); blip.classList.add('off'); });

  // ---------------------------------------------------------------- the head: it looks where you look
  // Five springs. Each is pulled to its target, and overshoots a little.

  const spring = (stiff, damp) => ({ x: 0, v: 0, to: 0, stiff, damp });
  const s = { ry: spring(90, 11), rx: spring(90, 11), rz: spring(120, 8), squash: spring(260, 11), ant: spring(190, 5) };
  const pointer = { x: 0, y: 0, at: -1e9 };
  let gaze = null;           // somewhere else to look for a moment: { el, until }
  let box = null;            // where the head is on screen, measured when it may have moved
  const measure = () => { box = null; };
  addEventListener('scroll', measure, { passive: true });

  function look(x, y) { pointer.x = x; pointer.y = y; pointer.at = performance.now(); }
  addEventListener('pointermove', (e) => look(e.clientX, e.clientY), { passive: true });
  const glance = (el, ms) => { gaze = { el, until: performance.now() + ms }; };

  function step(t, dt) {
    box ??= blip.getBoundingClientRect();
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height * 0.55;
    let x = null;
    let y = null;
    if (gaze && t < gaze.until) {
      const r = gaze.el.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top + r.height / 3;
    } else if (t - pointer.at < 6000) { x = pointer.x; y = pointer.y; }
    if (x === null) {   // nobody to look at: it looks around
      s.ry.to = Math.sin(t / 2300) * 9;
      s.rx.to = Math.sin(t / 3100) * 2.5;
    } else {
      s.ry.to = clamp((x - cx) / 420, -1, 1) * 20;
      s.rx.to = clamp((cy - y) / 420, -1, 1) * 11;
    }
    s.ant.to = -s.ry.v * 0.05 + s.rz.x;
    for (const k of Object.values(s)) {
      k.v += (k.to - k.x) * k.stiff * dt;
      k.v *= Math.exp(-k.damp * dt);
      k.x += k.v * dt;
    }
    const st = blip.style;
    st.setProperty('--ry', `${s.ry.x.toFixed(2)}deg`);
    st.setProperty('--rx', `${s.rx.x.toFixed(2)}deg`);
    st.setProperty('--rz', `${s.rz.x.toFixed(2)}deg`);
    st.setProperty('--shine', (s.ry.x / 20).toFixed(2));
    st.setProperty('--ant', `${clamp(s.ant.x, -40, 40).toFixed(1)}deg`);
    st.setProperty('--sy', (1 - s.squash.x).toFixed(3));
    st.setProperty('--sx', (1 + s.squash.x * 0.6).toFixed(3));
    // a big face with nothing beside it leans the same way on its screen
    const lean = faceFree() ? [Math.round(clamp(s.ry.x / 20, -1, 1) * 12), Math.round(clamp(-s.rx.x / 11, -1, 1) * 4)] : [0, 0];
    if (lean[0] !== shift[0] || lean[1] !== shift[1]) { shift = lean; if (last) draw(last.px, last.light); }
  }

  // ---------------------------------------------------------------- the light in its head (ledUpdate in buddy.ino)

  let mood = 'idle';         // idle | busy | waiting | done
  let moodAt = 0;
  let screenMode = 'claude';
  const faceFree = () => mood === 'idle' && performance.now() - moodAt > 700 && ['auto', 'claude'].includes(screenMode);
  let light = '';
  function led(t) {
    const breathe = (ms) => 0.5 + 0.5 * Math.sin((t * Math.PI * 2) / ms);
    const [c, k] = mood === 'waiting' ? ['#ff8a1e', calm ? 0.8 : 0.45 + 0.5 * breathe(1400)]
      : mood === 'done' ? ['#4dd07c', Math.max(0.1, 0.9 - (performance.now() - moodAt) / 4200)]
        : mood === 'busy' ? ['#e58a5f', calm ? 0.3 : 0.22 + 0.2 * breathe(1500)] : ['#e58a5f', 0.12];
    const now = `${c}/${k.toFixed(2)}`;
    if (now === light) return;
    light = now;
    const room = $('stage').style;
    room.setProperty('--led', c);
    room.setProperty('--lit', k.toFixed(2));
  }
  function feel(m) { if (m !== mood) { mood = m; moodAt = performance.now(); } }

  // ---------------------------------------------------------------- the loop

  let inView = true;
  let before = 0;
  let calmAt = 0;
  function tick(t) {
    requestAnimationFrame(tick);
    if (!inView) return;
    const dt = Math.min(0.033, (t - before) / 1000);
    before = t;
    if (story && fast) hurry(dt);
    if (calm) {              // held still: a new picture now and then, no movement
      buddy?.run();
      if (t - calmAt > 1000) { calmAt = t; led(t); }
      return;
    }
    buddy?.run();
    step(t, dt);
    led(t);
  }
  requestAnimationFrame(tick);

  function setCalm(on) {
    calm = on;
    root.classList.toggle('calm', on);
    $('still').setAttribute('aria-pressed', String(on));
    $('still').textContent = on ? 'At ease' : 'Hold still';
    for (const p of ['--rx', '--ry', '--rz', '--ant', '--sx', '--sy', '--shine']) blip.style.removeProperty(p);
    for (const k of Object.values(s)) k.x = k.v = 0;
    shift = [0, 0];
    if (last) draw(last.px, last.light);
    if (story) story.lag = on ? 0 : FLIGHT;
  }
  $('still').addEventListener('click', () => setCalm(!calm));
  reduced.addEventListener('change', () => setCalm(reduced.matches));

  // ---------------------------------------------------------------- poke it

  const OUCH = [
    ['hey', "That's my face."], ['hm', 'I felt that.'], ['excuse me', "I'm on duty."], ['again?', 'This goes in the log.'],
    ['noted', 'Pokes today: too many.'], ['please', 'I am a professional.'],
  ];
  const BUSY = [['not me', "Claude needs you. I'm only the messenger."], ['wrong one', 'The phone. Poke the phone.'], ['ahem', 'Somebody is waiting. Not me. Well, also me.']];
  let pokes = 0;
  let pokeEnd = 0;
  blip.addEventListener('click', (e) => {
    const r = blip.getBoundingClientRect();
    const side = e.detail ? clamp((e.clientX - r.left) / r.width - 0.5, -0.5, 0.5) : 0;   // detail 0: from the keyboard
    if (!calm) {
      s.squash.v += 3.4;
      s.rz.v -= side * 260;
      s.ant.v += 900 * (side < 0 ? 1 : -1);
      s.ry.v += side * 300;
    }
    const list = mood === 'waiting' ? BUSY : OUCH;
    const [title, text] = list[pokes++ % list.length];
    feed([{ cmd: 'message', title, text }, { cmd: 'mode', mode: 'message' }]);
    screenMode = 'message';
    clearTimeout(pokeEnd);
    pokeEnd = setTimeout(() => { screenMode = wanted; feed([{ cmd: 'mode', mode: wanted }]); }, 2200);
  });
  let wanted = 'claude';     // the screen picked on the phone

  // ---------------------------------------------------------------- the envelope

  const FLIGHT = 720;
  const mail = $('mail');
  const middle = (el, fy) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * fy]; };
  function fly(from, to) {
    if (calm) return;
    const [x0, y0] = from;
    const [x1, y1] = to;
    const up = Math.min(y0, y1) - 60 - Math.abs(x1 - x0) * 0.14;
    const steps = [];
    for (let i = 0; i <= 16; i++) {
      const p = i / 16;
      const q = 1 - p;
      const x = q * q * x0 + 2 * q * p * ((x0 + x1) / 2) + p * p * x1;
      const y = q * q * y0 + 2 * q * p * up + p * p * y1;
      const size = Math.sin(Math.PI * Math.min(1, p * 1.15 + 0.1));
      steps.push({ transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${((x1 > x0 ? 1 : -1) * (p * 34 - 17)).toFixed(1)}deg) scale(${(0.35 + 0.75 * size).toFixed(2)})`, opacity: p < 0.06 || p > 0.96 ? 0.2 : 1 });
    }
    mail.animate(steps, { duration: FLIGHT, easing: 'cubic-bezier(.35, .1, .5, 1)' });
  }
  const antenna = () => middle(blip.querySelector('.antenna b'), 0.5);
  const phone = () => middle($('case'), 0.12);
  function buzz() {
    if (calm) return;
    $('case').animate([0, -5, 5, -4, 4, -2, 0].map((x) => ({ transform: `translateX(${x}px) rotate(${x * 0.16}deg)` })), { duration: 420 });
  }

  // ---------------------------------------------------------------- the terminal on the monitor

  const term = $('term');
  const lines = {};
  let tab = 'website';
  function line(id, cls, text) {
    (lines[id] ||= []).push([cls, text]);
    if (lines[id].length > 7) lines[id].shift();
    tab = id;
    write(true);
  }
  function write(fresh) {
    const room = Math.max(2, Math.floor((term.clientHeight - 24) / 20));
    const rows = (lines[tab] || []).slice(-room);
    term.replaceChildren(...rows.map(([cls, text], i) => {
      const p = document.createElement('p');
      p.className = `${cls}${fresh && i === rows.length - 1 ? ' new' : ''}`;
      p.textContent = text;
      return p;
    }));
  }
  function tabs(hb) {
    for (const el of $('tabs').children) {
      const x = hb.sess.find((q) => q[0] === el.textContent);
      const done = hb.focus?.res === 'done' && hb.focus.name === el.textContent;
      el.className = `${el.textContent === tab ? 'on ' : ''}${!x ? '' : x[1] === 'w' ? 'waiting' : x[1] === 'b' ? 'busy' : done ? 'done' : ''}`;
    }
  }

  // ---------------------------------------------------------------- keep it waiting

  // Where the dial stands after so many seconds. The stops are where the firmware loses a little more
  // patience (WAIT_FROM in buddy.ino), spaced so that each gets a few seconds of the ride; between
  // two stops, time runs faster and faster.
  const DIAL = [[0, 5], [0.18, 120], [0.34, 300], [0.5, 900], [0.66, 1800], [0.82, 7200], [1, 43200]];
  const MOST = 43200;     // twelve hours
  const dial = $('wait');
  const ff = $('ff');
  let fast = false;
  const leg = (k, v) => DIAL.slice(clamp(DIAL.findIndex((d) => d[k] >= v), 1, DIAL.length - 1) - 1);
  function toSecs(p) {
    const [[p0, t0], [p1, t1]] = leg(0, p);
    return t0 * (t1 / t0) ** ((p - p0) / (p1 - p0));
  }
  function toDial(secs) {
    const t = clamp(secs, 5, MOST);
    const [[p0, t0], [p1, t1]] = leg(1, t);
    return p0 + ((p1 - p0) * Math.log(t / t0)) / Math.log(t1 / t0);
  }
  function words(secs) {
    const n = (v, w) => `${v === 1 ? (w === 'hour' ? 'an' : 'a') : v} ${w}${v === 1 ? '' : 's'}`;
    if (secs < 60) return `${Math.round(secs)} seconds`;
    if (secs < 3600) return n(Math.floor(secs / 60), 'minute');
    return n(Math.floor(secs / 3600), 'hour');
  }
  function setDial(p) {
    dial.value = Math.round(p * 1000);
    dial.style.setProperty('--p', p.toFixed(4));
    dial.setAttribute('aria-valuetext', story?.pending ? words(toSecs(p)) : 'not waiting');
  }
  let told = 0;
  function waitFor(p) {
    story.wait(toSecs(p));
    setDial(p);
    const t = performance.now();
    if (t - told > 90) { told = t; waitingLine(); }
  }
  function waitingLine() {
    const who = story?.pending?.session;
    if (!who) return;
    const secs = story.waited;
    // the first words come from what was asked; then the time
    say(secs < 45 ? asked : `${who} has been waiting for ${words(secs)}.`, secs >= 45);
  }
  const perhapsAsk = () => { if (!story.pending) story.ask(); };
  let pos = 0;
  function hurry(dt) {
    if (!story.pending) return setFast(false);
    pos = Math.min(1, pos + dt / 22);
    if (performance.now() - told > 90) waitFor(pos); else setDial(pos);
    if (pos >= 1) { told = 0; waitFor(1); setFast(false); }
  }
  function setFast(on) {
    fast = on;
    ff.setAttribute('aria-pressed', String(on));
    ff.textContent = on ? 'All right, stop' : 'Keep Claude waiting';
  }
  ff.addEventListener('click', () => {
    if (!story) return;
    if (fast) return setFast(false);
    perhapsAsk();
    pos = toDial(story.waited);
    if (pos >= 0.999) pos = 0;
    setFast(true);
  });
  dial.addEventListener('input', () => {
    if (!story) return;
    setFast(false);
    perhapsAsk();
    told = 0;
    waitFor(dial.value / 1000);
  });
  // in real time, it creeps along by itself
  setInterval(() => { if (story?.pending && !fast) { setDial(toDial(story.waited)); waitingLine(); } }, 1000);

  // ---------------------------------------------------------------- what's going on, in words

  let asked = '';
  const status = $('status');
  function say(text, quiet = false) {
    if (status.textContent === text) return;
    // the running time would be read out again and again
    status.setAttribute('aria-live', quiet ? 'off' : 'polite');
    // "the phone" leads to it: on a small screen it's further down
    const [a, b] = text.split('the phone');
    if (!quiet && b !== undefined && story?.pending) {
      const link = document.createElement('a');
      link.href = '#phone';
      link.textContent = 'the phone';
      status.replaceChildren(a, link, b);
    } else status.textContent = text;
  }

  // ---------------------------------------------------------------- the relay's view
  // What was said last, really encrypted: AES-256-GCM, as the app does it (core/e2e.js), with a key
  // made for this page.

  let key = null;
  let sealed = 0;
  async function seal(text) {
    for (const id of ['said', 'read']) $(id).textContent = text;
    try {
      key ??= await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
      const iv = new Uint8Array(12);
      new DataView(iv.buffer).setUint32(8, sealed++);
      const body = new TextEncoder().encode(JSON.stringify({ t: 'state', text, pad: '' }));
      const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, body));
      const b64 = btoa(String.fromCharCode(...out)).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' })[c]);
      $('sealed').textContent = matchMedia('(max-width: 860px)').matches ? b64 : `${b64}   `.repeat(8);   // wide: it goes round
    } catch { $('sealed').textContent = ''; }
  }
  seal($('said').textContent);

  // ---------------------------------------------------------------- the phone

  const ASKS = {
    question: (d) => `${d.session} has a question. It’s on the phone.`,
    permission: (d) => `${d.session} wants to run something. Allow it on the phone?`,
    plan: (d) => `${d.session} has a plan. Read it on the phone.`,
  };

  const on = {
    ready() { feed(story.hello()); },
    lines(l) {
      feed(l);
      for (const text of l) {
        const m = JSON.parse(text);
        if (m.cmd === 'mode') { wanted = m.mode; screenMode = m.mode; }
        if (m.sess) {
          if (m.waiting) feel('waiting');
          else if (m.running) feel('busy');
          else if (mood !== 'done' || performance.now() - moodAt > 4000) feel(m.focus?.res ? 'rest' : 'idle');
          tabs(m);
        }
        if (m.evt === 'done') feel('done');
      }
    },
    line({ session, item }) {
      line(session, item.k === 'you' ? 'you' : item.k === 'tool' ? 'tool' : 'says',
        item.k === 'tool' ? `${item.verb} ${item.obj}` : item.from === 'phone' ? `${item.text}  (from your phone)` : item.text);
      if (item.k === 'you' && !item.from && !item.old && mood !== 'waiting') say(`${session} is at work.`);
    },
    ask(d) {
      line(d.session, 'ask', d.kind === 'permission' ? `Run ${d.text}?` : d.kind === 'plan' ? 'Here is the plan. Go ahead?' : d.text);
      if (d.options) line(d.session, 'opts', d.options.map((o, i) => `${i + 1} ${o}`).join('   '));
      asked = ASKS[d.kind](d);
      say(asked);
      setDial(0);
      seal(d.kind === 'permission' ? `Run ${d.text}?` : d.kind === 'plan' ? 'Here is the plan. Go ahead?' : d.text);
      fly(antenna(), phone());
      glance($('case'), FLIGHT + 900);
      if (!calm) { s.squash.v -= 2.2; s.ant.v += 500; }
      setTimeout(buzz, calm ? 0 : FLIGHT - 40);
    },
    answer(d) {
      setFast(false);
      setDial(0);
      seal(d.reply);
      fly(phone(), antenna());
      glance($('case'), FLIGHT);
      setTimeout(() => {
        if (!calm) { s.squash.v += 2.6; s.ant.v -= 800; s.rz.v += 60; }
        say(d.waited < 60e3 ? 'Answered from the phone. Back to work.' : `Answered, after ${words(d.waited / 1000)}. ${d.waited > 7000e3 ? 'No hard feelings.' : 'Back to work.'}`);
      }, calm ? 0 : FLIGHT);
    },
    done({ session }) { say(`${session} is done.`); },
  };

  function fit() {
    const w = $('screen').clientWidth;
    const k = w / 390;
    root.style.setProperty('--fit', k.toFixed(4));
    frame.style.height = `${Math.ceil($('screen').clientHeight / k)}px`;
    sizeScreen();
    measure();
    write(false);
  }
  new ResizeObserver(fit).observe($('screen'));
  addEventListener('resize', fit);

  function meet() {
    const w = frame.contentWindow;
    if (!w?.Blip?.story || story) return;
    story = w.Blip.story;
    // room for the phone's own bar at the top, as in a web app opened from the home screen
    w.document.documentElement.style.setProperty('--top', '38px');
    w.document.documentElement.classList.add('framed');
    story.lag = calm ? 0 : FLIGHT;
    story.on((what, data) => on[what]?.(data));
    // Blip watches the finger on the phone too
    w.addEventListener('pointermove', (e) => {
      const r = frame.getBoundingClientRect();
      const k = r.width / 390;
      look(r.left + e.clientX * k, r.top + e.clientY * k);
    }, { passive: true });
    seen();
  }
  frame.addEventListener('load', meet);
  meet();

  // nothing happens while nobody looks
  const visible = new Set();
  function seen() {
    inView = visible.has($('stage')) && document.visibilityState === 'visible';
    story?.awake(document.visibilityState === 'visible' && visible.size > 0);
  }
  const io = new IntersectionObserver((list) => { for (const e of list) visible[e.isIntersecting ? 'add' : 'delete'](e.target); seen(); measure(); }, { threshold: 0.12 });
  io.observe($('stage'));
  io.observe($('case'));
  document.addEventListener('visibilitychange', seen);

  // ---------------------------------------------------------------- "from there, you can"

  $('list').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !story) return;
    for (const x of $('list').querySelectorAll('.on')) x.classList.remove('on');
    b.classList.add('on');
    if (b.dataset.ask) story.ask(b.dataset.ask);
    else if (b.dataset.go) story.go(b.dataset.go);
    else story.press(b.dataset.press);
    const r = $('case').getBoundingClientRect();
    if (r.top < -40 || r.bottom > innerHeight + 80) $('phone').scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
  });

  // ---------------------------------------------------------------- small things

  // the phone's clock: the same pretend time as Blip's
  const clock = () => { const t = new Date(story ? story.now : Date.now()).toTimeString().slice(0, 5); if ($('time').textContent !== t) $('time').textContent = t; };
  clock();
  setInterval(clock, 250);

  $('copy').addEventListener('click', async () => {
    const text = $('line').textContent;
    let ok = true;
    try { await navigator.clipboard.writeText(text); } catch {
      ok = false;
      const r = document.createRange();
      r.selectNodeContents($('line'));
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    }
    $('copy').textContent = ok ? 'Copied' : 'Press copy';
    setTimeout(() => { $('copy').textContent = 'Copy'; }, 2000);
  });

  setCalm(calm);
})();
