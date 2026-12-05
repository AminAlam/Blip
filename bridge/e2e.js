// End-to-end encryption between the bridge and a paired phone (see docs/05-phone.md).
//
// The relay in between only ever sees public keys and ciphertext. Every connection starts with a
// handshake that mixes four P-256 key agreements, so both ends prove who they are, and each
// connection gets fresh keys (forward secrecy):
//
//   phone -> mac   hs1  { p: phone's static key, e: phone's ephemeral key, pair: bool }
//   mac -> phone   hs2  { e: mac's ephemeral key, s: session id, x: sealed "welcome" }
//   then           x    { s, n: counter, x: sealed JSON }      in both directions
//
//   ikm  = ECDH(e_p, e_m) | ECDH(e_p, M) | ECDH(P, e_m) | ECDH(P, M) | psk
//   h    = SHA-256("AgentBuddy/1" | P | M | e_p | e_m | pair)
//   keys = HKDF-SHA256(ikm, salt h, info "AgentBuddy/1 session", 64): phone->mac 0..32, mac->phone 32..64
//
// psk is the pairing secret from the QR code while pairing, 32 zero bytes after. Messages are
// AES-256-GCM with the nonce 0x00000000 | counter (big-endian u64); counters start at 0 on both
// sides and must arrive in order. The Swift side (ios/AgentBuddy/Core/E2E.swift) is the same.
//
// Only node:crypto; nothing here touches the network or the disk.

import crypto from 'node:crypto';

export const PROTOCOL = 'AgentBuddy/1';
const ZERO32 = Buffer.alloc(32);

export const b64u = (buf) => Buffer.from(buf).toString('base64url');
export const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');

// A P-256 key pair. `priv` is the 32-byte scalar; public keys are X9.63 (65 bytes, 0x04 | X | Y).
export function keyPair(priv = null) {
  const ecdh = crypto.createECDH('prime256v1');
  if (priv) ecdh.setPrivateKey(Buffer.from(priv));
  else ecdh.generateKeys();
  return { ecdh, priv: ecdh.getPrivateKey(), pub: ecdh.getPublicKey() };
}

// The shared secret (the X coordinate, 32 bytes); throws on a key that isn't on the curve.
export const agree = (mine, theirPub) => mine.ecdh.computeSecret(Buffer.from(theirPub));

const checker = keyPair();
export function checkPub(pub) {
  const b = Buffer.from(pub);
  if (b.length !== 65 || b[0] !== 4) throw new Error('bad public key');
  checker.ecdh.computeSecret(b);  // throws unless the point is on the curve
  return b;
}

// What the relay calls a phone: the first 16 characters of its static key's hash.
export const deviceId = (pub) => b64u(crypto.createHash('sha256').update(Buffer.from(pub)).digest()).slice(0, 16);

// A room is named after the hash of its secret, so the relay can check a client knows the secret
// without storing anything.
export const roomId = (secret) => crypto.createHash('sha256').update(Buffer.from(secret)).digest('hex').slice(0, 32);

function derive({ P, M, ep, em, pair, dhs, psk }) {
  const h = crypto.createHash('sha256')
    .update(PROTOCOL).update(P).update(M).update(ep).update(em).update(Buffer.from([pair ? 1 : 0]))
    .digest();
  const ikm = Buffer.concat([...dhs, psk && psk.length ? Buffer.from(psk) : ZERO32]);
  const okm = Buffer.from(crypto.hkdfSync('sha256', ikm, h, Buffer.from(`${PROTOCOL} session`), 64));
  return { h, sid: b64u(h.subarray(0, 9)), p2m: okm.subarray(0, 32), m2p: okm.subarray(32, 64) };
}

const nonce = (n) => {
  const b = Buffer.alloc(12);
  b.writeBigUInt64BE(BigInt(n), 4);
  return b;
};

export function seal(key, n, obj) {
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce(n));
  const body = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj), 'utf8')), c.final(), c.getAuthTag()]);
  return b64u(body);
}

export function open(key, n, text) {
  const body = unb64u(text);
  if (body.length < 16) throw new Error('short message');
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(n));
  d.setAuthTag(body.subarray(body.length - 16));
  const plain = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]);
  return JSON.parse(plain.toString('utf8'));
}

// One end of an encrypted connection: counts what it sends and what it accepts.
export class Channel {
  constructor({ sid, sendKey, recvKey }) {
    Object.assign(this, { sid, sendKey, recvKey, sent: 0, received: 0 });
  }
  wrap(obj) { return { t: 'x', s: this.sid, n: this.sent, x: seal(this.sendKey, this.sent++, obj) }; }
  // throws when the frame is forged, replayed, reordered or from another session
  unwrap(frame) {
    if (frame?.t !== 'x' || frame.s !== this.sid) throw new Error('not this session');
    if (frame.n !== this.received) throw new Error(`counter ${frame.n}, expected ${this.received}`);
    const obj = open(this.recvKey, frame.n, frame.x);
    this.received++;
    return obj;
  }
}

// The Mac's half of the handshake. `mac` is its static key pair; `psk` the pairing secret while a
// pairing is open (else null). Returns the reply to send and the channel, ready for the phone's
// first message, which proves the phone holds its key (and, while pairing, the secret).
export function respond(mac, hs1, { psk = null, welcome = {} } = {}) {
  const P = checkPub(unb64u(hs1.p));
  const ep = checkPub(unb64u(hs1.e));
  const pair = Boolean(hs1.pair);
  if (pair && !psk) throw new Error('no pairing open');
  const eph = keyPair();
  const dhs = [agree(eph, ep), agree(mac, ep), agree(eph, P), agree(mac, P)];
  const k = derive({ P, M: mac.pub, ep, em: eph.pub, pair, dhs, psk: pair ? psk : null });
  const ch = new Channel({ sid: k.sid, sendKey: k.m2p, recvKey: k.p2m });
  const sealed = ch.wrap({ t: 'welcome', ...welcome });
  return { reply: { t: 'hs2', e: b64u(eph.pub), s: k.sid, x: sealed.x }, channel: ch, phonePub: P, pair };
}

// The phone's half, for tests (the app has its own, in Swift).
export function initiate(phone, macPub, { pair = false } = {}) {
  const eph = keyPair();
  const hs1 = { t: 'hs1', p: b64u(phone.pub), e: b64u(eph.pub), pair };
  const finish = (hs2, psk = null) => {
    const em = checkPub(unb64u(hs2.e));
    const M = Buffer.from(macPub);
    const dhs = [agree(eph, em), agree(eph, M), agree(phone, em), agree(phone, M)];
    const k = derive({ P: phone.pub, M, ep: eph.pub, em, pair, dhs, psk: pair ? psk : null });
    if (k.sid !== hs2.s) throw new Error('session id mismatch');
    const ch = new Channel({ sid: k.sid, sendKey: k.p2m, recvKey: k.m2p });
    const welcome = ch.unwrap({ t: 'x', s: hs2.s, n: 0, x: hs2.x });
    return { channel: ch, welcome };
  };
  return { hs1, finish };
}

// Push notifications: sealed with a key derived from the two static keys alone, so the phone's
// notification extension can open them without a connection. Blob: nonce (12) | ciphertext | tag.
export function pushKey(mac, devicePub) {
  const ss = agree(mac, devicePub);
  const salt = crypto.createHash('sha256').update(`${PROTOCOL} push`).digest();
  return Buffer.from(crypto.hkdfSync('sha256', ss, salt, Buffer.concat([Buffer.from(devicePub), mac.pub]), 32));
}

// Relay credentials. The relay remembers the first credential each connection name (the Mac, each
// phone's id) shows it and refuses any other afterwards, so someone who only knows the room's secret
// (a removed phone, someone who once saw a QR code) can't knock the Mac or a phone off the room.
// The phone's needs both static keys; the Mac's needs its private key.
export function phoneToken(phone, macPub) {
  const ss = agree(phone, macPub);
  const salt = crypto.createHash('sha256').update(`${PROTOCOL} relay`).digest();
  return b64u(crypto.hkdfSync('sha256', ss, salt, Buffer.concat([phone.pub, Buffer.from(macPub)]), 32));
}

export const macToken = (mac) => b64u(crypto.createHash('sha256').update(`${PROTOCOL} relay mac`).update(mac.priv).digest());

// A short code that both ends show after pairing, to check that the phone that paired is yours.
export function pairCode(devicePub, macPub) {
  const h = crypto.createHash('sha256').update(`${PROTOCOL} code`).update(Buffer.from(devicePub)).update(Buffer.from(macPub)).digest();
  return String(h.readUInt32BE(0) % 1_000_000).padStart(6, '0');
}

export function sealPush(key, obj) {
  const n = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, n);
  return b64u(Buffer.concat([n, c.update(JSON.stringify(obj)), c.final(), c.getAuthTag()]));
}

// The pairing link the Mac shows as a QR code. Everything the phone needs, nothing the relay has.
export function pairingLink({ relay, roomSecret, macPub, psk, name, expires }) {
  const body = { v: 1, r: relay, k: b64u(roomSecret), m: b64u(macPub), s: b64u(psk), n: name, x: Math.floor(expires / 1000) };
  return `agentbuddy://pair/${b64u(Buffer.from(JSON.stringify(body)))}`;
}
