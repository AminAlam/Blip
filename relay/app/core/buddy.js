// The buddy's screen on the phone: the buddy's own firmware, compiled to WebAssembly (buddy.wasm,
// the same file as bridge/buddy.wasm), running in the page. The Mac sends the lines it sends its
// buddy ({t: 'buddy'}, link.js); this runs them and draws what the buddy would. The same steps as
// the bridge's virtual buddy (bridge/virtual.js).
//
// Its frames are U8g2's buffer: 8 pages of 128 columns, one byte for 8 pixels down. pixels() turns
// one into a 128 x 64 array of 0 and 1.
//
// No DOM. A classic script; it adds Blip.Buddy.

(function (root) {
  'use strict';
  const Blip = root.Blip || (root.Blip = {});

  async function create({ url = '/buddy.wasm', onFrame = () => {} } = {}) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error('no buddy.wasm');
    const module = await WebAssembly.compile(await res.arrayBuffer());
    let memory = null;
    let pending = '';
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();

    const onLine = (line) => {
      if (!line.startsWith('{"fb"')) return;
      try {
        const m = JSON.parse(line);
        const bin = atob(m.fb);
        if (bin.length !== 1024) return;
        const fb = new Uint8Array(1024);
        for (let i = 0; i < 1024; i++) fb[i] = bin.charCodeAt(i);
        onFrame(fb, m.c ?? 255);
      } catch { /* a cut-off line: the next frame follows */ }
    };
    const env = {
      serial_out(ptr, len) {
        pending += decoder.decode(new Uint8Array(memory.buffer, ptr, len));
        if (pending.length > 1 << 16) pending = '';
        let nl;
        while ((nl = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, nl).trim();
          pending = pending.slice(nl + 1);
          if (line) onLine(line);
        }
      },
    };
    // the C library links a few WASI calls it never makes here: answer without touching anything
    const wasi = {
      clock_time_get(_id, _precision, out) {
        new DataView(memory.buffer).setBigUint64(out, BigInt(Date.now()) * 1_000_000n, true);
        return 0;
      },
      fd_write: () => 8,
      fd_seek: () => 8,
      fd_close: () => 8,
    };
    const imports = { env, wasi_snapshot_preview1: new Proxy(wasi, { get: (t, k) => t[k] ?? (() => 52) }) };
    const instance = await WebAssembly.instantiate(module, imports);
    const x = instance.exports;
    memory = x.memory;
    const start = Date.now() - 1;
    const millis = () => (Date.now() - start) >>> 0;
    x._initialize();
    x.vb_setup((Math.random() * 2 ** 32) >>> 0 || 1, millis());
    const inbox = x.vb_inbox();
    const room = x.vb_inbox_size();
    let broken = null;
    const guard = (fn) => {
      if (broken) return;
      try { fn(); } catch (e) { broken = e; console.warn('buddy:', e); }
    };
    const write = (text) => guard(() => {
      const data = encoder.encode(text);
      for (let o = 0; o < data.length;) {
        const n = Math.min(room, data.length - o);
        new Uint8Array(memory.buffer, inbox, n).set(data.subarray(o, o + n));
        const took = x.vb_write(n);
        x.vb_run(millis());
        if (!took) break;
        o += took;
      }
    });
    let leaseAt = 0;
    return {
      get broken() { return broken; },
      // lines from the Mac, each one JSON line
      feed(lines) {
        for (const l of lines) if (typeof l === 'string' && l.length < 8000) write(l.endsWith('\n') ? l : `${l}\n`);
      },
      // a frame, if 33 ms have passed; asks for frames (the mirror) every second
      run() {
        const now = Date.now();
        if (now - leaseAt > 1000) { leaseAt = now; write('{"cmd":"mirror","fps":30,"ms":3000}\n'); }
        guard(() => x.vb_run(millis()));
      },
    };
  }

  function pixels(fb) {
    const out = new Uint8Array(128 * 64);
    for (let page = 0; page < 8; page++) {
      for (let col = 0; col < 128; col++) {
        const b = fb[page * 128 + col];
        if (!b) continue;
        for (let bit = 0; bit < 8; bit++) if (b & (1 << bit)) out[(page * 8 + bit) * 128 + col] = 1;
      }
    }
    return out;
  }

  Blip.Buddy = { create, pixels };
})(typeof self !== 'undefined' ? self : globalThis);
