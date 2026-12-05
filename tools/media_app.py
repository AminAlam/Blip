#!/usr/bin/env python3
"""The README's pictures of the menu bar app, from its real views (app/*.swift), rendered offscreen:

  tools/media_app.py [outdir]                      menubar.gif, popover.gif, popover-light.gif, popover-live.png
  tools/media_app.py [outdir] menubar popover ...  only some of them (menubar, popover, light, live)

tools/media_app.swift is a harness compiled together with the app's sources (swiftc -D HARNESS
leaves out the app's @main). It records the real menu bar icon acting out each state, and the real
popover while a throwaway bridge (port 7339, BUDDY_DEVICE=off, its own HOME and state file in
build/media/app) receives made-up Claude Code hook events: sessions "api", "web" and "docs", and
made-up plan figures. Nothing touches the bridge on port 7337, the buddy, or anything in your home
folder. Everything plays in real time, so the timing is the app's own.

popover-live.png is the popover with a buddy plugged in. The buddy is a stand-in on a pseudo-terminal
(BUDDY_SERIAL, so the bridge looks at that and at no USB port): it answers the bridge's handshake,
and its screen is the real firmware in the simulator, fed the very lines the bridge sent it.
"""
import base64
import calendar
import json
import os
import select
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import tty
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from gifinfo import set_transparent  # noqa: E402
import media_screens as ms  # noqa: E402

WORK = os.path.join(ROOT, "build", "media", "app")
HARNESS = os.path.join(WORK, "harness")
PORT = 7339
KEY = (255, 0, 255)   # outside the pictures' rounded corners (tools/media_app.swift)


def build():
    """The harness, with the app's sources as they are now. The app is being worked on, so a
    failed compile is tried again a few times."""
    os.makedirs(WORK, exist_ok=True)
    arch = os.uname().machine
    cmd = ["swiftc", "-O", "-parse-as-library", "-D", "HARNESS", "-target", f"{arch}-apple-macos14.0",
           "-o", HARNESS] + sorted(os.path.join(ROOT, "app", f) for f in os.listdir(os.path.join(ROOT, "app"))
                                   if f.endswith(".swift")) + [os.path.join(ROOT, "tools", "media_app.swift")]
    for attempt in range(6):
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode == 0:
            return
        print(f"  compile failed (attempt {attempt + 1}), trying again in 20 s:\n" + r.stderr[-1500:])
        time.sleep(20)
    sys.exit("could not compile the harness")


def encode(seq, fps, out, dither="none"):
    """A PNG sequence to a looping GIF; the key colour in the corners becomes transparent."""
    pal = os.path.join(WORK, "palette.png")
    src = ["-framerate", str(fps), "-i", os.path.join(seq, "f%04d.png")]
    ff = ["ffmpeg", "-v", "error", "-y"]
    subprocess.run(ff + src + ["-vf", "palettegen=max_colors=256:stats_mode=full", pal], check=True)
    subprocess.run(ff + src + ["-i", pal, "-lavfi", f"paletteuse=dither={dither}:diff_mode=rectangle",
                               "-loop", "0", out], check=True)
    set_transparent(out, KEY)
    print(f"  {os.path.relpath(out, ROOT)}: {os.path.getsize(out) / 1e6:.2f} MB")


# ------------------------------------------------------------------ the menu bar

def menubar(out):
    d = os.path.join(WORK, "menubar")
    subprocess.run([HARNESS, "menubar", d], check=True)
    encode(os.path.join(d, "seq"), 50, out)


# ------------------------------------------------------------------ the popover

def iso(ms):
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(ms / 1000))


def fake_home(home):
    """A home folder with what the bridge reads for Plan usage: Claude Code's cached /usage figures
    in ~/.claude.json and a week of transcripts with output token counts. All made up."""
    shutil.rmtree(home, ignore_errors=True)
    now = time.time() * 1000
    plan = {"cachedUsageUtilization": {"fetchedAtMs": now - 24 * 60_000, "utilization": {"limits": [
        {"kind": "five_hour", "group": "five_hour", "percent": 38, "resets_at": iso(now + (2 * 60 + 18) * 60_000),
         "is_active": True, "severity": "normal"},
        {"kind": "seven_day", "group": "seven_day", "percent": 29, "resets_at": iso(now + 3.4 * 86400_000),
         "is_active": True, "severity": "normal"},
    ]}}}
    os.makedirs(home)
    with open(os.path.join(home, ".claude.json"), "w") as f:
        json.dump(plan, f)
    proj = os.path.join(home, ".claude", "projects", "-tmp-demo-web")
    os.makedirs(proj)
    # output tokens per day, oldest first, today last
    days = [210_000, 380_000, 60_000, 0, 450_000, 720_000, 540_000]
    lines = []
    for back, total in enumerate(reversed(days)):
        for i in range(4):
            at = (calendar.timegm(time.gmtime(now / 1000 - back * 86400)[:3] + (10 + i, 0, 0)) * 1000
                  if back else now - (i + 1) * 20_000)
            lines.append(json.dumps({
                "type": "assistant", "timestamp": iso(at), "cwd": "/tmp/demo/web",
                "message": {"id": f"msg_demo_{back}_{i}", "model": "claude-demo",
                            "usage": {"output_tokens": total // 4, "input_tokens": 1200}}},
                                    separators=(",", ":")))   # as Claude Code writes them
    with open(os.path.join(proj, "demo.jsonl"), "w") as f:
        f.write("\n".join(lines) + "\n")


def http(path, body=None, timeout=2):
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", method="POST" if body is not None else "GET",
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"null")


def port_in_use():
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", PORT)) == 0


def start_bridge(home, serial=None):
    """The throwaway bridge. Without `serial` it never looks for hardware (BUDDY_DEVICE=off); with it,
    it looks at that one path and nothing else (BUDDY_SERIAL)."""
    if port_in_use():
        sys.exit(f"something already listens on port {PORT}: not starting a throwaway bridge there")
    env = dict(os.environ, BUDDY_PORT=str(PORT), HOME=home, BUDDY_STATE_FILE=os.path.join(home, "state.json"))
    env.pop("BUDDY_SERIAL", None)
    env.pop("BUDDY_DEVICE", None)
    if serial:
        env["BUDDY_SERIAL"] = serial
    else:
        env["BUDDY_DEVICE"] = "off"
    log = open(os.path.join(WORK, "bridge.log"), "w")
    p = subprocess.Popen(["node", os.path.join(ROOT, "bridge", "server.js")], env=env, stdout=log,
                         stderr=subprocess.STDOUT, start_new_session=True)
    for _ in range(100):
        time.sleep(0.1)
        try:
            s = http("/api/state")
            u = (s.get("usage") or {})
            if u.get("plan") and any(d.get("out") for d in u.get("days", [])):
                return p
        except OSError:
            pass
    p.kill()
    sys.exit("the throwaway bridge didn't come up with the plan figures (see build/media/app/bridge.log)")


def hook(name, event, **extra):
    return dict({"hook_event_name": event, "session_id": f"demo-{name}", "cwd": f"/tmp/demo/{name}",
                 "permission_mode": "default"}, **extra)


def todos(done, items):
    return {"todos": [{"content": c, "activeForm": a,
                       "status": "completed" if i < done else "in_progress" if i == done else "pending"}
                      for i, (c, a) in enumerate(items)]}


API_TODOS = [("Add the limiter", "Adding the limiter"), ("Use it on the login route", "Putting it on the login route"),
             ("Run the tests", "Running the tests")]
WEB_TODOS = [("Add the dark palette", "Adding the dark palette"), ("Wire up the toggle", "Wiring up the toggle")]


def setup_events():
    """Before the recording: docs finished a turn a moment ago, web is idle, api works."""
    return [
        hook("docs", "SessionStart", source="startup"),
        hook("docs", "UserPromptSubmit", prompt="update the install guide"),
        hook("docs", "PreToolUse", tool_name="Edit", tool_input={"file_path": "/tmp/demo/docs/install.md"}),
        hook("docs", "Stop"),
        hook("web", "SessionStart", source="startup"),
        hook("api", "SessionStart", source="startup"),
        hook("api", "UserPromptSubmit", prompt="add rate limiting to the login route"),
        hook("api", "PreToolUse", tool_name="TodoWrite", tool_input=todos(1, API_TODOS)),
        hook("api", "PreToolUse", tool_name="Edit", tool_input={"file_path": "/tmp/demo/api/src/limiter.ts"}),
    ]


def story():
    """While recording (s): api asks to run the tests and you allow it; web starts working and
    finishes, and the buddy celebrates."""
    ev = [
        (1.0, hook("api", "PreToolUse", tool_name="Bash", tool_input={"command": "npm test"})),
        (1.05, hook("api", "PermissionRequest", tool_name="Bash", tool_input={"command": "npm test"})),
        (3.7, hook("api", "PostToolUse", tool_name="Bash", tool_input={"command": "npm test"})),
        (4.4, hook("web", "UserPromptSubmit", prompt="add a dark mode toggle")),
        (5.2, hook("web", "PreToolUse", tool_name="TodoWrite", tool_input=todos(0, WEB_TODOS))),
        (5.3, hook("web", "PreToolUse", tool_name="Edit", tool_input={"file_path": "/tmp/demo/web/src/theme.css"})),
        (6.5, hook("web", "PreToolUse", tool_name="TodoWrite", tool_input=todos(1, WEB_TODOS))),
        (6.6, hook("web", "PreToolUse", tool_name="Edit", tool_input={"file_path": "/tmp/demo/web/src/Settings.tsx"})),
        (7.7, hook("web", "PreToolUse", tool_name="TodoWrite", tool_input=todos(2, WEB_TODOS))),
        (7.8, hook("web", "Stop")),
    ]
    # the celebration lasts 3.5 s; a moment of "back to work" after it, then the loop starts again
    return {"events": [{"t": t, "path": "hook", "body": b} for t, b in ev], "end": 12.0}


def run_popover(script, name, dark=True):
    """The harness's popover recording, with the bridge already running; returns its folder."""
    path = os.path.join(WORK, name + ".json")
    with open(path, "w") as f:
        json.dump(script, f)
    d = os.path.join(WORK, name)
    env = dict(os.environ, BUDDY_PORT=str(PORT))
    subprocess.run([HARNESS, "popover", path, d] + ([] if dark else ["light"]), check=True, env=env)
    return d


def popover(out, dark=True):
    home = os.path.join(WORK, "home")
    fake_home(home)
    bridge = start_bridge(home)
    try:
        for e in setup_events():
            http("/hook", e)
            time.sleep(0.15)
        time.sleep(4)   # docs' "done" celebration is over before the recording starts
        d = run_popover(story(), "popover-dark" if dark else "popover-light", dark)
    finally:
        os.killpg(bridge.pid, signal.SIGTERM)
        bridge.wait(timeout=5)
    encode(os.path.join(d, "seq"), 20, out)


# ------------------------------------------------------------------ the popover with a buddy

class StandIn(threading.Thread):
    """A buddy on a pseudo-terminal: says hello like the firmware, keeps every line the bridge sends
    (with when it came), and while the bridge mirrors the screen, sends it frames a few times a second:
    `frames` [(ms, contrast, U8g2's buffer)] played from wall-clock time `t0` on."""

    def __init__(self):
        super().__init__(daemon=True)
        self.master, self.slave = os.openpty()
        tty.setraw(self.slave)
        self.path = os.ttyname(self.slave)
        self.lines = []
        self.frames = None
        self.t0 = 0.0
        self.mirror = False
        self.stopped = False

    def send(self, obj):
        os.write(self.master, (json.dumps(obj, separators=(",", ":")) + "\n").encode())

    def run(self):
        buf, last = b"", 0.0
        while not self.stopped:
            if select.select([self.master], [], [], 0.05)[0]:
                try:
                    buf += os.read(self.master, 65536)
                except OSError:
                    return
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    self.handle(line.strip())
            if self.mirror and self.frames and time.time() - last > 0.1:
                last = time.time()
                ms_now = (last - self.t0) * 1000
                _, c, fb = max((f for f in self.frames if f[0] <= ms_now), key=lambda f: f[0], default=self.frames[0])
                self.send({"fb": base64.b64encode(fb).decode(), "c": c})

    def handle(self, line):
        try:
            msg = json.loads(line)
        except ValueError:
            return
        cmd = msg.get("cmd")
        if cmd == "hello":
            self.send({"hello": "claude-buddy", "fw": FW_VERSION, "mode": "auto"})
        elif cmd == "mirror":
            self.mirror = msg.get("fps", 0) > 0
        elif cmd != "status" and "evt" not in msg:   # a celebration is a moment, long gone when replayed
            self.lines.append((time.time(), msg))


FW_VERSION = next(l.split('"')[1] for l in open(os.path.join(ROOT, "firmware", "buddy", "buddy.ino"))
                  if l.startswith("#define FW_VERSION"))


def live(out):
    """One picture: the popover with the buddy's real screen in the head (web working, api busy)."""
    subprocess.run([os.path.join(ROOT, "firmware", "sim", "build.sh")], check=True,
                   env=dict(os.environ, SIM_OUT=os.path.join(ms.WORK, "sim")))
    home = os.path.join(WORK, "home")
    fake_home(home)
    buddy = StandIn()
    buddy.start()
    bridge = start_bridge(home, serial=buddy.path)
    try:
        for e in setup_events():
            http("/hook", e)
            time.sleep(0.15)
        time.sleep(4)
        for e in [hook("web", "UserPromptSubmit", prompt="add a dark mode toggle"),
                  hook("web", "PreToolUse", tool_name="TodoWrite", tool_input=todos(0, WEB_TODOS)),
                  hook("web", "PreToolUse", tool_name="Edit", tool_input={"file_path": "/tmp/demo/web/src/theme.css"})]:
            http("/hook", e)
            time.sleep(0.3)
        for _ in range(50):
            if http("/api/state")["device"].get("verified"):
                break
            time.sleep(0.1)
        else:
            sys.exit("the bridge didn't take the stand-in buddy (see build/media/app/bridge.log)")
        time.sleep(1.5)
        # The screen: the firmware in the simulator, fed what the bridge told the buddy, all at the
        # moment of its last heartbeat (the clock set to that moment too), then played back in step
        # with the wall clock, so its turn timer and clock agree with the popover's.
        t0 = max(t for t, m in buddy.lines if "total" in m)
        lines = [{"time": [int(t0), m["time"][1]]} if "time" in m else m for _, m in buddy.lines]
        buddy.frames = [(ms_ + 50, c, fb) for ms_, c, fb in ms.record("live", lines, [], 30_000, 50)]
        buddy.t0 = t0
        d = run_popover({"events": [], "end": 2.5}, "popover-live")
    finally:
        os.killpg(bridge.pid, signal.SIGTERM)
        bridge.wait(timeout=5)
        buddy.stopped = True
    last = sorted(os.listdir(os.path.join(d, "seq")))[-1]
    # the key colour in the corners becomes transparent
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", os.path.join(d, "seq", last), "-vf",
                    "colorkey=0xFF00FF:0.01:0,format=rgba", out], check=True)
    print(f"  {os.path.relpath(out, ROOT)}: {os.path.getsize(out) / 1e6:.2f} MB")


def main():
    args = sys.argv[1:]
    out = args.pop(0) if args and args[0] not in ("menubar", "popover", "light", "live") else os.path.join(ROOT, "docs", "media")
    which = args or ["menubar", "popover", "light", "live"]
    os.makedirs(out, exist_ok=True)
    print("==> compiling the harness (app/*.swift + tools/media_app.swift)")
    build()
    if "menubar" in which:
        print("==> menubar.gif")
        menubar(os.path.join(out, "menubar.gif"))
    if "popover" in which:
        print("==> popover.gif")
        popover(os.path.join(out, "popover.gif"))
    if "light" in which:
        print("==> popover-light.gif")
        popover(os.path.join(out, "popover-light.gif"), dark=False)
    if "live" in which:
        print("==> popover-live.png")
        live(os.path.join(out, "popover-live.png"))


if __name__ == "__main__":
    main()
