#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} != --display ]]; then
  exec dbus-run-session -- xvfb-run -a -s "-screen 0 1440x900x24" bash "$0" --display
fi
export GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
export XDG_CONFIG_HOME="$(mktemp -d)"
export XDG_DATA_HOME="$XDG_CONFIG_HOME/data"
export XDG_CACHE_HOME="$XDG_CONFIG_HOME/cache"
streamlink --version
ffmpeg -version
src-tauri/target/release/mosaic &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in {1..60}; do
  kill -0 "$pid"
  if window=$(xdotool search --onlyvisible --pid "$pid" --name '^Mosaic' | head -1) && [[ -n "$window" ]]; then
    sleep 4
    import -window "$window" linux-window.png
    identify linux-window.png
    kill -0 "$pid"
    exit 0
  fi
  sleep 1
done
echo "No visible Mosaic window in 60 seconds" >&2
exit 1
