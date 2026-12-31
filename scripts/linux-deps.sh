#!/usr/bin/env bash
set -euo pipefail
sudo apt-get update -q
sudo apt-get install -y build-essential pkg-config libwebkit2gtk-4.1-dev libxdo-dev \
  libssl-dev libayatana-appindicator3-dev librsvg2-dev curl file patchelf \
  ffmpeg streamlink python3-venv gstreamer1.0-libav gstreamer1.0-plugins-good \
  gstreamer1.0-plugins-bad dbus-x11 xvfb xauth xdotool imagemagick
