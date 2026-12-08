// What the web app keeps on the phone, in IndexedDB: the paired Macs and a few settings. The page
// and the service worker share it (the worker opens notifications and answers them with it).
//
//   macs   one record per Mac: { id, name, relay, roomSecret, macKey, pub, priv, addedAt }. `priv` is
//          this phone's key for that Mac, a CryptoKey made non-extractable (e2e.js newKey): scripts
//          can use it, and nothing can read it out, not even this app.
//   kv     prefs ({ confirmAll }), pushOn, deviceName
//
// A classic script; it adds Blip.store.

(function (root) {
  'use strict';
  const Blip = root.Blip || (root.Blip = {});
  let opening = null;

  function db() {
    opening ??= new Promise((resolve, reject) => {
      const req = root.indexedDB.open('blip', 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('macs')) d.createObjectStore('macs', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      };
      req.onsuccess = () => {
        const d = req.result;
        d.onversionchange = () => { d.close(); opening = null; };
        resolve(d);
      };
      req.onerror = () => { opening = null; reject(req.error); };
      req.onblocked = () => { opening = null; reject(new Error('the database is busy in another window')); };
    });
    return opening;
  }

  async function run(name, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(name, mode);
      const r = fn(t.objectStore(name));
      t.oncomplete = () => resolve(r ? r.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('aborted'));
    });
  }

  Blip.store = {
    macs: async () => (await run('macs', 'readonly', (s) => s.getAll())) || [],
    putMac: (m) => run('macs', 'readwrite', (s) => s.put(m)),
    deleteMac: (id) => run('macs', 'readwrite', (s) => s.delete(id)),
    get: (k) => run('kv', 'readonly', (s) => s.get(k)),
    set: (k, v) => run('kv', 'readwrite', (s) => s.put(v, k)),
  };
})(typeof self !== 'undefined' ? self : globalThis);
