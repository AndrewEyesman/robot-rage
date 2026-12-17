#!/usr/bin/env bash
# Unpack the preserved Robot Rage 2 client (robotrage.pro's robotrage.zip) into
# public/game/. These files are Raketspel/Miniclip's and are deliberately not
# committed to this repository.
#
# robotrage.pro no longer serves the zip (since December 2026; the old URL,
# https://robotrage.pro/robotrage.zip, now returns a text notice), so the script
# doesn't download it: give it a copy of the zip, which must have the hash below.
#
#   scripts/fetch-game.sh path/to/robotrage.zip   # copies it into the cache, then unpacks
#   scripts/fetch-game.sh                         # unpacks the cached copy
set -euo pipefail

SRC="${1:-}"
if [ -n "$SRC" ]; then SRC="$(realpath "$SRC")"; fi
cd "$(dirname "$0")/.."

SHA256="3aed8e3f2ff23733284f3253cbd00089225b2a54fe05ee80615fde3209066f8b"
CACHE=.cache/download
DEST=public/game

mkdir -p "$CACHE" "$DEST"
if [ -n "$SRC" ]; then
  echo "$SHA256  $SRC" | sha256sum -c -
  cp "$SRC" "$CACHE/robotrage.zip"
elif [ ! -f "$CACHE/robotrage.zip" ]; then
  echo "No game zip: robotrage.pro no longer serves it. Run this script with the path" >&2
  echo "to a copy of robotrage.zip (sha256 $SHA256)," >&2
  echo "or put the copy at $CACHE/robotrage.zip." >&2
  exit 1
fi
echo "$SHA256  $CACHE/robotrage.zip" | sha256sum -c -

# Only the movies and text files; skip the Windows projectors and the fan
# main.ini (the server generates its own).
unzip -o -j -q "$CACHE/robotrage.zip" 'RobotRage/*.dcr' 'RobotRage/*.cct' \
  'RobotRage/badlanguage.txt' 'RobotRage/version.txt' -d "$DEST"
ls "$DEST"
