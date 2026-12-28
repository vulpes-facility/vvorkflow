#!/usr/bin/env bash
# Takes the app and the engine of the last release whose endpoint differs
# from that of this commit, from its Linux package, for the tests of the
# engines of two versions. The release of the version of this commit has
# the same endpoint, except v0.3.0, the last release with no version in the
# names of its engine. It writes VVORKFLOW_EARLIER_ENGINE,
# VVORKFLOW_EARLIER_APP and its release VVORKFLOW_EARLIER_VERSION to
# $GITHUB_ENV, or nothing when no such release is.
set -euo pipefail

version=$(jq -r .version apps/desktop/src-tauri/tauri.conf.json)
tag=$(gh release list --repo "$GITHUB_REPOSITORY" --exclude-drafts \
  --exclude-pre-releases --json tagName \
  --jq "map(select(.tagName != \"v$version\" or .tagName == \"v0.3.0\")) | first | .tagName // empty")
if [ -z "$tag" ]; then
  echo "No such release: the tests of the engines of two versions do nothing."
  exit 0
fi
folder="$RUNNER_TEMP/earlier"
gh release download "$tag" --repo "$GITHUB_REPOSITORY" \
  --pattern "vvorkflow_${tag#v}_amd64.deb" --dir "$folder"
dpkg-deb -x "$folder"/*.deb "$folder/root"
echo "Took $tag."
echo "VVORKFLOW_EARLIER_ENGINE=$folder/root/usr/bin/vvorkflow-server" >> "$GITHUB_ENV"
echo "VVORKFLOW_EARLIER_APP=$folder/root/usr/bin/vvorkflow-desktop" >> "$GITHUB_ENV"
echo "VVORKFLOW_EARLIER_VERSION=${tag#v}" >> "$GITHUB_ENV"
