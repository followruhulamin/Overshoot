#!/bin/sh
# Packs the built app into release/Overshoot_<version>.dmg, to hand to teammates.
# Tauri can do this too, but it uses hdiutil, which stops with "Resource busy" on macOS 27.
set -e
cd "$(dirname "$0")/.."
version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
image="release/Overshoot_$version.dmg"

box=$(mktemp -d)
trap 'rm -r "$box"' EXIT
ditto src-tauri/target/release/bundle/macos/Overshoot.app "$box/Overshoot.app"
ln -s /Applications "$box/Applications"

mkdir -p release
rm -f "$image"
diskutil image create from --format UDZO --volumeName Overshoot "$box" "$image" > /dev/null
echo "Ready: $image"
