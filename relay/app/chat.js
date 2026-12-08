// A session's conversation on the phone: your messages, Claude's replies, its thinking (folded), and
// each tool call as a card with what it did and what came back. The Mac sends it from the session's
// transcript (bridge/conversation.js), a page at a time and then live, with secrets blanked; the
// phone keeps it in memory only, while the app is open.
//
// Built from text nodes like the rest of the app: the Markdown below makes elements, never HTML.
// A classic script: Blip.makeChat(helpers) gives app.js its chat views.

(function (root) {
  'use strict';
  const Blip = root.Blip || (root.Blip = {});

  Blip.makeChat = function makeChat({ h, icon, toast, elapsed }) {
    const chats = new Map();   // "<mac>/<session>" -> chat
    const VERB = { run: 'Ran', read: 'Read', find: 'Searched', web: 'Looked up', agent: 'Subagent', todo: 'Tasks', ask: 'Asked you', plan: 'Plan', mcp: 'Used' };
    const ICON = { run: 'terminal', edit: 'pencil', read: 'doc', find: 'search', web: 'globe', agent: 'people', todo: 'list', ask: 'note', plan: 'list', mcp: 'seal', other: 'seal' };
    const nearBottom = () => innerHeight + scrollY >= document.documentElement.scrollHeight - 160;
    const clock = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');

    // ---------------------------------------------------------------- Markdown, as elements

    // **bold**, *italic*, `code`, [links](https://…) inside a line
    function inline(text) {
      const out = [];
      const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(\[[^\]\n]{1,300}\]\((https?:\/\/[^\s()]{1,800})\))|(\*[^*\s\n][^*\n]*\*)|(_[^_\s\n][^_\n]*_(?![A-Za-z0-9]))/g;
      let at = 0;
      let m;
      while ((m = re.exec(text))) {
        if (m.index > at) out.push(text.slice(at, m.index));
        const t = m[0];
        if (m[1]) out.push(h('code', {}, t.slice(1, -1)));
        else if (m[2] || m[3]) out.push(h('strong', {}, inline(t.slice(2, -2))));
        else if (m[4]) out.push(h('a', { href: m[5], target: '_blank', rel: 'noopener noreferrer' }, t.slice(1, t.indexOf(']('))));
        else out.push(h('em', {}, inline(t.slice(1, -1))));
        at = m.index + t.length;
      }
      if (at < text.length) out.push(text.slice(at));
      return out;
    }

    function md(text) {
      const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
      const out = [];
      let para = [];
      let list = null;
      const flush = () => {
        if (para.length) out.push(h('p', {}, para.map((l, i) => [i ? h('br') : null, inline(l)])));
        para = [];
      };
      const endList = () => { if (list) out.push(list.el); list = null; };
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/.exec(line);
        if (fence) {
          flush(); endList();
          const body = [];
          for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
          out.push(h('pre', { class: 'code' }, body.join('\n')));
          continue;
        }
        if (!line.trim()) { flush(); endList(); continue; }
        const head = /^(#{1,6})\s+(.*)$/.exec(line);
        if (head) { flush(); endList(); out.push(h(head[1].length <= 2 ? 'h4' : 'h5', {}, inline(head[2]))); continue; }
        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); endList(); out.push(h('hr')); continue; }
        if (/^\s*\|.*\|\s*$/.test(line)) {
          flush(); endList();
          const rows = [];
          for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) {
            if (/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) continue;
            rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
          }
          i--;
          out.push(h('div', { class: 'table' }, h('table', {}, rows.map((r, ri) => h('tr', {}, r.map((c) => h(ri ? 'td' : 'th', {}, inline(c))))))));
          continue;
        }
        const quote = /^\s*>\s?(.*)$/.exec(line);
        if (quote) { flush(); endList(); out.push(h('blockquote', {}, inline(quote[1]))); continue; }
        const item = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
        if (item) {
          flush();
          const ordered = /\d/.test(item[2]);
          if (!list || list.ordered !== ordered) {
            endList();
            list = { ordered, el: h(ordered ? 'ol' : 'ul', ordered && parseInt(item[2], 10) > 1 ? { start: parseInt(item[2], 10) } : {}) };
          }
          const li = h('li', {}, inline(item[3].replace(/^\[( |x)\]\s+/i, (_m, x) => (x === ' ' ? '☐ ' : '☑ '))));
          if (item[1].length >= 2) li.className = 'sub';
          list.el.append(li);
          continue;
        }
        if (list && /^\s{2,}\S/.test(line)) { list.el.lastChild?.append(' ', ...inline(line.trim())); continue; }
        endList();
        para.push(line);
      }
      flush(); endList();
      return out;
    }

    // ---------------------------------------------------------------- one item

    function speak(text) {
      const synth = root.speechSynthesis;
      if (!synth) return toast("This browser can't read aloud.");
      if (synth.speaking) { synth.cancel(); return; }
      // voices on this phone only: some browsers' network voices send the text to a server
      const voices = synth.getVoices().filter((v) => v.localService);
      const lang = (navigator.language || 'en').slice(0, 2);
      const u = new SpeechSynthesisUtterance(text.replace(/```[\s\S]*?```/g, ' (code) ').replace(/[`*_#>|]/g, '').slice(0, 4000));
      const v = voices.find((x) => x.lang?.startsWith(lang) && x.default) || voices.find((x) => x.lang?.startsWith(lang)) || voices[0];
      if (!v) return toast('No voice on this phone to read with.');
      u.voice = v;
      synth.speak(u);
    }

    function copy(text) {
      navigator.clipboard?.writeText(text).then(() => toast('Copied'), () => toast("Couldn't copy"));
    }

    // "Show all": the whole item, from the Mac
    function showAll(chat, it, kind, into, btn) {
      btn.disabled = true;
      chat.link.full(chat.session, it.id, kind).then((r) => {
        if (r.edits) into.replaceChildren(...r.edits.map((e) => editView(e)));
        else if (kind === 'text' && it.k === 'claude') { into.replaceChildren(...md(r.text)); it.text = r.text; }
        else into.replaceChildren(r.text);
        btn.remove();
        if (r.cut) into.append(h('div', { class: 'tiny faint' }, 'Still cut: it is very long.'));
      }).catch((e) => { btn.disabled = false; toast(e.message || String(e)); });
    }

    const more = (fn) => h('button', { class: 'link small', onclick: (e) => { e.stopPropagation(); fn(e.currentTarget); } }, 'Show all');

    function editView(e) {
      const lines = [];
      for (const l of String(e.old || '').split('\n')) if (e.old) lines.push(h('div', { class: 'del' }, `- ${l}`));
      for (const l of String(e.new || '').split('\n')) lines.push(h('div', { class: 'add' }, `+ ${l}`));
      return h('pre', { class: 'diff' }, lines);
    }

    function youEl(chat, it) {
      const from = it.from && !/^phone$/i.test(it.from) ? `from ${it.from}` : it.from ? 'from your phone' : '';
      return h('div', { class: 'msg you' }, h('div', { class: 'bubble' }, it.text, it.cut ? ' …' : ''),
        h('div', { class: 'meta tiny faint' }, from ? `${from} · ` : '', clock(it.at)));
    }

    function claudeEl(chat, it) {
      const body = h('div', { class: 'md' }, md(it.text));
      return h('div', { class: 'msg claude' }, body,
        h('div', { class: 'meta tiny faint' },
          clock(it.at),
          it.cut ? more((b) => showAll(chat, it, 'text', body, b)) : null,
          h('button', { class: 'iconbtn mini', 'aria-label': 'Read aloud', onclick: () => speak(it.text) }, icon('speaker')),
          h('button', { class: 'iconbtn mini', 'aria-label': 'Copy', onclick: () => copy(it.text) }, icon('copy'))));
    }

    function thinkEl(chat, it) {
      const body = h('div', { class: 'think-text' }, it.text);
      return h('details', { class: 'think' }, h('summary', {}, icon('sparkles'), 'Thinking'), body,
        it.cut ? more((b) => showAll(chat, it, 'text', body, b)) : null);
    }

    function toolTitle(it) {
      if (it.kind === 'edit') {
        const adds = it.edits ? it.edits.reduce((n, e) => n + (e.new ? e.new.split('\n').length : 0), 0) : it.lines || 0;
        const dels = it.edits ? it.edits.reduce((n, e) => n + (e.old ? e.old.split('\n').length : 0), 0) : 0;
        return [it.name === 'Write' ? 'Wrote ' : 'Edited ', h('b', {}, (it.file || it.title || '').split('/').pop()),
          h('span', { class: 'num add-n' }, ` +${adds}`), dels ? h('span', { class: 'num del-n' }, ` −${dels}`) : null];
      }
      if (it.kind === 'other' || it.kind === 'mcp') return [h('b', {}, it.title || it.name)];
      return [`${VERB[it.kind] || it.name} `, h('span', { class: 'what' }, it.title || '')];
    }

    function toolBody(chat, it) {
      const parts = [];
      if (it.cmd) parts.push(h('pre', { class: 'code' }, it.bg ? `${it.cmd}  (in the background)` : it.cmd));
      if (it.edits) parts.push(...it.edits.map((e) => editView(e)));
      if (it.kind === 'edit' && it.file) parts.unshift(h('div', { class: 'tiny dim clip' }, it.file));
      if (it.text && !it.edits) parts.push(it.kind === 'plan' ? h('div', { class: 'md' }, md(it.text)) : h('pre', { class: 'code' }, it.text));
      if (it.todos) parts.push(h('ul', { class: 'todos' }, it.todos.map((t) => h('li', { class: t.st }, t.st === 'completed' ? '☑ ' : t.st === 'in_progress' ? '▸ ' : '☐ ', t.text))));
      if (it.questions) parts.push(h('ul', {}, it.questions.map((q) => h('li', {}, q))));
      if (it.args) parts.push(h('pre', { class: 'code' }, it.args));
      if (it.agent) parts.unshift(h('div', { class: 'tiny dim' }, `Agent: ${it.agent}`));
      const inner = h('div', { class: 'tool-in' }, parts);
      const out = [inner];
      if (it.cut) out.push(more((b) => showAll(chat, it, 'tool', inner, b)));
      return out;
    }

    function resultEl(chat, r) {
      if (!r.text && !r.size) return h('div', { class: 'tiny faint' }, r.err ? 'Failed, with no output.' : 'No output.');
      const pre = h('pre', { class: `code out${r.err ? ' err' : ''}` }, r.text);
      return h('div', { class: 'result' }, pre, r.cut ? more((b) => showAll(chat, r, 'result', pre, b)) : null);
    }

    function toolEl(chat, it) {
      const res = chat.results.get(it.id);
      const card = h('div', { class: `tool ${it.kind}${res?.err ? ' failed' : ''}${res ? '' : ' running'}` });
      const head = h('button', { class: 'tool-head', 'aria-expanded': 'false' },
        icon(ICON[it.kind] || 'seal'), h('span', { class: 'grow clip' }, toolTitle(it)),
        res?.err ? icon('warn', 'icon bad') : res ? null : h('span', { class: 'spin', 'aria-label': 'running' }), icon('down', 'icon turn'));
      const body = h('div', { class: 'tool-body', hidden: true });
      let built = false;
      head.addEventListener('click', () => {
        const open = body.hidden;
        if (open && !built) {
          built = true;
          body.append(...toolBody(chat, it));
          const r = chat.results.get(it.id);
          if (r) body.append(resultEl(chat, r));
        }
        body.hidden = !open;
        head.setAttribute('aria-expanded', String(open));
        card.classList.toggle('open', open);
      });
      card.append(head, body);
      card._item = it;
      card._body = body;
      card._built = () => built;
      return card;
    }

    // A tool's output came: mark its card, and show it there if the card is open
    function attach(chat, r) {
      chat.results.set(r.id, r);
      const card = chat.toolEls.get(r.id);
      if (!card) return;
      card.classList.remove('running');
      card.querySelector('.spin')?.remove();
      if (r.err) { card.classList.add('failed'); card.querySelector('.tool-head .grow')?.after(icon('warn', 'icon bad')); }
      if (card._built()) card._body.append(resultEl(chat, r));
    }

    function itemEl(chat, it) {
      switch (it.k) {
        case 'you': return youEl(chat, it);
        case 'claude': return claudeEl(chat, it);
        case 'think': return thinkEl(chat, it);
        case 'tool': { const el = toolEl(chat, it); chat.toolEls.set(it.id, el); return el; }
        case 'note': return h('div', { class: 'cnote tiny' }, it.text);
        default: return null;
      }
    }

    // ---------------------------------------------------------------- a conversation

    function chatFor(link, session) {
      const key = `${link.id}/${session}`;
      let c = chats.get(key);
      if (c && c.link !== link) { chats.delete(key); c = null; }
      if (c) return c;
      c = {
        key, link, session, seen: new Set(), results: new Map(), toolEls: new Map(), pending: [],
        from: null, to: null, older: true, loading: false, error: '', started: false, lastDay: '',
      };
      c.top = h('div', { class: 'chat-top' });
      c.list = h('div', { class: 'msgs' });
      c.el = h('div', { class: 'chat' }, c.top, c.list);
      chats.set(key, c);
      return c;
    }

    // New items, at the end (live) or at the start (an older page)
    function put(chat, items, { older = false } = {}) {
      const els = [];
      for (const it of items) {
        if (!it || typeof it !== 'object' || !it.k) continue;
        const k = `${it.k}:${it.id}`;
        if (chat.seen.has(k)) continue;
        chat.seen.add(k);
        if (it.k === 'result') { attach(chat, it); continue; }
        // your message, written here: it reached Claude
        if (it.k === 'you' && !older) {
          const p = chat.pending.find((x) => x.text.trim() === String(it.text || '').trim()) || (it.from ? chat.pending[0] : null);
          if (p) { p.el.remove(); chat.pending = chat.pending.filter((x) => x !== p); }
        }
        const el = itemEl(chat, it);
        if (el) els.push(el);
      }
      if (!els.length) return;
      if (older) chat.list.prepend(...els);
      else {
        const first = chat.pending[0]?.el;
        if (first && first.parentNode === chat.list) first.before(...els); else chat.list.append(...els);
      }
    }

    function setTop(chat) {
      const kids = [];
      if (chat.error) kids.push(h('div', { class: 'error' }, icon('warn'), h('span', {}, chat.error)));
      if (chat.loading) kids.push(h('div', { class: 'tiny faint center' }, 'Loading…'));
      else if (chat.older && chat.started) kids.push(h('button', { class: 'link small center', onclick: () => loadOlder(chat) }, 'Earlier messages'));
      else if (chat.started && !chat.older) kids.push(h('div', { class: 'tiny faint center' }, 'The start of the conversation'));
      chat.top.replaceChildren(...kids);
    }

    async function loadOlder(chat) {
      if (chat.loading || !chat.older || chat.from === null) return;
      chat.loading = true;
      setTop(chat);
      const before = document.documentElement.scrollHeight;
      try {
        const r = await chat.link.history(chat.session, chat.from);
        chat.from = r.from;
        chat.older = r.from > 0;
        put(chat, r.items || [], { older: true });
        chat.error = '';
      } catch (e) {
        chat.error = e.message || String(e);
      }
      chat.loading = false;
      setTop(chat);
      // keep what you were looking at in place
      scrollBy(0, document.documentElement.scrollHeight - before);
    }

    // Opens the conversation: the newest page the first time, then live
    async function open(chat) {
      const link = chat.link;
      // not connected yet, or the first page failed: try again once the link is ready
      chat.offReady?.();
      chat.offReady = link.on('ready', () => { if (!chat.started && !chat.opening) open(chat); });
      if (chat.opening) return;
      chat.opening = true;
      try {
        if (!chat.started) {
          chat.loading = true;
          setTop(chat);
          const r = await link.history(chat.session);
          chat.from = r.from;
          chat.to = r.to;
          chat.older = r.from > 0;
          chat.started = true;
          chat.loading = false;
          chat.error = '';
          put(chat, r.items || []);
          setTop(chat);
          requestAnimationFrame(() => scrollTo(0, document.documentElement.scrollHeight));
        }
        chat.off?.();
        chat.off = link.on('chat', (m) => {
          if (m.session !== chat.session) return;
          if (Number.isInteger(m.to)) chat.to = m.to;
          if (m.reset) { reset(chat); open(chat); return; }
          const stick = nearBottom();
          put(chat, m.items || []);
          if (stick) requestAnimationFrame(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' }));
        });
        await link.watch(chat.session, chat.to ?? 0).catch(() => {});
      } catch (e) {
        chat.loading = false;
        chat.error = e.message || String(e);
        setTop(chat);
      } finally {
        chat.opening = false;
      }
    }

    function reset(chat) {
      chat.seen.clear(); chat.results.clear(); chat.toolEls.clear();
      chat.list.replaceChildren(...chat.pending.map((p) => p.el));
      Object.assign(chat, { from: null, to: null, older: true, started: false });
    }

    function close(chat) {
      chat.off?.();
      chat.offReady?.();
      chat.off = null;
      chat.offReady = null;
      chat.link.unwatch();
    }

    // What you sent, until it shows up in the conversation: sending, then with the Mac, then read
    function echo(chat, text) {
      const state = h('span', {}, 'Sending…');
      const el = h('div', { class: 'msg you pending' }, h('div', { class: 'bubble' }, text), h('div', { class: 'meta tiny faint' }, state));
      const p = { text, el, state };
      chat.pending.push(p);
      chat.list.append(el);
      requestAnimationFrame(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' }));
      return {
        sent() { state.textContent = 'With the Mac · waiting for Claude to read it'; },
        failed(msg) { el.classList.add('failed'); state.textContent = `Not sent: ${msg}`; setTimeout(() => { el.remove(); chat.pending = chat.pending.filter((x) => x !== p); }, 6000); },
      };
    }

    // Live line at the end: what the session is doing right now
    function liveLine(x, link) {
      if (!x) return null;
      if (x.status === 'busy') return h('div', { class: 'live' }, h('span', { class: 'typing' }, h('i'), h('i'), h('i')),
        h('span', { class: 'clip' }, x.verb ? `${x.verb}${x.obj ? ` ${x.obj}` : ''}` : 'Working'), h('span', { class: 'faint num' }, elapsed(link.macTime() - x.since)));
      return null;
    }

    return { chatFor, open, close, echo, liveLine, md, forget: () => { for (const c of chats.values()) c.off?.(); chats.clear(); } };
  };
})(typeof self !== 'undefined' ? self : globalThis);
