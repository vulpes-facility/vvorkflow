#!/usr/bin/env bash
# Only the three files of the archive are in this image. Use a private
# profile, the local endpoint and no network or desktop.
set -euo pipefail
version=${VVORKFLOW_RELEASE_TAG#v}
archive="target/engine/vvorkflow-server_${version}_linux-$1.tar.gz"
protocol=$(sed -n 's/^pub const PROTOCOL_VERSION: u32 = \([0-9]*\);/\1/p' crates/vvorkflow-protocol/src/lib.rs)
home=$(mktemp -d)
image=
container=
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  if [[ -n "$image" ]]; then docker image rm "$image" >/dev/null; fi
  rm -rf "$home"
}
trap cleanup EXIT
mkdir "$home/projects"
image=$(docker import "$archive")
options=(--network none --read-only --cap-drop ALL --user "$(id -u):$(id -g)"
         --mount "type=bind,src=$home,dst=/data" --tmpfs /tmp
         -e HOME=/data -e XDG_RUNTIME_DIR=/data -e VVORKFLOW_ROOT=/data/projects)
test "$(docker run --rm "${options[@]}" "$image" /vvorkflow-server --version)" = "vvorkflow-server $version"
container=$(docker run -d "${options[@]}" "$image" /vvorkflow-server --service \
  --app-settings /data/.config/io.github.vulpes-facility.vvorkflow/settings.json)
# remote status discovers the local primary and sends hello and a managed read.
for _ in {1..50}; do
  if status=$(docker exec "$container" /vvorkflow-server remote status 2>/dev/null); then
    echo "$status"
    grep -Fxq "Engine: $version  Protocol: $protocol" <<< "$status"
    grep -Fxq "Listening: no" <<< "$status"
    docker stop -t 10 "$container" >/dev/null
    test "$(docker inspect -f '{{.State.ExitCode}}' "$container")" = 0
    exit 0
  fi
  sleep 0.2
done
docker logs "$container"
exit 1
