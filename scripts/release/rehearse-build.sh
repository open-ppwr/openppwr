#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Builds the image of the commit checked out in this working copy (HEAD) for the upgrade rehearsal: `git archive` of the commit, so the image holds
# exactly the committed tree and no stray file. Prints the image tag on the last line. Pattern: _robocze/scan-release.sh.
#   scripts/release/rehearse-build.sh [WORKDIR]
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../.." && pwd)
WORK=${1:-$(mktemp -d)}; REV=$(git -C "$REPO" rev-parse HEAD); SHORT=${REV:0:7}
mkdir -p "$WORK/tree"; git -C "$REPO" archive "$REV" | tar -x -C "$WORK/tree"
ML=$(ls "$WORK/tree/packages/database/migrations" | sed -n 's/^\([0-9][0-9][0-9]\)_.*/\1/p' | sort | tail -1 | sed 's/^0*//')
VERSION=$(node -p "require(process.argv[1]).version" "$WORK/tree/package.json")   # the version of the tree being built; no number is written here
TAG="openppwr-reh:$VERSION-$SHORT"
docker build --build-arg OPENPPWR_VERSION="$VERSION" --build-arg OPENPPWR_REVISION="$REV" --build-arg OPENPPWR_BUILD_TIMESTAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --build-arg OPENPPWR_RELEASE_CHANNEL=community --build-arg OPENPPWR_MIGRATION_LEVEL="$ML" -t "$TAG" "$WORK/tree" > "$WORK/build.log" 2>&1
rm -rf "$WORK/tree"
echo "$TAG"
