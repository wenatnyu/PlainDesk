#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

bash build.sh "$@"
target="${1:-$(uname -m)}"
archive="PlainDesk-Mac-$target.zip"
stage=$(mktemp -d build/.package.XXXXXX)
trap 'rm -rf "$stage"' EXIT

ditto -c -k --norsrc --keepParent build/PlainDesk.app "$stage/$archive"
unzip -tq "$stage/$archive"
ditto -x -k "$stage/$archive" "$stage/check"
codesign --verify --strict --all-architectures "$stage/check/PlainDesk.app"
(cd "$stage" && shasum -a 256 "$archive" > "$archive.sha256")
mv "$stage/$archive" "$stage/$archive.sha256" build/
echo "Verified build/$archive and wrote build/$archive.sha256"
