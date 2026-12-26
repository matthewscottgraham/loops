#!/usr/bin/env bash
# README screenshots, the same way every time: build the UI in "screenshots"
# mode (src/screenshots.ts sets up each scene from the demo song), serve it,
# and capture each scene, in the light and dark themes, with headless Chrome
# into docs/screenshots/<scene>-<light|dark>.png.
#
#   npm run screenshots              # needs Google Chrome (or set CHROME=…)
set -euo pipefail
cd "$(dirname "$0")/.."

CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PORT="${PORT:-4178}"
OUT=docs/screenshots
[ -x "$CHROME" ] || { echo "Chrome not found at $CHROME (set CHROME=…)" >&2; exit 1; }

BUILD="$(mktemp -d)"
PROFILE="$(mktemp -d)"
SERVER=""
cleanup() {
  [ -n "$SERVER" ] && kill "$SERVER" 2>/dev/null || true
  rm -rf "$BUILD" "$PROFILE"
}
trap cleanup EXIT

npx vite build --mode screenshots --outDir "$BUILD" --emptyOutDir --logLevel warn
npx vite preview --outDir "$BUILD" --port "$PORT" --strictPort >/dev/null &
SERVER=$!
for _ in $(seq 1 50); do curl -sf "http://localhost:$PORT/" >/dev/null && break; sleep 0.2; done

mkdir -p "$OUT"
# name  theme  width  height (CSS pixels; saved at 2x). Headless Chrome writes
# the file but doesn't always exit afterwards, so wait for the file, then close it.
capture() {
  local file="$OUT/$1-$2.png"
  rm -f "$file"
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --mute-audio \
    --force-device-scale-factor=2 --window-size="$3,$4" \
    --user-data-dir="$PROFILE" --timeout=3000 \
    --screenshot="$file" "http://localhost:$PORT/?shot=$1&theme=$2" >/dev/null 2>&1 &
  local chrome=$!
  for _ in $(seq 1 100); do [ -s "$file" ] && break; sleep 0.2; done
  sleep 0.5
  kill "$chrome" 2>/dev/null || true
  wait "$chrome" 2>/dev/null || true
  [ -s "$file" ] || { echo "no screenshot for $1 ($2)" >&2; exit 1; }
  echo "$file"
}
shot() {
  capture "$1" light "$2" "$3"
  capture "$1" dark "$2" "$3"
}
# Desktop
shot start    820 560
shot arrange 1440 860
shot editor  1440 860
shot drums   1440 860
shot filters 1440 860
shot play    1440 860
# Phone (iPhone in landscape: the compact layout)
shot compact  844 390
shot chords   844 390
