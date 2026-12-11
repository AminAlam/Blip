// A session's project files, for paired phones: its folders, and its files to read. Only while
// "Conversations on phones" is on (remote.js decides, as for conversations), and read-only: nothing
// here writes, renames or deletes, and no path from a phone reaches a shell.
//
//   - A path is relative to the project folder: names joined by "/", never absolute, never "." or
//     "..". Its real path (links followed) must stay in the project's real path: a link that leads
//     out is listed as a link, and never followed.
//   - .git is never listed or read.
//   - What may hold secrets (.env, keys, credentials, .ssh and the like, and Blip's own files) is
//     listed with a lock, and never read.
//   - Text goes through redact() before it leaves, and is cut after that: a cut can't leave half a
//     secret showing.
//   - Pictures are known by their first bytes: PNG, JPEG, GIF, WebP. A big one is made smaller on a
//     Mac with sips (a fixed command, the picture's real path, its output in a private folder of its
//     own), or isn't sent. An SVG is text: the app never draws one.
//   - Anything else: its name, size and age.
//   - A project folder that is your home folder, or above it, isn't shown at all.

import { execFile } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { lstat, mkdtemp, open, opendir, readFile, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const TEXT_BYTES = 200 * 1024;   // text, at most (the rest stays on the Mac)
const TEXT_MARGIN = 16 * 1024;          // read this much past it, so a secret across the cut is whole when redact() sees it
export const MAX_ENTRIES = 400;         // a folder's entries, at most (folders first); a filter looks through them all
const SCAN_MAX = 20_000;                // names kept from one folder, at most...
const COUNT_MAX = 100_000;              // ...and counted
const PICTURE_OK = 1024 * 1024;         // a picture this small, of at most PIXELS_OK, goes as it is
const PIXELS_OK = 16_000_000;
const PICTURE_MAX = 2 * 1024 * 1024;    // never a bigger one
const SIDE = 1600;                      // a picture made smaller fits in this many pixels a side
const SIPS = process.platform === 'darwin' && existsSync('/usr/bin/sips') ? '/usr/bin/sips' : null;
const SIPS_MAX = 40 * 1024 * 1024;      // sips is given pictures of at most this many bytes...
const SIPS_PIXELS = 200_000_000;        // ...and pixels

const refusal = (text, code = 'refused') => Object.assign(new Error(text), { code });
const LOCKED = 'This may hold secrets, so Blip leaves it on the Mac: open it there.';

// ---------------------------------------------------------------- what may be read

// Names that may hold secrets: listed with a lock, never read. Any name in a path counts.
const SECRET = [
  /^\.env/i, /\.env$/i,                                               // .env, .env.local, .envrc, prod.env
  /\.(pem|key|p12|pfx|p8|jks|keystore|ppk|kdbx|tfstate|tfvars)$/i, /\.tfstate\./i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^[._]?(netrc|npmrc|pypirc|pgpass|git-credentials|htpasswd|dockercfg|vault-token|s3cfg|boto|my\.cnf|terraformrc)$/i, /^terraform\.rc$/i,
  /^\.?credentials/i, /^client_secret/i, /service[-_]?account.*\.json$/i, /^kubeconfig/i,
  /\.keychain/i, /^\.?secrets?(\.|$)/i,
  /^\.(ssh|aws|gnupg|kube|docker|azure|password-store)$/i,           // folders of them
];
export const isLocked = (name) => SECRET.some((re) => re.test(name));
const isGit = (name) => name.toLowerCase() === '.git';
const HIDE = (name) => isGit(name) || name === '.DS_Store';

// A phone's path: names joined by "/", from the project folder ("" is the folder itself)
export function partsOf(p) {
  const s = String(p ?? '');
  if (!s) return [];
  if (s.length > 4096 || s.includes('\0')) throw refusal("That isn't a path in this project.");
  if (s.startsWith('/')) throw refusal('Only paths in the project folder: not one from the top of the disk.');
  const parts = s.split('/');
  if (parts.some((x) => !x || x === '.' || x === '..')) throw refusal('Only paths in the project folder, without “.” or “..”.');
  return parts;
}

const within = (root, real) => real === root || real.startsWith(root + path.sep);

// Blip's own files (its keys, its log), as real paths, whatever their names
async function realOf(files) {
  return new Set(await Promise.all(files.map((f) => realpath(path.dirname(f)).then((d) => path.join(d, path.basename(f)), () => path.resolve(f)))));
}

// The project folder's real path, if its files may be shown
async function rootOf(dir) {
  let real;
  try {
    real = await realpath(dir);
    if (!(await stat(real)).isDirectory()) throw Object.assign(new Error(), { code: 'ENOTDIR' });
  } catch (e) {
    if (e.code === 'EACCES' || e.code === 'EPERM') throw refusal("The Mac didn't let Blip open the session's folder.", 'denied');
    throw refusal("The session's folder isn't there any more: it was moved or deleted.", 'gone');
  }
  const home = await realpath(os.homedir()).catch(() => os.homedir());
  if (real === path.parse(real).root || within(real, home)) throw refusal('This session works in your home folder, not in a project, so Blip shows no files for it.', 'home');
  return real;
}

// The real path of `parts` in the project: in it, and allowed
async function inside(root, parts, own) {
  if (parts.some(isGit)) throw refusal("Blip doesn't show what's in .git.");
  if (parts.some(isLocked)) throw refusal(LOCKED, 'locked');
  let real;
  try { real = await realpath(path.join(root, ...parts)); } catch (e) {
    if (e.code === 'EACCES' || e.code === 'EPERM') throw refusal("The Mac didn't let Blip open it.", 'denied');
    throw refusal("It isn't there any more.", 'gone');
  }
  if (!within(root, real)) throw refusal("That leads out of the project folder, so Blip doesn't follow it.", 'outside');
  const rel = path.relative(root, real).split(path.sep).filter(Boolean);
  if (rel.some(isGit)) throw refusal("Blip doesn't show what's in .git.");
  if (rel.some(isLocked) || own.has(real)) throw refusal(LOCKED, 'locked');
  return real;
}

// git's word for an entry (its path from the project folder), and how many changes a folder holds.
// `changes`: [{ path, st }] from the project folder (workspace.js gitStatus). via: the change's own
// path, when it isn't the entry's (a folder git doesn't track yet, "src/", for it and what's in it)
export function marksOf(rel, isDir, changes) {
  if (!changes) return {};
  let st = '';
  let via = '';
  let n = 0;
  for (const c of changes) {
    if (c.path === rel || c.path === `${rel}/`) { st = c.st; via = c.path === rel ? '' : c.path; }
    else if (c.path.endsWith('/') && rel.startsWith(c.path)) { if (!st) { st = c.st; via = c.path; } }   // in a folder git doesn't track yet
    else if (isDir && c.path.startsWith(`${rel}/`)) n++;
  }
  return { ...(st ? { st } : {}), ...(via ? { via } : {}), ...(n ? { changes: n } : {}) };
}

// ---------------------------------------------------------------- a folder

// { root, path, entries: [{ name, type, size, at, st, changes, lock, to, outside, broken }], total, more }
//   type: dir, file, link (to: dir or file, when it leads somewhere in the project; outside: it
//   leads out, and where isn't said; broken: nowhere) or other (a socket, a device)
//   q: only names with these letters (any case), looked for among all of them
export async function list(dir, p, { q = '', own = [], changes = null } = {}) {
  const root = await rootOf(dir);
  const parts = partsOf(p);
  const ours = await realOf(own);
  const real = parts.length ? await inside(root, parts, ours) : root;
  if (!(await stat(real)).isDirectory()) throw refusal("That's a file, not a folder.");
  const want = String(q ?? '').trim().toLowerCase().slice(0, 100);
  const found = [];
  let total = 0;
  let d;
  try { d = await opendir(real, { bufferSize: 128 }); } catch (e) {
    throw refusal(e.code === 'EACCES' || e.code === 'EPERM' ? "The Mac didn't let Blip look in this folder." : "Couldn't read this folder.", 'denied');
  }
  for await (const e of d) {
    if (HIDE(e.name)) continue;
    if (++total >= COUNT_MAX) break;
    if (want && !e.name.toLowerCase().includes(want)) continue;
    if (found.length < SCAN_MAX) found.push(e);
  }
  const by = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  found.sort((a, b) => (b.isDirectory() - a.isDirectory()) || by.compare(a.name, b.name));
  const shown = found.slice(0, MAX_ENTRIES);
  const entries = [];
  for (let i = 0; i < shown.length; i += 32) {
    entries.push(...await Promise.all(shown.slice(i, i + 32).map((e) => entryOf(root, real, e.name, ours, [...parts, e.name].join('/'), changes))));
  }
  return { root: path.basename(root), path: parts.join('/'), entries, total, more: Math.max(0, (want ? found.length : total) - entries.length), ...(want ? { q: want } : {}) };
}

async function entryOf(root, dir, name, own, rel, changes) {
  const full = path.join(dir, name);
  const e = { name, type: 'other' };
  let st;
  try { st = await lstat(full); } catch { return { ...e, broken: true }; }
  e.at = Math.round(st.mtimeMs);
  if (st.isDirectory()) e.type = 'dir';
  else if (st.isFile()) { e.type = 'file'; e.size = st.size; }
  else if (st.isSymbolicLink()) {
    e.type = 'link';
    // where it leads: somewhere in the project, out of it (never said where), or nowhere
    try {
      const to = await realpath(full);
      if (!within(root, to)) e.outside = true;
      else {
        const t = await stat(to);
        e.to = t.isDirectory() ? 'dir' : t.isFile() ? 'file' : 'other';
        if (t.isFile()) e.size = t.size;
        const r = path.relative(root, to).split(path.sep).filter(Boolean);
        if (r.some(isGit) || r.some(isLocked) || own.has(to)) e.lock = true;
      }
    } catch { e.broken = true; }
  }
  if (isLocked(name) || own.has(full)) e.lock = true;
  return { ...e, ...marksOf(rel, e.type === 'dir', changes) };
}

// ---------------------------------------------------------------- a file

async function readAt(fh, at, n) {
  const buf = Buffer.alloc(n);
  let got = 0;
  while (got < n) {
    const { bytesRead } = await fh.read(buf, got, n - got, at + got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return buf.subarray(0, got);
}

// { root, path, name, size, at, kind, ... , data }: data is the bytes to send (text as UTF-8), if any
//   kind text:    cut (only the start: TEXT_BYTES), encoding when it wasn't UTF-8
//   kind picture: mime, w and h (the file's), scaled ({ w, h } when made smaller here), big (too big
//                 to send, so no data)
//   kind binary:  what (a PDF, a zip archive, ...)
export async function read(dir, p, { redact = (t) => t, own = [], sips = SIPS } = {}) {
  const root = await rootOf(dir);
  const parts = partsOf(p);
  if (!parts.length) throw refusal("That's the project folder: pick a file in it.");
  const real = await inside(root, parts, await realOf(own));
  const st = await lstat(real);   // a real path: no link left in it
  if (st.isDirectory()) throw refusal("That's a folder, not a file.");
  if (!st.isFile()) throw refusal('Only files can be opened here.');
  // never a link (should one take its place now), and never waiting on a pipe
  const fh = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((e) => {
    throw refusal(e.code === 'EACCES' || e.code === 'EPERM' ? "The Mac didn't let Blip open it." : "Couldn't open it.", 'denied');
  });
  try {
    const fst = await fh.stat();
    if (!fst.isFile() || fst.ino !== st.ino || fst.dev !== st.dev) throw refusal('It changed while Blip opened it: try again.');
    const base = { root: path.basename(root), path: parts.join('/'), name: parts[parts.length - 1], size: fst.size, at: Math.round(fst.mtimeMs) };
    const head = await readAt(fh, 0, Math.min(fst.size, 256 * 1024));
    const pic = PICTURES.find((k) => k.ok(head));
    if (pic) return await picture(fh, real, fst, head, pic, base, sips);
    if (isText(head)) return await text(fh, fst, head, base, redact);
    return { ...base, kind: 'binary', what: whatIs(head) };
  } finally {
    await fh.close().catch(() => {});
  }
}

// ---- text

function isText(b) {
  if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) return true;   // UTF-16, with its mark
  const n = Math.min(b.length, 64 * 1024);
  let odd = 0;
  for (let i = 0; i < n; i++) {
    const c = b[i];
    if (c === 0) return false;
    if ((c < 0x20 && c !== 9 && c !== 10 && c !== 12 && c !== 13 && c !== 27) || c === 0x7f) odd++;
  }
  return odd <= n * 0.02;
}

// Bytes as text: UTF-8 (or UTF-16 with its mark), else Windows-1252. `cut`: the bytes stop mid-file,
// maybe in the middle of a character
function decode(b, cut) {
  if (b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(b.subarray(2, cut ? b.length & ~1 : b.length)), encoding: 'UTF-16' };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(b.subarray(2, cut ? b.length & ~1 : b.length)), encoding: 'UTF-16' };
  let end = b.length;
  if (cut) { let i = end - 1; while (i > 0 && end - i < 4 && (b[i] & 0xc0) === 0x80) i--; if (b[i] >= 0xc0) end = i; }
  const body = b.subarray(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0, end);
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(body) }; } catch {
    return { text: new TextDecoder('windows-1252').decode(body), encoding: 'Windows-1252' };
  }
}

async function text(fh, fst, head, base, redact) {
  const n = Math.min(fst.size, TEXT_BYTES + TEXT_MARGIN);
  const buf = n <= head.length ? head.subarray(0, n) : await readAt(fh, 0, n);
  const { text: raw, encoding } = decode(buf, buf.length < fst.size);
  // secrets hidden first, then the cut: at TEXT_BYTES, at the end of a line when one is near
  let out = Buffer.from(redact(raw), 'utf8');
  let cut = buf.length < fst.size;
  if (out.length > TEXT_BYTES) {
    let end = TEXT_BYTES;
    while (end > 0 && (out[end] & 0xc0) === 0x80) end--;
    const nl = out.lastIndexOf(10, end - 1);
    if (nl > end - 4096) end = nl + 1;
    out = out.subarray(0, end);
    cut = true;
  }
  return { ...base, kind: 'text', cut, ...(encoding ? { encoding } : {}), data: out };
}

// ---- pictures

const u16be = (b, i) => (b[i] << 8) | b[i + 1];
const u16le = (b, i) => b[i] | (b[i + 1] << 8);
const u24le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const PICTURES = [
  { mime: 'image/png', ok: (b) => b.length > 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    size: (b) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) }) },
  { mime: 'image/jpeg', ok: (b) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, size: jpegSize },
  { mime: 'image/gif', ok: (b) => b.length > 10 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6)), size: (b) => ({ w: u16le(b, 6), h: u16le(b, 8) }) },
  { mime: 'image/webp', ok: (b) => b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP', size: webpSize },
];

function jpegSize(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: u16be(b, i + 7), h: u16be(b, i + 5) };
    i += 2 + u16be(b, i + 2);
  }
  return null;
}

function webpSize(b) {
  const chunk = b.toString('latin1', 12, 16);
  if (chunk === 'VP8 ' && b.length > 30) return { w: u16le(b, 26) & 0x3fff, h: u16le(b, 28) & 0x3fff };
  if (chunk === 'VP8L' && b.length > 25) return { w: 1 + (((b[22] & 0x3f) << 8) | b[21]), h: 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
  if (chunk === 'VP8X' && b.length > 30) return { w: 1 + u24le(b, 24), h: 1 + u24le(b, 27) };
  return null;
}

const dims = (kind, b) => { try { const d = kind.size(b); return d && d.w > 0 && d.h > 0 ? d : null; } catch { return null; } };

async function picture(fh, real, fst, head, kind, base, sips) {
  const d = dims(kind, head);
  const px = d ? d.w * d.h : 0;
  const out = { ...base, kind: 'picture', mime: kind.mime, ...(d ? { w: d.w, h: d.h } : {}) };
  const whole = () => (fst.size <= head.length ? head : readAt(fh, 0, fst.size));
  if (fst.size <= PICTURE_OK && px <= PIXELS_OK) return { ...out, data: await whole() };
  const small = sips && fst.size <= SIPS_MAX && px <= SIPS_PIXELS ? await shrink(sips, real, kind, d).catch(() => null) : null;
  if (small) return { ...out, mime: small.mime, scaled: { w: small.w, h: small.h }, data: small.data };
  if (fst.size <= PICTURE_MAX && px <= PIXELS_OK) return { ...out, data: await whole() };
  return { ...out, big: true };
}

// A smaller copy, made by sips in a folder of its own that only this user can open, then deleted.
// PNG stays PNG (it may be see-through) when that's small enough; JPEG otherwise.
async function shrink(sips, real, kind, d) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blip-picture-'));
  try {
    const formats = kind.mime === 'image/jpeg' ? ['jpeg'] : ['png', 'jpeg'];
    for (const fmt of formats) {
      const file = path.join(dir, fmt === 'png' ? 'small.png' : 'small.jpg');
      const args = ['-s', 'format', fmt, ...(fmt === 'jpeg' ? ['-s', 'formatOptions', '80'] : []),
        ...(!d || Math.max(d.w, d.h) > SIDE ? ['-Z', String(SIDE)] : []), real, '--out', file];
      await new Promise((resolve, reject) => execFile(sips, args, { timeout: 20_000, maxBuffer: 64 * 1024 }, (e) => (e ? reject(e) : resolve())));
      const data = await readFile(file);
      const k = PICTURES.find((x) => x.ok(data));
      const nd = k && dims(k, data);
      if (!k || !nd || nd.w * nd.h > PIXELS_OK) continue;
      if (data.length <= PICTURE_OK || (fmt === formats[formats.length - 1] && data.length <= PICTURE_MAX)) return { data, mime: k.mime, w: nd.w, h: nd.h };
    }
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- anything else: what it is, from its first bytes

const WHAT = [
  [(b) => b.toString('latin1', 0, 5) === '%PDF-', 'A PDF document'],
  [(b) => b.length > 4 && b.readUInt32BE(0) === 0x504b0304, 'A zip archive, or a document made of one'],
  [(b) => b[0] === 0x1f && b[1] === 0x8b, 'A gzip archive'],
  [(b) => b.toString('latin1', 0, 16) === 'SQLite format 3\0', 'An SQLite database'],
  [(b) => b.toString('latin1', 4, 8) === 'ftyp', 'A video, or a HEIC picture'],
  [(b) => b.length > 4 && [0xfeedfacf, 0xcffaedfe, 0xfeedface, 0xcefaedfe, 0xcafebabe].includes(b.readUInt32BE(0)), 'A Mac program or library'],
  [(b) => b.length > 4 && b.readUInt32BE(0) === 0x7f454c46, 'A Linux program or library'],
  [(b) => b.length > 4 && b.readUInt32BE(0) === 0x0061736d, 'A WebAssembly module'],
  [(b) => ['II*\0', 'MM\0*'].includes(b.toString('latin1', 0, 4)), 'A TIFF picture'],
  [(b) => b.toString('latin1', 0, 2) === 'BM', 'A BMP picture'],
  [(b) => ['OggS', 'fLaC', 'ID3\u0003', 'ID3\u0004'].includes(b.toString('latin1', 0, 4)) || b.toString('latin1', 8, 12) === 'WAVE', 'A sound'],
];
const whatIs = (b) => WHAT.find(([ok]) => { try { return ok(b); } catch { return false; } })?.[1] || 'A binary file';
