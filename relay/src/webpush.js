// Web Push, for the web app: what browsers' push services (Apple's, Google's, Mozilla's,
// Microsoft's) take, with WebCrypto alone.
//
//   * the payload is encrypted for the browser's subscription (RFC 8291, "aes128gcm", RFC 8188):
//     the push service can't read it. What's inside is already sealed by the Mac for the phone
//     (bridge/e2e.js sealPush), so the relay can't read it either.
//   * the request is signed with the relay's VAPID key (RFC 8292): an ES256 JWT for the push
//     service's origin. The key pair is made once per relay and kept in its storage (index.js, Keys).

const te = new TextEncoder();

export function b64u(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64u(text) {
  const t = String(text).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

async function hkdf(ikm, salt, info, bytes) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, bytes * 8));
}

// Push services the relay sends to; nothing else. A subscription's endpoint is a URL the browser
// chose, and the relay should not POST wherever a stored value says.
const SERVICES = [
  /^web\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/,
];

export function endpointOk(endpoint, { allowLocal = false } = {}) {
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.username || u.password) return false;
  if (u.protocol === 'https:' && SERVICES.some((re) => re.test(u.hostname)) && (u.port === '' || u.port === '443')) return true;
  // the relay's own test runs a pretend push service on this machine
  return allowLocal && u.protocol === 'http:' && u.hostname === '127.0.0.1';
}

// RFC 8291: the body a push service passes to the browser, which decrypts it with its own key.
export async function encrypt(payload, p256dh, auth) {
  const ua = unb64u(p256dh);
  const secret = unb64u(auth);
  if (ua.length !== 65 || ua[0] !== 4 || secret.length !== 16) throw new Error('bad subscription keys');
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(shared, secret, concat(te.encode('WebPush: info\0'), ua, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // one record: the payload, then 0x02 (the last record's delimiter)
  const plain = concat(te.encode(payload), new Uint8Array([2]));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = 65;
  header.set(asPub, 21);
  return concat(header, ct);
}

// RFC 8292: "vapid t=<JWT>, k=<public key>", for the endpoint's origin, good for 12 hours
export async function vapidAuth(endpoint, vapid, subject, now = Math.floor(Date.now() / 1000)) {
  const enc = (obj) => b64u(te.encode(JSON.stringify(obj)));
  const head = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud: new URL(endpoint).origin, exp: now + 12 * 3600, sub: subject })}`;
  const key = await crypto.subtle.importKey('jwk', vapid.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(head)));
  return `vapid t=${head}.${b64u(sig)}, k=${vapid.publicKey}`;
}

// A new VAPID key pair: the private half as a JWK (kept by the relay), the public half as the
// 65-byte point browsers want (applicationServerKey), base64url
export async function newVapid() {
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', k.privateKey);
  const publicKey = b64u(new Uint8Array(await crypto.subtle.exportKey('raw', k.publicKey)));
  return { jwk, publicKey };
}

// How long a push service keeps a notification for a phone that's off or out of reach: as long as a
// request can wait (bridge/waits.js). One number for every push: the relay isn't told which are
// requests or how long one has left. What's inside says when it runs out (`exp`), and the phone goes
// by that.
export const PUSH_TTL = 12 * 3600;

// Sends one notification. Returns the push service's status (201 is delivered to it; 404 and 410
// mean the subscription is gone).
export async function send(sub, payload, { vapid, subject, ttl = PUSH_TTL }) {
  const body = await encrypt(payload, sub.p256dh, sub.auth);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    // only the address that passed endpointOk: a push service that answers 3xx gets no second try
    redirect: 'manual',
    headers: {
      authorization: await vapidAuth(sub.endpoint, vapid, subject),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(ttl),
      urgency: 'high',
    },
    body,
  });
  return res.status;
}
