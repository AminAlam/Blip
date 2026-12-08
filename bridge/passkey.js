// Passkeys: the web app's lock (Face ID, a fingerprint, the phone's code), checked by the Mac.
//
// A phone that turns its lock on makes a passkey for the relay's address and gives this Mac the
// public half (it's kept with the phone's pairing). From then on the Mac wants a fresh signature
// from that passkey, made for one request, before it acts on anything sensitive from that phone:
//   - any approval: a command, a file, an answer, a plan, "don't ask again";
//   - starting or resuming a session;
//   - changing or removing the passkey itself.
// So code that isn't the real app (a relay serving something else) can't approve those, nor quietly
// turn the lock off, without the person at the phone touching the sensor for it.
//
// The signature is WebAuthn's: over authenticatorData || SHA-256(clientDataJSON). The challenge it
// signs is "<purpose>:<ref>:<nonce>", with a one-time nonce from this Mac (challenge()).

import crypto from 'node:crypto';

const NONCE_MS = 120_000;
const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');

// The algorithms platform passkeys use: ES256 (phones), RS256 (Windows Hello), EdDSA
const ALGS = { '-7': 'ES256', '-257': 'RS256', '-8': 'EdDSA' };

// Checks a public key as the phone sent it (SPKI, base64url, from getPublicKey()) and the credential id
export function checkKey({ id, publicKey, alg: algIn }) {
  const alg = Number(algIn);
  if (!/^[A-Za-z0-9_-]{16,700}$/.test(String(id || ''))) throw new Error('bad passkey id');
  if (!ALGS[String(alg)]) throw new Error('this kind of passkey is not supported');
  const der = unb64u(publicKey);
  if (der.length < 32 || der.length > 1200) throw new Error('bad passkey');
  const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  const t = key.asymmetricKeyType;
  if ((alg === -7 && t !== 'ec') || (alg === -257 && t !== 'rsa') || (alg === -8 && t !== 'ed25519')) throw new Error('the passkey does not match its algorithm');
  return { id: String(id), publicKey: b64u(der), alg, count: 0, addedAt: Date.now() };
}

// One-time nonces, per phone
export function createChallenges() {
  const open = new Map();   // nonce -> { device, purpose, ref, exp }
  return {
    make(device, purpose, ref) {
      const now = Date.now();
      for (const [n, c] of open) if (c.exp < now) open.delete(n);
      // a few open at a time per phone (the oldest goes), so a phone can't fill memory with them
      const mine = [...open].filter(([, c]) => c.device === device);
      for (const [n] of mine.slice(0, Math.max(0, mine.length - 7))) open.delete(n);
      if (open.size >= 1000) throw new Error('too many open challenges: wait a minute');
      const nonce = crypto.randomBytes(24).toString('base64url');
      open.set(nonce, { device, purpose, ref: String(ref || ''), exp: now + NONCE_MS });
      return nonce;
    },
    // takes the nonce (once) if it was made for this phone, purpose and ref
    take(device, purpose, ref, nonce) {
      const c = open.get(String(nonce || ''));
      if (!c) return false;
      open.delete(String(nonce));
      return c.device === device && c.purpose === purpose && c.ref === String(ref || '') && c.exp >= Date.now();
    },
  };
}

export const challengeText = (purpose, ref, nonce) => `${purpose}:${ref}:${nonce}`;

// Verifies a WebAuthn assertion `a` = { id, authenticatorData, clientDataJSON, signature } (base64url)
// against the stored passkey `pk`, for the relay's origin. Throws if it doesn't hold.
export function verify(pk, a, { origin, rpId, challenge }) {
  if (!pk) throw new Error('no passkey');
  if (!a || typeof a !== 'object') throw new Error('this needs your passkey');
  if (String(a.id) !== pk.id) throw new Error('a different passkey');
  const authData = unb64u(a.authenticatorData);
  const clientJSON = unb64u(a.clientDataJSON);
  const sig = unb64u(a.signature);
  if (authData.length < 37 || clientJSON.length > 4096 || sig.length < 8) throw new Error('bad passkey answer');
  let client;
  try { client = JSON.parse(clientJSON.toString('utf8')); } catch { throw new Error('bad passkey answer'); }
  if (client.type !== 'webauthn.get') throw new Error('bad passkey answer');
  if (client.challenge !== b64u(Buffer.from(challenge, 'utf8'))) throw new Error('the passkey signed something else');
  if (client.origin !== origin) throw new Error('the passkey was used from another site');
  if (client.crossOrigin === true) throw new Error('the passkey was used from another site');
  const rpHash = crypto.createHash('sha256').update(rpId).digest();
  if (!authData.subarray(0, 32).equals(rpHash)) throw new Error('the passkey belongs to another site');
  const flags = authData[32];
  if (!(flags & 0x01)) throw new Error('the passkey was used without you');            // user present
  if (!(flags & 0x04)) throw new Error('the passkey was used without Face ID or a code');  // user verified
  const signed = Buffer.concat([authData, crypto.createHash('sha256').update(clientJSON).digest()]);
  const key = crypto.createPublicKey({ key: unb64u(pk.publicKey), format: 'der', type: 'spki' });
  let good = false;
  if (pk.alg === -7) good = crypto.verify('sha256', signed, { key, dsaEncoding: 'der' }, sig);
  else if (pk.alg === -257) good = crypto.verify('sha256', signed, key, sig);
  else if (pk.alg === -8) good = crypto.verify(null, signed, key, sig);
  if (!good) throw new Error("the passkey's signature doesn't check out");
  // a counter that goes backwards means a copied key (synced passkeys keep it at 0)
  const count = authData.readUInt32BE(33);
  if (count > 0 && pk.count > 0 && count <= pk.count) throw new Error('this passkey looks copied');
  return { count };
}

// The relay's web origin and passkey domain, from the relay address the bridge connects to
export function siteOf(relay) {
  const u = new URL(String(relay).replace(/^ws(s?):\/\//i, 'http$1://'));
  return { origin: u.origin, rpId: u.hostname };
}
