// What a redraw must not lose, checked inside the web app's own page, on its demo: where you had
// scrolled to, the button with the keyboard's focus, an open menu, a message you're writing.
// The body of an async function, run in the page by test/webkit.mjs (WebKit, as on iPhones) and by
// test/shots.mjs (Chromium). Returns [{ ok, what }].

const results = [];
const check = (ok, what) => results.push({ ok: Boolean(ok), what });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (sel) => document.querySelector(sel);
const button = (words, within = document) => [...(within?.querySelectorAll('button') || [])].find((b) => b.textContent.includes(words));
const card = (words) => [...document.querySelectorAll('article')].find((a) => a.textContent.includes(words));
async function until(fn, what) {
  for (let i = 0; i < 80; i++) { const v = fn(); if (v) return v; await sleep(100); }
  throw new Error(`timed out waiting for ${what}`);
}

// the demo's link, so its state can change as the Mac would change it
let link;
const demo = Blip.Link.demo;
Blip.Link.demo = (state) => (link = demo.call(Blip.Link, state));
const news = async (fn = (s) => { s.today.tools++; }) => { fn(link.state); link.onChange(); await sleep(250); };
const session = (id) => link.state.sessions.find((x) => x.id === id);
const css = (text) => { const el = document.createElement('style'); el.textContent = text; document.head.append(el); };

(await until(() => button('Look around first'), 'the pairing screen')).click();
await until(() => $('.bezel') && button('SQLite'), 'the demo, with the robot');
await sleep(400);

// a tap in a question, with the page scrolled past the robot
scrollTo(0, 400);
await sleep(250);
const top = button('SQLite').getBoundingClientRect().top;
button('SQLite').focus();
button('SQLite').click();
await sleep(400);
check(scrollY === 400 && Math.abs(button('SQLite').getBoundingClientRect().top - top) < 1, `a tap in a question leaves the page where it was (400, then ${scrollY})`);
check(button('SQLite').getAttribute('aria-checked') === 'true' && document.activeElement === button('SQLite'), 'and the option keeps the focus');
scrollTo(0, 700);
await sleep(250);
await news();
check(scrollY === 700, `news from the Mac leaves the page where it was (700, then ${scrollY})`);

// Allow keeps the focus in its own card, and never hands it to another request's Allow
await news((s) => { s.requests.push({ ...s.requests[0], id: 'other', command: 'make clean' }); });
button('Allow', card('npm run migrate')).focus();
await news();
check(document.activeElement === button('Allow', card('npm run migrate')), 'Allow keeps the focus');
await news((s) => { s.requests = s.requests.filter((r) => r.command !== 'npm run migrate -- --env staging'); });
check(card('make clean') && !document.activeElement.closest('article'), "once its request is gone, no other request's Allow gets it");

// an open menu
card('make clean').querySelector('[aria-label=More]').click();
await sleep(300);
const menu = $('dialog[open]');
await news();
check(menu?.isConnected && menu.open, 'an open menu stays open');
menu?.close();

// a conversation, read from the middle (made longer)
css('.msg { padding-bottom: 300px !important } .diff { width: 120px !important }');
location.hash = '#/s/demo/oled';
await until(() => $('.msg.claude'), 'the conversation');
await sleep(600);
scrollTo(0, Math.round((document.documentElement.scrollHeight - innerHeight) / 2));
await sleep(250);
const reading = scrollY;
await news(() => { session('oled').obj = 'screen.cpp'; });
check(reading > 100 && scrollY === reading, `a conversation stays where you were reading (${reading}, then ${scrollY})`);

// a diff, scrolled sideways
location.hash = '#/s/demo/oled/changes';
(await until(() => $('.frow'), 'the changes')).click();
const diff = await until(() => $('.diff'), 'a diff');
diff.scrollLeft = 40;
await news(() => { session('oled').files++; });
check($('.diff') !== diff && $('.diff').scrollLeft === 40, 'a diff stays scrolled sideways');

// a project's file, scrolled sideways and down: kept through news from the Mac
location.hash = '#/s/demo/oled/file/firmware/buddy/display.cpp';
const code = (await until(() => $('.fcode .ftext'), 'a file')).parentNode;
css('.fcode .ftext { padding-bottom: 1500px }');   // long enough to scroll down in
await sleep(250);
code.scrollLeft = 50;
scrollTo(0, 300);
await sleep(250);
const fileY = scrollY;
await news(() => { session('oled').files++; });
check($('.fcode') === code && code.scrollLeft === 50 && fileY > 100 && scrollY === fileY, `a file stays where you were reading (50 sideways, then ${$('.fcode')?.scrollLeft}; ${fileY} down, then ${scrollY})`);
document.head.lastChild.remove();

// back up a folder: where you were in it
location.hash = '#/s/demo/oled/files/firmware/buddy';
await until(() => $('.erow'), 'a folder');
css('.elist .erow { min-height: 400px }');   // tall enough to scroll in
await sleep(250);
scrollTo(0, 500);
await sleep(250);
const folderY = scrollY;
location.hash = '#/s/demo/oled/file/firmware/buddy/display.h';
await until(() => $('.fcode'), 'another file');
location.hash = '#/s/demo/oled/files/firmware/buddy';
await until(() => $('.erow'), 'the folder again');
await sleep(250);
check(folderY > 100 && scrollY === folderY, `back in a folder, where you were in it (${folderY}, then ${scrollY})`);
document.head.lastChild.remove();

// a message being written while the session finishes: the new composer waits
location.hash = '#/s/demo/oled';
const box = await until(() => $('.dock textarea'), 'the composer');
await sleep(300);
box.focus();
box.value = 'half a sentence';
box.dispatchEvent(new Event('input'));
box.setSelectionRange(4, 4);
await news(() => Object.assign(session('oled'), { status: 'idle', result: 'done', lastDuration: 1000 }));
check(document.activeElement === box && box.isConnected && box.selectionStart === 4, 'the message you are writing keeps the keyboard');
box.blur();
await sleep(400);
check($('.dock textarea') !== box && $('.dock textarea').value === 'half a sentence' && $('.dock .quick'), 'once you let go, the quick replies come, and the text is still there');

// a word typed in the search field, not searched for yet
location.hash = '#/search';
const field = await until(() => $('input[type=search]'), 'the search field');
await sleep(200);
field.focus();
field.value = 'cach';
field.dispatchEvent(new Event('input'));
field.blur();
await news();
check($('input[type=search]').value === 'cach', 'a word typed in the search field stays');

return results;
