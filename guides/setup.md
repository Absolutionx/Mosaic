# Installation and playback

[← Mosaic](../README.md) · [Viewing](viewing.md) · [Setup](setup.md) · [Development](development.md)

## Download and install

The easiest way to get the app is a prebuilt installer from the
[Releases](https://github.com/Absolutionx/Mosaic/releases/latest) page, no build tools required.

- **Windows:** download the `_x64-setup.exe` from the latest release and run it.
  It's a standard per-user installer (no admin prompt). After the first install,
  the app **updates itself**: when a new release is published, an "Update
  available" banner appears on launch, and one click downloads and installs it
  without leaving the app.
- **Android (ARM64)** — Open the same release on your device, download the file ending in `-android-arm64.apk` and open it to install Mosaic.
- **Linux (mostly untested):** download the `_amd64.deb` and install it with
  `sudo apt install ./Mosaic_<version>_amd64.deb`, which also installs streamlink,
  ffmpeg and the video codecs. It's built on Ubuntu 24.04 and needs that, a newer
  Ubuntu, or something based on them.
- **macOS (mostly untested):** download the `.dmg` (Apple Silicon = `aarch64`,
  older Intel Macs = `x64`). The app isn't notarized by Apple, so macOS blocks it
  the first time: try to open it once, then go to System Settings → Privacy &
  Security and click **Open Anyway**. After that it opens normally.

From 1.18.0 on, the Linux `.deb` and macOS versions update themselves too. If you
have an older one, download 1.18.0 by hand once.

### Optional: Streamlink and FFmpeg

Mosaic plays and downloads by itself, so nothing else has to be installed. If
Streamlink and FFmpeg are there, it uses them when its own loader can't play
something, or all the time if you turn off **Built-in stream loader** in
Settings › Player.

- **Windows:** the welcome tour can install them for you, or install them manually.
- **macOS:** `brew install streamlink ffmpeg`
- **Linux:** the `.deb` installs them. If you build Mosaic yourself, install
  `streamlink` and `ffmpeg` from your distro's package manager.

On macOS, a Finder-launched app doesn't inherit your shell's `PATH`, so the app
looks for streamlink/ffmpeg in the usual Homebrew locations (`/opt/homebrew/bin`,
`/usr/local/bin`) automatically.

## How playback works

Playback takes a different path per platform, for good reasons:

- **Twitch on all platforms** is loaded by Mosaic itself (`native_live.rs`), by the
  same rules as streamlink. When an ad starts, it looks for a connection to the
  same stream without one and goes on there. If none turns up, the ad is left out
  and the stream pauses until it's over.
- **Windows** repackages the live stream (`ts_remux.rs`), relays it over a local
  HTTP server, and feeds them to a `<video>` element via the
  [Media Source Extensions](https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API)
  API.
- **macOS** resolves the live playlist's address and routes it
  through a local CORS proxy, and lets WebKit play it as **native HLS**. This is
  because WebKit's Media Source Extensions implementation is unreliable for this
  use case, whereas native HLS is hardware-accelerated and robust. (A tradeoff:
  ads in the middle of a stream aren't taken out on this path, so some may show.)
- **VODs** on all platforms, and **Kick** on Windows, play through hls.js /
  native HLS. (Kick on macOS is untested, see the platform note below.)

## Known limitations

- **Drops, channel points (including the bonus auto-claim and betting),
  predictions, polls, badges, and real-time redemptions rely on reverse-engineered
  Twitch mechanisms**, not official APIs. Accrual is driven by a "minute watched"
  heartbeat, and live redemptions/balance use Twitch's (now deprecated) PubSub.
  Both work reliably in testing, but because they aren't officially supported they
  could break if Twitch changes their backend. These features also need the
  one-time in-app **device login**.
- **Live seeking is limited to a rolling ~2 minute buffer** unless the streamer
  has VODs enabled, in which case seeking further back transparently switches to
  hls.js against the in-progress VOD (see the comments above
  `seekToClickPosition` in `src/playback-controls.js`). There's an unavoidable
  few-seconds delay the first time you do this per session, since it involves
  resolving a CDN URL; subsequent seeks reuse a cached URL and are much faster.
- **Platform support:** Mosaic is developed and tested on Windows. **Linux and
  macOS are mostly untested.** Automatic checks confirm that they build and that
  the window opens, but most features haven't been tried there, and Kick on macOS
  may not work at all. Bug reports are welcome.

## Kick support

The platform toggle in the header (right of **Browse**) switches the whole app
between Twitch and Kick: home feed, browse/categories/search, the sidebar's live
channels, and the watch box. Twitch is the default (purple border); Kick mode
turns the border green.

> **Platform note:** Kick support is developed and tested on Windows. On macOS it
> is currently **untested and may not work**. The macOS playback path differs
> from Windows (native HLS vs the byte relay), and Kick on that path hasn't been
> verified. Treat macOS Kick as unsupported for now.

Watching Kick and reading chat need no login. Sending messages requires a Kick login. See [Kick login setup for developers](development.md#kick-login).
