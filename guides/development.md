# Developer guide

[← Mosaic](../README.md) · [Viewing](viewing.md) · [Setup](setup.md) · [Development](development.md)

## Building from source

You only need this if you want to develop or build the app yourself. Most people
should use a prebuilt installer from [Releases](https://github.com/Absolutionx/Mosaic/releases/latest).

### Prerequisites

- [Node.js](https://nodejs.org/) 18+
- [Rust](https://www.rust-lang.org/tools/install) (stable toolchain)
- Platform build tools: **Windows**, Microsoft C++ Build Tools + WebView2
  runtime; **macOS**, Xcode Command Line Tools; **Linux**, `webkit2gtk`,
  `libssl`, `librsvg2`, and friends.
- Optional: [streamlink](https://streamlink.github.io/install.html) and `ffmpeg`
  (the backup described above)

The bootstrap scripts (`build-unix.sh`, `build-windows.ps1`) install all of the
above for you and then build. Run `build-windows.ps1` from an elevated
PowerShell, or `./build-unix.sh` on macOS/Linux.

### Develop

```bash
npm install
npm run tauri dev
```

This launches the app with the frontend hot-reloading.

### Build an installer

```bash
npm run tauri build
```

Add `-- --bundles nsis` to build only the Windows `.exe` installer. Output lands
under `src-tauri/target/release/bundle/` (e.g. `nsis/Mosaic_<version>_x64-setup.exe`,
`dmg/Mosaic_<version>_aarch64.dmg`).

> **Note:** `createUpdaterArtifacts` is enabled, so `tauri build` requires the
> updater signing key. For a plain local build without signing, use
> `npm run tauri dev`, or set the `TAURI_SIGNING_PRIVATE_KEY` /
> `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` environment variables. See
> [UPDATER_SETUP.md](../UPDATER_SETUP.md).

### Releases and auto-updates (maintainers)

Releases are built and published by GitHub Actions. What changed in each version
is in [src/changelog.js](../src/changelog.js), which the What's new window shows.

- Pushing a `v*` tag triggers the Release workflow. It builds Windows, Linux and
  macOS together, waits for approval, then signs the files and publishes them with
  the `latest.json` the auto-updater checks. If Linux or macOS fails to build,
  Windows still goes out.

The auto-updater requires a signing keypair; setup is documented in
[UPDATER_SETUP.md](../UPDATER_SETUP.md). The app checks the latest release's
`latest.json` on startup and offers the update in-app.

### Logging in

Login uses Twitch's standard OAuth implicit-grant flow via your system's default
browser (not an embedded webview, see the comment block at the top of
`src-tauri/src/oauth.rs` for why). No client secret is involved; the `CLIENT_ID`
values in this repo are public identifiers, not credentials, and are safe to keep
in source control. If you fork this project for real-world use, you may want to
[register your own Twitch application](https://dev.twitch.tv/console/apps) and
swap in your own client ID.

## Project structure

```
src/                    Frontend (vanilla JS, no framework)
  main.js               App entry point / state orchestration
  session.js            Shared "what's playing" state
  platform.js           Twitch/Kick mode + command routing
  settings.js           Settings store (defaults, persistence, change events)
  settings-panel.js     Settings panel UI
  backup.js             Settings / local data export and import
  command-palette.js    Ctrl+K palette
  escape-stack.js       Escape closes the top-most panel
  stream-player.js      MSE feeder for the live relay (Windows path)
  vod-player.js         hls.js / native-HLS wrapper (VODs, Kick, macOS live)
  playback-controls.js  Seek bar, quality/speed menus, live-DVR handoff, PiP
  player-stats.js       Player right-click menu + Stats for nerds
  audio-normalizer.js   Optional compressor / make-up gain / limiter
  pip.js, mini-player.js  Always-on-top PiP window, in-app mini player
  multiview.js          Multi-stream grid
  channel-info-bar.js   Below-player info strip, follow button, overlay
  channel-you.js        Subscribe button panel: your sub, follow age, stats
  sub-expiry.js         Reminders before a subscription runs out
  layout.js             Page switching, theater/fullscreen, chrome
  shortcuts.js          Keyboard shortcuts sheet (?)
  sleep-timer.js        Sleep timer
  titlebar.js           Custom window controls
  raid-banner.js        Raid countdown banner
  clips.js              Clip creation panel + progress card
  vod-downloads.js      VOD download dialog + downloads panel
  vod-bookmarks.js      VOD bookmarks (seek-bar markers, lists)
  vod-heatmap.js        VOD chat-activity heatmap
  muted-skip.js         Skip muted sections in VODs
  chat.js               Chat connection lifecycle + message pipeline
  chat-overlay.js       Chat over the video in theater mode / fullscreen
  chat-filter.js        Word / user / emote filter
  emote-card.js         Emote hover cards
  whispers.js           Whispers panel + local history
  chat/                 Chat feature mixins (see file header comments):
                          chat-emotes.js, emote-parsing.js, chat-badges.js,
                          chat-badge-picker.js, kick-badges.js,
                          chat-events.js, chat-live-events.js (predictions,
                          polls), chat-automod.js, chat-usercard.js,
                          chat-mod-actions.js, chat-link-preview.js,
                          chat-clips.js, chat-autocomplete.js,
                          chat-emote-picker.js, chat-vod-replay.js, shared.js
  home.js, browse.js, vods.js, sidebar.js   Discovery UI
  hidden-channels.js    Channels hidden from the feeds
  hype-badges.js        Hype-train indicators in channel lists
  auth.js               Twitch login (frontend)
  kick-aliases.js       Twitch->Kick failover aliases
  kick-follows.js       Local Kick follow list
  chapters.js           Twitch VOD chapter markers
  seek-thumbnails.js    VOD storyboard seek-preview thumbnails
  session-restore.js    Resume the last session across a reload
  drops.js, drops-banner.js   Drops-enabled detection + banner
  drops-hub.js          Drops hub (progress, claiming, all campaigns)
  drops-autoclaim.js    Automatic drop claiming
  rewards.js            Channel points / drops / watch-streak panel + redeeming
  watch-stats.js        Local watch-time tracking + stats view
  whats-new.js          What's new window after an update
  notifications-panel.js  Twitch notifications (the bell in the header)
  luna-panel.js         Amazon Luna benefits (the crown in the header)
  changelog.js          Its entries, one per version (newest first)
  mod-log.js            Mod action log + Mod Chat tab
  mod-menu.js           Moderator room-control (shield) menu
  track-id.js           Song ID capture + result UI
  pin-auth.js           Twitch device-login modal (points/drops/pins)
  deps-banner.js        streamlink/ffmpeg bootstrap banner
  update-banner.js      In-app auto-updater button
  tooltips.js           Themed tooltips
  format.js             Small display-formatting helpers
  emoji-data.js         Emoji list for the emote picker

src-tauri/src/          Backend (Rust)
  main.rs               Tauri app setup and command registration
  http.rs               Shared HTTP client (connection pooling)
  helix.rs              Twitch Helix (REST API) commands, plus GQL for channel
                          points, drops, predictions, polls, badges, follows,
                          clips, and reward redemptions
  twitch_device_auth.rs Twitch Android device-login token (points/drops/pins)
  pubsub.rs             Twitch PubSub (real-time redemptions + live balance)
  watch_heartbeat.rs    "minute watched" heartbeat (Drops + points accrual)
  drop_prefs.rs         Hidden drop campaigns (local)
  user_notes.rs         Per-user moderator notes (local)
  track_id.rs, song_id/ Song identification (native fingerprinter)
  native_live.rs        The built-in Twitch loader (no streamlink needed)
  ts_remux.rs           Repackages live video for the player (no ffmpeg needed)
  vod_file.rs, mp4_file.rs  Downloads and saved clips of a stream, as MP4
  stream_relay.rs       Relays the live stream over HTTP
                          (Windows), runs streamlink/ffmpeg when they're used, resolves ad-free m3u8 URLs (macOS),
                          and proxies HLS for CORS
  downloads.rs          VOD downloads (progress, cancel)
  chat.rs               Twitch IRC WebSocket connection
  chat_commands.rs      Chat-backed commands (send, mod actions, chatters)
  whispers.rs           Whisper sending + local history
  oauth.rs              Native-browser OAuth flow (Twitch)
  eventsub.rs           Twitch EventSub (go-live notifications, raids, AutoMod)
  seventv_events.rs     7TV real-time emote updates
  seventv_cosmetics.rs  7TV name paints and badges
  link_preview.rs       Chat link hover-preview metadata fetching
  vod_progress.rs       Persisted VOD watch progress (resume)
  notify_prefs.rs       Persisted per-channel notification preferences
  deps_check.rs         streamlink/ffmpeg detection and install
  tray.rs               System tray icon/menu, window placement
  app_extras.rs         Launch-at-login state, backup file saving
  kick.rs               Kick API (streams, categories, VODs) as Helix shapes
  kick_chat.rs          Kick chat (Pusher) client
  kick_oauth.rs         Kick OAuth 2.1 + PKCE flow
```

## Kick login

Watching Kick streams and reading Kick chat need no login. **Sending** chat
messages does. Kick uses OAuth 2.1 with PKCE and, unlike Twitch's implicit flow,
requires a client secret even for desktop apps.

To enable it:

1. Register an app at <https://kick.com/settings/developer>.
2. Set its redirect URI to exactly `http://localhost:17544/`.
3. Request the `user:read` and `chat:write` scopes.
4. Provide the credentials to the build, either by editing the defaults in
   `src-tauri/src/kick_oauth.rs` (`CLIENT_ID` / `CLIENT_SECRET`) or by setting
   `KICK_CLIENT_ID` / `KICK_CLIENT_SECRET` as build-time environment variables,
   which override the defaults.
5. Rebuild.

Until this is done, `kick_oauth_configured()` returns false and the app simply
hides the "Log in with Kick" button, so Kick chat stays read-only rather than
offering a login that could only fail. Tokens are stored in
`kick_oauth_token.json` in the app's local data dir, separate from the Twitch
token, and are refreshed automatically when they expire (~1 hour).

> **Note on the Kick client secret:** Kick requires it even for desktop apps, but
> a secret shipped inside a distributed binary can't truly stay secret. Treat it
> as a semi-public app identifier; if it's ever abused, rotate it in the Kick
> developer console. To keep it out of a public repo entirely, supply it via the
> `KICK_CLIENT_SECRET` build-time env var instead of hardcoding it.

#### What the secret can and can't be used for

Your users' Kick accounts stay safe even if someone extracts the secret: every
login is protected by PKCE and a random `state`, and Kick only delivers the login
result to the registered redirect (`http://localhost:17544/`, on the user's own
PC). Keep that the **only** redirect URI registered for the app. What someone
*can* do is make Kick API calls as "Mosaic", burning the app's rate limit or
getting it suspended, which would break Kick login for everyone.

#### Signs of abuse

- Kick emails the account that registered the app, or suspends the app.
- Kick login or sending Kick chat fails for **everyone** at once. Mosaic shows
  "Kick login is unavailable right now: Kick refused Mosaic's app" when Kick's
  token endpoint answers `invalid_client` or `429`, and logs
  `[kick-oauth] Kick refused Mosaic's app` to stderr.
- The client ID (`01M51TR1P2VSHYHGRNKWGT4ZTP`) or the secret turns up in
  someone else's code on GitHub.

#### Rotating the secret

1. At <https://kick.com/settings/developer>, open the app and generate a new
   client secret. The old one stops working at once, so installed copies can't
   log in to Kick until they update.
2. In the GitHub repo, go to **Settings > Secrets and variables > Actions** and
   replace `KICK_CLIENT_SECRET` with the new value.
3. Bump the version and push a `v*` tag so the release workflow builds and
   publishes an update. Users who update can use Kick login again; if Kick
   rejects a login saved under the old secret, Mosaic signs them out and they
   log in once more.

## Contributing

See [CONTRIBUTING.md](../CONTRIBUTING.md).

## License

[MIT](../LICENSE), see that file for the full text. Twitch, the Twitch logo, and
related marks are trademarks of Twitch Interactive, Inc.; Kick and related marks
are trademarks of their respective owners. This project is an independent,
unofficial client.
