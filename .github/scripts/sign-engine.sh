#!/usr/bin/env bash
# The same key and outer Base64 encoding as the desktop updater.
set -euo pipefail
: "${TAURI_SIGNING_PRIVATE_KEY:?Missing updater signing key}"
version=${VVORKFLOW_RELEASE_TAG#v}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
jq -er '.plugins.updater.pubkey' apps/desktop/src-tauri/tauri.bundle.json | base64 --decode > "$work/key.pub"
for file in "$PWD"/target/engine/{*.tar.gz,*.deb,SHA256SUMS,engine.json}; do
  apps/desktop/node_modules/.bin/tauri signer sign --app-version "$version" "$file" >/dev/null
  base64 --decode < "$file.sig" > "$work/signature"
  minisign -V -q -m "$file" -p "$work/key.pub" -x "$work/signature"
  awk -F '\t' -v name="${file##*/}" -v version="$version" '
    NR == 3 && NF == 3 && $1 ~ /^trusted comment: timestamp:[0-9]+$/ &&
      $2 == "file:" name && $3 == "version:" version { valid = 1 }
    END { exit !valid }
  ' "$work/signature"
done
