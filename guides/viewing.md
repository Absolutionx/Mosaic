# Viewer guide

[← Mosaic](../README.md) · [Viewing](viewing.md) · [Setup](setup.md) · [Development](development.md)

## Features

### Watching

- **Twitch and Kick in one app.** A toggle in the header switches the entire app between the two platforms, so the home feed,
  browse, search, sidebar, and the watch box all follow (Twitch is the default; Kick mode turns the accent green).
- **Built-in stream loader** for Twitch: streams, VODs, clips and downloads play
  without extra programs, usually starting in under a second. It leaves ads out
  where it can. Streamlink and FFmpeg can be used instead (Settings › Player), and
  serve as a backup when they're installed.
- **Starts again by itself.** When your internet drops, the stream and chat come
  back once you're online.
- **Save the last 2 minutes** of a live Twitch stream to an MP4 on your PC (`Alt+S`).
- **Quality selection with adaptive auto mode**, steps quality down on
  sustained buffering and back up when the network recovers.
- **Low-latency mode** and **catch-up to live** for Twitch live.
- **Live-DVR seeking.** Seek backward on a live stream: within a rolling buffer
  instantly, and further back against the in-progress recording if the
  broadcaster has VODs enabled.
- **VODs** with a full seek bar, chapter markers, hover seek-preview
  thumbnails, a chat-activity heatmap, top-clip markers,
  copyright-muted-segment markers (play, skip, or ask with a Skip button), and
  resume-where-you-left-off.
- **VOD playback speed** from 0.5x to 2x, with pitch preserved.
- **VOD bookmarks.** Mark a moment with an optional note (`B`); bookmarks show
  on the seek bar and are listed per VOD and across all VODs.
- **VOD downloads.** Save a whole VOD, or a time range of it, to MP4 (or M4A for
  audio only). The stream is copied without re-encoding.
- **VOD chat replay**, Twitch VOD comments replayed in sync with playback.
- **Clips.** Create a clip from the live stream (choose a length and title, or
  `Alt+X` for an instant clip), follow its progress, then play, copy, share or
  edit it. Clip links in chat open in an in-app clip player, and channel pages
  have a Clips tab.
- **MultiView**, watch several streams at once in a grid, with drag-to-reorder,
  per-tile or single-focus audio, spotlight and split layouts, and per-tile
  pop-out to Picture-in-Picture.
- **Picture-in-Picture**, a floating always-on-top mini player (with fallbacks
  to Document PiP and the browser's native PiP), optional auto-PiP when you tab
  away, and a rescue control for a PiP window stranded on a disconnected monitor.
- **Twitch → Kick failover.** If a Twitch stream ends mid-watch and the streamer
  is simulcasting on Kick, playback hands over to the Kick stream automatically.
  Channel-name mismatches are handled with per-channel Kick aliases.
- **Chat overlay** (optional) in theater mode and fullscreen: chat drawn over the
  video picture, movable and resizable, with the regular chat box available for
  typing.
- **Sleep timer** in the player's settings menu: stop after 15, 30, 60 or 90
  minutes, or when the VOD ends, turning the volume down gently first. Off
  every time the app starts.
- **Audio normalization** (optional) that evens out loud and quiet moments, in
  three strengths.
- **Stats for nerds** from the player's right-click menu: resolution, frame rate,
  codecs, bitrate, buffer, latency, dropped frames and how the stream is loaded.
- **Raid banner.** When the channel you're watching raids out, follow
  automatically after a countdown, get asked, or ignore it.
- **Theater mode, header/chat collapse, fullscreen, and keyboard shortcuts**
  (see [Keyboard shortcuts](#keyboard-shortcuts); press `?` in the app for the
  list). The window opens maximized. Optionally, **Remember my layout** keeps the
  chat panel, full screen and theater mode as you left them.
- **Session restore**, an app reload/restart resumes what you were watching.

### Chat

- **Full Twitch chat** with send, replies, and a message history.
- **Emotes from every source**, Twitch (global, channel, and your own
  subscriber / follower / unlocked / modified emotes), 7TV, BTTV, and FFZ,
  including animated and **zero-width overlay** emotes, plus cheermotes.
- **Badges** (global and per-channel), with automatic contrast-lightening so
  hard-to-read name colors stay legible on the dark background.
- **Moderation toolkit** (shown only when you're a mod/broadcaster): per-message
  hover actions (delete, timeout with a duration menu, ban), a user card with
  timeout presets and ban, and slash commands. A **shield menu** exposes room
  controls, emote-only, followers-only (with minimum follow time), subscriber-only,
  slow mode, unique-chat (r9k), and clear chat.
- **Mod action log**, a live, color-coded feed of bans, timeouts, and deletions
  on any channel (with richer "who did what" detail on channels you moderate),
  plus a **Mod Chat** tab that filters chat down to just moderators and the
  broadcaster.
- **AutoMod hold queue**, review, allow, or deny held messages inline.
- **User cards**, avatar, account age, this session's message log, and mod
  actions, opened by clicking a username.
- **Link previews** on hover, **@mention autocomplete**, an **emote picker**,
  and first-time-chatter / mention highlighting.
- **Emote cards on hover**, a larger preview with the emote's source (7TV, BTTV,
  FFZ, Twitch, Kick), creator, and notes for renamed or zero-width emotes.
- **Predictions and polls**, shown as live cards with odds and payouts; bet
  channel points and vote from the app, with results posted to chat.
- **Chat badge picker**, change your global or channel badge.
- **Chat filter**, hide messages by word, user or emote; ASCII art is detected and
  laid out to fit.
- **Whispers**, with local history.
- **Message right-click menu**: reply, copy, view profile, and mod actions.
- **Kick chat**, read live Kick chat (with Kick's native emotes and badges);
  sending requires an optional Kick login (see [Kick support](setup.md#kick-support)).

### Rewards

These use a one-time Twitch **device login** (separate from the main login, done
in-app the first time you use them).

- **Channel points**, see your balance and **spend it**. Redeem the channel's
  custom rewards (with a text box where the reward requires input) and Twitch's
  built-in rewards, Highlight My Message, Unlock a Random Sub Emote (with a reveal
  of what you got), and an in-app emote picker for Choose / Modify an Emote.
- **Real-time redemptions**, a PubSub connection surfaces redemptions in chat as
  they happen (yours and other viewers') and keeps your balance live.
- **Channel points bonus auto-claim** (on by default), the bonus chest is claimed
  within about a minute of appearing.
- **Drops hub** (the **Drops** tab in the header), every campaign you're earning
  with per-reward progress and claiming, plus all active campaigns on Twitch with
  "Find streams" and account-linking shortcuts. Drops are claimed automatically
  when ready (on by default), and campaigns you don't care about can be hidden.
- **Watch streaks**, shown per channel, with one-click share for the bonus.
- **Song ID**, identify the track currently playing through a built-in
  fingerprinter (no external service or API key).

### Discovery

- **Home feed**, a carousel plus recommended and per-category rows.
- **Browse / directory**, category pills, a Categories/Live switcher, search,
  sort, and a **Language** filter (pick one or more stream languages; Twitch).
- **Followed channels sidebar**, live and offline, plus a public Live Channels
  rail that needs no login.
- **Go-live notifications**, opt in per channel and get a system notification
  when they start streaming.
- **Command palette** (`Ctrl+K`), jump to any channel, category, setting, action
  or in-progress VOD from the keyboard.
- **Follow and unfollow** from the channel info bar.

### Quality of life

- **In-app auto-update**, a compact **Update** button appears in the
  header when a new version is available, one click to download and install.
- **Optional tools**, the welcome tour can install streamlink and ffmpeg for you
  on Windows, as a backup for the built-in loader.
- **A header you can tidy**: tabs you don't use can slide out of the way, and some
  buttons can move into a menu under your profile picture.
- **Settings panel** (`Ctrl+,`), every option in one searchable place, grouped
  under headings, with backup and restore of settings and local data.
- **You and this channel**, the Subscribe button on a Twitch channel opens a
  read-only panel: your subscription (months, tier, Prime or gift, renewal or end
  date), how long you've followed, the messages you've sent from Mosaic, your
  watch time, channel points and watch streak, with a link to subscribe or manage
  on Twitch. The button reads "Subscribed" when you are. Mosaic never buys or
  changes a subscription. Tier and renewal details use the Twitch device login.
- **Subscription ending reminders**, a desktop notification before a Twitch
  subscription that won't renew runs out (gifted, Prime or canceled): once a
  chosen number of days ahead and once on the last day, for any channel, not just
  the one you're watching. The panel shows the end date and days left, and the
  Subscribe button gets a dot when the end is near. Within 3 days, the button on
  that channel reads "Subscribed · 2 days left", and one line in chat says so.
- **Amazon Luna benefits** in the header (the crown): this month's games and
  in-game loot to claim with Prime. Loot is claimed in Mosaic; games open their
  claim page on Luna.
- **Notifications** in the header, Twitch's own (the bell on twitch.tv): emote
  unlocks, gift subs, stream streaks, new VODs and more, with My Twitch / My
  Channel tabs. Channels and VODs open in Mosaic. Needs your account
  linked, as drops and points do.
- **What's new** after each update: what changed, in a window laid out like
  Settings (versions down the left). Entries live in `src/changelog.js`; add
  one when bumping the version. Settings › App to turn it off or reopen it.
- **Watch stats**, time watched by day, week and month, top channels, live vs VOD
  and your streak. Stored locally.
- **Start with your computer**, optionally minimized to the tray.
- **System tray**, close to tray, a **watch heartbeat** that accrues Drops and
  channel points while you watch, and a WebView2 sleep/wake surface-recovery fix.
  The window keeps its monitor and size when displays sleep.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Space` / `K` | Play / pause |
| `←` / `→` | Seek back / forward (step set in Settings) |
| `J` / `L` | Back / forward 10 seconds |
| `<` / `>` | VOD playback speed down / up |
| `T` | Theater mode |
| `F` | Fullscreen (the player) |
| `F11` | Full screen window, keeping the stream, chat and sidebar (like a browser) |
| `M` | Mute |
| `B` | Bookmark the current moment (VODs) |
| `Alt+X` | Create a clip (live) |
| `Alt+S` | Save the last 2 minutes (live Twitch) |
| `Ctrl+K` | Command palette |
| `Ctrl+,` | Settings |
| `?` | Keyboard shortcuts (this list, in the app) |
| `Esc` | Close the top panel, or leave theater mode / fullscreen |

Shortcuts are ignored while typing in a text field.
