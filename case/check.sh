#!/bin/sh
# Collision checks for the case: intersects the printed parts with each other and with solid
# envelopes of the Nano ESP32, the display, their jumpers and the USB plug (view = "check" in the model).
# Every "fit" and "clearance" line must be empty or touching; a COLLISION there is a bug. The "path"
# lines move a part along its way in; there, the only contact allowed is the snap feature that is
# meant to flex ("snap overlap", with its size and place).
#   case/check.sh                  all checks
#   case/check.sh -D nano_l=45     with parameter overrides
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SCAD="$ROOT/case/buddy_case.scad"
OPENSCAD=$(command -v openscad || echo /Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# prints "empty" or the volume and bounding box of what collides
run() {
  label=$1; shift
  if "$OPENSCAD" -o "$TMP/c.stl" -D 'view="check"' --backend=manifold "$@" "$SCAD" >"$TMP/log" 2>&1; then
    python3 - "$TMP/c.stl" "$label" "$WORD" <<'PY'
import sys
# volume and bounding box of the overlap. Faces that only touch come out as flat, zero-volume
# pieces: they are left out of the bounding box, so it shows where the real overlap is.
tris = []; tri = []
for line in open(sys.argv[1]):
    p = line.split()
    if p[:1] == ["vertex"]:
        tri.append(tuple(round(float(c), 4) for c in p[1:4]))
        if len(tri) == 3:
            tris.append(tri); tri = []
parent = {}
def find(v):
    while parent.setdefault(v, v) != v:
        parent[v] = parent[parent[v]]; v = parent[v]
    return v
for a, b, c in tris:
    parent[find(b)] = find(a); parent[find(c)] = find(a)
vols = {}; boxes = {}
for a, b, c in tris:
    k = find(a)
    vols[k] = vols.get(k, 0.0) + (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
    lo, hi = boxes.get(k, ([1e9] * 3, [-1e9] * 3))
    for v in (a, b, c):
        lo = [min(p, q) for p, q in zip(lo, v)]; hi = [max(p, q) for p, q in zip(hi, v)]
    boxes[k] = (lo, hi)
vol = sum(abs(v) for v in vols.values())
real = [k for k in vols if abs(vols[k]) >= 0.0005]
if vol < 0.002 or not real:
    print("%-46s touching (faces meet, no overlap)" % sys.argv[2])
else:
    lo = [min(boxes[k][0][i] for k in real) for i in range(3)]; hi = [max(boxes[k][1][i] for k in real) for i in range(3)]
    box = "x %.2f..%.2f  y %.2f..%.2f  z %.2f..%.2f" % (lo[0], hi[0], lo[1], hi[1], lo[2], hi[2])
    print("%-46s %s %.3f mm3 in %d place%s   %s" % (sys.argv[2], sys.argv[3], vol, len(real), "" if len(real) == 1 else "s", box))
PY
  elif grep -q "top level object is empty" "$TMP/log"; then
    printf '%-46s empty\n' "$label"
  else
    cat "$TMP/log"; exit 1
  fi
}

WORD=COLLISION
echo "==> fit, everything in place (latch, frame and clip preload set to zero: they overlap on purpose)"
for what in nano display electronics shells frame clip accents; do
  run "$what" -D "check_what=\"$what\"" -D latch_draw=-0.05 -D frame_pre=-0.05 -D clip_draw=-0.05 "$@"
done

echo "==> path: Nano going in, jumpers on (tilt in degrees / pulled out in mm), detent fingers left out"
for pose in "14 8" "14 4" "14 1.5" "12 0.5" "9 0.4" "6 0.3" "3 0.15" "1 0.05"; do
  set -- $pose "$@"; t=$1; s=$2; shift 2
  run "nano tilt $t slide $s" -D 'check_what="nano_path"' -D pose_tilt=$t -D pose_slide=$s -D detent=false "$@"
done
WORD="snap overlap"
echo "==> path: the same, with the detent fingers (only the 0.25 mm nubs may touch, in the last degree)"
for pose in "3 0.15" "1 0.05" "0.3 0"; do
  set -- $pose "$@"; t=$1; s=$2; shift 2
  run "nano tilt $t slide $s" -D 'check_what="nano_path"' -D pose_tilt=$t -D pose_slide=$s "$@"
done

WORD=COLLISION
echo "==> clearance: Nano seated, pushed 0.12 mm sideways and along its length (detent nubs left out)"
for d in "0.12 0.12" "-0.12 0.12" "0.12 -0.12" "-0.12 -0.12"; do
  set -- $d "$@"; dx=$1; dz=$2; shift 2
  run "nano dx $dx dz $dz" -D 'check_what="nano_path"' -D pose_dx=$dx -D pose_dz=$dz -D detent=false "$@"
done

WORD="snap overlap"
echo "==> path: closing the case, Nano and display inside (back cover this far open, mm); only the three latch bumps may touch"
for d in 16 12 8 5 4.5 3 1.5 0.5; do
  run "cover open $d" -D 'check_what="close_path"' -D pose_open=$d "$@"
done

WORD=COLLISION
echo "==> path: clip sliding into its slot from the back (pulled out this far, mm), detent left out"
for d in 17 12 6 2 0.5 -0.09; do
  run "clip out $d" -D 'check_what="clip_path"' -D pose_clip=$d -D clip_detent=false "$@"
done
WORD="snap overlap"
echo "==> path: the same, with the detent; only its bump may touch (it rides on the tongue, then drops behind the step)"
for d in 17 14 12 6 2 0.5 0 -0.09; do
  run "clip out $d" -D 'check_what="clip_path"' -D pose_clip=$d "$@"
done

WORD=COLLISION
echo "==> clearance: clip seated, pushed 0.2 mm sideways and 0.2 mm down, away from the head (detent left out)"
for d in "0.2 0" "-0.2 0" "0 -0.2" "0.12 -0.12" "-0.12 -0.12"; do
  set -- $d "$@"; dx=$1; dz=$2; shift 2
  run "clip dx $dx dz $dz" -D 'check_what="clip_path"' -D pose_dx=$dx -D pose_dz=$dz -D clip_detent=false "$@"
done
WORD="snap overlap"

echo "==> path: display frame going on (lifted this far, mm); only the four barbs may touch"
for d in 30 22 14 6 3 2 1 0.5; do
  run "frame lifted $d" -D 'check_what="frame_path"' -D pose_frame=$d "$@"
done
