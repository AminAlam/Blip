#!/usr/bin/env python3
"""Blip running out of patience, as pictures: the real firmware in the simulator, kept waiting.

  tools/patience.py [outdir]     default build/fun: a GIF of each stage, of "finally!", of the whole
                                 story, sheet.png with all of them, and stages.png, the picture in
                                 docs/img/patience.png (needs ffmpeg)

The stage is nothing but how long the request has been open, so each one takes a single heartbeat:
the same line the bridge sends, with "t" at 120, 300, 900, 1800 or 7200 seconds.
"""
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from gifinfo import set_transparent  # noqa: E402
from oledlook import KEY, Look  # noqa: E402
from oledpng import write_sheet  # noqa: E402
from screens import THREE, TIME, answered, focus, hb, mode, waited  # noqa: E402

WORK = os.path.join(ROOT, "build", "fun", "work")
FRAME_MS = 33
STAGES = [("0-asks", 42, 5600), ("1-watch", 120, 8400), ("2-drum", 300, 8400), ("3-sigh", 900, 10400),
          ("4-web", 1800, 7000), ("5-bones", 7200, 8400)]


def record(name, steps):
    """steps: dicts (lines from the bridge), numbers (ms), "rec" and "stop". Returns [(ms, contrast, fb)]."""
    lines = ["> " + json.dumps(TIME)]
    for s in steps:
        lines.append("> " + json.dumps(s) if isinstance(s, dict) else f"rec {name}" if s == "rec" else s if s == "stop" else f"+ {s}")
    subprocess.run([os.path.join(ROOT, "build", "sim", "sim"), WORK], input="\n".join(lines) + "\n", text=True, check=True)
    with open(os.path.join(WORK, name), "rb") as f:
        data = f.read()
    n = 5 + 1024
    return [(int.from_bytes(data[i:i + 4], "little"), data[i + 4], data[i + 5:i + n]) for i in range(0, len(data), n)]


def gif(look, frames, out):
    """The frames at the rate the firmware draws them; pixels stay crisp (no dithering)."""
    raw, pal = os.path.join(WORK, "frames.rgb"), os.path.join(WORK, "palette.png")
    with open(raw, "wb") as f:
        for _, contrast, fb in frames:
            f.write(look.rgb(fb, contrast))
    src = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{look.width}x{look.height}", "-framerate", f"1000/{FRAME_MS}", "-i", raw]
    ff = ["ffmpeg", "-v", "error", "-y"]
    subprocess.run(ff + src + ["-vf", "palettegen=stats_mode=full", pal], check=True)
    subprocess.run(ff + src + ["-i", pal, "-lavfi", "[0:v][1:v]paletteuse=dither=none:diff_mode=rectangle", "-loop", "0", out], check=True)
    set_transparent(out, KEY)
    os.remove(raw)
    print(f"  {os.path.relpath(out, ROOT)}: {os.path.getsize(out) / 1e6:.2f} MB, {len(frames) * FRAME_MS / 1000:.1f} s")


def at(frames, ms):
    """The frame on screen `ms` after the recording began."""
    return max((f for f in frames if f[0] - frames[0][0] <= ms), key=lambda f: f[0])[2]


# what the answer sets off: the push runs
PUSHING = hb(THREE, focus("api", "b", verb="Run", obj="git push origin main", ic="run", t=2, tools=9, files=2, prompt="ship it"))


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "build", "fun")
    os.makedirs(WORK, exist_ok=True)
    os.makedirs(out, exist_ok=True)
    subprocess.run([os.path.join(ROOT, "firmware", "sim", "build.sh")], check=True)
    look = Look()
    sheet, best = [], []
    for name, secs, ms in STAGES:
        frames = record(name, [mode("claude"), waited(secs), 1400, "rec", ms, "stop"])
        gif(look, frames, os.path.join(out, name + ".gif"))
        shots = [at(frames, t) for t in ((300, 1500, 3000) if secs != 900 else (300, 2300, 4000))]
        sheet += shots
        best.append(shots[1 if secs in (120, 300, 1800) else 0 if secs == 42 else 2])
    for name, secs in (("finally-after-2-min", 130), ("finally-after-41-min", 2460), ("finally-after-2-h", 7260)):
        steps = answered(secs, 4600)
        frames = record(name, steps[:2] + [1400, "rec", 1400] + steps[3:] + ["stop"])
        gif(look, frames, os.path.join(out, name + ".gif"))
        sheet += [at(frames, 1400 + t) for t in (250, 1100, 2600)]
    # the whole story, a few seconds a stage
    steps = [mode("claude"), waited(42), 1400, "rec", 2800]
    for _, secs, _ in STAGES[1:]:
        steps += [waited(secs), 5200 if secs == 900 else 4200]
    steps += [{"evt": "answered", "name": "api", "waited": 7204}, PUSHING, 5200, "stop"]
    gif(look, record("story", steps), os.path.join(out, "story.gif"))
    write_sheet(os.path.join(out, "sheet.png"), sheet, cols=3, scale=4)
    write_sheet(os.path.join(out, "stages.png"), best + sheet[-3:], cols=3, scale=4)
    for f in os.listdir(WORK):
        os.remove(os.path.join(WORK, f))
    os.rmdir(WORK)
    print(f"  {os.path.relpath(out, ROOT)}/sheet.png: a row for each, in that order; stages.png: one picture of each")


if __name__ == "__main__":
    main()
