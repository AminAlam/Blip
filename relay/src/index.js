// Blip's relay: a Cloudflare Worker that passes sealed messages between a Mac's bridge and
// its paired phones, and sends their push notifications. See README.md here and docs/05-phone.md.
//
// One Durable Object ("room") per Mac. The room's name is the hash of a secret that only the Mac
// and its phones hold; clients present the secret in the WebSocket subprotocol ("key.<secret>"),
// the Worker checks it against the name, and stores nothing. Messages are end-to-end encrypted by
// the two ends: the relay can't read or forge them, only pass them on or drop them.
//
//   GET /v1/rooms/<room>/ws?role=mac             the Mac (one at a time: a new one replaces the old)
//   GET /v1/rooms/<room>/ws?role=phone&id=<id>   a phone
//
// Frames are JSON text. A client sends {"to": "mac" | "<phone id>" | "relay", "d": {...}}; the other
// side gets {"from": "<phone id>" | "mac", "d": {...}}. The room adds {"from": "relay", "t": ...}:
// "peers" (to the Mac, the phones online), "peer" (one came or went), "mac" (to phones: the Mac came
// or went), "offline" (where a message couldn't go). "ping" gets "pong" without waking the room.
//
// Each connection also shows a credential ("auth.<token>"). The room keeps the hash of the first one
// it sees for the Mac and for each phone id, and refuses any other afterwards: knowing the room's
// secret (a removed phone does) is not enough to push the Mac or a phone off. The Mac can block a
// removed phone's id ({"to": "relay", "t": "block", "id": …}).
//
// Hibernation: the room sleeps between messages and isn't billed while it does.
//
// The relay also serves the web app (app/, the phone app that runs in a browser) at its own address,
// with headers that let the page load scripts from here alone and connect back here alone, and it
// sends the app's notifications (Web Push, webpush.js) with a key pair it makes for itself (Keys).
//
//   GET /            the web app (app/index.html and the rest of app/)
//   GET /health      {"ok": true, ...}; `build` says which code this is (scripts/phone.mjs, when
//                    install.sh deployed it), for install.sh to see whether it needs an update
//   GET /v1/vapid    the public half of the relay's Web Push key, for the app to subscribe with

import { DurableObject } from 'cloudflare:workers';
import * as webpush from './webpush.js';

const MAX_FRAME = 256 * 1024;
const PROTOCOL = 'agentbuddy.v1';

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

function b64uDecode(s) {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// The room's name must be the first 32 hex digits of SHA-256(secret).
async function roomOk(room, secretB64u) {
  try {
    const secret = b64uDecode(secretB64u);
    if (secret.length !== 32) return false;
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', secret));
    const hex = [...d].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
    return hex === room;
  } catch {
    return false;
  }
}

const apnsReady = (env) => Boolean(env.APNS_KEY && env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_TOPIC);

// The relay's Web Push key pair, made the first time it's asked for (Keys, below)
const vapid = (env) => env.KEYS.get(env.KEYS.idFromName('vapid')).vapid();

// The web app's files, with headers that keep the page to itself: scripts and styles from this
// origin only, sockets to this relay only, no framing, no referrer, and checked on every load.
// WebAssembly is allowed ('wasm-unsafe-eval') for the buddy's firmware (buddy.wasm), also from here.
async function asset(req, env, url) {
  if (!env.ASSETS) return json({ error: 'not found' }, 404);
  const res = await env.ASSETS.fetch(req);
  const out = new Response(res.body, res);
  const h = out.headers;
  const socket = `${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}`;
  h.set('content-security-policy', [
    "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self'", "img-src 'self' data: blob:", "font-src 'self'",
    `connect-src 'self' ${socket}`, "worker-src 'self'", "manifest-src 'self'", "media-src 'self' blob:",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '));
  h.set('x-content-type-options', 'nosniff');
  h.set('referrer-policy', 'no-referrer');
  h.set('permissions-policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), serial=()');
  h.set('cross-origin-opener-policy', 'same-origin');
  h.set('cross-origin-resource-policy', 'same-origin');
  h.set('x-frame-options', 'DENY');
  h.set('cache-control', 'no-cache');
  if (url.protocol === 'https:') h.set('strict-transport-security', 'max-age=31536000');
  return out;
}

// A relay running on this computer (npm run dev, the tests) may use plain http; any other only TLS
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.protocol === 'http:' && !LOCAL_HOST.test(url.hostname)) {
      if (req.headers.get('upgrade')) return json({ error: 'use wss://' }, 403);
      url.protocol = 'https:';
      return Response.redirect(url.href, 301);
    }
    if (url.pathname === '/health') {
      return json({ ok: true, name: 'blip-relay', build: env.RELAY_BUILD || '', push: apnsReady(env), webPush: Boolean(env.KEYS), app: Boolean(env.ASSETS) });
    }
    if (url.pathname === '/v1/vapid') {
      if (!env.KEYS) return json({ error: 'web push is not set up on this relay' }, 404);
      return json({ key: (await vapid(env)).publicKey });
    }
    const m = /^\/v1\/rooms\/([0-9a-f]{32})\/ws$/.exec(url.pathname);
    if (!m) {
      if (url.pathname.startsWith('/v1/')) return json({ error: 'not found' }, 404);
      // shared from another app, when the app's service worker didn't take it: open the app
      if (url.pathname === '/share' && req.method === 'POST') return Response.redirect(new URL('/#/', url).href, 303);
      if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'not found' }, 404);
      return asset(req, env, url);
    }
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'expected a WebSocket' }, 426);
    const protocols = (req.headers.get('sec-websocket-protocol') || '').split(',').map((p) => p.trim());
    const key = protocols.find((p) => p.startsWith('key.'))?.slice(4) || '';
    if (!protocols.includes(PROTOCOL) || !(await roomOk(m[1], key))) return json({ error: 'wrong room key' }, 401);
    if (!/^[A-Za-z0-9_-]{43}$/.test(protocols.find((p) => p.startsWith('auth.'))?.slice(5) || '')) return json({ error: 'no credential' }, 401);
    const role = url.searchParams.get('role');
    const id = url.searchParams.get('id') || '';
    if (role !== 'mac' && !(role === 'phone' && /^[A-Za-z0-9_-]{16}$/.test(id))) return json({ error: 'bad role' }, 400);
    const stub = env.ROOM.get(env.ROOM.idFromName(m[1]));
    return stub.fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    // keep-alives are answered by the runtime itself: the room stays asleep
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(req) {
    const url = new URL(req.url);
    const role = url.searchParams.get('role');
    const id = role === 'mac' ? 'mac' : url.searchParams.get('id');
    const tag = role === 'mac' ? 'mac' : `p:${id}`;

    // the first credential shown for this name is the only one accepted from then on
    const auth = (req.headers.get('sec-websocket-protocol') || '').split(',').map((p) => p.trim()).find((p) => p.startsWith('auth.')).slice(5);
    const hash = await sha256hex(auth);
    const known = await this.ctx.storage.get(`cred:${tag}`);
    if (known === 'blocked' || (known && known !== hash)) return json({ error: 'not this one' }, 403);
    if (!known) await this.ctx.storage.put(`cred:${tag}`, hash);

    // one connection per Mac, and per phone: the newest wins
    for (const old of this.ctx.getWebSockets(tag)) {
      try { old.close(4000, 'replaced'); } catch { /* already closing */ }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, role === 'mac' ? ['mac'] : ['phone', tag]);
    server.serializeAttachment({ role, id, n: 0, since: Date.now(), host: url.host, https: url.protocol === 'https:' });

    if (role === 'mac') {
      server.send(JSON.stringify({ from: 'relay', t: 'peers', ids: this.phones().map((p) => p.id) }));
      this.toPhones({ from: 'relay', t: 'mac', on: true });
    } else {
      server.send(JSON.stringify({ from: 'relay', t: 'mac', on: this.mac() !== null }));
      this.toMac({ from: 'relay', t: 'peer', id, on: true });
    }
    return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': PROTOCOL } });
  }

  mac() {
    return this.ctx.getWebSockets('mac').find((ws) => ws.readyState === WebSocket.OPEN) || null;
  }

  phones() {
    return this.ctx.getWebSockets('phone')
      .filter((ws) => ws.readyState === WebSocket.OPEN)
      .map((ws) => ({ ws, id: ws.deserializeAttachment()?.id }));
  }

  toMac(obj) {
    const mac = this.mac();
    if (mac) mac.send(JSON.stringify(obj));
    return Boolean(mac);
  }

  toPhones(obj) {
    const text = JSON.stringify(obj);
    for (const { ws } of this.phones()) ws.send(text);
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > MAX_FRAME) return ws.close(1009, 'too big');
    const me = ws.deserializeAttachment() || {};
    let f;
    try { f = JSON.parse(message); } catch { return; }
    if (!f || typeof f !== 'object') return;

    if (f.to === 'relay') {
      if (me.role === 'mac' && f.t === 'push') await this.push(f, me);
      if (me.role === 'mac' && f.t === 'block' && /^[A-Za-z0-9_-]{16}$/.test(String(f.id))) {
        await this.ctx.storage.put(`cred:p:${f.id}`, 'blocked');
        for (const s of this.ctx.getWebSockets(`p:${f.id}`)) { try { s.close(4003, 'removed'); } catch { /* gone */ } }
      }
      return;
    }
    if (me.role === 'phone') {
      if (f.to !== 'mac') return;
      if (!this.toMac({ from: me.id, d: f.d })) ws.send(JSON.stringify({ from: 'relay', t: 'offline', to: 'mac' }));
      return;
    }
    // from the Mac to one phone
    const target = this.ctx.getWebSockets(`p:${f.to}`).find((s) => s.readyState === WebSocket.OPEN);
    if (target) target.send(JSON.stringify({ from: 'mac', d: f.d }));
    else ws.send(JSON.stringify({ from: 'relay', t: 'offline', to: f.to }));
  }

  async webSocketClose(ws, code) {
    const me = ws.deserializeAttachment() || {};
    try { ws.close(code === 1005 ? 1000 : code, 'bye'); } catch { /* closed */ }
    if (me.role === 'mac') {
      if (!this.mac()) this.toPhones({ from: 'relay', t: 'mac', on: false });
    } else if (me.id && !this.ctx.getWebSockets(`p:${me.id}`).some((s) => s !== ws && s.readyState === WebSocket.OPEN)) {
      this.toMac({ from: 'relay', t: 'peer', id: me.id, on: false });
    }
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws, 1011);
  }

  // ---------------------------------------------------------------- push notifications
  // The Mac sends {"t": "push", "items": [...]}, one item per phone, each with `x`: sealed for that
  // phone, which opens it (the iPhone app in its notification extension, the web app in its service
  // worker) and sets the text and buttons from what's inside. The relay sees neither.
  //
  //   {token, env, x}                       the iPhone app: through Apple (APNs), with a generic alert
  //   {web: {endpoint, p256dh, auth}, x}    the web app: Web Push, {"x": ...} encrypted for the browser

  async push(f, me) {
    // at most 30 pushes a minute per room
    const now = Date.now();
    const recent = ((await this.ctx.storage.get('pushes')) || []).filter((t) => now - t < 60_000);
    if (recent.length >= 30) return;
    const items = (Array.isArray(f.items) ? f.items : []).slice(0, 8).filter((it) => it && typeof it === 'object');
    if (!items.length) return;
    recent.push(now);
    await this.ctx.storage.put('pushes', recent);
    await Promise.all(items.map((it) => (it.web ? this.webPush(it, me, now) : this.apnsPush(it, now)).catch((e) => console.log('push', e.message))));
  }

  async webPush(it, me) {
    if (!this.env.KEYS) return;
    const w = it.web;
    const allowLocal = this.env.WEB_PUSH_TEST_ENDPOINTS === '1';
    if (!webpush.endpointOk(String(w.endpoint || ''), { allowLocal }) || String(w.endpoint).length > 1000) return;
    if (!/^[A-Za-z0-9_-]{87}$/.test(String(w.p256dh || '')) || !/^[A-Za-z0-9_-]{22}$/.test(String(w.auth || ''))) return;
    const subject = this.env.VAPID_SUBJECT || `https://${me.host || 'localhost'}`;
    const status = await webpush.send({ endpoint: w.endpoint, p256dh: w.p256dh, auth: w.auth }, JSON.stringify({ x: String(it.x || '').slice(0, 3000) }),
      { vapid: await vapid(this.env), subject });
    if (status >= 300) console.log('webpush', status);
  }

  async apnsPush(it, now) {
    if (!apnsReady(this.env)) return;
    if (!/^[0-9a-f]{32,200}$/i.test(String(it.token || ''))) return;
    const host = it.env === 'sandbox' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
    const body = {
      aps: {
        alert: { title: 'Agent Buddy', body: 'A session needs you' },
        sound: 'default',
        'mutable-content': 1,
        'thread-id': 'requests',
        'interruption-level': 'time-sensitive',
      },
      x: String(it.x || '').slice(0, 3000),
    };
    const res = await fetch(`https://${host}/3/device/${it.token}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        authorization: `bearer ${await apnsToken(this.env)}`,
        'apns-topic': this.env.APNS_TOPIC,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(Math.floor(now / 1000) + webpush.PUSH_TTL),
      },
      body: JSON.stringify(body),
    }).catch((e) => ({ ok: false, status: 0, text: async () => e.message }));
    if (!res.ok) console.log('apns', res.status, await res.text());
  }
}

// The relay's own Web Push key pair (VAPID), one for the whole relay: browsers tie a subscription to
// the key it was made with. Made on first use and kept in this object's storage; only the public
// half ever leaves it (GET /v1/vapid), the private half signs pushes in the rooms.
export class Keys extends DurableObject {
  vapid() {
    this.loading ??= (async () => {
      let v = await this.ctx.storage.get('vapid');
      if (!v) {
        v = await webpush.newVapid();
        await this.ctx.storage.put('vapid', v);
      }
      return v;
    })().catch((e) => { this.loading = null; throw e; });
    return this.loading;
  }
}

async function sha256hex(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Apple's provider token: an ES256 JWT, good for up to an hour; we make a new one every 50 minutes.
let cachedJwt = { at: 0, token: '' };
async function apnsToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedJwt.token && now - cachedJwt.at < 3000) return cachedJwt.token;
  const pem = env.APNS_KEY.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const enc = (obj) => btoa(JSON.stringify(obj)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const head = `${enc({ alg: 'ES256', kid: env.APNS_KEY_ID })}.${enc({ iss: env.APNS_TEAM_ID, iat: now })}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(head)));
  const token = `${head}.${btoa(String.fromCharCode(...sig)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}`;
  cachedJwt = { at: now, token };
  return token;
}
