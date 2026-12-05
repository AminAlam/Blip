#!/bin/sh
# Renders preview images and printable STLs for the case into build/case.
#   case/render.sh                 everything
#   case/render.sh -D monitor_t=22 pass parameter overrides to every OpenSCAD call
# case/bambu_project.py then packs the STLs into Bambu Studio projects, and case/export.sh copies
# a default build (no overrides) into case/print, the folder that is committed (make case does all three).
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SCAD="$ROOT/case/buddy_case.scad"
OUT="$ROOT/build/case"
OPENSCAD=$(command -v openscad || echo /Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD)
mkdir -p "$OUT"
# Marks the start of this build and records its overrides: case/export.sh only copies files made
# after it, and only when it is empty.
printf '%s' "$*" > "$OUT/.render"

# img <file> <view> <camera> [extra openscad options]
img() {
  file=$1; view=$2; cam=$3; shift 3
  "$OPENSCAD" -o "$OUT/$file.png" -D "view=\"$view\"" --camera="$cam" --imgsize=1400,1050 --colorscheme=Tomorrow "$@" "$SCAD" 2>/dev/null
}

echo "==> previews"
img assembly assembly -160,-225,100,0,14,10 "$@"
img front    assembly 0,-240,30,0,10,16 "$@"
img exploded exploded -300,-250,190,0,-36,10 "$@"
# cut views and inside views: --render keeps the cut faces' colors
img side            side            290,20,10,0,20,8          --render --backend=manifold "$@"
img section_nano    section_nano    170,31,27,0,31,27         --render --backend=manifold --projection=ortho "$@"
img section_latch   section_latch   12,33,106,12,33,21        --render --backend=manifold --projection=ortho "$@"
img section_display section_display 0,9,150,0,9,31            --render --backend=manifold --projection=ortho "$@"
img section_clip    section_clip    0,95,-5.5,0,10,-5.5             --render --backend=manifold --projection=ortho "$@"
img section_detent  section_detent  64,11.5,0,0,11.5,0            --render --backend=manifold --projection=ortho "$@"
img inside_back     inside_back     -70,-95,75,0,34,26        --render --backend=manifold "$@"
img inside_front    inside_front    60,150,70,0,10,27         --render --backend=manifold "$@"
img fit_test        fit_all         29,-285,295,29,4,0       --render --backend=manifold "$@"

echo "==> STLs (print orientation)"
for part in front back frame clip accents; do
  "$OPENSCAD" -o "$OUT/buddy_$part.stl" -D "view=\"print_$part\"" --backend=manifold "$@" "$SCAD" 2>&1 | grep -iE "error|warning" | grep -v NoError || true
done
for part in nano display seam_front seam_back clip_slot; do
  "$OPENSCAD" -o "$OUT/fit_$part.stl" -D "view=\"fit_$part\"" --backend=manifold "$@" "$SCAD" 2>&1 | grep -iE "error|warning" | grep -v NoError || true
done
ls -1 "$OUT"
