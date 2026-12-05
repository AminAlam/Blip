#!/bin/sh
# Copies the printable files of the case from build/case (not committed) into case/print (committed),
# so people can print the case without OpenSCAD: the two Bambu Studio projects and the STLs. It also
# refreshes the renders the docs show (docs/img/case/*.png, only the ones already there).
# make case runs it last, from case/bambu_project.py; you can also run it on its own.
#
# Only a default build is copied. A build made with overrides (case/render.sh -D ...) stays in
# build/case, so case/print always matches case/buddy_case.scad as it is.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC="$ROOT/build/case"
DST="$ROOT/case/print"
IMG="$ROOT/docs/img/case"
MARK="$SRC/.render"   # written by case/render.sh when it starts; holds its -D overrides

if [ ! -f "$MARK" ]; then
  echo "case/print not refreshed: nothing in build/case yet (run make case)"
  exit 0
fi
if [ -s "$MARK" ]; then
  echo "case/print not refreshed: build/case was made with overrides ($(cat "$MARK")); print from build/case"
  exit 0
fi

# fingerprint <file>: a Bambu Studio project is a zip that carries the date it was made, a random id
# per part and its objects in no fixed order, so it is compared by its lines, sorted, without the
# dates and ids; anything else byte for byte.
fingerprint() {
  case $1 in
    *.3mf) unzip -p "$1" | grep -av -E 'CreationDate|ModificationDate|<part .*uuid="' | LC_ALL=C sort | cksum ;;
    *) cksum < "$1" ;;
  esac
}

# fresh <file>: made by the last case/render.sh run or after it (not left over from an older build)
fresh() { [ -f "$1" ] && [ ! "$MARK" -nt "$1" ]; }

# copy <file> <folder>: a fresh file, and only if it changed
copy() {
  to="$2/$(basename "$1")"
  if ! fresh "$1"; then return 0; fi
  if [ -f "$to" ] && [ "$(fingerprint "$1")" = "$(fingerprint "$to")" ]; then return 0; fi
  cp "$1" "$to"
  echo "  ${to#"$ROOT"/}"
}

mkdir -p "$DST"
echo "==> case/print (unchanged files are left alone)"
for f in "$SRC"/*.stl "$SRC"/*.3mf; do
  copy "$f" "$DST"
done
for f in "$DST"/*.3mf; do
  if [ -f "$f" ] && ! fresh "$SRC/$(basename "$f")"; then
    echo "  note: $(basename "$f") was not rebuilt (no Bambu Studio?): it may not match the STLs"
  fi
done
if [ -d "$IMG" ]; then
  for f in "$IMG"/*.png; do
    if [ -f "$f" ]; then copy "$SRC/$(basename "$f")" "$IMG"; fi
  done
fi
exit 0
