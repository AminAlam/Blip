// The connection to one Mac, through its relay room, for the web app. The same steps as the iPhone
// app's MacLink.swift:
//
//   phone --wss--> relay room <--wss-- the Mac's bridge
//
// The relay says when the Mac is there ({"from": "relay", "t": "mac", "on": true}); then we shake
// hands (e2e.js) and everything after that is sealed. When the Mac comes back after a restart it
// has forgotten our keys, so we shake hands again. Requests carry a number `n`; the bridge answers
// each with an ack of the same number.
//
// WebCrypto is asynchronous and the counters must stay in order, so what arrives is handled one
// frame at a time (`inbox`), and what goes out is sealed and sent one at a time (`outbox`).
//
// Pairing: the first handshake uses the QR code's secret. Then this phone waits ({t: 'pending'}, phase
// `waiting`) until someone at the computer compares the six digits and says yes; until that the Mac
// sends nothing and refuses everything. The first state is the yes (onPaired). Should the connection
// drop meanwhile, it comes back with its key alone.
//
// Conversations: the page asks for a session's history a page at a time, then `watch`es it; the Mac
// sends what's added ({t: 'chat'}) while it's watched. The buddy's screen: with `screen` on, the Mac
// sends the lines its buddy gets ({t: 'buddy'}). Both are forgotten by the Mac with the connection,
// so the link asks again after each handshake (resubscribe).
//
// No DOM: the page, the service worker (to answer from a notification) and the relay's test all use
// it. A classic script; it adds Blip.Link.

(function (root) {
  'use strict';
  const Blip = root.Blip || (root.Blip = {});

  const PING_MS = 25_000;
  const UPLOAD_PART = 60 * 1024;   // a picture goes in parts this big (a sealed frame stays well under 256 KB)
  const HANDSHAKE_MS = 10_000;   // a hello with no answer by then is sent again

  const SAID_NO = 'The computer turned this phone down. To try again, make a new code there.';
  const NOT_PAIRED = "This phone wasn't paired. To try again, make a new code at the computer.";
  const NO_ANSWER = 'Nobody at the computer said yes in time. Make a new code there and try again.';

  class LinkError extends Error {}

  class Link {
    // pairing: { id, name, relay, roomSecret, macKey, addedAt } (base64url strings, as store.js keeps them)
    // key: { priv: CryptoKey, pub: Uint8Array }, this phone's key for this Mac
    // psk: the pairing secret from the QR code, only while pairing
    constructor({ pairing, key, psk = null, deviceName = 'Phone', push = null, WebSocket = root.WebSocket }) {
      this.id = pairing.id;
      this.pairing = { ...pairing };
      this.key = key;
      this.psk = psk;
      this.deviceName = deviceName;
      this.push = push;            // { web: { endpoint, p256dh, auth } } or null
      this.WS = WebSocket;
      this.phase = 'idle';         // idle | connecting | macAway | handshaking | waiting | ready | elsewhere | failed | removed
      this.error = '';             // why, when failed
      this.state = null;
      this.receivedAt = 0;
      this.clockOffset = 0;        // the Mac's clock minus ours, in ms
      this.isDemo = false;
      this.onChange = null;        // (link) whenever phase or state changes
      this.onPaired = null;        // (link) once, when someone at the computer has said yes to this phone
      this.waitUntil = 0;          // while pairing: the Mac waits for that yes until then (our clock)
      this.waitTimer = null;
      this.ws = null;
      this.opening = false;
      this.channel = null;
      this.handshake = null;
      this.handshakeAt = 0;
      this.hsTimer = null;
      this.badAnswers = 0;         // answers to our hello that didn't check out, in a row
      this.taken = [];             // when another connection took this phone's line (close 4000)
      this.nextN = 1;
      this.waiting = new Map();
      this.inbox = Promise.resolve();
      this.outbox = Promise.resolve();
      this.wanted = false;
      this.backoff = 1000;
      this.retry = null;
      this.pinger = null;
      this.tokens = null;          // { room, device, auth }, worked out once
      this.lastPong = 0;
      this.listeners = { chat: new Set(), buddy: new Set(), ready: new Set() };
      this.watching = null;        // { session, from }: the conversation open on screen
      this.screenOn = false;       // the buddy's screen is shown
      this.visible = false;        // the app is on screen (the service worker's link isn't)
    }

    // on('chat' | 'buddy' | 'ready', fn): returns a function that stops it
    on(what, fn) {
      this.listeners[what].add(fn);
      return () => this.listeners[what].delete(fn);
    }
    emit(what, msg) {
      for (const fn of this.listeners[what]) { try { fn(msg, this); } catch (e) { console.error(e); } }
    }

    get name() { return this.state?.mac || this.pairing.name; }
    get isPairing() { return this.psk !== null; }
    // the Mac has checked the pairing secret, and waits for a yes
    get isWaiting() { return this.isPairing && this.waitUntil > 0; }
    get macPub() { return Blip.e2e.unb64u(this.pairing.macKey); }
    macTime(now = Date.now()) { return now + this.clockOffset; }

    // The six digits the Mac shows next to this phone (Phone Access → Phones)
    pairCode() { return this.isDemo ? Promise.resolve('') : Blip.e2e.pairCode(this.key.pub, this.macPub); }

    changed() { try { this.onChange?.(this); } catch (e) { console.error(e); } }

    setPhase(p, error = '') {
      if (this.phase === p && this.error === error) return;
      this.phase = p;
      this.error = error;
      this.changed();
    }

    // ---------------------------------------------------------------- connection

    async open() {
      this.wanted = true;
      if (this.isDemo) return this.setPhase('ready');
      if (this.ws || this.opening || this.phase === 'removed') return;
      if (this.phase === 'failed' && !this.isPairing) this.setPhase('idle');
      if (this.phase === 'failed') return;
      clearTimeout(this.retry);
      this.retry = null;
      this.setPhase('connecting');
      let url;
      this.opening = true;
      try {
        if (!this.tokens) {
          const e = Blip.e2e;
          this.tokens = {
            room: await e.roomId(e.unb64u(this.pairing.roomSecret)),
            device: await e.deviceId(this.key.pub),
            auth: await e.phoneToken(this.key, this.macPub),
          };
        }
        url = new URL(`${this.pairing.relay.replace(/\/+$/, '')}/v1/rooms/${this.tokens.room}/ws`);
        url.searchParams.set('role', 'phone');
        url.searchParams.set('id', this.tokens.device);
      } catch {
        return this.setPhase('failed', 'This pairing is damaged. Pair again.');
      } finally {
        this.opening = false;
      }
      if (!this.wanted || this.ws) return;
      let ws;
      try {
        ws = new this.WS(url.href, ['agentbuddy.v1', `key.${this.pairing.roomSecret}`, `auth.${this.tokens.auth}`]);
      } catch (e) {
        return this.lost(e);
      }
      this.ws = ws;
      this.badAnswers = 0;
      this.inbox = Promise.resolve();
      this.outbox = Promise.resolve();
      ws.onmessage = (m) => {
        if (this.ws !== ws || typeof m.data !== 'string') return;
        if (m.data === 'pong') { this.lastPong = Date.now(); return; }
        this.inbox = this.inbox.then(() => (this.ws === ws ? this.onText(m.data) : null)).catch((e) => console.warn('link:', e));
      };
      ws.onclose = (e) => { if (this.ws === ws) this.lost(e); };
      ws.onerror = () => { /* onclose follows */ };
      clearInterval(this.pinger);
      this.pinger = setInterval(() => { if (this.ws === ws && ws.readyState === 1) ws.send('ping'); }, PING_MS);
    }

    close() {
      if (this.isDemo) return;
      this.wanted = false;
      clearTimeout(this.waitTimer);
      clearTimeout(this.retry);
      this.retry = null;
      this.drop();
      if (this.phase !== 'removed' && this.phase !== 'failed') this.setPhase('idle');
    }

    drop() {
      clearInterval(this.pinger);
      this.pinger = null;
      const ws = this.ws;
      this.ws = null;
      if (ws) { try { ws.close(1000, 'bye'); } catch { /* closing */ } }
      this.channel = null;
      this.handshake = null;
      clearTimeout(this.hsTimer);
      this.hsTimer = null;
      for (const w of this.waiting.values()) w.reject(new LinkError('Not connected to this Mac right now.'));
      this.waiting.clear();
    }

    lost(e) {
      clearTimeout(this.retry);
      this.retry = null;
      this.drop();
      if (!this.wanted || this.phase === 'removed' || this.phase === 'failed') return;
      if (e?.code === 4003) return this.isPairing ? this.setPhase('failed', SAID_NO) : this.setPhase('removed');
      // while it waits for a yes it keeps trying: a phone sleeps while you walk to the computer
      if (this.isPairing && !this.isWaiting) return this.setPhase('failed', "Couldn't reach the relay. Check the connection and try again.");
      // 4000: another connection with this phone's id took over: the service worker answering a
      // notification (it lets go in a few seconds), or Blip open in another window. Take the line
      // back after a while, but not over and over: two windows would take it from each other for
      // ever. After the third time in two minutes, wait until this window is used again (wake).
      if (e?.code === 4000) {
        const now = Date.now();
        this.taken = this.taken.filter((t) => now - t < 120_000).concat(now);
        if (this.taken.length > 2) return this.setPhase('elsewhere');
      }
      this.setPhase('connecting');
      const wait = e?.code === 4000 ? Math.max(this.backoff, 8000) : this.backoff;
      this.backoff = Math.min(this.backoff * 2, 30_000);
      this.retry = setTimeout(() => { this.retry = null; if (this.wanted) this.open(); }, wait);
    }

    // Back in front after a while: browsers freeze background pages, so a quiet socket may be dead.
    async wake() {
      if (this.isDemo || !this.wanted) return;
      this.taken = [];  // this window is in use: it takes the line
      if (!this.ws) {
        // waiting to try again: try now
        clearTimeout(this.retry);
        this.retry = null;
        this.backoff = 1000;
        return this.open();
      }
      const ws = this.ws;
      if (this.phase === 'ready') {
        try { await this.ask({ t: 'get' }, 5000); return; } catch { /* reconnect below */ }
      } else {
        const asked = Date.now();
        if (ws.readyState === 1) ws.send('ping');
        await new Promise((r) => setTimeout(r, 4000));
        if (this.ws !== ws || this.lastPong >= asked || ws.readyState === 0) return;
      }
      if (this.ws !== ws || !this.wanted) return;
      this.drop();
      this.backoff = 1000;
      this.setPhase('idle');
      this.open();
    }

    sendFrame(obj) {
      if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
    }

    // The Mac answers every hello (hs1) in turn, so two on the way at once would make the first
    // answer look wrong to the second. A new one goes out only when there's none on its way, when
    // the Mac has just come (`fresh`: what was on its way went to a bridge that's gone), or when the
    // last one had no answer in time.
    async startHandshake(fresh = false) {
      if (!fresh && this.handshake && Date.now() - this.handshakeAt < HANDSHAKE_MS) return;
      this.channel = null;
      const ws = this.ws;
      const hs = await Blip.e2e.initiate(this.key, this.macPub, { pair: this.isPairing && !this.isWaiting });
      if (this.ws !== ws) return;
      this.handshake = hs;
      this.handshakeAt = Date.now();
      this.setPhase('handshaking');
      this.sendFrame({ to: 'mac', d: hs.hs1 });
      clearTimeout(this.hsTimer);
      this.hsTimer = setTimeout(() => {
        this.inbox = this.inbox.then(() => (this.ws === ws && this.handshake === hs ? this.startHandshake(true) : null))
          .catch((e) => console.warn('link:', e));
      }, HANDSHAKE_MS);
    }

    macGone() {
      this.channel = null;
      this.handshake = null;
      clearTimeout(this.hsTimer);
      this.setPhase('macAway');
    }

    // ---------------------------------------------------------------- what arrives

    async onText(text) {
      let f;
      try { f = JSON.parse(text); } catch { return; }
      if (!f || typeof f !== 'object') return;
      if (f.from === 'relay') {
        if (f.t === 'mac') {
          if (f.on === true) await this.startHandshake(true);
          else this.macGone();
        } else if (f.t === 'offline' && f.to === 'mac') {
          this.macGone();
        }
        return;
      }
      const d = f.from === 'mac' ? f.d : null;
      if (!d || typeof d !== 'object') return;
      if (d.t === 'hs2') {
        const hs = this.handshake;
        if (!hs) return;
        let r;
        try {
          r = await hs.finish(d, this.psk);
        } catch {
          // Most likely the answer to an earlier hello that crossed this one on the way: wait for
          // the right one (nothing is accepted that doesn't check out). Again and again means the
          // keys are wrong.
          if (++this.badAnswers < 3) return;
          this.setPhase('failed', "The Mac's answer didn't check out. Pair again.");
          return this.drop();
        }
        this.channel = r.channel;
        this.handshake = null;
        clearTimeout(this.hsTimer);
        this.badAnswers = 0;
        this.backoff = 1000;
        if (r.welcome?.mac) this.pairing.name = String(r.welcome.mac).slice(0, 60);
        const hello = { t: 'hello', name: this.deviceName };
        if (this.push) hello.push = this.push;
        this.sendSealed(hello);
        if (this.isPairing) return;   // ready once the Mac says so (onMessage)
        this.setPhase('ready');
        this.resubscribe();
      } else if (d.t === 'x') {
        if (!this.channel) return;
        let msg;
        try {
          msg = await this.channel.unwrap(d);
        } catch {
          return this.startHandshake();  // out of step: start over
        }
        this.onMessage(msg);
      } else if (d.t === 'err') {
        if (d.code === 'rehandshake') return this.startHandshake();
        if (d.code === 'unknown-device' || d.code === 'removed') {
          if (this.isWaiting) this.setPhase('failed', d.code === 'removed' ? SAID_NO : NOT_PAIRED);
          else if (this.isPairing) this.setPhase('failed', "The Mac didn't accept this pairing code. Make a new one.");
          else this.setPhase('removed');
          return this.drop();
        }
        if (d.code === 'pairing-closed') {
          this.setPhase('failed', this.isWaiting ? NO_ANSWER : 'This pairing code was already used or has expired. Make a new one on your Mac.');
          return this.drop();
        }
      }
    }

    onMessage(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'state') {
        this.clockOffset = Number(msg.now) - Date.now() || 0;
        this.receivedAt = Date.now();
        this.state = {
          mac: String(msg.mac || ''), now: Number(msg.now) || Date.now(),
          sessions: Array.isArray(msg.sessions) ? msg.sessions : [],
          requests: Array.isArray(msg.requests) ? msg.requests : [],
          today: msg.today || null, usage: Array.isArray(msg.usage) ? msg.usage : [],
          features: msg.features && typeof msg.features === 'object' ? msg.features : {},
          you: msg.you && typeof msg.you === 'object' ? msg.you : {},
          // away mode (bridge/away.js); null from an older bridge
          away: msg.away && typeof msg.away === 'object'
            ? { on: Boolean(msg.away.on), since: Number(msg.away.since) || 0, hook: msg.away.hook ?? null, log: Array.isArray(msg.away.log) ? msg.away.log.slice(0, 50) : [] }
            : null,
          // what the buddy shows (MODES in bridge/server.js) and its countdown; null from an older bridge
          screen: msg.screen && typeof msg.screen === 'object' && typeof msg.screen.mode === 'string'
            ? { mode: msg.screen.mode, timer: msg.screen.timer && typeof msg.screen.timer === 'object'
              ? { endsAt: Number(msg.screen.timer.endsAt) || 0, total: Number(msg.screen.timer.total) || 0, label: String(msg.screen.timer.label || '') } : null }
            : null,
        };
        // The first state after pairing: someone at the computer said yes, and the Mac kept this phone
        if (this.psk) {
          this.psk = null;  // used once
          this.waitUntil = 0;
          clearTimeout(this.waitTimer);
          this.setPhase('ready');
          this.resubscribe();
          const cb = this.onPaired;
          this.onPaired = null;
          try { cb?.(this); } catch (e) { console.error(e); }
        }
        this.changed();
      } else if (msg.t === 'pending' && this.psk) {
        const left = Math.min(Math.max(Number(msg.expiresAt) - Number(msg.now) || 0, 0), 600_000);
        this.waitUntil = Date.now() + left;
        clearTimeout(this.waitTimer);
        // the Mac says when it's over; this is for when it can't
        this.waitTimer = setTimeout(() => {
          if (!this.isWaiting) return;
          this.setPhase('failed', NO_ANSWER);
          this.drop();
        }, left + 3000);
        this.waitTimer.unref?.();
        this.setPhase('waiting');
      } else if (msg.t === 'chat') {
        if (this.watching && msg.session === this.watching.session && Number.isInteger(msg.to)) this.watching.from = msg.to;
        this.emit('chat', msg);
      } else if (msg.t === 'buddy') {
        this.emit('buddy', msg);
      } else if (msg.t === 'ack') {
        const w = this.waiting.get(msg.n);
        if (!w) return;
        this.waiting.delete(msg.n);
        if (msg.ok) w.resolve(msg);
        // gone: the request isn't waiting any more (bridge/remote.js decide)
        else w.reject(Object.assign(new LinkError(msg.error || 'The Mac said no.'), { gone: msg.gone === true }));
      }
    }

    // ---------------------------------------------------------------- requests

    sendSealed(obj) {
      const ch = this.channel;
      const ws = this.ws;
      if (!ch || !ws) return;
      // the counter is taken now, in call order; the frames go out in the same order
      const framed = ch.wrap(obj);
      this.outbox = this.outbox.then(async () => {
        const frame = await framed;
        if (this.channel === ch && this.ws === ws) this.sendFrame({ to: 'mac', d: frame });
      }).catch((e) => console.warn('link:', e));
    }

    // Sends one request and waits for the Mac's ack.
    ask(body, timeout = 12_000) {
      if (this.isDemo) return this.demoAnswer(body);
      if (this.phase !== 'ready' || !this.channel) return Promise.reject(new LinkError('Not connected to this Mac right now.'));
      const n = this.nextN++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.waiting.delete(n)) reject(new LinkError("The Mac didn't answer in time."));
        }, timeout);
        this.waiting.set(n, {
          resolve: (v) => { clearTimeout(timer); resolve(v); },
          reject: (e) => { clearTimeout(timer); reject(e); },
        });
        this.sendSealed({ ...body, n });
      });
    }

    // Waits until the link is ready, or gives up: for answering from a notification
    ready(ms) {
      return new Promise((resolve) => {
        const end = Date.now() + ms;
        const tick = () => {
          if (this.phase === 'ready') return resolve(true);
          if (this.phase === 'removed' || this.phase === 'failed' || Date.now() > end) return resolve(false);
          setTimeout(tick, 100);
        };
        tick();
      });
    }

    // `always`: the "don't ask again" rules (request.always[].i) the phone showed and you chose
    // pk: a passkey's signature, which the Mac wants for every approval once this phone has a
    // passkey (app.js signs)
    allow(r, always = [], pk = null) {
      const b = { t: 'decide', id: r.id, behavior: 'allow' };
      if (always.length) b.always = always;
      if (pk) b.pk = pk;
      return this.ask(b);
    }

    deny(r, { message = '', interrupt = false } = {}) {
      const b = { t: 'decide', id: r.id, behavior: 'deny', interrupt };
      if (message) b.message = message;
      return this.ask(b);
    }

    answer(r, answers, pk = null) { return this.ask({ t: 'decide', id: r.id, behavior: 'allow', answers, ...(pk ? { pk } : {}) }); }
    // mode: 'acceptEdits' approves and lets Claude edit without asking from then on (the terminal's
    // "Yes, and auto-accept edits"); without it Claude keeps asking, as after any plan
    approvePlan(r, pk = null, mode = null) {
      return this.ask({ t: 'decide', id: r.id, behavior: 'allow', ...(mode ? { mode } : {}), ...(pk ? { pk } : {}) });
    }
    send(text, session) { return this.ask({ t: 'prompt', session, text }); }

    // ---------------------------------------------------------------- conversations and the rest

    // After a handshake the Mac knows nothing of what we had open: say it again
    resubscribe() {
      if (this.visible) this.ask({ t: 'visible', on: true }).catch(() => {});
      if (this.watching) this.ask({ t: 'watch', session: this.watching.session, from: this.watching.from }).catch(() => {});
      if (this.screenOn) this.ask({ t: 'screen', on: true }).catch(() => {});
      this.emit('ready', null);
    }

    setVisible(on) {
      this.visible = Boolean(on);
      if (this.phase === 'ready' && !this.isDemo) this.ask({ t: 'visible', on: this.visible }).catch(() => {});
    }

    // A page of a session's conversation, before byte `before` (none: the newest)
    history(session, before) {
      return this.ask({ t: 'history', session, ...(Number.isInteger(before) ? { before } : {}) }, 20_000);
    }

    // What's added to it from byte `from` on comes as {t: 'chat'} (on('chat'))
    watch(session, from) {
      this.watching = { session, from };
      return this.ask({ t: 'watch', session, from });
    }

    unwatch() {
      if (!this.watching) return Promise.resolve();
      this.watching = null;
      return this.phase === 'ready' ? this.ask({ t: 'unwatch' }).catch(() => {}) : Promise.resolve();
    }

    full(session, id, kind) { return this.ask({ t: 'full', session, id, kind }, 20_000); }
    stop(session) { return this.ask({ t: 'stop', session }, 20_000); }
    diff(session) { return this.ask({ t: 'diff', session }, 30_000); }
    // A folder of the session's project ("" is the project folder), its names with `q` in them if given
    files(session, path = '', q = '') { return this.ask({ t: 'files', session, path, ...(q ? { q } : {}) }, 20_000); }
    // A file of the session's project: what the Mac says of it, and its bytes (a Uint8Array: the
    // text as UTF-8, or the picture), which come in parts, a few at a time
    async openFile(session, path, { onProgress } = {}) {
      const first = await this.ask({ t: 'file', session, path }, 40_000);
      const { n: _n, ok: _ok, data, i: _i, v, ...meta } = first;
      const of = Number.isInteger(meta.of) && meta.of > 0 ? meta.of : 1;
      const parts = [data || ''];
      let next = 1;
      let done = 1;
      const more = async () => {
        while (next < of) {
          const i = next++;
          parts[i] = (await this.ask({ t: 'file', session, path, i, v }, 30_000)).data || '';
          onProgress?.(++done / of);
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, of - 1) }, more));
      const chunks = parts.map((b64) => {
        const bin = atob(b64);
        const u8 = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) u8[k] = bin.charCodeAt(k);
        return u8;
      });
      const bytes = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
      let at = 0;
      for (const c of chunks) { bytes.set(c, at); at += c.length; }
      if (Number.isInteger(meta.bytes) && bytes.length !== meta.bytes) throw new LinkError('The file came in pieces that don\'t fit: open it again.');
      return { ...meta, of, bytes };
    }
    search(q) { return this.ask({ t: 'search', q }, 20_000); }
    digest(since) { return this.ask({ t: 'digest', since }, 30_000); }
    folders() { return this.ask({ t: 'folders' }); }
    recent() { return this.ask({ t: 'recent' }, 20_000); }
    note(title, text) { return this.ask({ t: 'note', title, text }); }
    setPrefs(prefs) { return this.ask({ t: 'prefs', ...prefs }); }
    // away mode (bridge/away.js): Claude gets a "no" and a note to carry on, instead of waiting
    setAway(on) { return this.ask({ t: 'away', on: Boolean(on) }); }
    // what the buddy shows: a mode, or a countdown of so many minutes (0 stops it)
    show(mode) { return this.ask({ t: 'show', mode }); }
    timer(minutes, label = '') { return this.ask({ t: 'show', minutes: Number(minutes), label }); }
    challenge(purpose, ref) { return this.ask({ t: 'challenge', purpose, ref }); }
    // pk: a passkey's signature, when this phone has one (app.js signs)
    start({ cwd, prompt, name = '', mode = 'ask', pk = null }) { return this.ask({ t: 'start', cwd, prompt, name, mode, ...(pk ? { pk } : {}) }, 40_000); }
    resume(session, { mode = 'ask', pk = null } = {}) { return this.ask({ t: 'resume', session, mode, ...(pk ? { pk } : {}) }, 40_000); }
    setPasskey(body) { return this.ask({ t: 'passkey', ...body }, 20_000); }

    screen(on) {
      this.screenOn = Boolean(on);
      if (this.phase !== 'ready') return Promise.resolve();
      return this.ask({ t: 'screen', on: this.screenOn }).catch(() => {});
    }

    // A picture, in parts; `text` goes with it. bytes: a Uint8Array
    async upload(session, bytes, text = '') {
      const b64 = (u8) => {
        let bin = '';
        for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(bin);
      };
      const n = Math.max(1, Math.ceil(bytes.length / UPLOAD_PART));
      const id = Math.random().toString(36).slice(2, 12);
      let last;
      for (let i = 0; i < n; i++) {
        last = await this.ask({ t: 'upload', session, id, i, of: n, text: i === 0 ? text : undefined, data: b64(bytes.subarray(i * UPLOAD_PART, (i + 1) * UPLOAD_PART)) }, 30_000);
      }
      return last;
    }

    updatePush(push) {
      this.push = push;
      if (this.phase !== 'ready' || this.isDemo) return Promise.resolve();
      return this.ask({ t: 'push', ...(push || { token: '' }) }).catch(() => {});
    }

    // ---------------------------------------------------------------- demo

    // A browser's push subscription as the bridge takes it (bridge/remote.js pushTarget): the
    // keys in base64url without padding, whatever the browser gave
    static webPush(sub) {
      const j = sub.toJSON();
      const clean = (v) => String(v || '').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      return { web: { endpoint: j.endpoint, p256dh: clean(j.keys?.p256dh), auth: clean(j.keys?.auth) } };
    }

    static demo(state) {
      const l = new Link({ pairing: { id: 'demo', name: 'Demo Mac', relay: 'wss://demo.invalid', roomSecret: '', macKey: '' }, key: null });
      l.isDemo = true;
      l.phase = 'ready';
      l.state = state;
      l.clockOffset = state.now - Date.now();
      return l;
    }

    async demoAnswer(body) {
      await new Promise((r) => setTimeout(r, 350));
      const s = this.state;
      if (!s) throw new LinkError('Not connected to this Mac right now.');
      if (body.t === 'decide') {
        const r = s.requests.find((x) => x.id === body.id);
        if (!r) throw new LinkError('this request was already answered');
        s.requests = s.requests.filter((x) => x.id !== body.id);
        const sess = s.sessions.find((x) => x.id === r.session);
        if (sess && !s.requests.some((x) => x.session === r.session)) {
          const allow = body.behavior === 'allow';
          Object.assign(sess, { status: allow ? 'busy' : 'idle', verb: allow ? 'Thinking' : null, obj: null });
        }
      } else if (body.t === 'prompt') {
        const sess = s.sessions.find((x) => x.id === body.session);
        if (sess) Object.assign(sess, { status: 'busy', archived: false, prompt: body.text, since: this.macTime(), verb: 'Thinking', obj: null });
        const items = [{ id: `d${Date.now()}`, k: 'you', at: this.macTime(), from: 'phone', text: body.text }];
        setTimeout(() => this.emit('chat', { t: 'chat', session: body.session, items }), 200);
      } else if (Blip.demoAnswer) {
        const extra = Blip.demoAnswer(body, s, this);
        if (extra) { this.state = { ...s }; this.changed(); return { n: body.n, ok: true, ...extra }; }
      }
      this.state = { ...s };
      this.changed();
      return { n: body.n, ok: true };
    }
  }

  Blip.Link = Link;
  Blip.LinkError = LinkError;
})(typeof self !== 'undefined' ? self : globalThis);
