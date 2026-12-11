#!/usr/bin/env python3
"""Product shots of the printed robot, rendered from the real case and the real firmware:

  tools/media_robot.py [outdir] [still] [moods] [cutout] [--cdp <url>] [--port <p>]

    still    robot.webp: the head clipped on a monitor, its screen asking for you
    moods    robot-moods.webp: the same head, kept waiting, in six seconds: a question, then it checks
             its watch, drums its fingers, sighs, gathers cobwebs, and you answer: finally!
    cutout   site/img/desk.webp: the head on its own, transparent around it, for the website

outdir is docs/media (still, moods); the cutout always goes to site/img. With no part named, all three.

The parts are the committed STLs in case/print, put together where tools/media_robot_scene.js says (the
inverse of each part's print orientation in case/buddy_case.scad, whose numbers OpenSCAD reads out).
The screen shows frames from the firmware in the simulator (firmware/sim, built in build/media/sim),
fed the lines the bridge sends, as in tools/screens.py. three.js is fetched from the npm registry into
build/media/robot (checked against its published hash) and never committed. A browser draws the
pictures (tools/media_robot.mjs): a local Chrome, headless, or one elsewhere with --cdp, which must
reach this machine's port <p> as http://127.0.0.1:<p> (ssh -R <p>:127.0.0.1:<p> <host>). Without a
GPU, Chromium needs --enable-unsafe-swiftshader; all three take about 20 minutes that way.

Needs OpenSCAD, node, ffmpeg, cwebp and img2webp (brew install webp), and what `make screens` needs.
"""
import base64
import math
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from oledlook import rows_of  # noqa: E402
from screens import API_ASK, focus, hb, mode  # noqa: E402

WORK = os.path.join(ROOT, "build", "media", "robot")
SIM = os.path.join(ROOT, "build", "media", "sim", "sim")
OPENSCAD = shutil.which("openscad") or "/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD"
THREE_VERSION = "0.170.0"
THREE_SHA512 = "FQK+LEpYc0fBD+J8g6oSEyyNzjp+Q7Ks1C568WWaoMRLW+TkNNWmenWeGgJjV105Gd+p/2ql1ZcjYvNiPZBhuQ=="
TIME = {"time": [1796416346 + 43 * 60, 3600]}   # a Friday evening, as tools/screens.py


# ------------------------------------------------------------------ dependencies

def fetch_three():
    """three.js from the npm registry, once: build/media/robot/three/package."""
    dest = os.path.join(WORK, "three")
    mark = os.path.join(dest, "version")
    if os.path.exists(mark) and open(mark).read() == THREE_VERSION:
        return
    print(f"==> three.js {THREE_VERSION}")
    url = f"https://registry.npmjs.org/three/-/three-{THREE_VERSION}.tgz"
    data = urllib.request.urlopen(url, timeout=120).read()
    got = base64.b64encode(hashlib.sha512(data).digest()).decode()
    if got != THREE_SHA512:
        sys.exit(f"three-{THREE_VERSION}.tgz does not match its published hash")
    shutil.rmtree(dest, ignore_errors=True)
    os.makedirs(dest)
    tgz = os.path.join(WORK, f"three-{THREE_VERSION}.tgz")
    with open(tgz, "wb") as f:
        f.write(data)
    # only what the page loads: the library and its add-ons
    subprocess.run(["tar", "-xzf", tgz, "-C", dest, "package/build", "package/examples/jsm", "package/LICENSE"], check=True)
    os.remove(tgz)
    with open(mark, "w") as f:
        f.write(THREE_VERSION)


DIMS = ["W", "H", "D", "wall", "ear_y", "ear_z", "ear_d", "ear_t", "ant_x", "clip_w", "monitor_t", "plate_t",
        "pcb_z", "pcb_y0", "glass_t", "glass_w", "glass_h"]


def case_dims():
    """The numbers the scene needs, as case/buddy_case.scad works them out."""
    scad = os.path.join(WORK, "dims.scad")
    with open(scad, "w") as f:
        f.write(f"include <{os.path.join(ROOT, 'case', 'buddy_case.scad')}>\n"
                f"echo(dims = [{', '.join(DIMS)}, top_z(ant_x) - wall - 1]);\n")
    out = os.path.join(WORK, "dims.echo")
    subprocess.run([OPENSCAD, "-D", 'view="none"', "-o", out, scad], check=True, capture_output=True)
    m = re.search(r"dims = \[([^\]]*)\]", open(out).read())
    vals = [float(v) for v in m.group(1).split(",")]
    d = dict(zip(DIMS + ["ant_z0"], vals))
    return d


# ------------------------------------------------------------------ the firmware's frames

def record(name, pre, events, end, rec_at=1400):
    """Run the simulator: `pre` lines, then the recording, with events [(ms, line)] from its start.
    Returns [(ms from the start, contrast, fb)]."""
    lines = ["> " + json.dumps(l) for l in [TIME] + pre] + [f"+ {rec_at}", f"rec {name}.rec"]
    now = 0
    for t, line in sorted(events, key=lambda e: e[0]):
        if t > now:
            lines.append(f"+ {t - now}")
            now = t
        lines.append("> " + json.dumps(line))
    lines += [f"+ {end - now}", "stop"]
    d = os.path.join(WORK, "sim")
    os.makedirs(d, exist_ok=True)
    subprocess.run([SIM, d], input="\n".join(lines) + "\n", text=True, check=True)
    data = open(os.path.join(d, name + ".rec"), "rb").read()
    frames, start = [], None
    for i in range(0, len(data), 1029):
        ms = int.from_bytes(data[i:i + 4], "little")
        start = ms if start is None else start
        frames.append((ms - start, data[i + 4], data[i + 5:i + 1029]))
    return frames


def at(frames, ms):
    """The frame on screen `ms` after the recording started."""
    best = frames[0]
    for f in frames:
        if f[0] <= ms:
            best = f
    return best


def screen(frame):
    return {"fb": base64.b64encode(frame[2]).decode(), "contrast": frame[1]}


# the question on the screen: the one in the README's main animation
QUESTION = dict(API_ASK, verb="Answer", obj="Which cache should the sessions use?", ic="ask", prompt="")


# ------------------------------------------------------------------ the look

DESK = {
    "background": "#221e1b",
    "wall": {"top": "#34302c", "bottom": "#191715", "glow": "rgba(236,132,64,0.55)", "glowMid": "rgba(160,84,40,0.22)", "glowR": 0.2,
             "behind": [0, 30, 30]},
    "monitor": True, "monitorRight": 72, "screen": 0.2,
    "env": 1.0,
    "studio": {"room": "#0d0b0a", "floor": "#3a2a1e", "box": 0.25,
               "glare": {"az": -30, "el": 16, "w": 50, "h": 10, "power": 0.6, "color": "#ffffff"}},
    "lights": {
        "key": {"az": -30, "el": 32, "w": 40, "h": 30, "power": 5.0, "color": "#fff3e6"},
        "fill": {"az": 62, "el": 8, "w": 34, "h": 30, "power": 1.0, "color": "#e9efff"},
        "rim": {"az": 148, "el": 32, "w": 30, "h": 22, "power": 3.6, "color": "#ffe0c4"},
    },
    "dome": {"power": 1.6, "cool": "#d9dee8", "warm": "#efd9c4"},
    "oled": 1.15, "oledGlow": 12, "bloom": 0.7, "bloomThreshold": 0.05, "exposure": 1.0,
}

CAM_STILL = {"at": [3, 22, 20], "az": 30, "el": 12, "dist": 360, "fov": 17, "aperture": 3.0}


# ------------------------------------------------------------------ the still

def asking(secs, q=None):
    """The bridge's heartbeat while api has waited `secs` for an answer (api pinned to the screen)."""
    return hb([("website", "b", 0, 154, "Edit"), ("api", "w", 1, secs, "Answer"), ("docs", "i", 0, 900, "")], dict(q or QUESTION, t=secs))


STILL_AT = 12600    # in the moods' run: five minutes in, drumming its fingers, the lamp on


def still_jobs(size, samples, frames):
    return [{"out": os.path.join(WORK, "still.png"), "width": size[0], "height": size[1], "samples": samples,
             "screen": screen(at(frames, STILL_AT)), "camera": CAM_STILL, "look": DESK}]


# ------------------------------------------------------------------ the moods
# One run of the simulator: api thinks, asks, and is kept waiting, a stage every 6 s (each heartbeat
# says how long it has waited: that is all the firmware goes by), then the answer comes. The film
# takes a stretch of each stage, so six seconds cover half an hour; the head moves along.

THINKING = focus("api", "b", verb="Thinking", ic="think", t=1, prompt="make the sessions survive a restart")
BUSY = [("website", "b", 0, 154, "Edit"), ("api", "b", 1, 1, "Thinking"), ("docs", "i", 0, 900, "")]
SIM_EVENTS = [(0, hb(BUSY, THINKING)), (2000, asking(3)), (5000, asking(130)), (11000, asking(310)), (17000, asking(910)),
              (23000, asking(1860)), (29000, {"evt": "answered", "name": "api", "waited": 1872}), (29000, hb(BUSY, THINKING))]
# (what, sim ms where the stretch starts, seconds of film, sim seconds per film second)
SEGMENTS = [("think", 1400, 0.4, 1), ("ask", 2000, 0.6, 1), ("watch", 5000, 0.72, 1), ("drum", 11000, 0.72, 1),
            ("sigh", 18000, 1.0, 1.25), ("web", 23700, 0.8, 1.1), ("finally", 29000, 1.36, 1), ("back", 32000, 0.4, 1)]
FPS = 25


def ease(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def bump(x):
    """0 -> 1 -> 0 as x goes from 0 to 1."""
    return math.sin(math.pi * x) if 0 < x < 1 else 0.0


def pose(name, u, secs):
    """The head's pose `secs` into a stretch (u: 0-1 through it): degrees forward (rx), to its right (ry), mm up (dz)."""
    if name == "ask":       # a start: up and back
        h = bump(secs / 0.26)
        return {"rx": -2 * h, "ry": 0, "dz": 1.2 * h}
    if name == "watch":     # a look at its wrist
        return {"rx": 0, "ry": 2.5 * ease(secs / 0.3), "dz": 0}
    if name == "drum":      # impatient nods, in time with its fingers
        k, fade = ease(1 - secs / 0.2), 1 - ease((secs - 0.5) / 0.22)
        return {"rx": 1.2 * abs(math.sin(secs * math.pi / 0.45)) * fade, "ry": 2.5 * k, "dz": 0}
    if name == "sigh":      # breathe in, then all the way out, and droop
        up = ease(u / 0.3) * (1 - ease((u - 0.3) / 0.4))
        down = ease((u - 0.3) / 0.5)
        return {"rx": -2 * up + 4.5 * down, "ry": 0, "dz": 0.8 * up}
    if name == "web":       # slumped
        return {"rx": 4.5, "ry": -2.0 * ease(secs / 0.5), "dz": 0}
    if name == "finally" and secs < 0.42:   # a start: it rattles, as the firmware's Blip does (drawFinally)
        k = ease(secs / 0.15)
        return {"rx": 4.5 * (1 - k), "ry": -2.0 * (1 - k) + (0.9 if int(secs / 0.045) % 2 else -0.9) * k, "dz": 0}
    if name in ("finally", "back"):   # then hops for joy, in time with the one on its screen; back: the last ones
        t = (secs - 0.42 if name == "finally" else 0.94 + secs) * 1000
        k = 1 - ease(secs / 0.35) if name == "back" else 1
        beat = t / 400
        hop = abs(math.sin(beat * math.pi)) * max(2.0, 9 - beat * 1.4) * k
        return {"rx": -1.5 * hop / 9, "ry": 1.2 * math.sin(t * 2 * math.pi / 420) * k, "dz": 0.3 * hop}
    return {"rx": 0, "ry": 0, "dz": 0}


CAM_MOODS = {"at": [2, 20, 25], "az": 26, "el": 10, "dist": 355, "fov": 17, "aperture": 2.4}


def moods_frames():
    end = max(t for t, _ in SIM_EVENTS) + 6000
    return record("moods", [mode("claude"), hb(BUSY, THINKING)], SIM_EVENTS, end)


def moods_jobs(size, samples, frames):
    total = sum(seg[2] for seg in SEGMENTS)
    jobs, d = [], os.path.join(WORK, "moods")
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    for i in range(int(round(total * FPS))):
        t, t0 = i / FPS, 0.0
        for name, sim0, dur, speed in SEGMENTS:
            if t < t0 + dur:
                break
            t0 += dur
        secs = t - t0
        jobs.append({"out": os.path.join(d, f"f{i:03d}.png"), "width": size[0], "height": size[1], "samples": samples,
                     "screen": screen(at(frames, sim0 + secs * 1000 * speed)), "head": pose(name, secs / dur, secs),
                     "camera": CAM_MOODS, "look": DESK})
    return jobs


# ------------------------------------------------------------------ the cutout, for the website
# The head and its clip on their own, transparent around them, like the picture it replaces: the
# whole clip shows, back arm and all. The screen: Blip at rest, looking at you.

CAM_CUTOUT = {"at": [3, 17, 14], "az": 32, "el": 16, "dist": 395, "fov": 17, "aperture": 0}
CUTOUT = dict(DESK, background=None, wall=None, monitor=False)
IDLE = focus("api", "i", t=600, res="done", dur=252, tools=23, files=5)


def cutout_jobs(size, samples):
    frames = record("idle", [mode("claude"), hb([("api", "i", 1, 600, "")], IDLE)], [], 4000)
    # the face looks around: take a frame with its eyes open and straight ahead (as tools/media_case.py)
    def score(f):
        rows = rows_of(f[2])
        cols = [x for y in range(20, 60) for x in range(128) if rows[y] >> x & 1]
        return (len(cols) < 300, abs(sum(cols) / max(1, len(cols)) - 64))
    return [{"out": os.path.join(WORK, "cutout.png"), "width": size[0], "height": size[1], "samples": samples,
             "screen": screen(min(frames, key=score)), "camera": CAM_CUTOUT, "look": CUTOUT}]


# ------------------------------------------------------------------ files

def done(path):
    print(f"  {os.path.relpath(path, ROOT)}: {os.path.getsize(path) / 1e3:.0f} KB", flush=True)


def scaled(src, dst, w, h):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-vf", f"scale={w}:{h}:flags=lanczos", dst], check=True)


def main():
    args = [a for a in sys.argv[1:]]
    opts = {}
    for k in ("--cdp", "--port", "--samples"):
        if k in args:
            i = args.index(k)
            opts[k] = args[i + 1]
            del args[i:i + 2]
    parts = [a for a in args if a in ("still", "moods", "cutout")]
    rest = [a for a in args if a not in parts]
    out = rest[0] if rest else os.path.join(ROOT, "docs", "media")
    parts = parts or ["still", "moods", "cutout"]
    for tool in ("node", "ffmpeg", "cwebp", "img2webp"):
        if not shutil.which(tool):
            sys.exit(f"{tool} not found" + (" (brew install webp)" if "webp" in tool else ""))
    os.makedirs(WORK, exist_ok=True)
    os.makedirs(out, exist_ok=True)
    fetch_three()
    env = dict(os.environ, SIM_OUT=os.path.dirname(SIM))
    subprocess.run([os.path.join(ROOT, "firmware", "sim", "build.sh")], check=True, env=env)
    with open(os.path.join(WORK, "scene.json"), "w") as f:
        json.dump({"dims": case_dims()}, f)

    # what to draw: rendered at twice the size (the still, the cutout) and scaled down, or as it is (the film)
    samples = int(opts["--samples"]) if "--samples" in opts else None
    jobs = []
    frames = moods_frames() if "still" in parts or "moods" in parts else None
    if "still" in parts:
        jobs += still_jobs((2400, 1800), samples or 128, frames)
    if "cutout" in parts:
        jobs += cutout_jobs((840, 1466), samples or 96)
    if "moods" in parts:
        jobs += moods_jobs((960, 720), samples or 40, frames)
    with open(os.path.join(WORK, "jobs.json"), "w") as f:
        json.dump(jobs, f)
    print(f"==> {len(jobs)} pictures", flush=True)
    cmd = ["node", os.path.join(ROOT, "tools", "media_robot.mjs"), "--work", WORK]
    for k in ("--cdp", "--port"):
        if k in opts:
            cmd += [k, opts[k]]
    subprocess.run(cmd, check=True)

    if "still" in parts:
        png = os.path.join(WORK, "still-1200.png")
        scaled(os.path.join(WORK, "still.png"), png, 1200, 900)
        dst = os.path.join(out, "robot.webp")
        subprocess.run(["cwebp", "-quiet", "-q", "95", "-m", "6", "-sharp_yuv", png, "-o", dst], check=True)
        done(dst)
    if "cutout" in parts:
        png = os.path.join(WORK, "cutout-420.png")
        scaled(os.path.join(WORK, "cutout.png"), png, 420, 733)
        dst = os.path.join(ROOT, "site", "img", "desk.webp")
        subprocess.run(["cwebp", "-quiet", "-q", "95", "-alpha_q", "100", "-m", "6", "-sharp_yuv", "-exact", png, "-o", dst], check=True)
        done(dst)
    if "moods" in parts:
        dst = os.path.join(out, "robot-moods.webp")
        pics = sorted(os.path.join(WORK, "moods", f) for f in os.listdir(os.path.join(WORK, "moods")))
        subprocess.run(["img2webp", "-loop", "0", "-min_size", "-lossy", "-q", "80", "-m", "6", "-sharp_yuv", "-d", str(1000 // FPS)] + pics
                       + ["-o", dst], check=True, capture_output=True)
        done(dst)


if __name__ == "__main__":
    main()
