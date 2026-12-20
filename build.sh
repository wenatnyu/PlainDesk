#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

target="${1:-$(uname -m)}"
case "$target" in
  arm64|x86_64) architectures=("$target") ;;
  universal) architectures=(arm64 x86_64) ;;
  *) echo "Usage: bash build.sh [arm64|x86_64|universal]" >&2; exit 64 ;;
esac
if (( $# > 1 )); then echo "Choose a single build target." >&2; exit 64; fi

plutil -lint native/Info.plist
minimum=$(plutil -extract LSMinimumSystemVersion raw native/Info.plist)
version=$(plutil -extract CFBundleShortVersionString raw native/Info.plist)
if [[ "$version" != "$(node -p 'require("./package.json").version')" ]]; then
  echo "The app and package versions must match." >&2
  exit 1
fi

# Stage a clean bundle so stale resources cannot leak into a new package.
mkdir -p build
stage=$(mktemp -d build/.compile.XXXXXX)
trap 'rm -rf "$stage"' EXIT
app="$stage/PlainDesk.app"
contents="$app/Contents"
res="$contents/Resources"
executable="$contents/MacOS/PlainDesk"
mkdir -p "$contents/MacOS" "$res/web"
WEB_DIR="$res/web" node bundle.mjs
cp native/Info.plist "$contents/"
cp LICENSE THIRD_PARTY_NOTICES.txt "$res/"
swift native/Icon.swift "$res/AppIcon.icns"

sources=()
for source in native/*.swift; do
  if [[ "$source" != native/Icon.swift ]]; then sources+=("$source"); fi
done
binaries=()
for arch in "${architectures[@]}"; do
  swiftc -O -target "$arch-apple-macosx$minimum" -file-prefix-map "$PWD=." \
    "${sources[@]}" -o "$stage/$arch"
  binaries+=("$stage/$arch")
done
if [[ "$target" == universal ]]; then
  lipo -create "${binaries[@]}" -output "$executable"
else
  mv "${binaries[0]}" "$executable"
fi
lipo "$executable" -verify_arch "${architectures[@]}"

# These are local preview builds. No timestamp service or upload is involved.
if [[ -n "${PLAINDESK_SIGN_IDENTITY:-}" ]]; then
  codesign --force --options runtime --timestamp=none --sign "$PLAINDESK_SIGN_IDENTITY" "$app"
else
  codesign --force --sign - "$app"
fi
codesign --verify --strict --all-architectures "$app"
if [[ -e build/PlainDesk.app || -L build/PlainDesk.app ]]; then
  mv build/PlainDesk.app "$stage/previous"
fi
mv "$app" build/
echo "Built PlainDesk $version ($target) in $PWD/build/PlainDesk.app"
