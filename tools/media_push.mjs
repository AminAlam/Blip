// A push service and a browser's half of Web Push, for the README's story (tools/media_world.py):
// prints the subscription, then every notification the relay delivers to it, as the sealed blob the
// app's own code opens with the phone's key. So the words on the phone's lock screen are the bridge's.
//   node tools/media_push.mjs <port>
import crypto from 'node:crypto';
import http from 'node:http';

const b64u = (b) => Buffer.from(b).toString('base64url');
const port = Number(process.argv[2]);
const browser = crypto.createECDH('prime256v1');
browser.generateKeys();
const secret = crypto.randomBytes(16);

// RFC 8291, the browser's side
function open(body) {
  const salt = body.subarray(0, 16);
  const asPub = body.subarray(21, 21 + body[20]);
  const ct = body.subarray(21 + body[20]);
  const hk = (ikm, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const ikm = hk(browser.computeSecret(asPub), secret, Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), asPub]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hk(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
    hk(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
}

http.createServer((req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', () => {
    res.writeHead(201).end();
    try { console.log(JSON.stringify(open(Buffer.concat(parts)))); } catch (e) { console.error(e.message); }
  });
}).listen(port, '127.0.0.1', () => {
  console.log(JSON.stringify({ web: { endpoint: `http://127.0.0.1:${port}/push/phone`, p256dh: b64u(browser.getPublicKey()), auth: b64u(secret) } }));
});
