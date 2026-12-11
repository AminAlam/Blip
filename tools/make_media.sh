#!/bin/sh
# Rebuilds the pictures in docs/media (the README's, and the social preview), from the real apps, the
# real firmware and the real case model:
#   hero.webp, hero.mp4, hero-still.png   the main animation: a question, nobody at the desk, the answer
#                                         from a phone. The Mac app and the phone app, recorded together
#                                         from one bridge and one relay (tools/media_story.py)
#   impatient.webp, impatient.png         how Blip takes it when Claude is kept waiting (the same)
#   phone-answer.png, phone-work.png, and ...-dark.png
#                                         pairs of phone screens, light and dark (the same)
#   social.png                            GitHub's social preview, 1280 x 640 (the same)
#   buddy-modes.gif                       the firmware's screens, drawn by the simulator, and the app's
#                                         mode buttons that switch them (tools/media_screens.py)
#   menubar.gif, popover-live.png         the Mac app's icon and popover, rendered offscreen from its
#                                         own views, fed by a throwaway bridge on port 7339 (tools/media_app.py)
#   case-assembly.gif, case-hero.png      the case, rendered with OpenSCAD (tools/media_case.py)
#   robot.webp, robot-moods.webp          the printed robot on a monitor, and its moods while it waits:
#                                         the case's STLs and the firmware's frames, rendered with
#                                         three.js in a browser (tools/media_robot.py). It also writes
#                                         site/img/desk.webp, the website's cutout of the robot
# how-it-works.svg and how-it-works-dark.svg are written by hand.
# Needs ffmpeg and python3, and:
#   story     swiftc, node 22 or later, the relay's packages (npm install in relay/), img2webp (brew
#             install webp). Ports 7451 to 7454, and about 600 MB of disk while it runs
#   screens   what `make screens` needs (a C++ compiler, the Arduino libraries U8g2 and ArduinoJson), swiftc
#   app       the same, and node
#   case      the same as `make screens`, and OpenSCAD (a recent snapshot: --backend=manifold)
#   robot     the same as `make screens`, and OpenSCAD, node 22 or later, img2webp and cwebp (brew install
#             webp), and Chrome or Chromium with WebGL (headless, SwiftShader will do; or one elsewhere:
#             tools/make_media.sh robot --cdp <url> --port <p>, see tools/media_robot.mjs). It fetches
#             three.js from npm into build/media/robot. About 20 minutes without a GPU
# Intermediate files go to build/media; the simulator is built in build/media/sim, so it doesn't
# touch build/sim. The story and app parts play in real time, in a home folder of their own, and never
# touch the bridge on port 7337, a buddy or your relay.
#   tools/make_media.sh                   everything
#   tools/make_media.sh story             only the story's pictures (about 2 minutes)
#   tools/make_media.sh story phones      only some of those: hero, impatient, phones, social
#   tools/make_media.sh screens           only the screens' animation
#   tools/make_media.sh case              only the case pictures
#   tools/make_media.sh robot             only the robot's renders (robot still|moods|cutout: some of them)
#   tools/make_media.sh app               only the menu bar app
#   MEDIA_OUT=<dir> tools/make_media.sh   somewhere else than docs/media
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${MEDIA_OUT:-$ROOT/docs/media}
WHAT=${1:-all}
[ $# -eq 0 ] || shift

case "$WHAT" in
  all|story|screens|case|robot|app) ;;
  *) echo "usage: tools/make_media.sh [all|story|screens|case|robot|app]"; exit 1 ;;
esac
want() { [ "$WHAT" = all ] || [ "$WHAT" = "$1" ]; }

command -v ffmpeg >/dev/null || { echo "ffmpeg not found"; exit 1; }
command -v python3 >/dev/null || { echo "python3 not found"; exit 1; }
if { want case || want robot; } && ! command -v openscad >/dev/null && [ ! -x /Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD ]; then
  echo "openscad not found"; exit 1
fi
if want app || want screens || want story; then
  command -v swiftc >/dev/null || { echo "swiftc not found (the apps and the screens need the Xcode command line tools)"; exit 1; }
fi
if want app || want story || want robot; then
  command -v node >/dev/null || { echo "node not found (the app and story parts run a throwaway bridge, the robot part a browser)"; exit 1; }
fi
if want story || want robot; then
  command -v img2webp >/dev/null || { echo "img2webp not found (brew install webp)"; exit 1; }
fi
if want story; then
  [ -x "$ROOT/relay/node_modules/.bin/wrangler" ] || { echo "the relay's packages are missing (npm install in relay/)"; exit 1; }
fi
mkdir -p "$OUT"

if want story; then python3 "$ROOT/tools/media_story.py" "$OUT" "$@"; fi
if want screens; then python3 "$ROOT/tools/media_screens.py" "$OUT"; fi
if want app; then python3 "$ROOT/tools/media_app.py" "$OUT"; fi
if want case; then python3 "$ROOT/tools/media_case.py" "$OUT"; fi
if want robot; then python3 "$ROOT/tools/media_robot.py" "$OUT" "$@"; fi

echo "==> $OUT"
for f in buddy-modes.gif menubar.gif case-assembly.gif; do
  if [ -f "$OUT/$f" ]; then python3 "$ROOT/tools/gifinfo.py" "$OUT/$f"; fi
done
for f in hero.webp hero.mp4 hero-still.png impatient.webp impatient.png phone-answer.png phone-answer-dark.png \
         phone-work.png phone-work-dark.png social.png case-hero.png popover-live.png robot.webp robot-moods.webp; do
  if [ -f "$OUT/$f" ]; then
    wc -c <"$OUT/$f" | awk -v f="$OUT/$f" '{printf "%s: %.2f MB\n", f, $1 / 1e6}'
  fi
done
