#!/bin/sh
# Builds the virtual buddy: the real buddy.ino + the real U8g2, compiled to WebAssembly, into
# bridge/buddy.wasm (committed, so nobody who installs Blip needs this toolchain).
# Run it after changing the firmware, and commit the new bridge/buddy.wasm with the change.
#
# Needs the WASI SDK (https://github.com/WebAssembly/wasi-sdk/releases): set WASI_SDK_PATH to it, or
# unpack it in build/toolchain/ (make wasm-sdk does that). U8g2 and ArduinoJson come from your
# Arduino libraries, as for the simulator (ARDUINO_LIBS).
set -eu

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
LIBS=${ARDUINO_LIBS:-$HOME/Documents/Arduino/libraries}
U8G2="$LIBS/U8g2/src/clib"
JSON="$LIBS/ArduinoJson/src"
OUT=$ROOT/build/wasm
DEST=${WASM_OUT:-$ROOT/bridge/buddy.wasm}
[ -d "$U8G2" ] && [ -d "$JSON" ] || { echo "U8g2 / ArduinoJson not found in $LIBS (set ARDUINO_LIBS)"; exit 1; }

SDK=${WASI_SDK_PATH:-}
if [ -z "$SDK" ]; then
  for d in "$ROOT"/build/toolchain/wasi-sdk-*; do [ -x "$d/bin/clang" ] && SDK=$d; done
fi
[ -n "$SDK" ] && [ -x "$SDK/bin/clang" ] || {
  echo "WASI SDK not found: run 'make wasm-sdk', or set WASI_SDK_PATH (https://github.com/WebAssembly/wasi-sdk/releases)"
  exit 1
}
TARGET="--target=wasm32-wasip1 --sysroot=$SDK/share/wasi-sysroot"
CC="$SDK/bin/clang $TARGET"
CXX="$SDK/bin/clang++ $TARGET"
CFLAGS="-O2 -ffunction-sections -fdata-sections"
mkdir -p "$OUT/obj"

if [ ! -f "$OUT/u8g2.a" ]; then
  echo "==> compiling U8g2 for WebAssembly (once)"
  for f in "$U8G2"/u8g2_*.c "$U8G2"/u8x8_*.c; do
    case "$(basename "$f")" in
      u8g2_d_setup.c) continue ;;                      # pulls in every display driver
      u8x8_d_ssd1306_128x64_noname.c) ;;               # ours
      u8x8_d_*.c) continue ;;
    esac
    echo "$f"
  done | CC=$CC CFLAGS=$CFLAGS xargs -P 8 -I{} sh -c '$CC $CFLAGS -w -c "$1" -o "$2/obj/$(basename "$1" .c).o"' _ {} "$OUT"
  "$SDK/bin/llvm-ar" rcs "$OUT/u8g2.a" "$OUT"/obj/*.o
fi

echo "==> linking $DEST"
# reactor: no main(); the bridge calls _initialize (C++ constructors), then vb_setup
$CXX -std=c++17 $CFLAGS -fno-exceptions -fno-rtti -w -mexec-model=reactor \
  -I "$ROOT/firmware/sim" -I "$U8G2" -I "$JSON" \
  -x c++ "$ROOT/firmware/sim/virtual.cpp" -x none "$OUT/u8g2.a" \
  -Wl,--gc-sections -Wl,--strip-all -o "$OUT/buddy.wasm"
cp "$OUT/buddy.wasm" "$DEST"
ls -l "$DEST" | awk '{print $5 " bytes"}'
# the web app runs the same firmware for the buddy's screen on the phone
cp "$OUT/buddy.wasm" "$ROOT/relay/app/buddy.wasm"
echo "==> also relay/app/buddy.wasm: run node relay/hash-app.mjs, and deploy the relay"
