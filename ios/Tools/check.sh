#!/bin/sh
# Checks the iOS app's code on a Mac without Xcode:
#   1. compiles Core and UI for macOS (the iOS-only files in App/ are left out)
#   2. renders the screens at iPhone size from the demo: build/ios/shots/*.png
#   3. builds the interop test (relay/test/e2e.test.mjs --swift build/ios/interop runs it)
# The real app is built by Xcode: open ios/AgentBuddy.xcodeproj.
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT="$ROOT/build/ios"
SRC="$OUT/src"
TARGET="$(uname -m)-apple-macos14.0"
rm -rf "$SRC"
mkdir -p "$SRC"
cp "$ROOT"/ios/AgentBuddy/Core/*.swift "$ROOT"/ios/AgentBuddy/UI/*.swift "$SRC"/
# @State is a macro whose plugin ships only with Xcode: swap in the harness's stand-in
sed -i '' 's/@State /@HarnessState /' "$SRC"/*.swift

echo "==> UI, for the Mac"
swiftc -parse-as-library -target "$TARGET" "$SRC"/*.swift "$ROOT/ios/Tools/HarnessState.swift" "$ROOT/ios/Tools/Shots.swift" -o "$OUT/shots-tool"
echo "==> screens"
"$OUT/shots-tool" "$OUT/shots"
echo "==> interop test"
swiftc -parse-as-library -target "$TARGET" "$ROOT"/ios/AgentBuddy/Core/*.swift "$ROOT/ios/Tools/InteropTest.swift" -o "$OUT/interop"
echo "run it: (cd relay && npm test -- --swift ../build/ios/interop)"
