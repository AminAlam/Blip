#!/usr/bin/env python3
"""The README's screen animation: the real firmware, in the simulator, living through a short story,
then showing its other screens as they are picked from the menu bar app's buttons.

  tools/media_screens.py [outdir]            docs/media/buddy-modes.gif
  tools/media_screens.py [outdir] --check    also write a few frames as PNGs into build/media/check

The simulator (firmware/sim, built into build/media/sim) is fed the same JSON lines the bridge sends,
at the moments it would send them, and records every frame the firmware draws (one every 33 ms). Each
frame is drawn like the panel (tools/oledlook.py). Under it are the popover's mode buttons, drawn by
the app's own view (ModeGrid, through the harness in tools/media_app.swift), and the arrow pointer
that clicks them. ffmpeg's palettegen + paletteuse make the GIF. No buddy and no bridge needed.

The loop is cut where the pointer clicks Claude: the GIF starts on the Claude screen, picked.
"""
import calendar
import json
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from gifinfo import set_transparent  # noqa: E402
from oledlook import Look, write_png  # noqa: E402

WORK = os.path.join(ROOT, "build", "media")
SIM = os.path.join(WORK, "sim", "sim")
BOOT_MS = 1900          # the simulator's clock when setup() is done (it starts at 1000, the splash takes 900)
FRAME_MS = 33           # the firmware draws a frame every 33 ms

# Friday 4 December 2026, 21:42:05 in a UTC+1 time zone: early in a minute, so the clock in the
# strip doesn't change while the story plays.
TZ = 3600
EPOCH = calendar.timegm((2026, 12, 4, 21, 42, 5)) - TZ


# ------------------------------------------------------------------ what the bridge says

def sess(name, st, focused, secs, verb=""):
    return [name, st, 1 if focused else 0, secs, verb]


def hb(sessions, focus=None, prompts=12, tools=87, work=6120, **extra):
    """A heartbeat, as bridge/server.js builds it. sessions in the order they were opened."""
    msg = {
        "total": len(sessions),
        "running": sum(1 for s in sessions if s[1] == "b"),
        "waiting": sum(1 for s in sessions if s[1] == "w"),
        "msg": "", "entries": [],
        "prompts_today": prompts, "tools_today": tools, "work_today": work,
        "hours": [0, 0, 0, 0, 0, 0, 0, 0, 0, 14, 31, 22, 3, 0, 9, 40, 28, 6, 0, 2, 17, 33, 0, 0],
        "sess": sessions,
    }
    if focus:
        msg["focus"] = focus
    msg.update(extra)
    return msg


def focus(name, st, pin=False, verb="", obj="", ic="", t=0, tools=0, files=0, prompt="", **extra):
    f = {"id": name + "-7f3a", "name": name, "st": st, "pin": pin, "verb": verb, "obj": obj, "ic": ic, "t": t,
         "tools": tools, "files": files, "prompt": prompt, "res": "", "dur": 0}
    f.update(extra)
    return f


def mode(m):
    return {"cmd": "mode", "mode": m}


TIME = {"time": [EPOCH, TZ]}


# ------------------------------------------------------------------ the story
# Three sessions: api (busy with something of its own), web (pinned on the buddy) and docs (idle).
# You send web a prompt, it thinks and starts editing; api asks for permission meanwhile, and the
# strip becomes a lamp that names it; you allow it; web finishes, celebrates and shows how it went.
# A minute later the card leaves and the face grows back: the same picture the story started with.
# Between the moments shown the turn timer moves on, as if you had looked away for a while.

PROMPT = "add a dark mode toggle"   # fits the card's line, quotes included: no scrolling
STORY_REC_AT = 2000                 # the recording starts this long after boot, the face has settled by then


def story(P, summary, finish=700):
    """The story with the prompt sent P ms after the recording starts, web's turn ending `finish` ms
    after you allow api's tool, and the summary card up for `summary` ms. Returns the lines before
    the recording, the (ms, line) events, and when the card leaves and the face grows back."""
    ev = []
    web_idle = dict(verb="", obj="", ic="", tools=11, files=3, res="done", dur=134, todo=[4, 4], task="")

    def at(t, line):
        ev.append((t, line))

    def world(api="b", web="i", web_secs=900, web_verb="", api_secs=300):
        return [sess("api", api, False, api_secs, "Run" if api != "i" else ""),
                sess("web", web, True, web_secs, web_verb),
                sess("docs", "i", False, 720)]

    def working(t, secs, **kw):
        return focus("web", "b", pin=True, ic="edit", t=secs, prompt=PROMPT, **kw)

    # before the recording: the idle face, web pinned and resting after an earlier turn
    pre = [TIME, mode("claude"), hb(world(), focus("web", "i", pin=True, t=900, prompt="fix the flaky login test",
                                                    **dict(web_idle, dur=96, tools=6, files=1, todo=[3, 3])))]

    # you send web a prompt: it thinks
    at(P, hb(world(web="b", web_secs=0, web_verb="Thinking"),
             focus("web", "b", pin=True, verb="Thinking", ic="think", t=0, prompt=PROMPT), prompts=13))
    # ... and edits, a todo list on the go
    edit1 = P + 1300
    css = dict(verb="Edit", obj="theme.css", tools=4, files=1, todo=[1, 4], task="Adding the dark palette")
    at(edit1, hb(world(web="b", web_secs=72, web_verb="Edit"), working(edit1, 72, **css), prompts=13, tools=91))
    # api needs you: lined up with the lamp's 1.4 s beat, so the lamp lights at once
    ask = align(P + 3000, 1400)
    secs = 72 + (ask - edit1) // 1000
    at(ask, hb(world(api="w", api_secs=0, web="b", web_secs=secs, web_verb="Edit"), working(ask, secs, **css),
               prompts=13, tools=92))
    tsx = dict(verb="Edit", obj="Settings.tsx", tools=7, files=2, todo=[2, 4], task="Wiring up the toggle")
    at(ask + 1250, hb(world(api="w", api_secs=1, web="b", web_secs=98, web_verb="Edit"), working(ask, 98, **tsx),
                      prompts=13, tools=95))
    # two full beats of the lamp, then you allow it
    allow = ask + 2800
    at(allow, hb(world(api="b", api_secs=304, web="b", web_secs=100, web_verb="Edit"), working(allow, 100, **tsx),
                 prompts=13, tools=96))
    # web's turn ends: the bridge says "done" at once and sends the heartbeat a moment later
    done = allow + finish
    at(done, {"evt": "done", "name": "web"})
    at(done + 40, hb(world(web="i", web_secs=0, api_secs=305),
                     focus("web", "i", pin=True, t=0, prompt=PROMPT, **web_idle), prompts=13, tools=99, work=6254))
    # the celebration takes 3.5 s, then the summary; "a minute later" the card leaves
    later = done + 3500 + summary
    at(later, hb(world(web="i", web_secs=61, api_secs=366),
                 focus("web", "i", pin=True, t=61, prompt=PROMPT, **web_idle), prompts=13, tools=99, work=6254))
    return pre, ev, later


def align(t, period):
    """The moment nearest to t (ms after the recording starts) at which millis() starts a new
    `period` beat (the lamp's is 1.4 s), give or take the simulator's 11 ms steps."""
    a = BOOT_MS + STORY_REC_AT + t
    late = (-a) % period
    return (t + late if late <= period // 2 else t + late - period) + 20


# ------------------------------------------------------------------ the other screens
# After the story you pick the other screens one by one from the popover, as the bridge passes on:
# the sessions, today, plan usage, the clock and a timer; then Claude again, where the loop starts.

USAGE = {"usage": {"as": "as of 21:40", "stale": 0,
                   "lim": [["week", 11.7, 14, "resets Fri 03:00", 1, "left this week"],
                           ["Fable", 3.6, 14, "resets Fri 03:00", 0, "left: Fable week"]],
                   "days": [0, 855, 443, 274, 504, 2249, 3933], "wd": 5, "wk": 1}}
TOUR = [("sessions", 2100), ("stats", 2100), ("usage", 2500), ("clock", 2000), ("timer", 2300), ("claude", 0)]
GLIDE = 480     # the pointer's trip from one button to the next, ms
HOVER = 140     # it rests on the button this long before the click


def hero():
    """The story, then the tour. Returns the lines before the recording, the events, the end, and
    the clicks [(ms, mode)]; the end is the click on Claude."""
    pre, ev, back = story(1500, 2300)
    pre.append(USAGE)
    t = back + 1800                          # a moment of the face, back from the summary
    clicks = []
    for m, dwell in TOUR:
        t += GLIDE + HOVER
        clicks.append((t, m))
        if m == "timer":                     # a 25 minute timer, as the popover's timer row starts one
            ev.append((t, {"cmd": "timer", "left": 1500, "total": 1500, "label": "focus"}))
        if m != "claude":
            ev.append((t, mode(m)))
        t += dwell
    return pre, ev, clicks[-1][0], clicks


# ------------------------------------------------------------------ simulator

def record(name, pre, events, end, rec_at):
    """Run the simulator over a script; returns [(ms after the recording started, contrast, fb)]."""
    lines = ["> " + json.dumps(l) for l in pre]
    lines.append(f"+ {rec_at}")
    lines.append(f"rec {name}.rec")
    now = 0
    for t, line in sorted(events, key=lambda e: e[0]):
        if t > now:
            lines.append(f"+ {t - now}")
            now = t
        lines.append("peek" if line == "peek" else "> " + json.dumps(line))
    lines.append(f"+ {end - now}")
    lines.append("stop")
    out = os.path.join(WORK, "screens")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, name + ".script"), "w") as f:
        f.write("\n".join(lines) + "\n")
    subprocess.run([SIM, out], input="\n".join(lines) + "\n", text=True, check=True)
    data = open(os.path.join(out, name + ".rec"), "rb").read()
    frames = []
    start = None
    for i in range(0, len(data), 1029):
        ms = int.from_bytes(data[i:i + 4], "little")
        start = ms if start is None else start
        frames.append((ms - start, data[i + 4], data[i + 5:i + 1029]))
    return frames


# ------------------------------------------------------------------ the picture

KEY = (0xFF, 0x00, 0xFF)    # outside the rounded corners: made transparent in the GIF
GAP = 24                    # between the screen and the buttons, px
PIXELS = 2.8                # button pixels per point: the popover's buttons, 1.4 times their size at 2x


class Panel:
    """The popover's mode buttons (raw pictures from the harness, one per mode picked) and the
    pointer. Finds each button from where its picture differs from the one with none picked."""

    def __init__(self, width):
        import media_app   # the harness, built from the app's sources (it imports this module too)
        media_app.build()
        d = os.path.join(WORK, "modes")
        subprocess.run([media_app.HARNESS, "modes", d, str(width), str(PIXELS)], check=True)
        info = json.load(open(os.path.join(d, "modes.json")))
        self.w, self.h = info["width"], info["height"]
        self.pics = {m: open(os.path.join(d, f"panel-{m}.rgb"), "rb").read() for m in info["ids"]}
        none = self.pics["none"]
        self.boxes = {}
        for m, pic in self.pics.items():
            if m == "none":
                continue
            xs, ys = [], []
            for y in range(self.h):
                row, base = slice(y * self.w * 3, (y + 1) * self.w * 3), none[y * self.w * 3:(y + 1) * self.w * 3]
                if pic[row] == base:
                    continue
                line = pic[row]
                diff = [x for x in range(self.w) if line[x * 3:x * 3 + 3] != base[x * 3:x * 3 + 3]]
                xs += [diff[0], diff[-1]]
                ys.append(y)
            self.boxes[m] = (min(xs), min(ys), max(xs), max(ys))
        c = info["cursor"]
        self.cw, self.ch, self.hot = c["width"], c["height"], c["hot"]
        rgba = open(os.path.join(d, "cursor.rgba"), "rb").read()
        # the pointer's visible pixels: (x, y, r, g, b, alpha), premultiplied
        self.cursor = [(i % self.cw, i // self.cw) + tuple(rgba[i * 4:i * 4 + 4])
                       for i in range(self.cw * self.ch) if rgba[i * 4 + 3]]

    def target(self, m):
        """Where the pointer's tip goes on a button: right of the label, so the label stays clear."""
        x0, y0, x1, y1 = self.boxes[m]
        return x0 + 0.9 * (x1 - x0), y0 + 0.6 * (y1 - y0)


def pointer_at(ms, clicks, panel):
    """Where the pointer is at `ms`: on Claude at first (it was just clicked), then gliding to each
    button in turn, easing in and out, to arrive HOVER ms before the click."""
    x, y = panel.target("claude")
    for t, m in clicks:
        tx, ty = panel.target(m)
        t0 = t - HOVER - GLIDE
        if ms < t0:
            break
        k = min(1.0, (ms - t0) / GLIDE)
        k = k * k * (3 - 2 * k)
        x, y = x + (tx - x) * k, y + (ty - y) * k
    return x, y


def picked_at(ms, clicks):
    m = "claude"
    for t, mm in clicks:
        if ms >= t:
            m = mm
    return m


def compose(look, panel, fb, contrast, picked, at):
    """One frame: the screen, a gap, the buttons with `picked` orange, the pointer's tip at `at`."""
    w = look.width
    out = bytearray(look.rgb(fb, contrast) + bytes(KEY) * w * GAP + panel.pics[picked])
    top = look.height + GAP
    ox, oy = int(round(at[0])) - panel.hot[0], top + int(round(at[1])) - panel.hot[1]
    for x, y, r, g, b, a in panel.cursor:
        px, py = ox + x, oy + y
        i = (py * w + px) * 3
        k = 255 - a
        out[i] = r + out[i] * k // 255
        out[i + 1] = g + out[i + 1] * k // 255
        out[i + 2] = b + out[i + 2] * k // 255
    return bytes(out)


def encode(frames, size, out_gif, check_dir=None, check_every=None):
    """Raw RGB frames, one every 33 ms, to a looping GIF; ffmpeg writes delays of 3 and 4 hundredths."""
    w, h = size
    raw = os.path.join(WORK, "frames.rgb")
    with open(raw, "wb") as f:
        for i, rgb in enumerate(frames):
            f.write(rgb)
            if check_dir and i % check_every == 0:
                base = os.path.splitext(os.path.basename(out_gif))[0]
                write_png(os.path.join(check_dir, f"{base}-{i:04d}.png"), rgb, w, h, key=KEY)
    src = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-framerate", f"1000/{FRAME_MS}", "-i", raw]
    pal = os.path.join(WORK, "palette.png")
    ff = ["ffmpeg", "-v", "error", "-y"]
    # The screen uses a few dozen colours and the buttons a few more, so the palette holds them all and
    # no dithering is needed: pixels stay crisp.
    subprocess.run(ff + src + ["-vf", "palettegen=stats_mode=full", pal], check=True)
    subprocess.run(ff + src + ["-i", pal, "-lavfi", "[0:v][1:v]paletteuse=dither=none:diff_mode=rectangle",
                               "-loop", "0", out_gif], check=True)
    set_transparent(out_gif, KEY)
    os.remove(raw)
    print(f"  {os.path.relpath(out_gif, ROOT)}: {os.path.getsize(out_gif) / 1e6:.2f} MB, {w}x{h}")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    check = "--check" in sys.argv
    out = args[0] if args else os.path.join(ROOT, "docs", "media")
    os.makedirs(out, exist_ok=True)
    env = dict(os.environ, SIM_OUT=os.path.join(WORK, "sim"))
    subprocess.run([os.path.join(ROOT, "firmware", "sim", "build.sh")], check=True, env=env)
    check_dir = os.path.join(WORK, "check") if check else None
    if check_dir:
        shutil.rmtree(check_dir, ignore_errors=True)
        os.makedirs(check_dir)

    print("==> buddy-modes.gif")
    # twice the size it is shown at, for screens with 2x pixels: the frame around the panel doubled too
    look = Look(scale=8, glass=36, bevel=16, face=44, radius=52, key=KEY)
    panel = Panel(look.width)
    pre, ev, end, clicks = hero()
    frames = record("hero", pre, ev, end, STORY_REC_AT)
    pics = (compose(look, panel, fb, contrast, picked_at(ms, clicks), pointer_at(ms, clicks, panel))
            for ms, contrast, fb in frames)
    print(f"  {len(frames)} frames, {frames[-1][0] / 1000:.1f} s")
    encode(pics, (look.width, look.height + GAP + panel.h), os.path.join(out, "buddy-modes.gif"), check_dir, 30)


if __name__ == "__main__":
    main()
