// The virtual buddy: the buddy's own firmware, compiled to WebAssembly (buddy.wasm, built from
// firmware/sim/virtual.cpp by firmware/sim/wasm.sh), running inside the bridge. When no buddy is
// plugged in, the menu bar app and the control panel show its screen, so the faces and animations
// are the buddy's whether it is on the desk or not.
//
// The bridge drives it like the real one: it writes the same JSON lines, and the virtual buddy prints
// what the real one prints (its hello, acks, the screen mirror's frames) through `onLine`.
// It has no timer of its own: it runs when it is written to, and when the bridge calls run(), which
// it does 30 times a second while someone watches its screen and not at all otherwise.

import { readFile } from 'node:fs/promises';

export async function createVirtualBuddy({ file, onLine }) {
  const module = await WebAssembly.compile(await readFile(file));
  let memory = null;
  let pending = '';
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  const env = {
    serial_out(ptr, len) {
      pending += decoder.decode(new Uint8Array(memory.buffer, ptr, len));
      let nl;
      while ((nl = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, nl).trim();
        pending = pending.slice(nl + 1);
        if (line) onLine(line);
      }
    },
  };
  // The C library links a few WASI calls it never makes here (the firmware has no files and reads
  // the time from the bridge): answer them without touching anything.
  const wasi = {
    clock_time_get(_id, _precision, out) {
      new DataView(memory.buffer).setBigUint64(out, BigInt(Date.now()) * 1_000_000n, true);
      return 0;
    },
    fd_write: () => 8,   // EBADF
    fd_seek: () => 8,
    fd_close: () => 8,
  };
  const imports = { env, wasi_snapshot_preview1: new Proxy(wasi, { get: (t, k) => t[k] ?? (() => 52) }) };  // ENOSYS
  const instance = await WebAssembly.instantiate(module, imports);
  const x = instance.exports;
  memory = x.memory;

  // millis(): time since the bridge started, as the device counts from its boot
  const start = Date.now() - 1;
  const millis = () => (Date.now() - start) >>> 0;

  x._initialize();  // C++ constructors
  x.vb_setup((Math.random() * 2 ** 32) >>> 0 || 1, millis());

  const inbox = x.vb_inbox();
  const room = x.vb_inbox_size();
  let broken = null;

  // A trap (a bug in the firmware) stops the virtual buddy for good rather than taking the bridge down.
  const guard = (fn) => {
    if (broken) return;
    try { fn(); } catch (e) { broken = e; throw e; }
  };

  return {
    get broken() { return broken; },

    /** Hand it what the bridge sends the buddy: one or more newline-terminated JSON lines. */
    write(text) {
      guard(() => {
        const data = encoder.encode(text);
        for (let o = 0; o < data.length;) {
          const n = Math.min(room, data.length - o);
          new Uint8Array(memory.buffer, inbox, n).set(data.subarray(o, o + n));
          const took = x.vb_write(n);
          x.vb_run(millis());  // read it
          if (!took) break;
          o += took;
        }
      });
    },

    /** Let it run: it draws a frame if 33 ms have passed since the last one. */
    run() {
      guard(() => x.vb_run(millis()));
    },
  };
}
