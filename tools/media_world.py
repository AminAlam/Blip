#!/usr/bin/env python3
"""The world the README's story happens in (tools/media_story.py): everything Blip is made of, running
for real on this Mac, with pretend Claude Code sessions in the middle.

  - a throwaway bridge (port 7451, no hardware, its own HOME) and a relay under `wrangler dev` (7452)
  - the Mac's popover, rendered offscreen by its own views (tools/media_app.swift)
  - the phone: the web app, served by that relay, in an offscreen WebKit (tools/media_phone.swift),
    paired with the bridge through its own pairing screen
  - a push service (tools/media_push.mjs, 7453) that receives the phone's notifications
  - the sessions: an entry in Claude Code's list, an inbox, a transcript, and the hooks Claude Code
    would run. Their questions wait on /hook/permission as real ones do, so it is the answer from the
    phone that lets them go on.

All of them share a clock that can be moved (World.skip), so half an hour can pass in no time.
Nothing here touches the bridge on 7337, a buddy, or your ~/.claude.
"""
import ctypes
import json
import mmap
import os
import queue
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import media_app as ma  # noqa: E402

WORK = os.path.join(ROOT, "build", "media", "story")
PORT, RELAY, PUSH, INSPECTOR = 7451, 7452, 7453, 7454


def hold_path():
    """Where Claude Code's hook asks for an answer from a phone: the address install-hooks.js writes down,
    which says how long it waits (bridge/waits.js), from the version that can hold it for longer."""
    waits = os.path.join(ROOT, "bridge", "waits.js")
    if not os.path.exists(waits):
        return "/hook/permission"
    return subprocess.run(["node", "--input-type=module", "-e", f"console.log((await import({json.dumps('file://' + waits)})).waitPath)"],
                          check=True, capture_output=True, text=True).stdout.strip()


HOLD = hold_path()

# The bridge's side of the movable clock (the app's is tools/media_clock.c, the phone's is in
# tools/media_phone.swift): the shift is read from the file when the process gets SIGUSR2. Its timers
# move with it: one that comes due in the time skipped goes off, so what the bridge does after ten
# minutes, or an hour, it does here too. And where it picks one of a few lines at random (Blip's words
# on a reminder), it is always the last of them, so every recording has the same one.
PRELOAD = """
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
const pick = crypto.randomInt;
crypto.randomInt = (...a) => (a.length === 1 && a[0] < 10 ? a[0] - 1 : pick(...a));
const Real = Date, arm = setTimeout, disarm = clearTimeout;
const live = new Set();
let shift = 0;
const now = () => Math.round(Real.now() + shift);
const read = () => {
  shift = readFileSync(process.env.MEDIA_CLOCK).readDoubleLE(0) * 1000;
  if (process.env.MEDIA_TIMERS === 'off') return;
  for (const t of [...live]) if (live.has(t)) { disarm(t.h); if (t.due <= now()) t.fire(); else t.set(t.due - now()); }
};
globalThis.Date = class extends Real {
  constructor(...a) { if (a.length) super(...a); else super(now()); }
  static now() { return now(); }
};
class Timer {
  constructor(fn, ms, args, every) { Object.assign(this, { fn, ms: Math.max(1, Number(ms) || 1), args, every, quiet: false }); live.add(this); this.set(this.ms); }
  set(ms) { this.due = now() + ms; this.h = arm(() => this.fire(), ms); if (this.quiet) this.h.unref(); }
  fire() { if (this.every) this.set(this.ms); else live.delete(this); this.fn(...this.args); }
  stop() { disarm(this.h); live.delete(this); }
  close() { this.stop(); return this; }
  unref() { this.quiet = true; this.h.unref(); return this; }
  ref() { this.quiet = false; this.h.ref(); return this; }
  hasRef() { return !this.quiet; }
  refresh() { disarm(this.h); live.add(this); this.set(this.ms); return this; }
}
globalThis.setTimeout = (fn, ms, ...args) => new Timer(fn, ms, args, false);
globalThis.setInterval = (fn, ms, ...args) => new Timer(fn, ms, args, true);
globalThis.clearTimeout = globalThis.clearInterval = (t) => { if (t instanceof Timer) t.stop(); else disarm(t); };
read();
process.on('SIGUSR2', read);
"""

_lib = ctypes.CDLL(None)
_lib.mach_absolute_time.restype = ctypes.c_uint64


class _Timebase(ctypes.Structure):
    _fields_ = [("numer", ctypes.c_uint32), ("denom", ctypes.c_uint32)]


_tb = _Timebase()
_lib.mach_timebase_info(ctypes.byref(_tb))


def uptime():
    """Seconds on the machine's own clock: CACurrentMediaTime(), as both recorders note it."""
    return _lib.mach_absolute_time() * _tb.numer / _tb.denom / 1e9


def wait_for(fn, secs, what):
    end = uptime() + secs
    while uptime() < end:
        try:
            v = fn()
            if v:
                return v
        except (OSError, urllib.error.URLError, ValueError, KeyError, IndexError, queue.Empty):
            pass
        time.sleep(0.1)
    raise RuntimeError(f"timed out waiting for {what}")


def build():
    """The clock, the phone and the popover's harness."""
    os.makedirs(WORK, exist_ok=True)
    tool = lambda n: os.path.join(ROOT, "tools", n)  # noqa: E731
    subprocess.run(["clang", "-dynamiclib", "-O2", "-o", os.path.join(WORK, "clock.dylib"), tool("media_clock.c")], check=True)
    subprocess.run(["swiftc", "-O", "-suppress-warnings", "-o", os.path.join(WORK, "phone"), tool("media_phone.swift")], check=True)
    subprocess.run(["swiftc", "-O", "-suppress-warnings", "-o", os.path.join(WORK, "compose"), tool("media_compose.swift")], check=True)
    ma.build()


class Session:
    """One pretend Claude Code session."""

    def __init__(self, world, name, surface):
        self.w, self.name = world, name
        self.id = f"{world.sessions_made + 1:08d}-b11b-4000-8000-00000000c0de"
        world.sessions_made += 1
        self.cwd = os.path.join(world.home, "code", name)
        os.makedirs(self.cwd, exist_ok=True)
        self.n = 0
        self.messages = queue.Queue()
        sock = os.path.join(world.home, f"s{world.sessions_made}.sock")   # short: at most 104 bytes
        self.inbox = socket.socket(socket.AF_UNIX)
        self.inbox.bind(sock)
        self.inbox.listen(4)
        threading.Thread(target=self._listen, daemon=True).start()
        holder = world.start(["sleep", "3600"])
        self.entry = os.path.join(world.home, ".claude", "sessions", f"{holder.pid}.json")
        self.facts = {"pid": holder.pid, "sessionId": self.id, "cwd": self.cwd, "kind": "interactive",
                      "entrypoint": surface, "messagingSocketPath": sock}
        self.status("idle")
        d = os.path.join(world.home, ".claude", "projects", "".join(c if c.isalnum() else "-" for c in self.cwd))
        os.makedirs(d, exist_ok=True)
        self.transcript = os.path.join(d, self.id + ".jsonl")

    def _listen(self):
        while True:
            try:
                c, _ = self.inbox.accept()
            except OSError:
                return
            data = b""
            while not data.endswith(b"\n"):      # one line each
                b = c.recv(65536)
                if not b:
                    break
                data += b
            c.close()
            for line in data.splitlines():
                self.messages.put(json.loads(line)["message"]["content"])

    # ---------------------------------------------------------------- what Claude Code writes down

    def _record(self, obj, ago=0.0):
        self.n += 1
        rec = dict({"sessionId": self.id, "cwd": self.cwd, "uuid": f"u{self.n:07d}", "timestamp": ma.iso((self.w.now() - ago) * 1000)}, **obj)
        with open(self.transcript, "a") as f:
            f.write(json.dumps(rec, separators=(",", ":")) + "\n")

    def you(self, text, ago=0.0, phone=False):
        o = {"type": "user", "message": {"role": "user", "content": text}}
        if phone:
            o.update(isMeta=True, origin={"kind": "peer", "name": "phone", "body": text})
        self._record(o, ago)

    def title(self, text):
        self._record({"type": "ai-title", "aiTitle": text})

    def leave(self):
        """Claude Code is closed; its transcript stays."""
        os.remove(self.entry)

    def claude(self, text, ago=0.0):
        self._record({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "text", "text": text}]}}, ago)

    def tool(self, name, args, ago=0.0):
        self.n += 1
        tid = f"toolu_{self.name}{self.n}"
        self._record({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "tool_use", "id": tid, "name": name, "input": args}]}}, ago)
        return tid

    def result(self, tid, text, ago=0.0):
        self._record({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": text}]}}, ago)

    # ---------------------------------------------------------------- what Claude Code's hooks say

    def status(self, status):
        """What Claude Code's own list of open sessions says of this one: idle, busy or waiting."""
        if self.facts.get("status") != status:
            self.facts.update(status=status, statusUpdatedAt=round(self.w.now() * 1000))
            with open(self.entry + ".new", "w") as f:
                json.dump(self.facts, f)
            os.replace(self.entry + ".new", self.entry)

    def hook(self, event, **extra):
        self.status({"SessionStart": "idle", "Stop": "idle"}.get(event, "busy"))
        self.w.post("/hook", self.event(event, **extra))

    def event(self, event, **extra):
        return dict({"hook_event_name": event, "session_id": self.id, "cwd": self.cwd, "transcript_path": self.transcript,
                     "permission_mode": "default"}, **extra)

    def ask(self, name, args):
        """A question, a plan or a permission: holds until it is answered; returns a Future-like queue."""
        self.hook("PreToolUse", tool_name=name, tool_input=args)
        self.status("waiting")
        q = queue.Queue()
        ev = self.event("PermissionRequest", tool_name=name, tool_input=args)

        def wait():
            try:
                q.put(self.w.post(HOLD, ev, timeout=3600))
            except OSError:      # the bridge has been stopped
                pass
        threading.Thread(target=wait, daemon=True).start()
        self.w.post("/hook", ev)      # Claude Code runs both of Blip's hooks for each request
        return q


class Recorder:
    """One of the two Swift recorders, driven over its stdin."""

    def __init__(self, cmd, env=None):
        self.p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env, bufsize=1)
        self.lines = queue.Queue()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for s in self.p.stdout:
            self.lines.put(s.strip())
        self.lines.put(None)

    def line(self, secs=30):
        s = self.lines.get(timeout=secs)
        if s is None:
            raise RuntimeError("the recorder stopped")
        return s

    def say(self, text):
        self.p.stdin.write(text + "\n")
        self.p.stdin.flush()


class Phone(Recorder):
    HELPERS = """
      window.btn ??= (w, root = document) => [...root.querySelectorAll('button, a, [role=radio]')]
        .find((b) => [b.textContent, b.querySelector('.strong')?.textContent].some((t) => t?.replace(/\\s+/g, ' ').trim().startsWith(w)) && !b.disabled);
      window.box ??= (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
    """

    def __init__(self, out, size, zoom, shift):
        super().__init__([os.path.join(WORK, "phone"), out, str(size[0]), str(size[1]), str(zoom), str(int(shift * 1000)),
                          "-AppleLanguages", "(en-GB)", "-AppleLocale", "en_GB"])   # 13:18, as on the Mac
        self.n = 0
        self.line()

    def do(self, secs=20, **cmd):
        self.n += 1
        self.say(json.dumps(dict(cmd, id=self.n)))
        while True:
            r = json.loads(self.line(secs))
            if r["id"] == self.n:   # (an older one: its answer came after we gave up on it)
                break
        if not r["ok"]:
            raise RuntimeError(f"the phone: {r['r']} (from {str(cmd)[:300]})")
        return r["r"]

    def js(self, code, secs=20):
        return self.do(secs, js=self.HELPERS + code)

    def until(self, expr, secs=8):
        """Waits for something on the page. (WebKit now and then loses an answer: then it asks again.)"""
        return wait_for(lambda: self.js(f"return Boolean({expr})", 2), secs, f"the phone: {expr}")

    def look(self, on):
        """The app is on the phone's screen, or (off) the phone is in a pocket: the bridge asks before
        it sends a reminder."""
        self.js(f"Object.defineProperty(document, 'visibilityState', {{configurable: true, get: () => {json.dumps('visible' if on else 'hidden')}}}); document.dispatchEvent(new Event('visibilitychange'))")

    def tap(self, words, within="document", at=(0.5, 0.5)):
        """Clicks a button by its words; returns when, and where on the page the finger was."""
        x, y, w, h = self.js(f"const b = btn({json.dumps(words)}, {within}); if (!b) throw new Error('no button {words}'); const r = box(b); b.click(); return r")
        return {"t": uptime(), "x": x + w * at[0], "y": y + h * at[1], "box": [x, y, w, h]}


class World:
    def __init__(self, start_at, phones=True, timers=True):
        """start_at: the local time the story starts at, (year, month, day, hour, minute, second).
        phones: with a relay, for a phone to pair through. timers: the bridge's move with the clock."""
        self.with_relay, self.timers = phones, timers
        os.makedirs(WORK, exist_ok=True)
        self.home = os.path.realpath(tempfile.mkdtemp(prefix="blip-"))
        self.children, self.sessions_made = [], 0
        self.log = open(os.path.join(WORK, "world.log"), "w")
        with open(os.path.join(WORK, "clock"), "wb") as f:
            f.write(struct.pack("<d", 0))
        self._clock = open(os.path.join(WORK, "clock"), "r+b")
        self._map = mmap.mmap(self._clock.fileno(), 8)
        self.shift = 0.0
        self.bridge = self.phone = self.mac = None
        self._set(time.mktime(tuple(start_at) + (0, 0, -1)) - time.time())

    # ---------------------------------------------------------------- the clock

    def now(self):
        return time.time() + self.shift

    def _set(self, shift):
        self.shift = shift
        self._map[:8] = struct.pack("<d", shift)
        if self.bridge:
            self.bridge.send_signal(signal.SIGUSR2)
        if self.phone:
            self.phone.do(js=f"blipClock.shift = {shift * 1000:.0f}")

    def skip(self, secs, meanwhile=lambda: None):
        """Some time passes, for everyone at once, at most ten minutes at a time; `meanwhile` is called
        after each (a session that says nothing for half an hour counts as quiet). To the bridge a jump
        looks like a Mac that slept: it lets go of the relay and calls again. So the last few seconds
        come once it's back, and what it does at the end of them, it does on time."""
        until, last = self.now() + secs, 20
        while until - self.now() > last:
            self._set(self.shift + min(600, until - self.now() - last))
            meanwhile()
        if secs > last and self.with_relay:
            time.sleep(0.5)
            wait_for(lambda: self.get("/api/remote").get("online"), 15, "the relay link")
        if until > self.now():
            self._set(self.shift + until - self.now())

    # ---------------------------------------------------------------- the pieces

    def start(self, cmd, **kw):
        p = subprocess.Popen(cmd, stdout=kw.pop("stdout", self.log), stderr=self.log, start_new_session=True, **kw)
        self.children.append(p)
        return p

    def http(self, method, path, body=None, timeout=5):
        req = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", method=method, headers={"Content-Type": "application/json"},
                                     data=None if body is None else json.dumps(body).encode())
        key = os.path.join(self.home, "control.key")   # the remote API wants it, from the version that has it on
        if os.path.exists(key):
            req.add_header("X-Blip-Key", open(key).read().strip())
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"null")

    def get(self, path):
        return self.http("GET", path)

    def post(self, path, body, timeout=5):
        return self.http("POST", path, body, timeout)

    def open(self):
        for port in (PORT, RELAY, PUSH):
            with socket.socket() as s:
                if s.connect_ex(("127.0.0.1", port)) == 0:
                    raise RuntimeError(f"something already listens on port {port}")
        ma.fake_home(self.home, self.now())
        os.makedirs(os.path.join(self.home, ".claude", "sessions"), exist_ok=True)
        preload = os.path.join(WORK, "clock.mjs")
        with open(preload, "w") as f:
            f.write(PRELOAD)
        relay_dir = os.path.join(ROOT, "relay")
        if self.with_relay:
            self.start([os.path.join(relay_dir, "node_modules", ".bin", "wrangler"), "dev", "--port", str(RELAY), "--ip", "127.0.0.1",
                        "--inspector-port", str(INSPECTOR), "--persist-to", os.path.join(self.home, "relay"),
                        "--var", "WEB_PUSH_TEST_ENDPOINTS:1"], cwd=relay_dir, env=dict(os.environ, WRANGLER_SEND_METRICS="false"))
        env = {k: v for k, v in os.environ.items() if not k.startswith("BUDDY_") and k != "CLAUDE_CONFIG_DIR"}
        env.update(HOME=self.home, BUDDY_PORT=str(PORT), BUDDY_DEVICE="off", BUDDY_USAGE_REFRESH="off",
                   BUDDY_STATE_FILE=os.path.join(self.home, "state.json"), BUDDY_RELAY=f"ws://localhost:{RELAY}",
                   BUDDY_CLAUDE="/usr/bin/true", BUDDY_CAFFEINATE="/usr/bin/true", MEDIA_CLOCK=os.path.join(WORK, "clock"),
                   MEDIA_TIMERS="on" if self.timers else "off")
        self.bridge = self.start(["node", "--import", preload, os.path.join(ROOT, "bridge", "server.js")], env=env)
        wait_for(lambda: self.get("/api/state"), 15, "the bridge")
        if self.with_relay:
            wait_for(lambda: urllib.request.urlopen(f"http://127.0.0.1:{RELAY}/health", timeout=2).status == 200, 60, "the relay")
        wait_for(lambda: (self.get("/api/state").get("usage") or {}).get("plan"), 15, "the plan figures")

    def open_phone(self, size, zoom, conversations=True, push=False, name="Studio Mac"):
        """The web app, paired with the bridge through its own screen (and the Mac's yes, where it's asked)."""
        self.post("/api/remote", {"enabled": True, "name": name})
        wait_for(lambda: self.get("/api/remote").get("online"), 15, "the relay link")
        self.phone = p = Phone(os.path.join(WORK, "phone-frames"), size, zoom, self.shift)
        p.do(load=f"http://localhost:{RELAY}/")
        p.until("document.querySelector('.hero')")
        p.js("""window.links = new Set(); const open = Blip.Link.prototype.open;
          Blip.Link.prototype.open = function (...a) { links.add(this); return open.apply(this, a); };""")
        link = self.post("/api/remote/pair", {})["link"]
        p.js(f"document.querySelector('.paste input').value = {json.dumps(link)}; btn('Pair').click()")

        def paired():
            for d in self.get("/api/remote").get("pending") or []:
                self.post("/api/remote/devices", {"approve": d["id"]})
            return p.js("return Boolean(document.querySelector('dialog[open]'))", 2)      # it says so
        wait_for(paired, 20, "the phone to pair")
        p.js("(btn('Not now', document.querySelector('dialog[open]')) || btn('OK', document.querySelector('dialog[open]'))).click()")
        if conversations:
            self.post("/api/remote", {"conversations": True, "startSessions": True})
        if push:
            self.push = self.start(["node", os.path.join(ROOT, "tools", "media_push.mjs"), str(PUSH)], stdout=subprocess.PIPE)
            sub = self.push.stdout.readline().decode()
            self.pushed = queue.Queue()
            threading.Thread(target=lambda: [self.pushed.put((self.now(), json.loads(x))) for x in self.push.stdout], daemon=True).start()
            p.js(f"await [...links].at(-1).updatePush({sub})")
        return p

    def notification(self, secs=8):
        """The next notification to reach the phone, opened with its key, as its service worker would;
        "at" is when it came."""
        at, sealed = self.pushed.get(timeout=secs)
        n = self.phone.js(f"const l = [...links].at(-1); return Blip.e2e.openPush(await Blip.e2e.pushKey(l.key, l.macPub), {json.dumps(sealed['x'])})")
        return dict(n, at=at)

    def open_mac(self, width, height):
        """The popover's recorder: pictures of a desk `width` x `height` points big, at 2x."""
        env = dict(os.environ, BUDDY_PORT=str(PORT), MEDIA_CLOCK=os.path.join(WORK, "clock"),
                   DYLD_INSERT_LIBRARIES=os.path.join(WORK, "clock.dylib"))
        self.mac = Recorder([ma.HARNESS, "live", os.path.join(WORK, "mac-frames"), str(width), str(height)], env=env)
        if self.mac.line() != "ready":
            raise RuntimeError("the popover didn't come up")
        return self.mac

    def session(self, name, surface):
        return Session(self, name, surface)

    def close(self):
        for r in (self.phone, self.mac):
            if r and r.p.poll() is None:
                r.p.stdin.close()
                try:
                    r.p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    r.p.kill()
        for c in reversed(self.children):
            try:
                os.killpg(c.pid, signal.SIGTERM)
            except (ProcessLookupError, PermissionError):
                pass
        for c in self.children:
            try:
                c.wait(timeout=8)
            except subprocess.TimeoutExpired:
                os.killpg(c.pid, signal.SIGKILL)
        shutil.rmtree(self.home, ignore_errors=True)

    def __enter__(self):
        try:
            self.open()
        except BaseException:
            self.close()
            raise
        return self

    def __exit__(self, *_):
        self.close()
