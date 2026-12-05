#!/bin/sh
# Rebuilds the README's pictures in docs/media, from the real firmware, the real case model and the
# real menu bar app:
#   buddy-modes.gif                       the firmware's screens, drawn by the simulator, and the app's
#                                         mode buttons that switch them (tools/media_screens.py)
#   menubar.gif, popover.gif, popover-light.gif, popover-live.png
#                                         the Mac app's icon and popover, rendered offscreen from its
#                                         own views, fed by a throwaway bridge on port 7339 (tools/media_app.py)
#   case-turntable.gif, case-assembly.gif, case-hero.png
#                                         the case, rendered with OpenSCAD (tools/media_case.py); the
#                                         turntable is as tall as popover.gif, so the app goes first
# Needs what `make screens` needs (a C++ compiler, the Arduino libraries U8g2 and ArduinoJson), plus
# ffmpeg, OpenSCAD (a recent snapshot: --backend=manifold), python3, swiftc (the app, and the buttons
# in the screens' animation), and node for the app.
# Intermediate files go to build/media; the simulator is built in build/media/sim, so it doesn't
# touch build/sim. The app part plays in real time (about a minute) and never touches the bridge on
# port 7337 or a buddy.
#   tools/make_media.sh                everything
#   tools/make_media.sh screens        only the screens' animation
#   tools/make_media.sh case           only the case pictures
#   tools/make_media.sh app            only the menu bar app
#   MEDIA_OUT=<dir> tools/make_media.sh   somewhere else than docs/media
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${MEDIA_OUT:-$ROOT/docs/media}
WHAT=${1:-all}

case "$WHAT" in
  all|screens|case|app) ;;
  *) echo "usage: tools/make_media.sh [all|screens|case|app]"; exit 1 ;;
esac
want() { [ "$WHAT" = all ] || [ "$WHAT" = "$1" ]; }

command -v ffmpeg >/dev/null || { echo "ffmpeg not found"; exit 1; }
command -v python3 >/dev/null || { echo "python3 not found"; exit 1; }
if want case && ! command -v openscad >/dev/null && [ ! -x /Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD ]; then
  echo "openscad not found"; exit 1
fi
if want app || want screens; then
  command -v swiftc >/dev/null || { echo "swiftc not found (the app and the screens need the Xcode command line tools)"; exit 1; }
fi
if want app; then
  command -v node >/dev/null || { echo "node not found (the app part runs a throwaway bridge)"; exit 1; }
fi
mkdir -p "$OUT"

if want screens; then python3 "$ROOT/tools/media_screens.py" "$OUT"; fi
if want app; then python3 "$ROOT/tools/media_app.py" "$OUT"; fi
if want case; then python3 "$ROOT/tools/media_case.py" "$OUT"; fi

echo "==> $OUT"
for f in buddy-modes.gif menubar.gif popover.gif popover-light.gif case-turntable.gif case-assembly.gif; do
  if [ -f "$OUT/$f" ]; then python3 "$ROOT/tools/gifinfo.py" "$OUT/$f"; fi
done
for f in case-hero.png popover-live.png; do
  if [ -f "$OUT/$f" ]; then
    wc -c <"$OUT/$f" | awk -v f="$OUT/$f" '{printf "%s: %.2f MB\n", f, $1 / 1e6}'
  fi
done
