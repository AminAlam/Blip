// End-to-end encryption, the phone's side, for the web app. The same protocol as bridge/e2e.js (the
// Mac's side) and ios/AgentBuddy/Core/E2E.swift (the iPhone app), with the browser's WebCrypto:
// P-256 key agreement, HKDF-SHA256 and AES-256-GCM. The protocol is in docs/05-phone.md. The relay's
// test (relay/test/e2e.test.mjs) runs this file in Node against the real bridge, which is what
// proves the two sides agree.
//
// The phone's key for each Mac is made here with `extractable: false`: the page can use it, and
// can't read it out. It is kept in IndexedDB as a CryptoKey (store.js).
//
// A classic script, so the page (<script>), the service worker (importScripts) and the test (vm)
// can all load it. It adds Blip.e2e.

(function (root) {
  'use strict';
  const Blip = root.Blip || (root.Blip = {});
  const subtle = root.crypto.subtle;
  const PROTOCOL = 'AgentBuddy/1';
  const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
  const te = new TextEncoder();
  const td = new TextDecoder();
  const ZERO32 = new Uint8Array(32);

  const bytes = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b));
  const utf8 = (s) => te.encode(String(s));

  function b64u(b) {
    const u = bytes(b);
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function unb64u(text) {
    const t = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function concat(...parts) {
    const all = parts.map(bytes);
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of all) { out.set(p, at); at += p.length; }
    return out;
  }

  const hex = (b) => Array.from(bytes(b), (x) => x.toString(16).padStart(2, '0')).join('');

  async function sha256(...parts) {
    return new Uint8Array(await subtle.digest('SHA-256', concat(...parts)));
  }

  async function hkdf(ikm, salt, info, length) {
    const k = await subtle.importKey('raw', bytes(ikm), 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: bytes(salt), info: bytes(info) }, k, length * 8));
  }

  // A new P-256 key pair: { priv: CryptoKey that can't be read out, pub: 65 bytes, X9.63 }
  async function newKey() {
    const k = await subtle.generateKey(ECDH, false, ['deriveBits']);
    return { priv: k.privateKey, pub: new Uint8Array(await subtle.exportKey('raw', k.publicKey)) };
  }

  // Someone else's public key: 65 bytes, 0x04 | X | Y, on the curve (importKey refuses a point off it)
  async function publicKey(pub) {
    const b = bytes(pub);
    if (b.length !== 65 || b[0] !== 4) throw new Error('bad public key');
    return subtle.importKey('raw', b, ECDH, true, []);
  }

  // The shared secret: the X coordinate, 32 bytes, as node's computeSecret gives it
  async function agree(priv, theirPub) {
    return new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: await publicKey(theirPub) }, priv, 256));
  }

  // What the relay calls a phone: the first 16 characters of its key's hash
  const deviceId = async (pub) => b64u(await sha256(pub)).slice(0, 16);
  // A room is named after the hash of its secret
  const roomId = async (secret) => hex(await sha256(secret)).slice(0, 32);

  async function derive({ P, M, ep, em, pair, dhs, psk }) {
    const h = await sha256(utf8(PROTOCOL), P, M, ep, em, new Uint8Array([pair ? 1 : 0]));
    const ikm = concat(...dhs, psk && psk.length ? psk : ZERO32);
    const okm = await hkdf(ikm, h, utf8(`${PROTOCOL} session`), 64);
    return { sid: b64u(h.subarray(0, 9)), p2m: okm.subarray(0, 32), m2p: okm.subarray(32, 64) };
  }

  // 4 zero bytes, then the counter as a big-endian u64
  function nonce(n) {
    const b = new Uint8Array(12);
    new DataView(b.buffer).setBigUint64(4, BigInt(n));
    return b;
  }

  const aesKey = (raw) => subtle.importKey('raw', bytes(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);

  async function seal(key, n, obj) {
    return b64u(await subtle.encrypt({ name: 'AES-GCM', iv: nonce(n) }, key, utf8(JSON.stringify(obj))));
  }

  async function open(key, n, text) {
    const body = unb64u(text);
    if (body.length < 16) throw new Error('short message');
    return JSON.parse(td.decode(await subtle.decrypt({ name: 'AES-GCM', iv: nonce(n) }, key, body)));
  }

  // One end of an encrypted connection. Counters are taken before the (asynchronous) crypto, so
  // frames are numbered in the order they were asked for; link.js sends and reads them in order.
  class Channel {
    constructor({ sid, sendKey, recvKey }) {
      Object.assign(this, { sid, sendKey, recvKey, sent: 0, received: 0 });
    }

    async wrap(obj) {
      const n = this.sent++;
      return { t: 'x', s: this.sid, n, x: await seal(this.sendKey, n, obj) };
    }

    // throws when the frame is forged, replayed, reordered or from another session
    async unwrap(frame) {
      if (!frame || frame.t !== 'x' || frame.s !== this.sid) throw new Error('not this session');
      if (frame.n !== this.received) throw new Error(`counter ${frame.n}, expected ${this.received}`);
      const n = this.received++;
      return open(this.recvKey, n, frame.x);
    }
  }

  // The phone's half of the handshake (the Mac's is respond() in bridge/e2e.js). `me` is
  // { priv, pub } for this Mac; `macPub` the Mac's 65-byte key.
  async function initiate(me, macPub, { pair = false } = {}) {
    const eph = await newKey();
    const hs1 = { t: 'hs1', p: b64u(me.pub), e: b64u(eph.pub), pair };
    async function finish(hs2, psk = null) {
      const em = unb64u(hs2.e);
      const M = bytes(macPub);
      const dhs = [await agree(eph.priv, em), await agree(eph.priv, M), await agree(me.priv, em), await agree(me.priv, M)];
      const k = await derive({ P: me.pub, M, ep: eph.pub, em, pair, dhs, psk: pair ? psk : null });
      if (k.sid !== hs2.s) throw new Error('session id mismatch');
      const channel = new Channel({ sid: k.sid, sendKey: await aesKey(k.p2m), recvKey: await aesKey(k.m2p) });
      const welcome = await channel.unwrap({ t: 'x', s: hs2.s, n: 0, x: hs2.x });
      return { channel, welcome };
    }
    return { hs1, finish };
  }

  // Push notifications are sealed with a key from the two static keys alone, so the service worker
  // can open one without a connection. Blob: nonce (12) | ciphertext | tag.
  async function pushKey(me, macPub) {
    const ss = await agree(me.priv, macPub);
    const salt = await sha256(utf8(`${PROTOCOL} push`));
    return aesKey(await hkdf(ss, salt, concat(me.pub, macPub), 32));
  }

  async function openPush(key, blob) {
    const b = unb64u(blob);
    if (b.length < 29) throw new Error('short push');
    return JSON.parse(td.decode(await subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, key, b.subarray(12))));
  }

  // The credential this phone shows the relay (auth.<token>): only it can use its device id there
  async function phoneToken(me, macPub) {
    const ss = await agree(me.priv, macPub);
    const salt = await sha256(utf8(`${PROTOCOL} relay`));
    return b64u(await hkdf(ss, salt, concat(me.pub, macPub), 32));
  }

  // The six digits both ends show after pairing
  async function pairCode(pub, macPub) {
    const h = await sha256(utf8(`${PROTOCOL} code`), pub, macPub);
    return String(new DataView(h.buffer).getUint32(0) % 1000000).padStart(6, '0');
  }

  // The Mac's QR code (bridge/e2e.js pairingLink): agentbuddy://pair/<base64url JSON>
  function parseLink(text, now = Date.now()) {
    const notALink = new Error("That isn't a pairing code from Blip.");
    const t = String(text || '').trim();
    const at = t.indexOf('agentbuddy://pair/');
    if (at < 0) throw notALink;
    let j;
    try { j = JSON.parse(td.decode(unb64u(t.slice(at + 'agentbuddy://pair/'.length)))); } catch { throw notALink; }
    if (!j || j.v !== 1) throw notALink;
    let roomSecret; let macKey; let psk; let relay;
    try {
      roomSecret = unb64u(j.k); macKey = unb64u(j.m); psk = unb64u(j.s); relay = new URL(String(j.r));
    } catch { throw notALink; }
    if (roomSecret.length !== 32 || psk.length !== 32 || macKey.length !== 65 || macKey[0] !== 4) throw notALink;
    const local = ['127.0.0.1', 'localhost'].includes(relay.hostname);
    if (!(relay.protocol === 'wss:' || (relay.protocol === 'ws:' && local)) || relay.pathname.replace(/\/+$/, '')) {
      throw new Error("The relay address in this code isn't secure (it must start with wss://).");
    }
    if (!(Number(j.x) * 1000 > now)) throw new Error('This pairing code has expired. Make a new one on your Mac.');
    return {
      relay: `${relay.protocol}//${relay.host}`, roomSecret, macKey, psk,
      name: String(j.n || 'Mac').slice(0, 60), expires: Number(j.x) * 1000,
    };
  }

  Blip.e2e = {
    PROTOCOL, b64u, unb64u, utf8, concat, sha256, hkdf, newKey, publicKey, agree, deviceId, roomId,
    Channel, initiate, pushKey, openPush, phoneToken, pairCode, parseLink,
  };
})(typeof self !== 'undefined' ? self : globalThis);
