// QR codes for a terminal, for pair.js: text in, squares out. Byte mode, error correction level L (a
// screen is clean and bright, and the pairing link is long: a higher level wouldn't fit 80 columns),
// versions 1 to 40. Written for Blip from the standard (ISO/IEC 18004); no dependencies.
// relay/test/e2e.test.mjs reads the codes back with the web app's own QR reader.

// Level L, by version: error correction bytes in each block, and how many blocks
const ECC = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30];
const BLOCKS = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25];

// Where the small alignment squares go, along each side
function alignment(version) {
  if (version === 1) return [];
  const n = Math.floor(version / 7) + 2;
  const size = version * 4 + 17;
  const step = version === 32 ? 26 : Math.ceil((size - 13) / (n * 2 - 2)) * 2;
  return [6, ...Array.from({ length: n - 1 }, (_, i) => size - 7 - (n - 2 - i) * step)];
}

// Squares left for data and error correction, in whole bytes
function capacity(version) {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const n = Math.floor(version / 7) + 2;
    bits -= (25 * n - 10) * n - 55;
    if (version >= 7) bits -= 36;
  }
  return Math.floor(bits / 8);
}
const dataBytes = (version) => capacity(version) - ECC[version] * BLOCKS[version];

// Reed-Solomon over GF(256), polynomial 0x11D
function mul(a, b) {
  let r = 0;
  for (let i = 7; i >= 0; i--) {
    r = (r << 1) ^ ((r >>> 7) * 0x11d);
    r ^= ((b >>> i) & 1) * a;
  }
  return r;
}
function generator(degree) {
  const g = new Array(degree).fill(0);
  g[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) g[j] = mul(g[j], root) ^ (g[j + 1] || 0);
    root = mul(root, 2);
  }
  return g;
}
function remainder(data, g) {
  const r = new Array(g.length).fill(0);
  for (const b of data) {
    const f = b ^ r.shift();
    r.push(0);
    g.forEach((c, i) => { r[i] ^= mul(c, f); });
  }
  return r;
}

// The bytes, padded, cut into blocks, with their error correction, in the order they're drawn
function codewords(bytes, version) {
  const total = dataBytes(version);
  const bits = [];
  const put = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(4, 4);                                  // byte mode
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, total * 8 - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < total * 8; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = Array.from({ length: total }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0));

  const count = BLOCKS[version];
  const all = capacity(version);
  const short = count - (all % count);        // this many blocks are a byte shorter than the rest
  const shortLen = Math.floor(all / count) - ECC[version];
  const g = generator(ECC[version]);
  const blocks = [];
  for (let i = 0, at = 0; i < count; i++) {
    const d = data.slice(at, at += shortLen + (i < short ? 0 : 1));
    blocks.push({ d, e: remainder(d, g) });
  }
  const out = [];
  for (let i = 0; i <= shortLen; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < ECC[version]; i++) for (const b of blocks) out.push(b.e[i]);
  return out;
}

const MASKS = [
  (x, y) => (x + y) % 2, (x, y) => y % 2, (x) => x % 3, (x, y) => (x + y) % 3,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => ((x * y) % 2) + ((x * y) % 3),
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2,
];

// The format squares (level L and the mask), twice, and the version squares from version 7 on
function drawInfo(set, size, version, mask) {
  const f = (1 << 3) | mask;                  // 01 is level L
  let r = f;
  for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
  const bits = ((f << 10) | r) ^ 0x5412;
  const bit = (i) => (bits >>> i) & 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, 1);
  if (version < 7) return;
  let v = version;
  for (let i = 0; i < 12; i++) v = (v << 1) ^ ((v >>> 11) * 0x1f25);
  const vbits = (version << 12) | v;
  for (let i = 0; i < 18; i++) {
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    set(a, b, (vbits >>> i) & 1);
    set(b, a, (vbits >>> i) & 1);
  }
}

// How hard a pattern is to read: long runs, solid squares, things that look like a finder, and
// too much of one colour. The mask with the least is used.
function penalty(m) {
  const size = m.length;
  let score = 0;
  const line = (at) => {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && at(i) === at(i - 1)) { run++; continue; }
      if (run >= 5) score += run - 2;
      run = 1;
    }
    const s = Array.from({ length: size }, (_, i) => (at(i) ? '1' : '0')).join('');
    for (let i = 0; i + 11 <= size; i++) {
      const w = s.slice(i, i + 11);
      if (w === '10111010000' || w === '00001011101') score += 40;
    }
  };
  let dark = 0;
  for (let i = 0; i < size; i++) {
    line((x) => m[i][x]);
    line((y) => m[y][i]);
    for (let x = 0; x < size; x++) {
      dark += m[i][x];
      if (i && x && m[i][x] === m[i - 1][x] && m[i][x] === m[i][x - 1] && m[i][x] === m[i - 1][x - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((dark / (size * size)) * 100 - 50) / 5) * 10;
}

// text -> rows of 0 (light) and 1 (dark), without the light border
export function encode(text) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  let version = 1;
  while (version <= 40 && 4 + (version < 10 ? 8 : 16) + bytes.length * 8 > dataBytes(version) * 8) version++;
  if (version > 40) throw new Error('too long for a QR code');
  const size = version * 4 + 17;
  const m = Array.from({ length: size }, () => new Array(size).fill(0));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, v) => { m[y][x] = v ? 1 : 0; fixed[y][x] = true; };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        if (cx + dx >= 0 && cx + dx < size && cy + dy >= 0 && cy + dy < size) set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  }
  const at = alignment(version);
  for (const x of at) {
    for (const y of at) {
      if ((x === 6 && y === 6) || (x === 6 && y === size - 7) || (x === size - 7 && y === 6)) continue;   // a finder is there
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  drawInfo(set, size, version, 0);            // keeps the places: the real mask comes below

  const words = codewords(bytes, version);
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < size; k++) {
      for (const x of [right, right - 1]) {
        const y = ((right + 1) & 2) === 0 ? size - 1 - k : k;
        if (!fixed[y][x] && i < words.length * 8) { m[y][x] = (words[i >>> 3] >>> (7 - (i & 7))) & 1; i++; }
      }
    }
  }

  let best = null;
  MASKS.forEach((hit, mask) => {
    const t = m.map((row, y) => row.map((v, x) => (!fixed[y][x] && hit(x, y) === 0 ? v ^ 1 : v)));
    drawInfo((x, y, v) => { t[y][x] = v ? 1 : 0; }, size, version, mask);
    const score = penalty(t);
    if (!best || score < best.score) best = { score, t };
  });
  return best.t;
}

// For a terminal: two rows of squares a line, black on white whatever the terminal's own colours,
// with a light border of 2 (the standard asks for 4, but phones read it with less, and the pairing
// link's code then fits 80 columns). Returns the lines.
export function terminal(text, border = 2) {
  const m = encode(text);
  const size = m.length + border * 2;
  const dark = (x, y) => m[y - border]?.[x - border] === 1;
  const lines = [];
  for (let y = 0; y < size; y += 2) {
    let line = '';
    let was = '';
    for (let x = 0; x < size; x++) {
      const now = `\x1b[38;5;${dark(x, y) ? 16 : 231};48;5;${dark(x, y + 1) ? 16 : 231}m`;
      if (now !== was) line += now;
      was = now;
      line += '▀';
    }
    lines.push(`${line}\x1b[0m`);
  }
  return lines;
}
