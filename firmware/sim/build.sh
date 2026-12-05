#!/bin/sh
# Builds the screen simulator into build/sim/sim: the real buddy.ino + the real U8g2, on the Mac.
# U8g2's C files (40 MB of fonts) are compiled once and kept in build/sim/u8g2.a.
# SIM_OUT=<dir> builds somewhere else (tools/make_media.sh uses build/media/sim).
set -eu

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
LIBS=${ARDUINO_LIBS:-$HOME/Documents/Arduino/libraries}
U8G2="$LIBS/U8g2/src/clib"
JSON="$LIBS/ArduinoJson/src"
OUT=${SIM_OUT:-$ROOT/build/sim}
[ -d "$U8G2" ] && [ -d "$JSON" ] || { echo "U8g2 / ArduinoJson not found in $LIBS (set ARDUINO_LIBS)"; exit 1; }
mkdir -p "$OUT/obj"

if [ ! -f "$OUT/u8g2.a" ]; then
  echo "==> compiling U8g2 (once)"
  for f in "$U8G2"/u8g2_*.c "$U8G2"/u8x8_*.c; do
    case "$(basename "$f")" in
      u8g2_d_setup.c) continue ;;                      # pulls in every display driver
      u8x8_d_ssd1306_128x64_noname.c) ;;               # ours
      u8x8_d_*.c) continue ;;
    esac
    echo "$f"
  done | xargs -P 8 -I{} sh -c 'cc -O1 -w -c "$1" -o "$2/obj/$(basename "$1" .c).o"' _ {} "$OUT"
  ar rcs "$OUT/u8g2.a" "$OUT"/obj/*.o
fi

c++ -std=c++17 -O1 -w -I "$ROOT/firmware/sim" -I "$U8G2" -I "$JSON" \
  -x c++ "$ROOT/firmware/sim/sim.cpp" -x none "$OUT/u8g2.a" -Wl,-dead_strip -o "$OUT/sim"
