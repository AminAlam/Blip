#!/usr/bin/env python3
"""The README's case pictures, rendered with OpenSCAD from the real model (case/buddy_case.scad):

  tools/media_case.py [outdir]                 case-turntable.gif, case-assembly.gif, case-hero.png
  tools/media_case.py [outdir] turntable ...   only some of them (turntable, assembly, hero)

Views and poses are in tools/case_media.scad, which includes the model without changing it. The
display shows frames drawn by the real firmware, from the simulator (see tools/media_screens.py).
Frames are rendered at twice the size and scaled down, so edges come out smooth; ffmpeg's
palettegen + paletteuse make the GIFs. Intermediate files go to build/media/case.
"""
import math
import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import media_screens as ms  # noqa: E402
from gifinfo import set_transparent  # noqa: E402
from oledlook import rows_of  # noqa: E402

WORK = os.path.join(ROOT, "build", "media", "case")
SCAD = os.path.join(ROOT, "tools", "case_media.scad")
OPENSCAD = shutil.which("openscad") or "/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD"
JOBS = max(2, (os.cpu_count() or 4) - 2)


# ------------------------------------------------------------------ the display's picture

def screen_frames():
    """Frames from the firmware for the display: [idle face, ...]."""
    sessions = [ms.sess("api", "i", False, 720), ms.sess("web", "i", True, 900), ms.sess("docs", "i", False, 1260)]
    idle = ms.focus("web", "i", t=900, tools=11, files=3, res="done", dur=134, todo=[4, 4], prompt=ms.PROMPT)
    pre = [ms.TIME, ms.mode("claude"), ms.hb(sessions, idle)]
    frames = ms.record("case", pre, [], 1500, 400)
    # the face looks around: take a frame with its eyes open and straight ahead, if there is one
    def score(f):
        rows = rows_of(f[2])
        cols = [x for y in range(20, 60) for x in range(128) if rows[y] >> x & 1]
        return (len(cols) < 300, abs(sum(cols) / max(1, len(cols)) - 64))
    return [min(frames, key=score)[2]]


def rects(fb):
    """Lit pixels as rectangles [x, y, w, h]: runs along each row, stacked when the rows repeat."""
    rows = rows_of(fb)
    out, open_ = [], {}
    for y in range(64):
        runs, x = [], 0
        while x < 128:
            if rows[y] >> x & 1:
                x0 = x
                while x < 128 and rows[y] >> x & 1:
                    x += 1
                runs.append((x0, x - x0))
            x += 1
        nxt = {}
        for r in runs:
            if r in open_ and y != 16:   # never across the band between yellow and blue
                rect = open_.pop(r)
                rect[3] += 1
                nxt[r] = rect
            else:
                nxt[r] = [r[0], y, r[1], 1]
        out += open_.values()
        open_ = nxt
    out += open_.values()
    return out


def write_screens(fbs):
    os.makedirs(WORK, exist_ok=True)
    body = ",\n".join("  [" + ", ".join(f"[{x},{y},{w},{h}]" for x, y, w, h in rects(fb)) + "]" for fb in fbs)
    with open(os.path.join(WORK, "screen.scad"), "w") as f:
        f.write("// written by tools/media_case.py: the display's pictures, from the firmware\nscreens = [\n" + body + "\n];\n")


# ------------------------------------------------------------------ OpenSCAD

def render(png, camera, size, scheme="Tomorrow", **params):
    """One picture. camera: (center x, y, z, rot x, y, z, distance), OpenSCAD's gimbal camera."""
    args = [OPENSCAD, "-o", png, "-D", 'view="media"', "--camera=" + ",".join(f"{c:.3f}" for c in camera),
            f"--imgsize={size[0]},{size[1]}", f"--colorscheme={scheme}", "--render", "--backend=manifold",
            "--projection=perspective"]
    for k, v in params.items():
        args += ["-D", f"{k}={v:.4f}" if isinstance(v, float) else f'{k}="{v}"' if isinstance(v, str)
                 else f"{k}={str(v).lower()}"]
    r = subprocess.run(args + [SCAD], capture_output=True, text=True)
    if r.returncode or not os.path.exists(png) or "ERROR" in r.stderr:
        sys.exit(f"openscad failed for {png}:\n{r.stderr[-2000:]}")


def render_all(jobs):
    with ThreadPoolExecutor(JOBS) as pool:
        list(pool.map(lambda j: render(*j[0], **j[1]), jobs))


def gif(pattern, fps, out, width, dither="none", colors=256, extra=""):
    """PNG frames (rendered at twice the size) to a looping GIF, `width` pixels wide."""
    pal = os.path.join(WORK, "palette.png")
    scale = f"scale={width}:-1:flags=lanczos"
    ff = ["ffmpeg", "-v", "error", "-y", "-framerate", str(fps), "-i", pattern]
    subprocess.run(ff + ["-vf", f"{scale}{extra},palettegen=max_colors={colors}:stats_mode=full", pal], check=True)
    subprocess.run(ff + ["-i", pal, "-lavfi", f"[0:v]{scale}{extra}[v];[v][1:v]paletteuse=dither={dither}:diff_mode=rectangle",
                         "-loop", "0", out], check=True)
    print(f"  {os.path.relpath(out, ROOT)}: {os.path.getsize(out) / 1e6:.2f} MB")


# ------------------------------------------------------------------ the turntable
# A card as tall as the popover's picture (docs/media/popover.gif, tools/media_app.py), on the same
# dark desktop with the same rounded corners, so the README can show the two side by side. OpenSCAD
# draws the head on black (the Starnight colours); "lighten" puts it on the desktop, whose colours are
# only a little lighter than black, so its edges blend in.

TT_CENTER = (0, 22, 13)     # middle of the head with its clip, antenna included
TT_TILT = 68                # 90 = level, less = looking down
TT_DIST = 460               # turning, the head takes up to 86% of the card's width
CARD_W = 640                # px; the README shows it at half that, beside the popover
DESKTOP = ((0.10, 0.105, 0.125), (0.075, 0.08, 0.095))   # top and bottom, as desktop() in tools/media_app.swift
CORNER = 24                 # px, as picture(corner: 12) at 2x in tools/media_app.swift
KEY = (0xFF, 0x00, 0xFF)    # outside the corners: transparent in the GIF


def card_height(out):
    """The popover picture's height, so the two cards match: from popover.gif next to `out`, or the
    committed one."""
    for d in (out, os.path.join(ROOT, "docs", "media")):
        p = os.path.join(d, "popover.gif")
        if os.path.exists(p):
            head = open(p, "rb").read(10)
            return head[8] | head[9] << 8
    return 1633


def desktop(w, h):
    """The card's backdrop as raw RGB: the desktop's gradient, the corners KEY."""
    top, bottom = DESKTOP
    rows = []
    for y in range(h):
        k = y / (h - 1)
        c = bytes(int(round(255 * (a + (b - a) * k))) for a, b in zip(top, bottom))
        row = bytearray(c * w)
        dy = max(CORNER - y - 0.5, y + 0.5 - (h - CORNER), 0)
        if dy:
            for x in list(range(CORNER)) + list(range(w - CORNER, w)):
                dx = max(CORNER - x - 0.5, x + 0.5 - (w - CORNER), 0)
                if dx * dx + dy * dy > CORNER * CORNER:
                    row[x * 3:x * 3 + 3] = bytes(KEY)
        rows.append(bytes(row))
    return b"".join(rows)


def turntable(out, frames=48, fps=12):
    d = os.path.join(WORK, "turntable")
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    w, h = CARD_W, card_height(out)
    jobs = []
    for i in range(frames):
        rz = 30 - 360 * i / frames      # start with the face turned a little toward you, in the light
        cam = TT_CENTER + (TT_TILT, 0, rz, TT_DIST)
        jobs.append(((os.path.join(d, f"f{i:03d}.png"), cam, (2 * w, 2 * h)), dict(media="turntable", scheme="Starnight")))
    render_all(jobs)
    back = os.path.join(d, "desktop.rgb")
    with open(back, "wb") as f:
        f.write(desktop(w, h))
    pal = os.path.join(d, "palette.png")
    ff = ["ffmpeg", "-v", "error", "-y", "-framerate", str(fps), "-i", os.path.join(d, "f%03d.png"),
          "-stream_loop", "-1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-i", back]
    card = (f"[0:v]scale={w}:{h}:flags=lanczos,format=gbrp[m];[1:v]format=gbrp[b];"
            f"[b][m]blend=all_mode=lighten:shortest=1,format=rgb24")
    subprocess.run(ff + ["-filter_complex", f"{card},palettegen=stats_mode=full", "-update", "1", pal], check=True)
    subprocess.run(ff + ["-i", pal, "-filter_complex", f"{card}[c];[c][2:v]paletteuse=dither=none:diff_mode=rectangle",
                         "-frames:v", str(frames), "-loop", "0", out], check=True)
    set_transparent(out, KEY)
    print(f"  {os.path.relpath(out, ROOT)}: {os.path.getsize(out) / 1e6:.2f} MB, {w}x{h}")


# ------------------------------------------------------------------ the assembly
# In the order of docs/03-case.md: display onto its pins, the frame over it, the Nano into the back
# cover, the clip into its dovetail, the cover closes, ears and antenna. Each part has a progress,
# 0 = where it waits, 1 = in place, and moves along the path the real part takes (the same poses
# case/check.sh checks for collisions).

EXPLODED = dict(disp_out=45.0, frame_out=64.0, cover_out=92.0, nano_away=32.0, nano_tilt=14.0, nano_slide=8.0,
                clip_back=17.0, clip_down=16.0, ear_out=14.0, ant_up=10.0)


def ease(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def seg(q, a, b):
    return ease((q - a) / (b - a))


def pose(p):
    """OpenSCAD parameters for the parts' progress p (a dict, 0..1 each)."""
    E = EXPLODED
    q = p["nano"]   # towards the seats, tilted and lifted; slide under the bar; swing down into the fingers
    a, b, c = seg(q, 0, 0.45), seg(q, 0.45, 0.72), seg(q, 0.72, 1)
    k = p["clip"]   # up under the notch in the floor, then forward into the dovetail
    return dict(
        disp_out=E["disp_out"] * (1 - ease(p["display"])),
        frame_out=E["frame_out"] * (1 - ease(p["frame"])),
        nano_away=E["nano_away"] * (1 - a),
        nano_slide=E["nano_slide"] - (E["nano_slide"] - 0.5) * b - 0.5 * c,
        nano_tilt=E["nano_tilt"] * (1 - c),
        clip_down=E["clip_down"] * (1 - seg(k, 0, 0.45)),
        clip_back=E["clip_back"] * (1 - seg(k, 0.45, 1)),
        cover_out=E["cover_out"] * (1 - ease(p["cover"])),
        ear_out=E["ear_out"] * (1 - ease(p["accents"])),
        ant_up=E["ant_up"] * (1 - ease(p["accents"])),
    )


# Two places for the camera: behind and to the right, looking into the front shell (the display and its
# frame go in there), then in front and to the right, looking into the back cover (the Nano) and at the
# rest. When the head is whole the camera comes closer and the display lights up; then everything
# flies back to where it waited, and the loop starts again. (From the right, because OpenSCAD's light
# comes from the camera's left: the face and its display are lit from this side.)
SHOT_BACK = (0, 50, 10, 58, 0, 120, 390)
SHOT_FRONT = (0, 66, 2, 64, 0, 58, 410)
SHOT_HERO = (0, 22, 13, 68, 0, 26, 330)
ASM_FPS = 15
ASM_PARTS = [("display", 0.5, 1.4), ("frame", 1.55, 2.45),
             ("nano", 3.55, 5.25), ("clip", 5.4, 6.8), ("cover", 6.95, 7.95), ("accents", 8.1, 8.8)]
ASM_CAMERA = [(0, SHOT_BACK), (2.45, SHOT_BACK), (3.45, SHOT_FRONT), (8.8, SHOT_FRONT), (9.7, SHOT_HERO),
              (11.0, SHOT_HERO), (11.9, SHOT_BACK), (12.2, SHOT_BACK)]
ASM_LIGHT = (9.0, 11.1)     # the display is on
ASM_REWIND = (11.0, 11.9)   # everything back to where it waited
ASM_END = 12.2


def lerp(a, b, k):
    return tuple(x + (y - x) * k for x, y in zip(a, b))


def at_time(t):
    """Parts' progress, the camera and the display at t seconds."""
    p = {}
    for name, t0, t1 in ASM_PARTS:
        p[name] = min(1.0, max(0.0, (t - t0) / (t1 - t0)))
    if t >= ASM_REWIND[0]:
        back = 1 - ease((t - ASM_REWIND[0]) / (ASM_REWIND[1] - ASM_REWIND[0]))
        p = {k: v * back for k, v in p.items()}
    cam = ASM_CAMERA[-1][1]
    for (t0, c0), (t1, c1) in zip(ASM_CAMERA, ASM_CAMERA[1:]):
        if t0 <= t <= t1:
            cam = lerp(c0, c1, ease((t - t0) / (t1 - t0)) if t1 > t0 else 1)
            break
    return p, cam, ASM_LIGHT[0] <= t < ASM_LIGHT[1]


def assembly(out, size=(640, 400)):
    d = os.path.join(WORK, "assembly")
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    jobs = []
    n = int(round(ASM_END * ASM_FPS))
    for i in range(n):
        p, cam, lit = at_time(i / ASM_FPS)
        jobs.append(((os.path.join(d, f"f{i:03d}.png"), cam, (2 * size[0], 2 * size[1])),
                     dict(media="assembly", lit=lit, **pose(p))))
    render_all(jobs)
    gif(os.path.join(d, "f%03d.png"), ASM_FPS, out, size[0])


# ------------------------------------------------------------------ the still

HERO_CAMERA = (0, 22, 13, 74, 0, 28, 325)


def hero(out, size=(1200, 900)):
    d = os.path.join(WORK, "hero")
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    png = os.path.join(d, "hero.png")
    render(png, HERO_CAMERA, (2 * size[0], 2 * size[1]), media="turntable")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", png, "-vf", f"scale={size[0]}:-1:flags=lanczos",
                    "-update", "1", out], check=True)
    print(f"  {os.path.relpath(out, ROOT)}: {os.path.getsize(out) / 1e6:.2f} MB")


def main():
    args = [a for a in sys.argv[1:]]
    out = args.pop(0) if args and not args[0] in ("turntable", "assembly", "hero") else os.path.join(ROOT, "docs", "media")
    which = args or ["turntable", "assembly", "hero"]
    os.makedirs(out, exist_ok=True)
    env = dict(os.environ, SIM_OUT=os.path.join(ms.WORK, "sim"))
    subprocess.run([os.path.join(ROOT, "firmware", "sim", "build.sh")], check=True, env=env)
    write_screens(screen_frames())
    if "turntable" in which:
        print("==> case-turntable.gif")
        turntable(os.path.join(out, "case-turntable.gif"))
    if "assembly" in which:
        print("==> case-assembly.gif")
        assembly(os.path.join(out, "case-assembly.gif"))
    if "hero" in which:
        print("==> case-hero.png")
        hero(os.path.join(out, "case-hero.png"))


if __name__ == "__main__":
    main()
