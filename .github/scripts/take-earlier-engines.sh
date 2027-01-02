#!/usr/bin/env bash
# Takes the engines of earlier releases from their packages for this system,
# for the test of their terminals after an update
# (crates/vvorkflow-server/tests/update_sessions.rs): v0.9.0, the first
# release that hands its work over, v0.16.0, which cannot clear a terminal,
# and the last release before the version of this commit. It writes
# VVORKFLOW_EARLIER_ENGINES, from the oldest to the last, to $GITHUB_ENV.
set -euo pipefail

version=$(jq -r .version apps/desktop/src-tauri/tauri.conf.json)
last=$(gh release list --repo "$GITHUB_REPOSITORY" --exclude-drafts \
  --exclude-pre-releases --json tagName \
  --jq "map(select(.tagName != \"v$version\")) | first | .tagName")
engines=()
for tag in v0.9.0 v0.16.0 "$last"; do
  folder="$RUNNER_TEMP/engines/$tag"
  if [ "$RUNNER_OS" = Windows ]; then
    folder=$(cygpath -m "$folder")
    gh release download "$tag" --repo "$GITHUB_REPOSITORY" \
      --pattern "vvorkflow_${tag#v}_x64-setup.exe" --dir "$folder"
    7z x -y -o"$folder/root" "$folder/vvorkflow_${tag#v}_x64-setup.exe" > /dev/null
    engine="$folder/root/vvorkflow-server.exe"
  else
    gh release download "$tag" --repo "$GITHUB_REPOSITORY" \
      --pattern "vvorkflow_${tag#v}_amd64.deb" --dir "$folder"
    dpkg-deb -x "$folder/vvorkflow_${tag#v}_amd64.deb" "$folder/root"
    engine="$folder/root/usr/bin/vvorkflow-server"
  fi
  test -f "$engine"
  echo "Took the engine of $tag."
  engines+=("$engine")
done
separator=$([ "$RUNNER_OS" = Windows ] && echo ';' || echo ':')
echo "VVORKFLOW_EARLIER_ENGINES=$(IFS=$separator; echo "${engines[*]}")" >> "$GITHUB_ENV"
