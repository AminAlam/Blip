#!/usr/bin/env python3
"""The README's screen animations: the real firmware, in the simulator, living through a short story.

  tools/media_screens.py [outdir]            docs/media/buddy-story.gif and screens-tour.gif
  tools/media_screens.py [outdir] --check    also write a few frames of each as PNGs into build/media/check

The simulator (firmware/sim, built into build/media/sim) is fed the same JSON lines the bridge sends,
at the moments it would send them, and records every frame the firmware draws (one every 33 ms). Each
frame is drawn like the panel (tools/oledlook.py) and the frames become a GIF with ffmpeg's
palettegen + paletteuse. No buddy and no bridge needed.

The story loops without a seam: it starts and ends on the idle face, and the loop is cut where the
frame after the last one is the first one again, or else in the middle of a blink, at a moment when
the pips in the strip beat just as they did at the start (see seam() and best_story()).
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
from oledlook import KEY, Look, write_png  # noqa: E402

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
    the recording, the (ms, line) events, the end, and where the loop may be cut."""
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
    end = later + 5000
    # the loop: at least a second of the idle face before the prompt and after the face is back
    marks = {"head": (300, P - 1000), "tail": (later + 1000, end), "length": (13600, 15400)}
    return pre, ev, end, marks


def align(t, period):
    """The moment nearest to t (ms after the recording starts) at which millis() starts a new
    `period` beat (the lamp's is 1.4 s), give or take the simulator's 11 ms steps."""
    a = BOOT_MS + STORY_REC_AT + t
    late = (-a) % period
    return (t + late if late <= period // 2 else t + late - period) + 20


# ------------------------------------------------------------------ the tour

def tour():
    """The other screens, as the bridge switches modes: clock (the buddy peeks), sessions, today, usage, timer."""
    ev = []
    quiet = [sess("api", "i", False, 720), sess("web", "i", True, 190), sess("docs", "i", False, 1260)]
    web_idle = focus("web", "i", t=190, tools=11, files=3, res="done", dur=134, todo=[4, 4], prompt=PROMPT)
    busy = [sess("api", "i", False, 760), sess("web", "b", True, 155, "Edit"), sess("docs", "b", False, 31, "Read")]
    web_busy = focus("web", "b", verb="Edit", obj="server.js", ic="edit", t=155, tools=14, files=3,
                     prompt="make the login tests pass", todo=[3, 7], task="Fixing the auth tests")
    week = ["week", 11.7, 14, "resets Fri 03:00", 1, "left this week"]
    fable = ["Fable", 3.6, 14, "resets Fri 03:00", 0, "left: Fable week"]
    usage = {"usage": {"as": "as of 21:40", "stale": 0, "lim": [week, fable],
                       "days": [0, 855, 443, 274, 504, 2249, 3933], "wd": 5, "wk": 1}}

    pre = [TIME, mode("clock"), hb(quiet, web_idle), usage]
    t = 500
    ev.append((t, "peek"))                     # the buddy peeks in: up, a look around, down again (3.9 s)
    t += 3900
    ev.append((t, hb(busy, web_busy, tools=91)))   # meanwhile you got two sessions working
    ev.append((t, mode("sessions")))
    t += 1900
    ev.append((t, mode("stats")))
    t += 1900
    ev.append((t, mode("usage")))
    t += 2100
    # a 25 minute timer, from the Mac: the bridge sends the timer, the mode, then a heartbeat
    ev.append((t, {"cmd": "timer", "left": 1500, "total": 1500, "label": "focus"}))
    ev.append((t, mode("timer")))
    ev.append((t, hb(busy, dict(web_busy, t=163), tools=93)))
    t += 1800
    return pre, ev, t, None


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


def lit(fb, pages):
    return sum(bin(b).count("1") for p in pages for b in fb[p * 128:(p + 1) * 128])


def seam(frames, marks, target=14500):
    """First and last frame (the last one excluded) for a loop without a visible seam, and a score
    (lower is better), or None.

    Both ends of the story are the idle face, but its eyes wander to random places, so the picture
    at the end is rarely the one at the start. Best is a frame at the end that is exactly a frame at
    the start. Else the loop is cut where the buddy blinks: the GIF ends with its eyes shut and
    starts with the first frame after another blink, so the eyes just open looking somewhere else.
    Either way the strip must go on as if nothing happened: the pips beat with the clock, so a
    few frames on each side of the cut are compared too (none of them may differ, ideally)."""
    lo, hi = marks["head"]
    tlo, thi = marks["tail"]
    nlo, nhi = marks["length"]
    heads = [i for i, f in enumerate(frames) if lo <= f[0] <= hi]
    tails = [i for i, f in enumerate(frames) if tlo <= f[0] <= thi]
    cache = {}

    def shut(i):
        if i not in cache:
            cache[i] = 0 <= i < len(frames) and lit(frames[i][2], range(2, 8)) < 120
        return cache[i]

    def run(i, step):   # shut frames from i on, going `step`
        n = 0
        while shut(i + n * step):
            n += 1
        return n

    pairs = []
    first = {}
    for h in heads:
        first.setdefault(frames[h][1:], []).append(h)
    for t in tails:
        pairs += [(h, t, 0) for h in first.get(frames[t][1:], [])]
    # a cut inside a blink: the GIF ends with the eyes shut and starts with them still shut, or
    # opening; together the two halves of the blink last about as long as a blink does
    ends = [t for t in tails if shut(t - 1)]
    starts = [h for h in heads if shut(h - 1)]
    pairs += [(h, t, 1) for t in ends for h in starts if 3 <= run(t - 1, -1) + run(h, 1) <= 5]

    def strip_breaks(h, t):
        return sum(frames[h + k][2][:256] != frames[t + k][2][:256]
                   for k in range(-6, 7) if h + k >= 0 and t + k < len(frames))

    best = None
    for h, t, blink in pairs:
        n = frames[t][0] - frames[h][0]
        if not nlo <= n <= nhi:
            continue
        score = (blink, strip_breaks(h, t), abs(n - target))
        if best is None or score < best[0]:
            best = (score, h, t)
    return best


def best_story():
    """Tries timings until the loop's ends meet well. The prompt's time moves the start of the
    loop; when web's turn ends moves the rest, in steps of the simulator's 11 ms, so a blink at
    the end can fall on the pips' beat as it was at the start."""
    best = None

    def good():
        return best and best[0][0][1] == 0 and best[0][0][2] < 600

    for summary in (2300, 2500):
        for P in range(3500, 5600, 66):
            for finish in range(600, 1000, 11):
                pre, ev, end, marks = story(P, summary, finish)
                frames = record("story", pre, ev, end, STORY_REC_AT)
                found = seam(frames, marks, target=14000)
                if found and (best is None or found[0] < best[0][0]):
                    best = (found, (P, summary, finish))
                if good():
                    break
            if good():
                break
        if good():
            break
    if best is None:
        sys.exit("no loop point found: make the idle stretches at the start and the end longer")
    (score, h, t), (P, summary, finish) = best
    pre, ev, end, marks = story(P, summary, finish)
    frames = record("story", pre, ev, end, STORY_REC_AT)
    how = "at a blink" if score[0] else "on the same frame"
    print(f"  prompt at {P} ms, done {finish} ms after allow, summary {summary} ms; loop {(frames[t][0] - frames[h][0]) / 1000:.2f} s, cut {how}"
          + (f", the strip jumps in {score[1]} frames there" if score[1] else ""))
    return frames[h:t]


# ------------------------------------------------------------------ GIF

def encode(frames, look, out_gif, check_dir=None, check_every=None):
    """Frames as the firmware draws them, one every 33 ms; ffmpeg writes delays of 3 and 4 hundredths."""
    raw = os.path.join(WORK, "frames.rgb")
    with open(raw, "wb") as f:
        for ms, contrast, fb in frames:
            f.write(look.rgb(fb, contrast))
    size = f"{look.width}x{look.height}"
    src = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", size, "-framerate", f"1000/{FRAME_MS}", "-i", raw]
    pal = os.path.join(WORK, "palette.png")
    ff = ["ffmpeg", "-v", "error", "-y"]
    # The frames use only a few dozen colours, so the palette holds every one of them exactly and no
    # dithering is needed: pixels stay crisp.
    subprocess.run(ff + src + ["-vf", "palettegen=stats_mode=full", pal], check=True)
    subprocess.run(ff + src + ["-i", pal, "-lavfi", "[0:v][1:v]paletteuse=dither=none:diff_mode=rectangle",
                               "-loop", "0", out_gif], check=True)
    set_transparent(out_gif, KEY)
    if check_dir:
        os.makedirs(check_dir, exist_ok=True)
        base = os.path.splitext(os.path.basename(out_gif))[0]
        for i in range(0, len(frames), check_every):
            write_png(os.path.join(check_dir, f"{base}-{i:04d}.png"), look.rgb(frames[i][2], frames[i][1]), look.width, look.height)
    os.remove(raw)
    print(f"  {os.path.relpath(out_gif, ROOT)}: {len(frames)} frames, {os.path.getsize(out_gif) / 1e6:.2f} MB, {size}")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    check = "--check" in sys.argv
    out = args[0] if args else os.path.join(ROOT, "docs", "media")
    os.makedirs(out, exist_ok=True)
    env = dict(os.environ, SIM_OUT=os.path.join(WORK, "sim"))
    subprocess.run([os.path.join(ROOT, "firmware", "sim", "build.sh")], check=True, env=env)
    look = Look(scale=4)
    check_dir = os.path.join(WORK, "check") if check else None
    if check_dir and os.path.isdir(check_dir):
        shutil.rmtree(check_dir)

    print("==> buddy-story.gif")
    encode(best_story(), look, os.path.join(out, "buddy-story.gif"), check_dir, 15)

    print("==> screens-tour.gif")
    pre, ev, end, _ = tour()
    frames = record("tour", pre, ev, end, 1000)
    encode(frames, look, os.path.join(out, "screens-tour.gif"), check_dir, 15)


if __name__ == "__main__":
    main()
