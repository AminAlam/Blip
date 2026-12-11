// Blip's service worker: notifications, and starting without a network.
//
//   push                 the relay sends {"x": <sealed>} by Web Push (encrypted for this browser on
//                        the way, RFC 8291). The seal is the Mac's (bridge/e2e.js sealPush): only this
//                        phone's key for that Mac opens it, so the push service and the relay see
//                        neither the request nor its kind. The notification is made from what's inside.
//                        A request nobody answers for 15 minutes is pushed once more, with a line
//                        from Blip after the request ("still").
//                        Also, for the web app only: a long task finished (kind "done", with your quick
//                        replies as buttons where the browser has them), plan usage at 90 % ("usage"),
//                        the morning summary ("digest"), and a request answered elsewhere ("settled":
//                        its notification says so, with no buttons).
//   notificationclick    opens the session; Allow or Deny (where the browser has buttons, for a short
//                        safe command that fits on one line), or a quick reply,
//                        connects to the Mac from here, answers, and lets go
//   fetch                the app's own files: the network first, the last copy when offline. And
//                        POST /share: what another app shares to Blip (Android), kept for the page
//
// It loads the same core as the page (core/*.js).

importScripts('/core/e2e.js', '/core/link.js', '/core/store.js');

const CACHE = 'blip-app';
const SHELL = ['/', '/app.css', '/app.js', '/chat.js', '/core/e2e.js', '/core/link.js', '/core/store.js', '/core/demo.js', '/core/buddy.js',
  '/buddy.wasm', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png'];
const ICON = '/icons/icon-192.png';
const BADGE = '/icons/badge-96.png';
const SHORT = 40;  // the longest command a notification offers Allow for, in characters

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Shared from another app: keep it for the page (store.js), then open the app
async function shared(req) {
  try {
    const form = await req.formData();
    const str = (k) => String(form.get(k) || '').slice(0, 4000);
    const f = form.get('photo');
    const file = f && typeof f === 'object' && f.size > 0 && f.size < 30 * 1024 * 1024 && /^image\//.test(f.type) ? f : null;
    await Blip.store.set('shared', { title: str('title'), text: str('text'), url: str('url'), file, at: Date.now() });
    for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ t: 'shared' });
  } catch { /* nothing to keep */ }
  return Response.redirect('/#/', 303);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share') return e.respondWith(shared(req));
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/v1/') || url.pathname === '/health') return;
  e.respondWith((async () => {
    try {
      const res = await Promise.race([fetch(req), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 6000))]);
      // a page is kept only as the start page: a visit to /app.js mustn't become the offline app
      const keep = req.mode === 'navigate' ? (url.pathname === '/' || url.pathname === '/index.html') : true;
      if (keep && res.ok && !res.redirected && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? '/' : req, copy)).catch(() => {});
      }
      return res;
    } catch {
      const hit = await caches.match(req.mode === 'navigate' ? '/' : req, { ignoreSearch: true });
      return hit || Response.error();
    }
  })());
});

// ---------------------------------------------------------------- notifications

// Which Mac sealed it, and what it says: each paired Mac's key is tried in turn
async function openSealed(x) {
  for (const m of await Blip.store.macs().catch(() => [])) {
    try {
      const key = await Blip.e2e.pushKey({ priv: m.priv, pub: m.pub }, Blip.e2e.unb64u(m.macKey));
      return { mac: m, content: await Blip.e2e.openPush(key, x) };
    } catch { /* not this one */ }
  }
  return null;
}

async function badge() {
  try {
    const n = (await self.registration.getNotifications()).filter((x) => x.tag?.startsWith('r:') && x.data?.kind !== 'settled').length;
    if (self.navigator.setAppBadge) await (n ? self.navigator.setAppBadge(n) : self.navigator.clearAppBadge());
  } catch { /* no badges here */ }
}

self.addEventListener('push', (e) => e.waitUntil((async () => {
  let x = '';
  try { x = String(e.data?.json()?.x || ''); } catch { /* not ours */ }
  const opened = x ? await openSealed(x) : null;
  const shown = await self.clients.matchAll({ type: 'window' });
  const looking = shown.some((c) => c.visibilityState === 'visible');
  // a push must always show something (browsers stop delivering to apps that don't)
  if (!opened || opened.content?.v !== 2) {
    return self.registration.showNotification('Blip', { body: 'A session needs you', tag: 'blip', icon: ICON, badge: BADGE });
  }
  const { mac, content: c } = opened;
  if (c.kind === 'done' || c.kind === 'usage' || c.kind === 'digest') return note(mac, c, looking);
  if (c.kind === 'settled') return settled(mac, c);
  // settled before its own push came (pushes can arrive out of order): it stays settled
  if ((await settledIds()).includes(c.id)) return settled(mac, { ...c, body: 'Answered at your Mac.' });
  const late = Number(c.exp) < Date.now();
  const prefs = (await Blip.store.get('prefs').catch(() => null)) || {};
  const many = (await Blip.store.macs().catch(() => [])).length > 1;
  const options = {
    body: late ? `${c.body}\n(answered since, or it waited too long)` : String(c.body || ''),
    tag: `r:${c.id}`,   // a reminder has the first one's tag, so it takes its place
    icon: ICON,
    badge: BADGE,
    timestamp: Date.now(),
    silent: looking,
    data: { mac: mac.id, id: c.id, session: c.session, kind: c.kind, exp: c.exp },
  };
  // Still nobody: the reminder (remote.js, remind). What is asked comes first, Blip's line after it,
  // and it makes a sound again (Android replaces a notification quietly unless told to)
  if (c.still && !late) {
    options.body += `\n${c.still}`;
    options.renotify = !looking;
  }
  // Allow from the notification only when it shows the whole thing and it isn't risky (the Mac
  // decides `quick`), and not when you asked to confirm every approval. Stricter than the iPhone
  // app's: Android's pop-up and the desktop browsers show the buttons next to a message cut to a
  // line or two, so the command must fit on one short line.
  const body = String(c.body || '');
  const short = body.length <= SHORT && !body.includes('\n');
  // and never while Blip locks with a passkey: then it's answered in the app, after Face ID
  const canAct = !late && c.kind === 'permission' && c.quick === true && !c.risky && short && !prefs.confirmAll && !prefs.lock;
  if (canAct && self.Notification && 'actions' in self.Notification.prototype) {
    options.actions = [{ action: 'deny', title: 'Deny' }, { action: 'allow', title: 'Allow' }];
  }
  await self.registration.showNotification(many && c.mac ? `${c.title} · ${c.mac}` : String(c.title || 'Blip'), options);
  await badge();
})()));

// A request answered elsewhere (at the Mac, on another phone) or that the phone can't answer any
// more: its notification says so, quietly and with no buttons, and the app closes it when it next
// opens. A push must show something, so one that was already swiped away is shown and closed.
async function settled(mac, c) {
  const tag = `r:${c.id}`;
  const before = await self.registration.getNotifications({ tag }).catch(() => []);
  const ids = await settledIds();
  if (!ids.includes(c.id)) await Blip.store.set('settled', [...ids, c.id].slice(-50)).catch(() => {});
  const many = (await Blip.store.macs().catch(() => [])).length > 1;
  await self.registration.showNotification(many && c.mac ? `${c.title} · ${c.mac}` : String(c.title || 'Blip'), {
    body: String(c.body || 'Answered.'), tag, icon: ICON, badge: BADGE, silent: true, timestamp: Date.now(),
    data: { mac: mac.id, id: c.id, session: c.session, kind: 'settled', exp: c.exp },
  });
  if (!before.length) for (const n of await self.registration.getNotifications({ tag }).catch(() => [])) n.close();
  await badge();
}
const settledIds = async () => {
  const v = await Blip.store.get('settled').catch(() => null);
  return Array.isArray(v) ? v : [];
};

// What isn't a request: a task finished, the plan's usage, the morning summary
async function note(mac, c, looking) {
  const many = (await Blip.store.macs().catch(() => [])).length > 1;
  const options = {
    body: String(c.body || ''),
    tag: c.kind === 'done' ? `d:${c.session}` : c.kind,
    icon: ICON,
    badge: BADGE,
    timestamp: Date.now(),
    silent: looking,
    data: { mac: mac.id, id: c.id, session: c.session, kind: c.kind, exp: c.exp, replies: Array.isArray(c.replies) ? c.replies.map(String).slice(0, 3) : [] },
  };
  const max = self.Notification?.maxActions ?? 2;
  const prefs = (await Blip.store.get('prefs').catch(() => null)) || {};
  if (prefs.lock) options.data.replies = [];   // locked: replies are written in the app
  if (c.kind === 'done' && options.data.replies.length && self.Notification && 'actions' in self.Notification.prototype) {
    options.actions = options.data.replies.slice(0, max).map((r, i) => ({ action: `q${i}`, title: r.slice(0, 30) }));
  }
  const late = Number(c.exp) < Date.now();
  if (late) { options.silent = true; delete options.actions; }
  await self.registration.showNotification(many && c.mac ? `${c.title} · ${c.mac}` : String(c.title || 'Blip'), options);
  // the phone was off for hours: "the plan is at 90%" from then is no news. A push must show
  // something, so it's shown and closed.
  if (late) for (const n of await self.registration.getNotifications({ tag: options.tag }).catch(() => [])) n.close();
}

// Connect as this phone, ask, let go: answering from a notification. true, false (couldn't), or
// 'gone' (the Mac says that request isn't waiting any more)
async function viaMac(macId, body) {
  const m = (await Blip.store.macs().catch(() => [])).find((x) => x.id === macId);
  if (!m) return false;
  const name = (await Blip.store.get('deviceName').catch(() => '')) || 'Phone';
  // no push in the hello: the Mac keeps the subscription it has
  const link = new Blip.Link({ pairing: m, key: { priv: m.priv, pub: m.pub }, deviceName: name });
  link.open();
  try {
    if (!(await link.ready(15000))) return false;
    await link.ask(body);
    return true;
  } catch (e) {
    return e?.gone ? 'gone' : false;
  } finally {
    link.close();
  }
}

// Allow or Deny from the notification
async function answer(d, allow) {
  if (!d.mac || !d.id) return false;
  if (Number(d.exp) < Date.now()) return 'gone';
  return viaMac(d.mac, allow ? { t: 'decide', id: d.id, behavior: 'allow' } : { t: 'decide', id: d.id, behavior: 'deny', message: 'Denied from the phone.' });
}

self.addEventListener('notificationclick', (e) => {
  const n = e.notification;
  const d = n.data || {};
  n.close();
  e.waitUntil((async () => {
    // locked since the notification came: its buttons only open the app
    const locked = Boolean(((await Blip.store.get('prefs').catch(() => null)) || {}).lock);
    // a quick reply to a finished task
    const q = /^q(\d)$/.exec(locked ? '' : e.action || '');
    if (q && d.kind === 'done' && d.session && Number(d.exp) > Date.now()) {
      const text = d.replies?.[Number(q[1])];
      if (text && (await viaMac(d.mac, { t: 'prompt', session: d.session, text })) !== true) {
        await self.registration.showNotification("Blip couldn't send it", { body: 'Open Blip to write to it there.', tag: `d:${d.session}`, icon: ICON, badge: BADGE, data: { ...d, replies: [] } });
      }
      return;
    }
    if (!locked && (e.action === 'allow' || e.action === 'deny') && d.id) {
      const done = await answer(d, e.action === 'allow');
      if (done === 'gone') {
        // hours may have passed: answered already, run out, or the bridge has started again since
        await self.registration.showNotification('Not waiting any more', {
          body: 'Nothing was sent: the phone can no longer answer this one. If Claude is still asking, answer it at your Mac.',
          tag: `r:${d.id}`, icon: ICON, badge: BADGE, silent: true, data: { ...d, kind: 'settled' },
        });
      } else if (!done) {
        await self.registration.showNotification("Blip couldn't answer", {
          body: 'Open Blip to answer it there.', tag: `r:${d.id}`, icon: ICON, badge: BADGE, data: d,
        });
      }
      return badge();
    }
    const url = d.kind === 'digest' ? '/#/digest' : d.mac && d.session ? `/#/s/${encodeURIComponent(d.mac)}/${encodeURIComponent(d.session)}` : '/#/';
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.length) {
      const w = wins[0];
      await w.focus().catch(() => {});
      w.postMessage({ t: 'open', url });
    } else {
      await self.clients.openWindow(url);
    }
    await badge();
  })());
});

self.addEventListener('notificationclose', (e) => e.waitUntil(badge()));

// The browser renewed the subscription: tell each Mac now if it's awake (the app does it again
// every time it connects)
self.addEventListener('pushsubscriptionchange', (e) => e.waitUntil((async () => {
  let sub = e.newSubscription;
  if (!sub) {
    const key = e.oldSubscription?.options?.applicationServerKey
      || Blip.e2e.unb64u((await (await fetch('/v1/vapid')).json()).key);
    sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  }
  const push = Blip.Link.webPush(sub);
  const name = (await Blip.store.get('deviceName').catch(() => '')) || 'Phone';
  await Promise.all((await Blip.store.macs().catch(() => [])).map(async (m) => {
    const link = new Blip.Link({ pairing: m, key: { priv: m.priv, pub: m.pub }, deviceName: name, push });
    link.open();
    try { await link.ready(10000); } finally { setTimeout(() => link.close(), 1000); }
  }));
})()));
