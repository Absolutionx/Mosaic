import { sleepMode, setSleepTimer, sleepLabel, onSleepChange, sleepTimerNewSession } from "./sleep-timer.js";
import { getSetting, setSetting, onSettingChange } from "./settings.js";
// VOD playback speeds offered (menu, < / > keys, command palette)
const VOD_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
// custom playback controls for the <video> element, fed via MSE from the local relay
// (stream_relay.rs, stream-player.js). streamlink's remuxed output is relayed over local HTTP
// and appended with attachMseStream() (hls.js has no continuous-byte-stream mode). controls use
// the standard HTMLMediaElement API

import { invoke } from "@tauri-apps/api/core";
import { fetchVodChapters, fetchVodSeekPreviewsUrl } from "./chapters.js";
import { loadVodStoryboard } from "./seek-thumbnails.js";
import { attachHlsVod } from "./vod-player.js";
import { isAndroid, phoneLowLatency } from "./mobile.js";
import { formatViewerCount } from "./format.js";
import { mutedRanges, mutedSkipTarget, mutedRangeAt, mutedSkipMode } from "./muted-skip.js";
import { attachMseStream } from "./stream-player.js";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { currentMonitor, PhysicalPosition, PhysicalSize } from "@tauri-apps/api/window";

const HIDE_DELAY_MS = 2000;
// how long a click on the video waits to pause, in case it's the first half of a double-click
const DBLCLICK_MS = 220;
// live-edge bookkeeping needs a periodic tick, now just reading video.currentTime/.buffered (no IPC), kept at the old cadence so the seek bar feels the same
const PROGRESS_POLL_MS = 1000;
// how far behind the live edge (video.seekable's end) still counts as "effectively live", live always trails by a small latency buffer
const LIVE_EDGE_THRESHOLD_SECONDS = 2;
// catch up to live (see _updateCatchUp): Twitch live only. "behind" = seconds between the playhead and
// the end of what's buffered (the relay feeds the live edge straight into the buffer). normal playback
// sits within CATCHUP_TARGET of it. past START it speeds up, faster the further behind (three steps, so
// ~20s behind is caught up in about 2.5 min instead of 5+ at a flat 1.05x), and eases back to 1x once
// within target + 0.5s (hysteresis, so it doesn't flicker between speeds). beyond MAX_BEHIND it leaves
// you be: that far back is a long pause or a deliberate rewind, where the Live button is the right tool
const CATCHUP_TARGET = 3;
const CATCHUP_START_BEHIND = CATCHUP_TARGET + 3;   // 6s
const CATCHUP_MAX_BEHIND = 45;
const CATCHUP_STEPS = [            // [more than this many seconds behind, play at]
  [15, 1.2],
  [8, 1.12],
  [CATCHUP_START_BEHIND, 1.06],
];
const CATCHUP_RATE_FINAL = 1.06;   // the last stretch, down to target + 0.5s
// deliberately much slower than the stall-driven step-down (~3s): a wrong step-up costs a
// visible restart and likely a stall, so there's no benefit to checking faster, only more risk
// of acting on a blip
const STEP_UP_CHECK_MS = 20_000;
// minimum quiet since the last stall before a step-up is even considered. a stall is
// ground-truth that the network failed at the CURRENT tier; downlink recovering moments later
// doesn't undo that. independent of (and longer than) the stall counter's 90s reset
const STEP_UP_MIN_QUIET_MS = 60_000;
// bandwidth a tier typically needs (Mbps), keyed by the leading resolution number. mid-range
// live-H.264 ladder bitrates (actual varies, which is why STEP_UP_HEADROOM exists). unknown
// resolutions scale from the nearest entry by pixel ratio
const RESOLUTION_MBPS = {
  160: 0.4,   // audio-only-equivalent tiers some channels expose as e.g. "160p30"
  240: 0.6,
  360: 1.2,
  480: 2.0,
  720: 3.5,
  1080: 6.0,
  1440: 10.0,
  2160: 20.0,
};
// a step-up must clear the next tier's bitrate by this multiple, not just match it, the
// "upload ~1.4x your bitrate" streaming margin in reverse, since downlink is an estimate and
// other apps on the network can eat into it unseen
const STEP_UP_HEADROOM = 1.4;

// low-quality playlist URLs pre-resolved for the PiP window, by VOD id: { url, ts } (filled by main.js's
// resolvePipVodUrl). memory only: the URLs point at this run's local proxy (its port and key change every
// launch), so they are worthless afterwards. they used to be written to localStorage, one entry per VOD
// ever opened, and nothing removed them
export const pipVodLowUrls = new Map();

// the built-in loader is leaving out an ad on this channel right now
const adBeingSkipped = async (channel) => !!(await invoke("live_source", { channel }))?.inAd;

export class PlaybackControls {
  // onQualityChange: switching means restarting streamlink with a new quality arg (no in-memory
  // rendition switch), so this file asks main.js to redo start_stream and feed it the fresh relay
  // URL via start() again
  constructor({ onQualityChange = () => {}, onLowLatencyChange = () => {}, onSeek = () => {}, onLiveDvrSeek = null, onLiveDvrClamped = null, onStreamDead = null, onStreamSilent = null, lowLatency = false } = {}) {
    this.onQualityChange = onQualityChange;
    // fired when the live relay source dies (onDead) so main.js can auto-restart; reason string passed through for its status line
    this.onStreamDead = onStreamDead;
    // early warning that the relay went quiet (onSilence). NOT a death, playback continues. lets main.js ask Helix whether the broadcast ended, so a real end hands to Kick in seconds
    this.onStreamSilent = onStreamSilent;
    this.onLowLatencyChange = onLowLatencyChange;
    this.onSeek = onSeek;
    // set by main.js when live-DVR is available (Twitch has a recording VOD). when set, a seek past
    // the MSE buffer calls this instead of clamping; the callback gets the target seconds-behind-live
    // and switches to HLS.js on the VOD. null = clamp to the buffer
    this.onLiveDvrSeek = onLiveDvrSeek;
    // fires when a live seek wanted to go further back than reachable (past the buffered window, no
    // VOD to swap onto), so the playhead clamped to the earliest buffered point. informational, lets
    // main.js explain the clamp
    this.onLiveDvrClamped = onLiveDvrClamped;
    // reflects the current low-latency setting, kept in sync by main.js so the toggle shows the right state
    this.lowLatency = lowLatency;
    this.videoFrame = document.getElementById("video-frame");
    this.videoRegion = document.getElementById("video-region");
    this.videoEl = document.getElementById("video-element");
    this.controlsBar = document.getElementById("controls-bar");
    this.playPauseBtn = document.getElementById("play-pause-btn");
    this.playIcon = document.getElementById("play-icon");
    this.pauseIcon = document.getElementById("pause-icon");
    this.centerPlayBtn = document.getElementById("center-play-btn");
    this.seekBarTrack = document.getElementById("seek-bar-track");
    this.seekBarFill = document.getElementById("seek-bar-fill");
    this.mutedSegmentsContainer = document.getElementById("seek-bar-muted-segments");
    this.seekBarTooltip = document.getElementById("seek-bar-tooltip");
    this.seekBarThumbnail = document.getElementById("seek-bar-thumbnail");
    this.seekBarHeatmap = document.getElementById("seek-bar-heatmap");
    // VOD chat heatmap spike positions in seconds, for the hover label (see renderChatHeatmap)
    this._heatPeaksSec = [];
    this.timeDisplay = document.getElementById("time-display");
    this.liveBtn = document.getElementById("live-btn");
    this.muteBtn = document.getElementById("mute-btn");
    this.volumeIcon = document.getElementById("volume-icon");
    this.muteIcon = document.getElementById("mute-icon");
    this.volumeSlider = document.getElementById("volume-slider");
    this.settingsBtn = document.getElementById("settings-btn");
    this.chaptersBtn  = document.getElementById("chapters-btn");
    this.chaptersMenu = document.getElementById("chapters-menu");
    // most-viewed clips of the current VOD (setTopClips): list button/menu + seek-bar markers
    this.speedBtn  = document.getElementById("speed-btn");
    this.speedMenu = document.getElementById("speed-menu");
    this.clipsBtn  = document.getElementById("clips-btn");
    this.clipsMenu = document.getElementById("clips-menu");
    this.seekBarClips = document.getElementById("seek-bar-clips");
    this._topClips = [];

    // null for live streams or when no VOD is playing. seeking is just videoEl.currentTime = seconds
    this._hlsVod = null;
    // fetched once per VOD, cached for the session
    this._chapters = [];
    this._chaptersLoaded = false;
    // frameFor() returning null means the hover tooltip shows just the time, the right fallback for live (no storyboard) and before a VOD's loads
    this._storyboard = { frameFor: () => null };
    this.qualityMenu = document.getElementById("quality-menu");
    this.pipBtn = document.getElementById("pip-btn");
    // rescue controls in the PiP placeholder (index.html): recover a PiP window stranded on an
    // unplugged or input-switched monitor. it's frameless/always-on-top/skip-taskbar, so once
    // off-display the OS offers no way to reach it, these buttons are that way
    this.pipBringBtn = document.getElementById("pip-bring-btn");
    this.pipCloseRemoteBtn = document.getElementById("pip-close-remote-btn");
    this.videoRegionEl = document.getElementById("video-region");

    // the MSE feeder's controller for the current stream/VOD. created in start(), torn down in stop()
    this.mseController = null;

    this.hideTimer = null;
    this.inPip = false;
    // Document PiP state: the PiP Window while open, the videoEl's original DOM position, an
    // AbortController scoping every PiP-only listener (the video element survives the PiP window),
    // and refs to the PiP controls so setVolume/setMuteIcon/setPauseIcon stay in sync
    this.docPipWindow = null;
    this._docPipRestore = null;
    this._docPipAbort = null;
    // the third PiP tier, for webviews where neither Document PiP nor classic video PiP works
    // (WebView2 exposes both but requestWindow throws and pictureInPictureEnabled is false)
    this.nativePipWindow = null;
    this._nativePipRestore = null;
    // what attachStream/attachLiveMse/attachHlsDvr most recently fed the player, so enterNativePip
    // can hand the PiP window the same source. relay URLs are safe to share: the relay is a
    // multi-subscriber broadcast, so PiP is a second consumer, not a second stream
    this._currentSourceUrl = null;
    this._pipEls = null;
    this.progressInterval = null;
    this.isMuted = false;
    this.lastVolumeBeforeMute = 100;
    this.active = false;
    // cached from the last pollProgress() tick, so the Live button and seek tooltip compute values without re-reading video.buffered per mouse move
    this.lastKnownPosition = 0;
    this.lastKnownDuration = 0;
    // copyright-muted VOD ranges, for seek-bar markers and the hover label. raw {offset, duration} from Helix, kept so updateSeekTooltip doesn't need them passed in
    this._mutedSegments = [];
    // Skip muted sections (muted-skip.js): the ranges, where continuous playback was a moment ago (null after
    // a seek), range starts the user chose to watch via "Watch it", and a flag for our own skip-seek
    this._mutedRanges = [];
    this._mutedLastT = null;
    this._mutedAllowed = new Set();
    this._mutedSkipSeeking = false;
    this._mutedNotice = null;
    this._mutedNoticeTimer = null;
    this._mutedNoticeRange = null; // { from, to, ask } of what the box is about
    // anchors currentTime (session-relative) to the broadcast's absolute elapsed time. re-derived per session; null = not yet available
    this._liveSessionAbsoluteStart = null;
    // set when the user seeks past the MSE buffer into the live stream's recording VOD (HLS.js).
    // null during normal live/VOD. { channel, videoId, streamStartedAt }, streamStartedAt (the VOD's
    // created_at) computes the VOD offset and maps position back to wall-clock for the bar
    this._liveDvr = null;
    // set by main.js once get_live_vod_info resolves. lets the seek bar expand to the full stream duration before the first DVR click, and lets seekToClickPosition compute the VOD offset
    this.liveDvrStreamStartedAt = null;
    // true for a Kick live session. Kick has no separate VOD endpoint to swap onto like Twitch's
    // onLiveDvrSeek, its "DVR" is whatever hls.js still has buffered. liveDvrStreamStartedAt is still
    // set (to expand the bar), but seeking past the buffer must CLAMP for Kick
    this._isKickSession = false;
    // true once main.js resolved an in-progress RECORDING for the Kick session (get_kick_live_dvr),
    // what makes a Twitch-style DVR swap possible on Kick. while false, Kick seeks past the buffer
    // keep the clamp-with-notice; while true they route into onLiveDvrSeek
    this.kickDvrAvailable = false;
    // the Kick rendition label ("720p60") the user picked. hls.js level indices are per-manifest and
    // a Kick session attaches a fresh hls on every live<->DVR swap, so remembering the LABEL and
    // re-matching keeps quality sticky across swaps. null = auto
    this._kickPreferredLevelLabel = null;
    // set by main.js right before start(), so the quality menu knows which channel/VOD to ask get_available_qualities about
    this.currentChannel = null;
    this.currentQuality = "best";
    // populated in the background by _prefetchQualities() at start() so the settings menu renders instantly. cleared in stop() and on channel change
    this.cachedQualities = null;
    this._qualitiesPromise = null;

    // auto quality: step down on sustained buffering, step up when downlink clears the next tier and
    // no recent stall. _autoTierIdx indexes _autoQualityTiers ascending; -1 = 'best'. each switch
    // restarts streamlink, so both directions are debounced, step-up more conservatively
    this.autoQualityMode = false;
    this._autoTierIdx = -1;
    this._autoStallCount = 0;
    this._autoStallDebounce = null;
    this._autoStallResetTimer = null;
    // Date.now() of the most recent stall DETECTION (post-debounce, not a raw 'waiting'). read by _maybeStepUpAutoQuality() so a step-up never fires too soon after the network proved it couldn't keep up
    this._lastStallAt = 0;
    // recurring timer polling for a step-up while auto mode is on and not at 'best'. separate from the event-driven step-down path
    this._autoStepUpInterval = null;
    // stable bound reference so we can add/removeEventListener with the same function object
    this._boundAutoStall = () => this._handleAutoStall();

    this.bindEvents();
  }

  bindEvents() {
    // bound to videoFrame (parent of both #video-region and .controls-bar), not just videoRegion: binding to videoRegion alone made moving onto the controls bar count as leaving, firing hideControls() with the cursor on the seek bar
    this.videoFrame.addEventListener("mousemove", () => this.showControls());
    this.videoFrame.addEventListener("mouseleave", (e) => {
      // leaving upward into theater mode's window-drag strip (the top 18px, which the page doesn't get pointer events
      // for) isn't leaving the player: overshooting the back button by a few pixels hid it on the way there. the
      // usual 2 s timer still hides everything if the pointer stays up there
      if (e.clientY <= 20 && document.getElementById("app")?.classList.contains("theater-mode")) return;
      // paused: the controls stay, like other players (the picture isn't moving, so they hide nothing)
      if (this._holdControls()) return;
      this.hideControls();
    });

    this.playPauseBtn.addEventListener("click", () => this.togglePause());
    this.centerPlayBtn.addEventListener("click", () => this.togglePause());
    this._setupMediaKeys();

    // clicking the picture itself pauses, per Settings > Player (issue #5). VODs only by default: live has no
    // meaningful pause (it freezes on the last frame while the broadcast goes on), so a stray click there was a
    // nuisance. only a click on the video or the bare region counts, never one on a button or overlay over it
    this.videoRegion.addEventListener("click", (e) => {
      if (e.button !== 0 || (e.target !== this.videoEl && e.target !== this.videoRegion)) return;
      const mode = getSetting("clickToPause");
      if (isAndroid || mode === "off" || (mode !== "always" && !this.isVod)) return;
      if (this.videoRegionEl?.classList.contains("in-pip")) return;
      // a double-click is for fullscreen (below): wait to see whether this is the first half of one, or the video
      // would pause and start again on the way
      if (!getSetting("dblclickFullscreen")) { this.togglePause(); return; }
      clearTimeout(this._clickPauseTimer);
      if (e.detail > 1) return;
      this._clickPauseTimer = setTimeout(() => this.togglePause(), DBLCLICK_MS);
    });

    // double-click the picture: fullscreen on or off, through the same button as F. not in the mini player, where a
    // click goes back to the stream
    this.videoRegion.addEventListener("dblclick", (e) => {
      if (e.button !== 0 || (e.target !== this.videoEl && e.target !== this.videoRegion)) return;
      if (!getSetting("dblclickFullscreen") || this.videoRegionEl?.classList.contains("in-pip")) return;
      if (document.getElementById("app")?.classList.contains("mini-player-active")) return;
      clearTimeout(this._clickPauseTimer);
      document.getElementById("fullscreen-btn")?.click();
    });

    // the mouse wheel over the player changes the volume, per Settings > Player (off by default, since it would
    // also catch scrolling the page; "Theater only" is for when the page has nothing else to scroll). 5% a notch,
    // through the same path as the slider, so the slider and the channel's remembered volume follow
    this.videoFrame.addEventListener("wheel", (e) => {
      const mode = getSetting("wheelVolume");
      if (mode === "off" || !e.deltaY || e.ctrlKey) return;
      if (mode === "theater" && !document.getElementById("app")?.classList.contains("theater-mode")) return;
      if (e.target.closest?.("input, textarea, select, [role='menu'], .controls-menu")) return;
      e.preventDefault();
      // 5% a notch: a mouse notch is 100px of deltaY (a fast flick sends several notches in one event, which
      // counted as one), and a trackpad's small deltas add up until they make a notch
      const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
      this._wheelAcc = (this._wheelAcc || 0) + px;
      const notches = Math.trunc(this._wheelAcc / 100);
      if (!notches) return;
      this._wheelAcc -= notches * 100;
      const now = this.isMuted ? 0 : Math.round(this.videoEl.volume * 100);
      const next = Math.min(100, Math.max(0, now - notches * 5));
      this.setVolume(next);
      this._rememberChannelVolume(next);
      this.showControls();
    }, { passive: false });

    this.muteBtn.addEventListener("click", () => this.toggleMute());

    // the slider's 'input' fires continuously while dragging. video.volume is a synchronous set (no IPC), so unlike the old mpv version this needs no debouncing
    this.volumeSlider.addEventListener("input", (e) => {
      this.setVolume(Number(e.target.value));
      this._rememberChannelVolume(Number(e.target.value));
    });

    this.seekBarTrack.addEventListener("click", (e) => {
      this.seekToClickPosition(e);
    });

    this.seekBarTrack.addEventListener("mousemove", (e) => {
      this.updateSeekTooltip(e);
    });
    this.seekBarTrack.addEventListener("mouseleave", () => {
      this.seekBarTooltip.classList.remove("visible");
      this.seekBarThumbnail.classList.remove("visible");
    });

    this.liveBtn.addEventListener("click", () => this.jumpToLive());

    this.pipBtn?.addEventListener("click", () => this.togglePip());
    this.pipBringBtn?.addEventListener("click", () => this.rescueNativePip());
    this.pipCloseRemoteBtn?.addEventListener("click", () => this.closePipAnyTier());
    // a "pip"-labeled window can outlive our handle (the webview reloaded while PiP was open): without re-adopting it, the rescue UI never shows and the pip button would try to CREATE one instead of closing the running one
    this._adoptStrayPip();
    this.settingsBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleQualityMenu();
    });

    this.chaptersBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleChaptersMenu();
    });

    this.clipsBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleClipsMenu();
    });
    this.speedBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleSpeedMenu();
    });

    // Escape, or a press anywhere else, closes an open menu. capture, as many buttons keep their clicks to
    // themselves. its own button is left alone: its click closes the menu. main.js keeps that Escape from
    // leaving theater too (ESC_OWNERS)
    const closeMenus = (except) => {
      for (const [menu, btn] of [[this.qualityMenu, this.settingsBtn], [this.chaptersMenu, this.chaptersBtn], [this.clipsMenu, this.clipsBtn], [this.speedMenu, this.speedBtn]]) {
        if (menu?.classList.contains("open") && !(except && (menu.contains(except) || btn?.contains(except)))) menu.classList.remove("open");
      }
    };
    document.addEventListener("mousedown", (e) => closeMenus(e.target), true);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); }, true);
    document.addEventListener("click", () => {
      this.qualityMenu.classList.remove("open");
      this.chaptersMenu?.classList.remove("open");
      this.clipsMenu?.classList.remove("open");
      this.speedMenu?.classList.remove("open");
    });

    // keep the play/pause icon and center button in sync with whatever changed video.paused, not just our clicks but the element's own changes (autoplay, or a shortcut calling video.play()/.pause() directly)
    this.videoEl.addEventListener("play", () => { this.setPauseIcon(false); invoke("heartbeat_set_playing", { playing: true }).catch(() => {}); });
    this.videoEl.addEventListener("pause", () => { this.setPauseIcon(true); invoke("heartbeat_set_playing", { playing: false }).catch(() => {}); if (this.active) this.showControls(); });
    // catch up to live: a seek that lands well behind the live edge is a deliberate rewind, so pause
    // catch-up; one that lands near the edge (Live button, auto edge-seek, clicking near the end) resumes
    // it. judged by where the seek LANDS, so every source of seeking is handled the same way
    this.videoEl.addEventListener("seeked", () => {
      if (this.isVod || this._liveDvr || this._isKickSession) return;
      const r = this._getActualBufferedRange();
      if (!r) return;
      this._catchUpSuspended = (r.end - this.videoEl.currentTime) > CATCHUP_START_BEHIND;
    });

    // Skip muted sections. a seek that wasn't ours forgets where playback was, so landing inside a muted
    // range plays it (see muted-skip.js); timeupdate is where running into one is noticed
    this.videoEl.addEventListener("seeking", () => {
      if (this._mutedSkipSeeking) { this._mutedSkipSeeking = false; return; }
      this._mutedLastT = null;
    });
    this.videoEl.addEventListener("timeupdate", () => this._maybeSkipMuted());

    // exiting native PiP other than via our pipBtn (the OS window's own close) must reflect back in our UI
    this.videoEl.addEventListener("leavepictureinpicture", () => {
      this.applyPipUiState(false);
    });
  }

  // kickVod is a Kick recording off a proxied master playlist. seeks are identical, but Twitch-only
  // side fetches (quality probe, chapters, storyboard) must not fire; quality uses the hls.js level menu
  start(channel, url, quality = "best", vodTotalSeconds = 0, startPositionSecs = 0, opts = {}) {
    sleepTimerNewSession(String(channel).startsWith("vod:"));
    this._applyChannelVolume(channel);
    const kickVod = Boolean(opts.kickVod);
    // macOS native-HLS live path: live m3u8 via hls.js instead of the MSE relay, but all of start()'s control/UI setup is identical, which is why this must go THROUGH start() (going around it left PiP, the overlay, and cursor auto-hide uninitialized)
    this._nativeHlsLive = Boolean(opts.nativeHlsLive);
    this.active = true;
    this.videoFrame.classList.add("has-stream"); // something is playing (styles.css: where Show chat goes)
    this._setMediaTitle(channel);
    // clear the quality cache on a channel switch so the new channel re-probes. keep it for
    // same-channel calls (a quality switch restarts the stream but the available qualities don't
    // change). also exit auto mode on a real switch; keep it for same-channel step restarts
    if (channel !== this.currentChannel) {
      this.cachedQualities = null;
      this._qualitiesPromise = null;
      this._disableAutoMode();
      // markers are tied to a VOD's muted_segments: a same-channel restart keeps the same VOD, but a real switch means these belong to the old one. main.js re-fetches; this just hides the stale markers meanwhile
      this.renderMutedSegments([], 0);
      this.renderChatHeatmap(null);
      this.setTopClips(null);
    }
    this.currentChannel = channel;
    // false for every Twitch stream/VOD; true for a Kick VOD. with isVod=true its live-session clamp branches are unreachable; its only live effect is routing the quality menu to _loadKickQualityMenu
    this._isKickSession = kickVod;
    this.kickDvrAvailable = false;
    // keep displaying 'auto' as the active quality even though the stream is actually playing a specific resolution tier
    if (!this.autoQualityMode) {
      this.currentQuality = quality;
    }
    this._syncAudioOnlyUi();
    this._resetCatchUp();
    // channels prefixed with "vod:" are past broadcasts, fixed duration and no live edge, so live-specific UI is hidden
    this.isVod = channel.startsWith("vod:");
    this._applyMediaKeys();
    this._syncSpeed();
    this.vodTotalSeconds = vodTotalSeconds;
    this._chapters = [];
    this._chaptersLoaded = false;
    this._liveChaptersVideoId = null; // set by loadLiveChapters once a live stream's recording is known
    // reset so a new VOD doesn't briefly show the previous one's stale thumbnails while its own storyboard loads
    this._storyboard = { frameFor: () => null };
    if (this.chaptersBtn) this.chaptersBtn.style.display = "none";
    if (this.chaptersMenu) { this.chaptersMenu.innerHTML = ""; this.chaptersMenu.classList.remove("open"); }
    this.liveBtn.style.display = this.isVod ? "none" : "";
    this.showControls();

    this.attachStream(url, startPositionSecs);

    if (this.progressInterval) clearInterval(this.progressInterval);
    this.progressInterval = setInterval(() => this.pollProgress(), PROGRESS_POLL_MS);

    // Kick VODs: no streamlink probe (the quality menu reads hls.js levels), no GQL chapters, no storyboard, all three are Twitch APIs that would 4xx for a Kick uuid
    if (!kickVod && !this.cachedQualities && !this._qualitiesPromise) {
      this._prefetchQualities();
    }

    // live (not yet in DVR) never gets here, Twitch only generates storyboards for finished/recording VODs
    if (this.isVod && !kickVod) {
      this._fetchChapters();
      this._fetchStoryboard();
    }
  }

  // tears down any previous MSE attachment and attaches a fresh one, one feeder per source, not
  // reused. VODs: HLS.js on a CDN M3U8 (instant seeking; startPositionSecs jumps to a second).
  // live: the Rust relay + MSE pipeline
  attachStream(url, startPositionSecs = 0) {
    this._currentSourceUrl = url;
    // a source change makes an open native PiP stale (it's playing the OLD relay/VOD, about to be torn down), close it; the user can re-open on the new source
    this._closeNativePip();
    if (this._nativeHlsLive) {
      // macOS native-HLS live: a live m3u8 via hls.js instead of the MSE relay. no MSE controller; everything else start() sets up is identical
      if (this.mseController) {
        this.mseController.stop();
        this.mseController = null;
      }
      if (this._hlsVod) {
        this._hlsVod.destroy();
        this._hlsVod = null;
      }
      this._hlsVod = attachHlsVod(this.videoEl, url, {
        startPosition: -1,
        liveEdge: true,
        // the phone plays as close to live as the desktop's relay does (vod-player.js closeToLive)
        closeToLive: isAndroid ? { lowLatency: phoneLowLatency() } : false,
        onFatalError: (data) => {
          console.error("[hls.js] fatal in live:", data);
          this.onStreamDead?.("hls.js live pipeline failed");
        },
      });
    } else if (this.isVod) {
      if (this._hlsVod) {
        this._hlsVod.destroy();
        this._hlsVod = null;
      }
      this._hlsVod = attachHlsVod(this.videoEl, url, {
        startPosition: startPositionSecs,
        onFatalError: (data) => console.error("[hls.js] fatal:", data),
      });
    } else {
      if (this.mseController) {
        this.mseController.stop();
        this.mseController = null;
      }
      this.mseController = attachMseStream(this.videoEl, url, {
        isVod: false,
        onFatalError: () => {
          console.error("MSE stream attachment failed fatally for", url);
          // an append failure leaves the pipeline as dead as a vanished relay (a poisoned demuxer never recovers), route it into the same auto-restart
          this.onStreamDead?.("MSE pipeline failed");
        },
        onDead: (reason) => this.onStreamDead?.(reason),
        onSilence: (secs) => this.onStreamSilent?.(secs),
        skippingAd: () => adBeingSkipped(this.currentChannel),
      });
    }
  }

  // switch to hls.js on a VOD URL for live-DVR: tear down the MSE relay, attach at the offset, keep
  // isVod false so the live UI stays. no storyboard fetch (Twitch's CDN 403s for an in-progress VOD).
  // startKick starts a Kick HLS feed (the failover path): start()'s bookkeeping minus attachStream,
  // since Kick is a plain live playlist through hls.js (attachHlsDvr at -1 = live edge)
  startKick(channel, url) {
    sleepTimerNewSession(false); // Kick here is always live
    this.active = true;
    this._setMediaTitle(channel);
    this.videoFrame.classList.add("has-stream");
    this._applyChannelVolume(channel);
    this._resetCatchUp();
    // Kick has no audio-only rendition: make sure the Audio only panel isn't left up from a Twitch stream
    document.getElementById("audio-only-overlay")?.classList.remove("visible");
    if (channel !== this.currentChannel) {
      // same reset start() does on a real channel switch, see its comments for why each can't be left stale
      this.cachedQualities = null;
      this._qualitiesPromise = null;
      this._disableAutoMode();
      this.renderMutedSegments([], 0);
      this.renderChatHeatmap(null);
      this.setTopClips(null);
      this._kickPreferredLevelLabel = null; // new channel, fresh quality choice
    }
    this.currentChannel = channel;
    this.isVod = false;
    this._applyMediaKeys();
    this._syncSpeed();
    // drives Kick-specific clamp-instead-of-DVR-swap handling in seekToClickPosition/seekRelative
    this._isKickSession = true;
    // resolved (or not) per session by main.js AFTER this returns, a previous session's availability must never leak into a new one
    this.kickDvrAvailable = false;
    this.vodTotalSeconds = 0;
    // chapters/storyboard belong to a Twitch VOD, Kick has neither, and for the failover case these belong to the ended Twitch stream
    this._chapters = [];
    this._chaptersLoaded = false;
    this._liveChaptersVideoId = null; // don't let the menu's refresh-on-open bring the Twitch chapters back
    this._storyboard = { frameFor: () => null };
    if (this.chaptersBtn) this.chaptersBtn.style.display = "none";
    if (this.chaptersMenu) {
      this.chaptersMenu.innerHTML = "";
      this.chaptersMenu.classList.remove("open");
    }
    this.liveBtn.style.display = "";
    // live-DVR bookkeeping belongs to a Twitch session. in Kick mode the bar must reflect the hls.js buffer only, stale values here would drive the behind-live/duration math off the ended Twitch timeline
    this._liveDvr = null;
    this.liveDvrStreamStartedAt = null;
    this._liveSessionAbsoluteStart = null;
    this.showControls();
    this.attachHlsDvr(url, -1);
    if (this.progressInterval) clearInterval(this.progressInterval);
    this.progressInterval = setInterval(() => this.pollProgress(), PROGRESS_POLL_MS);
  }

  attachHlsDvr(vodUrl, vodOffsetSecs) {
    this._currentSourceUrl = vodUrl;
    this._resetCatchUp(); // rewound into the recording: normal speed there
    this._closeNativePip();
    if (this.mseController) {
      this.mseController.stop();
      this.mseController = null;
    }
    if (this._hlsVod) {
      this._hlsVod.destroy();
      this._hlsVod = null;
    }
    this._hlsVod = attachHlsVod(this.videoEl, vodUrl, {
      startPosition: vodOffsetSecs,
      onFatalError: (data) => console.error("[hls.js] fatal in DVR:", data),
      // Twitch's onLiveDvrSeek swaps onto a finite in-progress RECORDING. Kick's startKick() calls this for its live m3u8 (offset -1 = live edge). a Kick DVR attach (offset >= 0) is the RECORDING case, the offset sign distinguishes the two
      liveEdge: this._isKickSession && vodOffsetSecs < 0,
    });
    // every Kick attach builds a new hls instance, re-pin the user's picked rendition on it
    if (this._isKickSession) this._applyKickPreferredLevel();
    // caught up with the recording as it was when it loaded: get the part written since, or go back to live when
    // there's none yet. left alone the video counts as finished, and playing it again starts from 0:00
    if (this._liveDvr && vodOffsetSecs >= 0) {
      const mine = this._hlsVod, since = Date.now();
      this.videoEl.addEventListener("ended", () => {
        if (!this._liveDvr || this._hlsVod !== mine) return;
        if (Date.now() - since < 20_000) this.onLiveDvrSeek?.(0);
        else this.attachHlsDvr(vodUrl, this.videoEl.currentTime);
      }, { once: true });
    }
  }

  // tells the CURRENT live relay attachment it's about to be killed on purpose, so its EOF isn't
  // mistaken for the stream ending. call before anything that restarts streamlink server-side,
  // which kills the old relay while this attachment still reads it. no-op on VODs and when nothing is attached
  expectRelayTeardown() {
    this.mseController?.expectTeardown?.();
  }

  // the restart failed and the relay keeps playing (start_stream leaves it running on a failed quality switch)
  cancelRelayTeardown() {
    this.mseController?.cancelTeardown?.();
  }

  attachLiveMse(relayUrl) {
    // reaching the live relay only happens for a Twitch session, belt-and-braces reset alongside start()'s so a stale true from a Kick session can't linger
    this._isKickSession = false;
    this.kickDvrAvailable = false;
    if (this._hlsVod) {
      this._hlsVod.destroy();
      this._hlsVod = null;
    }
    if (this.mseController) {
      this.mseController.stop();
      this.mseController = null;
    }
    // re-derived every session; a stale value would silently corrupt the "how far behind live" math for the new one
    this._liveSessionAbsoluteStart = null;
    this._currentSourceUrl = relayUrl;
    this._closeNativePip();
    this.mseController = attachMseStream(this.videoEl, relayUrl, {
      isVod: false,
      onFatalError: () => {
        console.error("MSE stream attachment failed fatally for", relayUrl);
          // an append failure leaves the pipeline as dead as a vanished relay, route it into the same auto-restart
          this.onStreamDead?.("MSE pipeline failed");
      },
      onDead: (reason) => this.onStreamDead?.(reason),
      onSilence: (secs) => this.onStreamSilent?.(secs),
      skippingAd: () => adBeingSkipped(this.currentChannel),
    });
  }

  // replaces the old approach (detaching mpv's HWND into a Win32 popup via SetParent), a real <video> gets PiP from the standard Web API with no window-management code
  async togglePip() {
    try {
      if (this.nativePipWindow) {
        // restoration lives in the tauri://destroyed handler, which fires for our button and the window's own X alike, one path for every close
        this._closeNativePip();
      } else if (this.docPipWindow) {
        // same single-path principle: restoration happens in the doc-PiP window's own pagehide handler
        this.docPipWindow.close();
      } else if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        this.applyPipUiState(false);
      } else {
        // the native always-on-top window is the FIRST choice, not the fallback; Document PiP is only
        // tried if it fails to open. this inverts the old probe-first order: WebView2's requestWindow
        // isn't a fixed property, on the same build it sometimes succeeds and sometimes throws, so
        // probe-first was a coin-flip between two PiP windows. a real OS window can't be flaky
        try {
          await this.enterNativePip();
        } catch (err) {
          console.warn("Native PiP window failed, falling back to webview PiP tiers:", err?.message || err);
          if (window.documentPictureInPicture && !this._docPipBroken) {
            // Document PiP (Chromium 116+): hosts our own DOM, so the mini-player gets real controls. first fallback because when it works it shares the main video element, no second stream consumer
            try {
              await this.enterDocPip();
            } catch (err2) {
              this._docPipBroken = true;
              console.warn("Document PiP also unavailable (falling back to classic video PiP):", err2?.message || err2);
              // don't leak a half-built doc-PiP window if a later setup step failed after requestWindow succeeded
              if (this.docPipWindow) {
                try { this.docPipWindow.close(); } catch (_) {}
                this._restoreFromDocPip();
              }
              if (document.pictureInPictureEnabled) {
                await this.videoEl.requestPictureInPicture();
                this.applyPipUiState(true);
              } else {
                console.warn("Picture-in-Picture is not supported in this webview.");
              }
            }
          } else if (document.pictureInPictureEnabled) {
            await this.videoEl.requestPictureInPicture();
            this.applyPipUiState(true);
          } else {
            console.warn("Picture-in-Picture is not supported in this webview.");
          }
        }
      }
    } catch (err) {
      console.error("togglePip failed:", err);
    }
  }

  // the tier that works everywhere, being a real OS window rather than a webview API WebView2 fakes.
  // it plays its own copy of the source (live: second relay subscriber; VOD: own hls.js at the
  // current position); the main video keeps playing MUTED underneath so live stays at the edge and
  // closing is an instant unmute
  async enterNativePip() {
    if (!this._currentSourceUrl) {
      console.warn("PiP: no active stream source to hand to the PiP window.");
      return;
    }
    // suppresses tab-out auto-PiP during creation: making a Tauri window steals focus, which would otherwise re-trigger the focus handler
    this._openingPip = true;
    setTimeout(() => { this._openingPip = false; }, 800);
    // a "pip"-labeled window can outlive our handle (dev reload, a creation racing teardown), and labels are unique, so creating over a stale one fails, adopt-and-close any stray first
    const stale = await WebviewWindow.getByLabel("pip").catch(() => null);
    if (stale) {
      await stale.close().catch(() => {});
    }
    const params = new URLSearchParams({
      mode: this._hlsVod ? "vod" : "live",
      src: this._currentSourceUrl,
      pos: String(this.videoEl.currentTime || 0),
      volume: String(this.videoEl.volume),
      muted: this.videoEl.muted ? "1" : "0",
      channel: (this.currentChannel || "").replace(/^vod:/, ""),
      // the PiP window is its OWN document, the main window's body.kick-mode doesn't reach it, so its accent controls rendered Twitch purple in Kick sessions. pip.js reads this and applies the class
      kick: this._isKickSession ? "1" : "0",
    });
    // VOD: hand the pip the pre-resolved LOW quality playlist if cached, the pip prefers it and falls back to the main-quality src
    if (this._hlsVod) {
      const vid = (this.currentChannel || "").replace(/^vod:/, "");
      try {
        const cached = pipVodLowUrls.get(vid);
        if (cached && Date.now() - cached.ts < 3 * 3600_000) {
          params.set("lowsrc", cached.url);
        }
      } catch (_) {}
    }
    const win = new WebviewWindow("pip", {
      url: `pip.html?${params}`,
      // true 16:9. the old 302 height was doc-pip's "16:9 plus a controls strip", but here controls are a hover overlay so the video fills the window. pip.js also snaps to the video's real aspect after a resize
      width: 480,
      height: 270,
      // floor stops resizes into unusable slivers and gives pip.js's aspect snap a sane minimum to work against
      minWidth: 192,
      minHeight: 108,
      alwaysOnTop: true,
      decorations: false,
      resizable: true,
      // maximize makes no sense for an aspect-locked floating player, and a maximize/restore leaves it misshapen. the drag-region double-click is intercepted in pip.js; this shuts the OS routes (Win+Up, snap layouts) too
      maximizable: false,
      // false = the window gets a taskbar button and alt-tab entry. skipTaskbar:true applies
      // WS_EX_TOOLWINDOW on Windows, which also removes it from alt-tab, and a frameless always-on-top
      // window with no alt-tab entry is unreachable once its monitor goes away (why rescueNativePip
      // exists). so take both: alt-tab focus + Win+Shift+arrow works as a manual rescue too
      skipTaskbar: false,
      title: "PiP",
      // created INVISIBLE on purpose: pip.js restores the last position (or computes the default) and only then shows it, otherwise the OS places it at its cascade position first and it teleports
      visible: false,
    });
    await new Promise((resolve, reject) => {
      win.once("tauri://created", resolve);
      win.once("tauri://error", (e) => reject(new Error(e?.payload ?? "PiP window creation failed")));
    });
    this.nativePipWindow = win;
    this._nativePipRestore = { muted: this.videoEl.muted };
    this.videoEl.muted = true;
    this.applyPipUiState(true);
    // fires for every way the window can die, our button, its X, or the OS, so restoration lives in one place
    win.once("tauri://destroyed", () => {
      if (this.nativePipWindow !== win) return; // a newer PiP already replaced this one
      this.nativePipWindow = null;
      if (this._nativePipRestore) {
        this.videoEl.muted = this._nativePipRestore.muted;
        this._nativePipRestore = null;
      }
      this.applyPipUiState(false);
    });
  }

  // safe any time; state restoration happens in the tauri://destroyed handler, not here
  _closeNativePip() {
    if (this.nativePipWindow) {
      this.nativePipWindow.close().catch(() => {});
    }
  }

  // moves the native PiP window onto the SAME monitor as the main window (bottom-right) and focuses
  // it. recovery for a PiP stranded on an unplugged/input-switched display. looks up by label so it
  // works on a stray window too; moving it fires the pip's onMoved, so the NEXT PiP opens visible
  async rescueNativePip() {
    const win = this.nativePipWindow
      || await WebviewWindow.getByLabel("pip").catch(() => null);
    if (!win) {
      // nothing to rescue, the UI was stale; square it up
      this.applyPipUiState(false);
      return;
    }
    try {
      // currentMonitor() is relative to the calling webview's window, THIS main window's monitor, which the user can see (they just clicked a button on it)
      const mon = await currentMonitor();
      if (!mon) return;
      // a size saved on a big external display may not fit the screen we're rescuing onto, shrink to fit first so "bottom-right with margin" can't hang off-screen
      let w = 480, h = 270;
      const size = await win.outerSize().catch(() => null);
      if (size?.width && size?.height) { w = size.width; h = size.height; }
      const maxW = Math.round(mon.size.width * 0.9);
      const maxH = Math.round(mon.size.height * 0.9);
      if (w > maxW || h > maxH) {
        const scale = Math.min(maxW / w, maxH / h);
        w = Math.max(192, Math.round(w * scale));
        h = Math.max(108, Math.round(h * scale));
        await win.setSize(new PhysicalSize(w, h)).catch(() => {});
      }
      const margin = Math.round(24 * (mon.scaleFactor || 1));
      await win.setPosition(new PhysicalPosition(
        mon.position.x + mon.size.width - w - margin,
        mon.position.y + mon.size.height - h - margin,
      ));
      // show() covers a window that died between hidden creation and placeWindow's show; setFocus makes the rescue visibly land and lets keyboard/drag work immediately
      await win.show().catch(() => {});
      await win.setFocus().catch(() => {});
    } catch (err) {
      console.warn("PiP rescue failed:", err?.message || err);
    }
  }

  // closes whichever tier is open (the placeholder shows for all three), including a stray native window we lost the handle to
  async closePipAnyTier() {
    if (this.nativePipWindow) { this._closeNativePip(); return; }
    if (this.docPipWindow) { this.docPipWindow.close(); return; }
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture().catch(() => {});
      this.applyPipUiState(false);
      return;
    }
    const stray = await WebviewWindow.getByLabel("pip").catch(() => null);
    if (stray) await stray.close().catch(() => {});
    this.applyPipUiState(false);
  }

  // re-adopts a "pip"-labeled window that survived a main-webview reload. without this,
  // nativePipWindow is null while the window exists: the rescue UI never appears and togglePip would
  // CREATE a new one (reopening at the saved position, right back on the unreachable monitor)
  async _adoptStrayPip() {
    if (this.nativePipWindow) return;
    const stray = await WebviewWindow.getByLabel("pip").catch(() => null);
    if (!stray || this.nativePipWindow) return; // second check: enterNativePip may have raced us
    this.nativePipWindow = stray;
    this._nativePipRestore = null;
    this.applyPipUiState(true);
    stray.once("tauri://destroyed", () => {
      if (this.nativePipWindow !== stray) return;
      this.nativePipWindow = null;
      this.applyPipUiState(false);
    });
  }

  // opens a Document PiP window and MOVES the live <video> into it, with a mini controls bar (the
  // volume slider being the whole reason this exists). moving the element is the API's designed
  // usage; playback continues, and nothing touches videoEl.src or load() (which would reset MSE)
  async enterDocPip() {
    const pipWin = await window.documentPictureInPicture.requestWindow({
      width: 480,
      height: 302, // 16:9 video + the 32px controls bar
    });
    this.docPipWindow = pipWin;
    this._docPipAbort = new AbortController();
    const signal = this._docPipAbort.signal;

    // copy the app's stylesheets into the PiP document so the controls pick up the theme. rule-by-rule rather than cloning <link> nodes (the PiP document's base URL differs, so relative hrefs wouldn't resolve); same-origin, so cssRules access can't throw
    for (const sheet of document.styleSheets) {
      // our customized-parts / custom-CSS tags are mirrored live below instead (a copy would go stale)
      if (sheet.ownerNode?.id?.startsWith("mosaic-custom")) continue;
      try {
        const style = pipWin.document.createElement("style");
        style.textContent = [...sheet.cssRules].map((r) => r.cssText).join("\n");
        pipWin.document.head.appendChild(style);
      } catch (_) {
        if (sheet.href) {
          const link = pipWin.document.createElement("link");
          link.rel = "stylesheet";
          link.href = sheet.href;
          pipWin.document.head.appendChild(link);
        }
      }
    }

    // remember where the video came from so it goes back exactly, nextSibling included, since #video-region has other children (center play button, PiP placeholder) and CSS order matters
    this._docPipRestore = {
      parent: this.videoEl.parentNode,
      nextSibling: this.videoEl.nextSibling,
    };

    const doc = pipWin.document;
    doc.body.className = "docpip-body";
    // the copied stylesheet has the body.kick-mode overrides, but this document's body needs the class, else the slider's accent resolves to the :root default (Twitch purple) mid-Kick-session
    if (this._isKickSession) doc.body.classList.add("kick-mode");
    // the theme lives on the main body (inline colors + theme-light) and in our <style> tags: mirror both
    // here, now and whenever the look changes while this window is open
    const syncTheme = () => {
      doc.body.style.cssText = document.body.style.cssText;
      doc.body.classList.toggle("theme-light", document.body.classList.contains("theme-light"));
      for (const id of ["mosaic-custom-parts", "mosaic-custom-css"]) {
        let tag = doc.getElementById(id);
        if (!tag) { tag = doc.createElement("style"); tag.id = id; doc.head.appendChild(tag); }
        tag.textContent = document.getElementById(id)?.textContent || "";
      }
    };
    syncTheme();
    const offTheme = onSettingChange(() => syncTheme());
    signal.addEventListener("abort", offTheme, { once: true });
    doc.body.appendChild(this.videoEl); // implicit adoptNode; playback continues

    const bar = doc.createElement("div");
    bar.className = "docpip-controls";
    // small inline SVGs rather than cloning the main window's, those carry ids (#volume-icon) that must stay unique per document
    bar.innerHTML = `
      <button class="docpip-btn" data-act="playpause" title="Play/Pause">
        <svg class="docpip-pause-icon" viewBox="0 0 24 24" width="16" height="16"><path d="M6 4h4v16H6zM14 4h4v16h-4z" fill="currentColor"/></svg>
        <svg class="docpip-play-icon" viewBox="0 0 24 24" width="16" height="16" style="display:none"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>
      </button>
      <button class="docpip-btn" data-act="mute" title="Mute/Unmute">
        <svg class="docpip-vol-icon" viewBox="0 0 24 24" width="16" height="16"><path d="M3 9v6h4l5 5V4L7 9H3z" fill="currentColor"/></svg>
        <svg class="docpip-mute-icon" viewBox="0 0 24 24" width="16" height="16" style="display:none"><path d="M3 9v6h4l5 5V4L7 9H3zm13.6 3 2.7-2.7-1.4-1.4-2.7 2.7-2.7-2.7-1.4 1.4 2.7 2.7-2.7 2.7 1.4 1.4 2.7-2.7 2.7 2.7 1.4-1.4-2.7-2.7z" fill="currentColor"/></svg>
      </button>
      <input class="docpip-volume volume-slider" type="range" min="0" max="100" title="Volume" />
    `;
    doc.body.appendChild(bar);

    this._pipEls = {
      slider: bar.querySelector(".docpip-volume"),
      volIcon: bar.querySelector(".docpip-vol-icon"),
      muteIcon: bar.querySelector(".docpip-mute-icon"),
      playIcon: bar.querySelector(".docpip-play-icon"),
      pauseIcon: bar.querySelector(".docpip-pause-icon"),
    };
    // initial state mirrors the main window's right now
    this._pipEls.slider.value = this.volumeSlider.value;
    this._syncPipMuteIcon(this.isMuted);
    this._syncPipPauseIcon(this.videoEl.paused);

    // drives the same path as the main slider (including unmute-on-volume-up); setVolume() mirrors the value onto BOTH sliders, so they can never disagree
    this._pipEls.slider.addEventListener("input", (e) => {
      this.setVolume(Number(e.target.value));
      this._rememberChannelVolume(Number(e.target.value));
    }, { signal });
    bar.querySelector('[data-act="mute"]').addEventListener("click", () => {
      this.toggleMute();
    }, { signal });
    bar.querySelector('[data-act="playpause"]').addEventListener("click", () => {
      this.togglePause();
    }, { signal });
    // same "reflect whatever changed video.paused" as bindEvents(), but PiP-scoped (AbortController) since the video element outlives the PiP window and must not accumulate a listener pair per session
    this.videoEl.addEventListener("play", () => this._syncPipPauseIcon(false), { signal });
    this.videoEl.addEventListener("pause", () => this._syncPipPauseIcon(true), { signal });

    pipWin.addEventListener("pagehide", () => this._restoreFromDocPip(), { signal });

    this.applyPipUiState(true);
  }

  // runs on the PiP window's pagehide, the one choke point for every close
  _restoreFromDocPip() {
    const restore = this._docPipRestore;
    if (restore?.parent) {
      restore.parent.insertBefore(this.videoEl, restore.nextSibling);
    }
    this._docPipAbort?.abort();
    this._docPipAbort = null;
    this._docPipRestore = null;
    this._pipEls = null;
    this.docPipWindow = null;
    this.applyPipUiState(false);
  }

  _syncPipMuteIcon(muted) {
    if (!this._pipEls) return;
    this._pipEls.volIcon.style.display = muted ? "none" : "block";
    this._pipEls.muteIcon.style.display = muted ? "block" : "none";
    // tooltip carries the actual level, not just "Volume". the slider runs 0-100, so the percentage is the raw value. keeps the tooltip truthful for drags on either slider and for mute toggles
    this._pipEls.slider.title = muted
      ? "Muted"
      : `${Math.round(Number(this._pipEls.slider.value))}%`;
  }

  _syncPipPauseIcon(paused) {
    if (!this._pipEls) return;
    this._pipEls.playIcon.style.display = paused ? "block" : "none";
    this._pipEls.pauseIcon.style.display = paused ? "none" : "block";
  }

  // shared by togglePip and the leavepictureinpicture listener, since both must land on the same visual end state
  applyPipUiState(inPip) {
    this.inPip = inPip;
    // "Bring PiP to this screen" only makes sense for the native tier, doc-pip and classic video PiP are OS/browser-managed windows Tauri can't reposition. the close button stays for all tiers
    if (this.pipBringBtn) {
      this.pipBringBtn.style.display = (inPip && this.nativePipWindow) ? "" : "none";
    }
    if (inPip) {
      this.pipBtn?.classList.add("pip-active");
      this.pipBtn?.setAttribute("title", "Back into Mosaic");
      this.videoRegionEl?.classList.add("in-pip");
      this.videoFrame.classList.remove("controls-visible");
    } else {
      this.pipBtn?.classList.remove("pip-active");
      this.pipBtn?.setAttribute("title", "Pop out (picture in picture)");
      this.videoRegionEl?.classList.remove("in-pip");
    }
  }

  stop() {
    document.getElementById("audio-only-overlay")?.classList.remove("visible");
    this._resetCatchUp();
    if (this.docPipWindow) {
      // close() fires the PiP window's pagehide, whose handler synchronously puts the video element back in the main DOM, which must happen BEFORE the src teardown below so load() runs on an element in its real home
      this.docPipWindow.close();
    }
    this._closeNativePip();
    if (this.inPip) {
      this.inPip = false;
      this.pipBtn?.classList.remove("pip-active");
      this.pipBtn?.setAttribute("title", "Pop out (picture in picture)");
      this.videoRegionEl?.classList.remove("in-pip");
    }
    if (document.pictureInPictureElement === this.videoEl) {
      document.exitPictureInPicture().catch(() => {});
    }
    this.active = false;
    this.videoFrame.classList.remove("has-stream");
    if (this.progressInterval) {
      clearInterval(this.progressInterval);
      this.progressInterval = null;
    }
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (this._hlsVod) {
      this._hlsVod.destroy();
      this._hlsVod = null;
    }
    if (this.mseController) {
      this.mseController.stop();
      this.mseController = null;
    }
    this.videoEl.removeAttribute("src");
    this.videoEl.load();
    try { if (navigator.mediaSession) navigator.mediaSession.metadata = null; } catch { /* best effort */ }
    this.videoFrame.classList.remove("controls-visible", "cursor-idle");
    this.setPauseIcon(false);
    this.seekBarFill.style.width = "0%";
    this.renderMutedSegments([], 0);
    this.renderChatHeatmap(null);
    this.setTopClips(null);
    this.isVod = false;
    this._applyMediaKeys();
    this._syncSpeed();
    this.vodTotalSeconds = 0;
    this._liveDvr = null;
    this.liveDvrStreamStartedAt = null;
    this.liveBtn.style.display = "";
    this.timeDisplay.textContent = ""; // the Live button says it
    this.liveBtn.classList.remove("at-live-edge");
    this.lastKnownPosition = 0;
    this.lastKnownDuration = 0;
    this._liveSessionAbsoluteStart = null;
    this.qualityMenu.classList.remove("open");
    this.qualityMenu.innerHTML = "";
    this.cachedQualities = null;
    this._qualitiesPromise = null;
    this._disableAutoMode();
  }

  // opening renders from the prefetched cache if ready, or waits for the in-flight prefetch (brief "Loading..." then instant)
  toggleQualityMenu() {
    const opening = !this.qualityMenu.classList.contains("open");
    if (opening) {
      this.positionQualityMenu();
      this.loadQualityMenu();
    }
    this.qualityMenu.classList.toggle("open", opening);
  }

  positionQualityMenu() {
    const buttonRect = this.settingsBtn.getBoundingClientRect();

    this.qualityMenu.style.left = "";
    this.qualityMenu.style.right = `${window.innerWidth - buttonRect.right}px`;
    // open upward: bottom of menu sits 4px above the top of the button
    this.qualityMenu.style.bottom = `${window.innerHeight - buttonRect.top + 4}px`;
    this.qualityMenu.style.top = "";
    this.qualityMenu.style.transform = "";
  }

  // removes streamlink's "audio_only" entry, there's no video for it (it would black-screen the <video>), so it was never a meaningful menu choice. calling this at both resolution points means cachedQualities never contains it
  _stripAudioOnly(qualities) {
    if (!Array.isArray(qualities)) return qualities;
    return qualities.filter((q) => q !== "audio_only");
  }

  // fires the streamlink quality probe in the background and caches it. called once from start() so the result is ready by menu-open. the promise is stored so loadQualityMenu() can await it if the menu opens first
  _prefetchQualities() {
    if (!this.currentChannel) return;
    this._qualitiesPromise = (
      this.isVod
        ? invoke("get_available_vod_qualities", {
            videoId: this.currentChannel.replace(/^vod:/, ""),
          })
        : invoke("get_available_qualities", { channel: this.currentChannel })
    )
      .then((qualities) => {
        this.cachedQualities = Array.isArray(qualities) ? this._stripAudioOnly(qualities) : null;
        this._qualitiesPromise = null;
        return this.cachedQualities;
      })
      .catch((err) => {
        console.error("[quality prefetch] failed:", err);
        this._qualitiesPromise = null;
        return null;
      });
  }

  async loadQualityMenu() {
    if (!this.currentChannel) return;

    // Kick sessions play hls.js on Kick's master playlist, which lists every rendition, so quality means picking an hls.js LEVEL, not restarting a relay (there's no streamlink, and get_available_qualities would probe the wrong site)
    if (this._isKickSession) {
      this._loadKickQualityMenu();
      return;
    }

    if (this.cachedQualities) {
      this._renderQualityItems(this.cachedQualities);
      return;
    }

    this.qualityMenu.innerHTML = '<div class="quality-menu-empty">Loading…</div>';

    let qualities;
    try {
      if (this._qualitiesPromise) {
        // prefetch in progress, await it instead of starting a duplicate probe
        qualities = await this._qualitiesPromise;
      } else {
        // fallback: start a fresh fetch (shouldn't normally happen)
        qualities = this.isVod
          ? await invoke("get_available_vod_qualities", {
              videoId: this.currentChannel.replace(/^vod:/, ""),
            })
          : await invoke("get_available_qualities", { channel: this.currentChannel });
      }
    } catch (err) {
      console.error("Failed to load qualities:", err);
      this.qualityMenu.innerHTML = '<div class="quality-menu-empty">Failed to load</div>';
      this._appendSleepRow(); // the sleep timer doesn't need the quality list
      return;
    }
    qualities = this._stripAudioOnly(qualities);

    if (!qualities || qualities.length === 0) {
      this.qualityMenu.innerHTML = '<div class="quality-menu-empty">No qualities found</div>';
      this._appendSleepRow(); // the sleep timer doesn't need the quality list
      return;
    }

    this._renderQualityItems(qualities);
  }

  // the "fetch" is just reading _hlsVod.levels (populated at MANIFEST_PARSED). if that hasn't happened yet, show Loading and re-render when it does
  _loadKickQualityMenu() {
    const hls = this._hlsVod;
    if (!hls) {
      // native-HLS fallback path (attachHlsVod returned null): the <video> element owns rendition choice, nothing to offer
      this.qualityMenu.innerHTML =
        '<div class="quality-menu-empty">Quality selection unavailable</div>';
      this._appendSleepRow(); // the sleep timer doesn't need the quality list
      return;
    }
    if (!Array.isArray(hls.levels) || hls.levels.length === 0) {
      this.qualityMenu.innerHTML = '<div class="quality-menu-empty">Loading…</div>';
      // 'hlsManifestParsed' === Hls.Events.MANIFEST_PARSED, string literal so this file needs no hls.js import (vod-player.js owns it)
      hls.once("hlsManifestParsed", () => {
        // only if the user still has the menu open on the same session
        if (this._isKickSession && this.qualityMenu.classList.contains("open")) {
          this._renderKickQualityItems();
        }
      });
      return;
    }
    this._renderKickQualityItems();
  }

  // Kick's IVS playlists usually carry a NAME ("1080p60"); fall back to height+fps, then bitrate, so a schema change degrades to something meaningful
  _kickLevelLabel(level) {
    const name = level?.attrs?.NAME || level?.name;
    if (name) return String(name);
    if (level?.height) {
      const fps =
        level.frameRate && Math.round(level.frameRate) > 30
          ? String(Math.round(level.frameRate))
          : "";
      return `${level.height}p${fps}`;
    }
    if (level?.bitrate) return `${Math.round(level.bitrate / 1000)} kbps`;
    return "Unknown";
  }

  // Auto (hls.js ABR) + one per level, highest first. same pill classes as the Twitch renderer; no Low Latency toggle (a streamlink concept with no Kick equivalent)
  _renderKickQualityItems() {
    const hls = this._hlsVod;
    if (!hls) return;
    this.qualityMenu.innerHTML = "";

    const pillsRow = document.createElement("div");
    pillsRow.className = "quality-menu-pills";

    const auto = hls.autoLevelEnabled;

    const autoItem = document.createElement("button");
    autoItem.className = "quality-menu-item" + (auto ? " active" : "");
    autoItem.textContent = "Auto";
    autoItem.title = "Adaptive - picks the rendition for current bandwidth";
    autoItem.addEventListener("click", (e) => {
      e.stopPropagation();
      this._selectKickLevel(-1);
    });
    pillsRow.appendChild(autoItem);

    const sep = document.createElement("div");
    sep.className = "quality-menu-sep";
    pillsRow.appendChild(sep);

    // display order highest first (resolution, then bitrate as the tiebreaker), indices into hls.levels are preserved via map
    const orderedIdxs = hls.levels
      .map((_, i) => i)
      .sort(
        (a, b) =>
          (hls.levels[b].height || 0) - (hls.levels[a].height || 0) ||
          (hls.levels[b].bitrate || 0) - (hls.levels[a].bitrate || 0)
      );
    for (const i of orderedIdxs) {
      const item = document.createElement("button");
      item.className = "quality-menu-item";
      if (!auto && hls.currentLevel === i) item.classList.add("active");
      item.textContent = this._kickLevelLabel(hls.levels[i]);
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        this._selectKickLevel(i);
      });
      pillsRow.appendChild(item);
    }

    this.qualityMenu.appendChild(pillsRow);
    this._appendSleepRow();
  }

  // -1 = auto, else an index into _hlsVod.levels. currentLevel (not nextLevel) so the switch is immediate, hls.js flushes the forward buffer and fetches the new rendition from the current position
  _selectKickLevel(idx) {
    const hls = this._hlsVod;
    if (!hls) return;
    hls.currentLevel = idx;
    this._kickPreferredLevelLabel =
      idx === -1 ? null : this._kickLevelLabel(hls.levels[idx]);
    // kept for display parity, the Twitch restart machinery never reads it during a Kick session
    this.currentQuality = idx === -1 ? "auto" : this._kickPreferredLevelLabel;
    this.qualityMenu.classList.remove("open");
  }

  // every live<->DVR swap creates a fresh hls instance; indices don't survive across manifests, labels do. a no-op when on auto
  _applyKickPreferredLevel() {
    const wanted = this._kickPreferredLevelLabel;
    const hls = this._hlsVod;
    if (!wanted || !hls) return;
    const apply = () => {
      if (this._hlsVod !== hls) return; // superseded by another attach
      const idx = hls.levels.findIndex(
        (lv) => this._kickLevelLabel(lv) === wanted
      );
      if (idx >= 0) {
        hls.currentLevel = idx;
      }
      // no exact match (renditions can differ between the live playlist and the recording): stay on auto rather than guessing wrong
    };
    if (Array.isArray(hls.levels) && hls.levels.length > 0) apply();
    else hls.once("hlsManifestParsed", apply);
  }

  _renderQualityItems(qualities) {
    this.qualityMenu.innerHTML = "";

    const pillsRow = document.createElement("div");
    pillsRow.className = "quality-menu-pills";

    if (!this.isVod) {
      const autoItem = document.createElement("button");
      autoItem.className = "quality-menu-item" + (this.autoQualityMode ? " active" : "");
      autoItem.textContent = "Auto";
      autoItem.title = "Starts at best quality, steps down automatically when buffering";
      autoItem.addEventListener("click", (e) => {
        e.stopPropagation();
        this.selectQuality("auto");
      });
      pillsRow.appendChild(autoItem);

      const sep = document.createElement("div");
      sep.className = "quality-menu-sep";
      pillsRow.appendChild(sep);
    }

    // reversed for DISPLAY only (highest first, how viewers scan), qualities itself must stay in the ascending order Rust returns since _autoQualityTiers() indexes into that. spread before reversing so this.cachedQualities isn't mutated
    const ordered = ["best", ...[...qualities].reverse()];
    for (const quality of ordered) {
      const item = document.createElement("button");
      item.className = "quality-menu-item";
      // in auto mode no specific quality is highlighted; the 'Auto' row is
      if (!this.autoQualityMode && quality === this.currentQuality) {
        item.classList.add("active");
      }
      item.textContent =
        quality === "best" ? "Best" : quality === "worst" ? "Worst" : quality;
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        this.selectQuality(quality);
      });
      pillsRow.appendChild(item);
    }

    // Audio only: Twitch's audio rendition (no video track), for listening in the background at a
    // fraction of the bandwidth. the live player + relay both handle audio-only streams (see
    // buildCodecStringFromInitSegment in stream-player.js and spawn_pipeline in stream_relay.rs)
    const audioSep = document.createElement("div");
    audioSep.className = "quality-menu-sep";
    pillsRow.appendChild(audioSep);
    const audioItem = document.createElement("button");
    audioItem.className = "quality-menu-item quality-menu-audio" +
      (!this.autoQualityMode && this.currentQuality === "audio_only" ? " active" : "");
    audioItem.title = "Sound only, no video: uses a fraction of the bandwidth";
    audioItem.innerHTML =
      '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14v-2a9 9 0 0 1 18 0v2"/><path d="M21 16a2 2 0 0 1-2 2h-1v-6h1a2 2 0 0 1 2 2zM3 16a2 2 0 0 0 2 2h1v-6H5a2 2 0 0 0-2 2z"/></svg>' +
      '<span>Audio only</span>';
    audioItem.addEventListener("click", (e) => {
      e.stopPropagation();
      this.selectQuality("audio_only");
    });
    pillsRow.appendChild(audioItem);
    this.qualityMenu.appendChild(pillsRow);

    if (this.isVod && !this._isKickSession) {
      // Muted sections: Play / Ask / Skip, the same setting as Settings > Player > VODs
      const divider = document.createElement("div");
      divider.className = "quality-menu-divider";
      this.qualityMenu.appendChild(divider);
      const row = document.createElement("div");
      row.className = "qm-muted-row";
      row.title = "What to do when this VOD reaches a part whose audio was muted for copyright";
      const label = document.createElement("span");
      label.className = "qm-muted-label";
      label.textContent = "Muted sections";
      const seg = document.createElement("div");
      seg.className = "qm-seg";
      const current = mutedSkipMode(getSetting("skipMutedSegments"));
      for (const [value, text] of [["off", "Play"], ["ask", "Ask"], ["auto", "Skip"]]) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "qm-seg-btn" + (value === current ? " active" : "");
        btn.textContent = text;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          setSetting("skipMutedSegments", value);
          for (const o of seg.children) o.classList.toggle("active", o === btn);
          if (value === "off") this._hideMutedNotice();
        });
        seg.appendChild(btn);
      }
      row.addEventListener("click", (e) => e.stopPropagation());
      row.append(label, seg);
      this.qualityMenu.appendChild(row);
    }

    if (!this.isVod) {
      const divider = document.createElement("div");
      divider.className = "quality-menu-divider";
      this.qualityMenu.appendChild(divider);

      const toggle = document.createElement("button");
      toggle.className = "quality-menu-toggle" + (this.lowLatency ? " on" : "");
      toggle.title = "Reduces stream delay to ~3-5 s (requires stream restart)";

      const switchPip = document.createElement("span");
      switchPip.className = "quality-toggle-switch";

      const label = document.createElement("span");
      label.textContent = "Low Latency";

      toggle.appendChild(switchPip);
      toggle.appendChild(label);

      toggle.addEventListener("click", (e) => {
        e.stopPropagation();
        this.lowLatency = !this.lowLatency;
        toggle.classList.toggle("on", this.lowLatency);
        this.onLowLatencyChange(this.lowLatency);
        this.qualityMenu.classList.remove("open");
      });

      this.qualityMenu.appendChild(toggle);

      // Catch up to live (see _updateCatchUp). Twitch only; takes effect immediately, no restart
      if (!this._isKickSession) {
        const cu = document.createElement("button");
        cu.className = "quality-menu-toggle" + (this._catchUpEnabled() ? " on" : "");
        cu.title = "When you fall a few seconds behind live, play slightly faster (up to 1.2x) until caught up";
        const cuSwitch = document.createElement("span");
        cuSwitch.className = "quality-toggle-switch";
        const cuLabel = document.createElement("span");
        cuLabel.textContent = "Catch up to live";
        cu.append(cuSwitch, cuLabel);
        cu.addEventListener("click", (e) => {
          e.stopPropagation();
          const on = !this._catchUpEnabled();
          try { localStorage.setItem("catchUpToLive", on ? "1" : "0"); } catch { /* ignore */ }
          cu.classList.toggle("on", on);
          if (!on) this._resetCatchUp(); // turned off mid-catch-up: back to 1x right away
        });
        this.qualityMenu.appendChild(cu);
      }
    }

    {
      const divider2 = document.createElement("div");
      divider2.className = "quality-menu-divider";
      this.qualityMenu.appendChild(divider2);

      const autoPipOn = localStorage.getItem("autoPipOnBlur") === "1";
      const t2 = document.createElement("button");
      t2.className = "quality-menu-toggle" + (autoPipOn ? " on" : "");
      t2.title = "Automatically open Picture-in-Picture when you switch away from the app";
      const sw2 = document.createElement("span");
      sw2.className = "quality-toggle-switch";
      const l2 = document.createElement("span");
      l2.textContent = "Pop out when you switch apps";
      t2.appendChild(sw2);
      t2.appendChild(l2);
      t2.addEventListener("click", (e) => {
        e.stopPropagation();
        const next = localStorage.getItem("autoPipOnBlur") !== "1";
        localStorage.setItem("autoPipOnBlur", next ? "1" : "0");
        t2.classList.toggle("on", next);
        this.qualityMenu.classList.remove("open");
      });
      this.qualityMenu.appendChild(t2);
    }
    this._appendSleepRow();
  }

  // "Sleep timer  [Off | 15 | 30 | 60 | 90 | End]", with the time left beside the name while it runs. the
  // timer itself lives in sleep-timer.js; this is only its control. "End" (stop when this VOD ends) is for VODs
  _appendSleepRow() {
    this._sleepUnsub?.();
    const divider = document.createElement("div");
    divider.className = "quality-menu-divider";
    const row = document.createElement("div");
    row.className = "qm-muted-row qm-sleep-row";
    row.title = "Stop playback after a while. Off every time Mosaic starts";
    const label = document.createElement("span");
    label.className = "qm-muted-label";
    const name = document.createElement("span");
    name.textContent = "Sleep timer";
    const left = document.createElement("span");
    left.className = "qm-sleep-left";
    label.append(name, left);
    const seg = document.createElement("div");
    seg.className = "qm-seg";
    const choices = [["off", "Off"], [15, "15"], [30, "30"], [60, "60"], [90, "90"]];
    if (this.isVod) choices.push(["end", "End"]);
    const btns = [];
    for (const [value, text] of choices) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "qm-seg-btn";
      btn.textContent = text;
      btn.title = value === "off" ? "No sleep timer" : value === "end" ? "Stop when this VOD ends" : `Stop in ${value} minutes`;
      btn.addEventListener("click", (e) => { e.stopPropagation(); setSleepTimer(value); });
      btns.push([value, btn]);
      seg.appendChild(btn);
    }
    const sync = () => {
      const m = sleepMode();
      for (const [value, btn] of btns) btn.classList.toggle("active", value === (m ?? "off"));
      const text = sleepLabel();
      left.textContent = text ? ` · ${text}` : "";
    };
    sync();
    // keep the time left counting while the menu is open; stop listening once the menu is rebuilt or closed
    const unsub = onSleepChange(() => {
      if (!row.isConnected || !this.qualityMenu.classList.contains("open")) { unsub(); if (this._sleepUnsub === unsub) this._sleepUnsub = null; return; }
      sync();
    });
    this._sleepUnsub = unsub;
    row.addEventListener("click", (e) => e.stopPropagation());
    row.append(label, seg);
    this.qualityMenu.append(divider, row);
  }

  // step-down on stalls, step-up on sustained good network, the two directions use different signals (see the constructor)

  _enableAutoMode() {
    this.autoQualityMode = true;
    this._autoTierIdx   = -1; // -1 = currently at 'best'
    this._autoStallCount = 0;
    this._lastStallAt = 0;
    clearTimeout(this._autoStallDebounce);
    clearTimeout(this._autoStallResetTimer);
    this.videoEl.addEventListener("waiting", this._boundAutoStall);

    clearInterval(this._autoStepUpInterval);
    this._autoStepUpInterval = setInterval(
      () => this._maybeStepUpAutoQuality(),
      STEP_UP_CHECK_MS,
    );
  }

  _disableAutoMode() {
    if (!this.autoQualityMode) return;
    this.autoQualityMode  = false;
    this._autoTierIdx     = -1;
    this._autoStallCount  = 0;
    this._lastStallAt = 0;
    clearTimeout(this._autoStallDebounce);
    clearTimeout(this._autoStallResetTimer);
    this._autoStallDebounce  = null;
    this._autoStallResetTimer = null;
    this.videoEl.removeEventListener("waiting", this._boundAutoStall);

    clearInterval(this._autoStepUpInterval);
    this._autoStepUpInterval = null;
  }

  // called on every 'waiting'. a 3s debounce tells a real stall from network jitter: if still low-readyState after 3s, count it. two stalls within 90s -> step down one tier
  _handleAutoStall() {
    if (!this.autoQualityMode) return;
    clearTimeout(this._autoStallDebounce);
    this._autoStallDebounce = setTimeout(() => {
      if (!this.autoQualityMode) return;
      // only act if the video is genuinely still buffering (readyState < 3)
      if (this.videoEl.readyState < HTMLVideoElement.HAVE_FUTURE_DATA) {
        this._autoStallCount++;
        // recorded whether or not this stall crosses the step-down threshold, _maybeStepUpAutoQuality() uses it alone to refuse a step-up shortly after ANY stall
        this._lastStallAt = Date.now();
        // reset the stall counter after 90s of smooth playback so old stalls don't accumulate against a later, unrelated blip
        clearTimeout(this._autoStallResetTimer);
        this._autoStallResetTimer = setTimeout(() => {
          this._autoStallCount = 0;
        }, 90_000);

        if (this._autoStallCount >= 2) {
          this._autoStallCount = 0;
          this._stepDownAutoQuality();
        }
      }
    }, 3000);
  }

  // tiers are sorted lowest-to-highest, so just decrement the index. at 'best' jump to the top named tier; at the bottom give up
  _stepDownAutoQuality() {
    const tiers = this._autoQualityTiers();
    if (!tiers.length) return;

    if (this._autoTierIdx === -1) {
      // currently at 'best', move to the highest specific tier
      this._autoTierIdx = tiers.length - 1;
    } else if (this._autoTierIdx > 0) {
      this._autoTierIdx--;
    } else {
      return; // already at the lowest; nothing lower to try
    }

    const next = tiers[this._autoTierIdx];
    console.log(`[auto quality] buffering - stepping down to ${next}`);
    this.onQualityChange(next); // triggers restartStreamWithQuality in main.js
  }

  // Chromium-only Network Information API, null if unsupported (Firefox/Safari). even in Chromium it's an estimate, which is why _maybeStepUpAutoQuality() also requires a stall-free quiet period. null (vs 0/Infinity) lets the caller treat "no signal" distinctly from "bandwidth is bad"
  _estimateDownlinkMbps() {
    const conn = navigator.connection
      || navigator.mozConnection
      || navigator.webkitConnection;
    if (!conn || typeof conn.downlink !== "number") return null;
    return conn.downlink;
  }

  // for an unlisted resolution, scale from the nearest entry by the resolution ratio squared (bitrate scales with pixel count), so an unusual tier still gets a sane estimate instead of NaN
  _requiredMbpsForResolution(res) {
    if (RESOLUTION_MBPS[res] != null) return RESOLUTION_MBPS[res];
    const known = Object.keys(RESOLUTION_MBPS).map(Number);
    const nearest = known.reduce((a, b) =>
      Math.abs(b - res) < Math.abs(a - res) ? b : a
    );
    const scale = (res * res) / (nearest * nearest);
    return RESOLUTION_MBPS[nearest] * scale;
  }

  // steps up one tier (never straight to 'best') when: not at top, no stall in STEP_UP_MIN_QUIET_MS, and downlink clears the next tier by STEP_UP_HEADROOM. one tier at a time so a wrong guess costs one restart. no downlink support means this no-ops, leaving step-down
  _maybeStepUpAutoQuality() {
    if (!this.autoQualityMode) return;
    if (this._autoTierIdx === -1) return; // already at 'best'

    if (Date.now() - this._lastStallAt < STEP_UP_MIN_QUIET_MS) return;

    const tiers = this._autoQualityTiers();
    if (!tiers.length) return;

    // _autoTierIdx indexes tiers when not at 'best' (-1). the tier ABOVE is index + 1; tiers.length means "above the highest specific tier", i.e. 'best'
    const nextIdx = this._autoTierIdx + 1;
    const movingToBest = nextIdx >= tiers.length;
    const nextLabel = movingToBest ? "best" : tiers[nextIdx];

    const downlinkMbps = this._estimateDownlinkMbps();
    if (downlinkMbps == null) return; // unsupported browser, never guess blind

    // 'best' has no resolution to look up, use the highest specific tier's requirement as the bar, since 'best' is never lower bitrate than that
    const targetRes = movingToBest
      ? this._rankResolution(tiers[tiers.length - 1])
      : this._rankResolution(nextLabel);
    const requiredMbps = this._requiredMbpsForResolution(targetRes);

    if (downlinkMbps < requiredMbps * STEP_UP_HEADROOM) return;

    this._autoTierIdx = movingToBest ? -1 : nextIdx;
    console.log(
      `[auto quality] network supports more (~${downlinkMbps.toFixed(1)} Mbps) ` +
      `- stepping up to ${nextLabel}`
    );
    this.onQualityChange(nextLabel);
  }

  // used by both _autoQualityTiers()'s sort and the step-up bitrate lookup, so the two can't drift on what "the resolution" means
  _rankResolution(q) {
    const m = q.match(/^(\d+)/);
    return m ? +m[1] : 0;
  }

  // the audio_only filter here is a defensive backstop, _stripAudioOnly() already removes it at the source. kept in case cachedQualities is ever set from a path that bypasses that
  _autoQualityTiers() {
    if (!this.cachedQualities) return [];
    return [...this.cachedQualities]
      .filter((q) => q !== "audio_only")
      .sort((a, b) => this._rankResolution(a) - this._rankResolution(b));
  }

  async _fetchChapters() {
    if (!this.isVod || !this.currentChannel) return;
    const videoId = this.currentChannel.replace(/^vod:/, "");

    if (this.chaptersBtn) {
      this.chaptersBtn.style.display = "";
      this.chaptersBtn.style.opacity = "0.4";
      this.chaptersBtn.title = "Chapters (loading…)";
    }

    try {
      const chapters = await fetchVodChapters(videoId);
      if (!chapters.length) {
        if (this.chaptersBtn) this.chaptersBtn.style.display = "none";
        return;
      }
      this._chapters      = chapters;
      this._chaptersLoaded = true;
      if (this.chaptersBtn) {
        this.chaptersBtn.style.display = "";
        this.chaptersBtn.style.opacity = "";
        this.chaptersBtn.title = `Chapters (${chapters.length})`;
      }
    } catch (err) {
      console.error("[chapters] fetch failed:", err);
      if (this.chaptersBtn) this.chaptersBtn.style.display = "none";
    }
  }

  // Chapters for a LIVE Twitch stream, read from its in-progress recording (the same VOD live-DVR
  // rewinds into; main.js calls this once session.liveDvrInfo is known). Lets you jump to an earlier game
  // mid-stream. Also re-run on each menu open, since the streamer may have switched games since.
  async loadLiveChapters(videoId) {
    if (!videoId || this.isVod) return;
    this._liveChaptersVideoId = videoId;
    try {
      const chapters = await fetchVodChapters(videoId);
      if (this._liveChaptersVideoId !== videoId || this.isVod) return; // stream changed meanwhile
      this._chapters = chapters;
      this._chaptersLoaded = chapters.length > 0;
      if (this.chaptersBtn) {
        this.chaptersBtn.style.display = chapters.length ? "" : "none";
        this.chaptersBtn.style.opacity = "";
        this.chaptersBtn.title = `Chapters (${chapters.length})`;
      }
      if (this.chaptersMenu?.classList.contains("open")) this._renderChapters();
    } catch (err) {
      console.warn("[chapters] live chapters fetch failed:", err);
    }
  }

  // Jump to a position in the VOD timeline (a chapter start). VOD, or live already rewound into the
  // recording: that's just a seek. Live at the edge: go through live-DVR, which takes "seconds behind
  // live" and converts it back into a recording position by subtracting its VOD-behind-live allowance,
  // so add the same allowance here to land exactly on the chapter start.
  _seekToVodPosition(sec) {
    if (this.isVod || this._liveDvr) {
      this.videoEl.currentTime = sec;
      this.onSeek(this.videoEl.currentTime);
      return;
    }
    if (this.liveDvrStreamStartedAt && this.onLiveDvrSeek) {
      const VOD_LIVE_DELAY_SECS = 45; // must match onLiveDvrSeek in main.js
      const elapsed = (Date.now() - this.liveDvrStreamStartedAt) / 1000;
      // >= 1: onLiveDvrSeek treats 0 as "go live"
      this.onLiveDvrSeek(Math.max(1, elapsed - sec - VOD_LIVE_DELAY_SECS));
    }
  }

  // VOD-only: Twitch's storyboard CDN 403s for the underlying VOD while the broadcast is still live (storyboards aren't generated until it ends). never throws or blocks: loadVodStoryboard() resolves to a no-op on failure, and a stale videoId/isVod guard drops the result if the user navigated away
  async _fetchStoryboard() {
    if (!this.isVod || !this.currentChannel) return;
    if (!getSetting("seekThumbnails")) return; // Settings > Player > Seek thumbnails
    const videoId = this.currentChannel.replace(/^vod:/, "");
    const seekPreviewsUrl = await fetchVodSeekPreviewsUrl(videoId).catch((err) => {
      console.warn("[seek-thumbnails] failed to fetch seekPreviewsURL:", err);
      return null;
    });
    const storyboard = await loadVodStoryboard(seekPreviewsUrl);
    // stale guard: only apply if still on the same VOD this was fetched for
    if (this.isVod && this.currentChannel === `vod:${videoId}`) {
      this._storyboard = storyboard;
    }
  }

  _formatChapterTime(totalSec) {
    const s = Math.floor(totalSec % 60);
    const m = Math.floor((totalSec / 60) % 60);
    const h = Math.floor(totalSec / 3600);
    const mm = String(m).padStart(2, "0");
    const ss = String(s).padStart(2, "0");
    return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
  }

  // VOD-relative seconds (removes the HLS timestamp offset)
  _vodPositionSec() {
    // live at the edge (not rewound): currentTime isn't a recording position, estimate it from how long
    // the stream has been running
    if (!this.isVod && !this._liveDvr && this.liveDvrStreamStartedAt) {
      return Math.max(0, (Date.now() - this.liveDvrStreamStartedAt) / 1000);
    }
    // HLS.js sets videoEl.currentTime in VOD seconds (0 = start of VOD)
    return this.videoEl.currentTime || 0;
  }

  _activeChapterIndex() {
    if (!this._chapters.length) return -1;
    const pos = this._vodPositionSec();
    let active = 0;
    for (let i = 0; i < this._chapters.length; i++) {
      if (this._chapters[i].positionSec <= pos) active = i;
    }
    return active;
  }

  // how far behind the live broadcast playback is, in seconds (null for VODs). rewound live (DVR) plays the
  // in-progress recording, where position counts from the stream's start. used by the clip panel: Twitch
  // clips the LIVE broadcast, not what's on screen
  secondsBehindLive() {
    if (this.isVod) return null;
    const v = this.videoEl;
    if (this._liveDvr) {
      const s = this._liveDvr.streamStartedAt;
      const started = typeof s === "number" ? s : Date.parse(s || "");
      if (!Number.isFinite(started)) return null;
      return Math.max(0, (Date.now() - started) / 1000 - v.currentTime);
    }
    const r = this._getActualBufferedRange?.();
    return r ? Math.max(0, r.end - v.currentTime) : 0;
  }

  // raw numbers for Stats for nerds (player-stats.js turns them into rates and text)
  nerdStats() {
    const v = this.videoEl;
    const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
    let bufferAhead = 0;
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= v.currentTime + 0.25 && v.buffered.end(i) > v.currentTime) bufferAhead = v.buffered.end(i) - v.currentTime;
    }
    const hls = this._hlsVod;
    const level = hls && hls.levels && hls.currentLevel >= 0 ? hls.levels[hls.currentLevel] : null;
    const relay = this.mseController && this.mseController.stats ? this.mseController.stats() : null;
    return {
      channel: this.currentChannel || "",
      path: relay ? "relay" : hls ? (this.isVod ? "vod" : this._isKickSession ? "kick" : "dvr") : "none",
      quality: this.currentQuality || "",
      width: v.videoWidth, height: v.videoHeight,
      viewW: v.clientWidth, viewH: v.clientHeight, dpr: window.devicePixelRatio || 1,
      frames: q ? q.totalVideoFrames : 0, dropped: q ? q.droppedVideoFrames : 0,
      bufferAhead, behindLive: this.secondsBehindLive(),
      rate: v.playbackRate, volume: v.volume, muted: v.muted, paused: v.paused,
      bytesIn: relay ? relay.bytesIn : null, mimeType: relay ? relay.mimeType : "",
      bandwidthEstimate: hls && Number.isFinite(hls.bandwidthEstimate) ? hls.bandwidthEstimate : null,
      levelBitrate: level ? level.bitrate : null,
      codecs: level ? [level.videoCodec, level.audioCodec].filter(Boolean).join(", ") : "",
    };
  }

  // ---- VOD playback speed ----
  // VODs play at the remembered speed (Settings > Player); live is always 1x (catch-up-to-live manages its
  // own rate). defaultPlaybackRate is set too: loading a new source resets playbackRate to it
  _syncSpeed() {
    const v = this.videoEl;
    const rate = this.isVod ? (Number(getSetting("vodSpeed")) || 1) : 1;
    v.defaultPlaybackRate = rate;
    v.playbackRate = rate;
    v.preservesPitch = true; // natural voices at any speed
    // VOD download (Twitch VODs; Kick recordings aren't supported by the downloader)
    const dl = document.getElementById("vod-download-btn");
    if (dl) dl.style.display = this.isVod && !this._isKickSession ? "" : "none";
    if (this.speedBtn) {
      this.speedBtn.style.display = this.isVod ? "" : "none";
      const label = this.speedBtn.querySelector(".speed-btn-label");
      if (label) label.textContent = `${+rate.toFixed(2)}×`;
      this.speedBtn.classList.toggle("active", this.isVod && rate !== 1);
    }
    if (!this.isVod) this.speedMenu?.classList.remove("open");
  }

  setVodSpeed(rate) {
    setSetting("vodSpeed", rate);
    this._syncSpeed();
  }

  // < / > keys and the command palette step through the same list as the menu
  stepVodSpeed(dir) {
    if (!this.isVod) return;
    const cur = Number(getSetting("vodSpeed")) || 1;
    const i = VOD_SPEEDS.findIndex((s) => s >= cur - 1e-9);
    const next = VOD_SPEEDS[Math.max(0, Math.min(VOD_SPEEDS.length - 1, (i < 0 ? VOD_SPEEDS.indexOf(1) : i) + dir))];
    this.setVodSpeed(next);
  }

  toggleSpeedMenu() {
    const menu = this.speedMenu;
    if (!menu || !this.isVod) return;
    const opening = !menu.classList.contains("open");
    this.qualityMenu?.classList.remove("open");
    this.chaptersMenu?.classList.remove("open");
    this.clipsMenu?.classList.remove("open");
    if (opening) {
      const cur = Number(getSetting("vodSpeed")) || 1;
      menu.replaceChildren();
      const head = document.createElement("div");
      head.className = "speed-menu-head";
      head.textContent = "Playback speed";
      menu.appendChild(head);
      for (const s of VOD_SPEEDS) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "speed-menu-item" + (Math.abs(s - cur) < 1e-9 ? " active" : "");
        item.textContent = s === 1 ? "Normal" : `${s}×`;
        item.addEventListener("click", (e) => {
          e.stopPropagation();
          this.setVodSpeed(s);
          menu.classList.remove("open");
        });
        menu.appendChild(item);
      }
      const r = this.speedBtn.getBoundingClientRect();
      menu.style.right = `${window.innerWidth - r.right}px`;
      menu.style.bottom = `${window.innerHeight - r.top + 6}px`;
    }
    menu.classList.toggle("open", opening);
  }

  // ---- Top clips ----
  // clips: [{ title, views, offset, duration, thumbnail, url, creator }] sorted by views (from
  // get_vod_top_clips). Shows the Top clips button, marks the 10 most-viewed on the seek bar, and backs the
  // list menu. null clears everything. videoId guards against a slow load landing on a different VOD.
  setTopClips(clips, videoId) {
    if (clips == null) {
      this._topClips = [];
      if (this.seekBarClips) this.seekBarClips.innerHTML = "";
      if (this.clipsBtn) this.clipsBtn.style.display = "none";
      if (this.clipsMenu) { this.clipsMenu.innerHTML = ""; this.clipsMenu.classList.remove("open"); }
      return;
    }
    if (!this.isVod || (videoId && this.currentChannel !== `vod:${videoId}`)) return;
    this._topClips = Array.isArray(clips) ? clips.filter((c) => Number.isFinite(c.offset)) : [];
    if (this.clipsBtn) this.clipsBtn.style.display = this._topClips.length ? "" : "none";
    this._renderClipMarkers();
  }

  _vodDuration() {
    return this.vodTotalSeconds > 0 ? this.vodTotalSeconds
      : (Number.isFinite(this.videoEl.duration) ? this.videoEl.duration : 0);
  }

  _renderClipMarkers() {
    const el = this.seekBarClips;
    if (!el) return;
    el.innerHTML = "";
    const total = this._vodDuration();
    if (!(total > 0)) {
      // length not known yet (e.g. resumed VOD): draw once the player reports it
      if (this._topClips.length) {
        this.videoEl.addEventListener("loadedmetadata", () => this._renderClipMarkers(), { once: true });
      }
      return;
    }
    for (const c of this._topClips.slice(0, 10)) {
      const m = document.createElement("span");
      m.className = "seek-clip-marker";
      m.style.left = `${Math.min(100, (c.offset / total) * 100)}%`;
      m.style.width = `${Math.max(0, ((c.duration || 0) / total) * 100)}%`;
      el.appendChild(m);
    }
  }

  // the most-viewed clip covering (or right next to) a VOD position, for the hover label
  _clipNear(sec) {
    const total = this._vodDuration();
    const slack = total * 0.006;
    return this._topClips.slice(0, 10).find((c) =>
      sec >= c.offset - slack && sec <= c.offset + (c.duration || 0) + slack) || null;
  }

  toggleClipsMenu() {
    if (!this.clipsMenu || !this._topClips.length) return;
    const opening = !this.clipsMenu.classList.contains("open");
    this.chaptersMenu?.classList.remove("open");
    if (opening) {
      this._renderClips();
      const rect = this.clipsBtn.getBoundingClientRect();
      this.clipsMenu.style.right  = `${window.innerWidth - rect.right}px`;
      this.clipsMenu.style.bottom = `${window.innerHeight - rect.top + 6}px`;
    }
    this.clipsMenu.classList.toggle("open", opening);
  }

  _renderClips() {
    const menu = this.clipsMenu;
    menu.innerHTML = "";
    const head = document.createElement("div");
    head.className = "clips-menu-head";
    head.textContent = "Top clips from this VOD";
    menu.appendChild(head);
    const list = document.createElement("div");
    list.className = "clips-menu-list";
    this._topClips.forEach((c, i) => {
      const item = document.createElement("button");
      item.className = "clips-item";
      item.title = `Jump to ${this._formatChapterTime(c.offset)}`;

      const rank = document.createElement("span");
      rank.className = "clips-item-rank";
      rank.textContent = String(i + 1);

      const thumb = document.createElement("img");
      thumb.className = "clips-item-thumb";
      thumb.alt = "";
      thumb.loading = "lazy";
      if (c.thumbnail) thumb.src = c.thumbnail;
      thumb.onerror = () => thumb.classList.add("no-thumb");

      const meta = document.createElement("span");
      meta.className = "clips-item-meta";
      const title = document.createElement("span");
      title.className = "clips-item-title";
      title.textContent = c.title || "Untitled clip";
      const sub = document.createElement("span");
      sub.className = "clips-item-sub";
      const views = Number(c.views) || 0;
      sub.textContent = `${formatViewerCount(views)} view${views === 1 ? "" : "s"}` +
        (c.creator ? ` · by ${c.creator}` : "");
      meta.appendChild(title);
      meta.appendChild(sub);

      const time = document.createElement("span");
      time.className = "clips-item-time";
      time.textContent = this._formatChapterTime(c.offset);

      item.append(rank, thumb, meta, time);
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        this.videoEl.currentTime = c.offset;
        this.onSeek(this.videoEl.currentTime);
        menu.classList.remove("open");
      });
      list.appendChild(item);
    });
    menu.appendChild(list);
  }

  toggleChaptersMenu() {
    if (!this._chaptersLoaded) return;
    const opening = !this.chaptersMenu.classList.contains("open");
    this.clipsMenu?.classList.remove("open");
    if (opening) {
      this._renderChapters();
      this._positionChaptersMenu();
      // live: pick up a game change since chapters were last loaded (re-renders if the list changed)
      if (!this.isVod && this._liveChaptersVideoId) this.loadLiveChapters(this._liveChaptersVideoId);
    }
    this.chaptersMenu.classList.toggle("open", opening);
  }

  _positionChaptersMenu() {
    const rect = this.chaptersBtn.getBoundingClientRect();
    this.chaptersMenu.style.right  = `${window.innerWidth - rect.right}px`;
    this.chaptersMenu.style.bottom = `${window.innerHeight - rect.top + 6}px`;
    this.chaptersMenu.style.left   = "";
    this.chaptersMenu.style.top    = "";
  }

  _renderChapters() {
    this.chaptersMenu.innerHTML = "";
    const head = document.createElement("div");
    head.className = "chapters-menu-head";
    head.textContent = this.isVod ? "Chapters" : "Chapters (this stream)";
    const list = document.createElement("div");
    list.className = "chapters-menu-list";
    this.chaptersMenu.append(head, list);

    const activeIdx = this._activeChapterIndex();
    this._chapters.forEach((ch, i) => {
      const item = document.createElement("button");
      item.className = "chapters-item" + (i === activeIdx ? " active" : "");

      const timeEl = document.createElement("span");
      timeEl.className = "chapters-item-time";
      timeEl.textContent = this._formatChapterTime(ch.positionSec);

      const titleEl = document.createElement("span");
      titleEl.className = "chapters-item-title";
      titleEl.textContent = ch.title;

      item.appendChild(timeEl);
      item.appendChild(titleEl);
      if (i === activeIdx) {
        const now = document.createElement("span");
        now.className = "chapters-item-now";
        now.textContent = "Now";
        item.appendChild(now);
      }
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        this._seekToVodPosition(ch.positionSec);
        this.chaptersMenu.classList.remove("open");
      });
      list.appendChild(item);
    });

    const activeEl = list.querySelector(".chapters-item.active");
    activeEl?.scrollIntoView({ block: "nearest" });
  }

  // 'auto' enables adaptive mode (starts at 'best', steps down on sustained buffering); any specific quality exits auto mode
  selectQuality(quality) {
    this.qualityMenu.classList.remove("open");
    if (quality === "auto") {
      if (this.autoQualityMode) return; // already in auto, no-op
      this.currentQuality = "auto";
      this._enableAutoMode();
      this.onQualityChange("best"); // start at highest, step down if needed
      return;
    }
    // manual selection -> exit auto mode so the user stays at their choice
    this._disableAutoMode();
    if (quality === this.currentQuality) return;
    this.currentQuality = quality;
    // (the Audio only panel is synced in start() when the new stream actually attaches; the previous
    // stream keeps playing until then, so showing/hiding it here would describe the wrong stream)
    this.onQualityChange(quality);
  }

  // the "Audio only" panel over the video area, shown while the audio-only quality plays (Twitch only)
  _syncAudioOnlyUi() {
    const on = this.currentQuality === "audio_only" && !this.autoQualityMode && !this._isKickSession;
    document.getElementById("audio-only-overlay")?.classList.toggle("visible", on);
  }

  showControls() {
    // any movement brings the cursor back, even while a stream is still loading (no controls yet)
    this.videoFrame.classList.remove("cursor-idle");
    if (!this.active) return;
    this.videoFrame.classList.add("controls-visible");
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      // the pointer resting on the controls bar (the seek bar, the buttons), theater mode's back button or Show
      // chat keeps them up, and so does a paused video: they used to fade after 2 s with the pointer right on them
      if (this._holdControls() || this.videoFrame.querySelector(".controls-bar:hover, .exit-theater-btn:hover, .show-chat-btn:hover")) {
        this.showControls();
        return;
      }
      this.hideControls();
    }, HIDE_DELAY_MS);
  }

  // a paused video keeps its controls on screen (not once it has ended, nor with no stream)
  _holdControls() {
    return !!this.active && this.videoEl.paused && !this.videoEl.ended && !this.inPip;
  }

  hideControls() {
    this.videoFrame.classList.remove("controls-visible");
    // the cursor hides with the controls only once a stream is playing: while one loads there are no
    // controls to bring back, so a hidden cursor stayed hidden over the frame
    this.videoFrame.classList.toggle("cursor-idle", !!this.active);
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  // the keyboard's media keys (play/pause, and on a VOD the skip keys) and Windows' media flyout, through the
  // browser's Media Session. Settings > Player > Media keys turns them off: then the keys do nothing here,
  // rather than the browser's own default of pausing the video (issue #5)
  _setupMediaKeys() {
    if (isAndroid || !navigator.mediaSession) return; // Android's media notification has its own (PlaybackService)
    this._applyMediaKeys();
    onSettingChange((id) => { if (id === "mediaKeys") this._applyMediaKeys(); });
    // some keyboards' skip keys reach the page only as key presses, not through Windows' media controls
    window.addEventListener("keydown", (e) => {
      if (!String(e.key).startsWith("Media")) return;
      const secs = e.key === "MediaTrackNext" || e.key === "MediaFastForward" ? 10
        : e.key === "MediaTrackPrevious" || e.key === "MediaRewind" ? -10 : 0;
      if (secs && getSetting("mediaKeys") !== false) this._mediaSkip(secs);
    });
  }

  // one press can arrive both ways: the second within a moment is the same press
  _mediaSkip(secs) {
    if (!this.active || !this.isVod) return;
    const now = performance.now();
    if (now - (this._mediaSkipAt || 0) < 150) return;
    this._mediaSkipAt = now;
    this.seekRelative(secs);
    this.showControls(); // so the jump shows on the seek bar
  }

  // again whenever isVod changes: the skip keys are only claimed on a VOD, so on a live stream Windows' media
  // flyout shows its skip buttons greyed out
  _applyMediaKeys() {
    const ms = navigator.mediaSession;
    if (isAndroid || !ms) return;
    const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch { /* not supported here */ } };
    const on = getSetting("mediaKeys") !== false;
    const noop = () => {};
    set("play", on ? () => { if (this.active) this.videoEl.play().catch(() => {}); } : noop);
    set("pause", on ? () => { if (this.active) this.videoEl.pause(); } : noop);
    set("stop", null);
    // J/L's 10 s. a keyboard's skip keys send next/previous track; seekforward/backward is the rarer
    // fast-forward and rewind pair
    const skip = (secs) => (on && this.isVod ? () => this._mediaSkip(secs) : null);
    set("previoustrack", skip(-10));
    set("seekbackward", skip(-10));
    set("nexttrack", skip(10));
    set("seekforward", skip(10));
  }

  // what Windows' media flyout shows until the stream's title is known (channel-info-bar.js
  // updateStreamInfoOverlay puts in the title and the streamer's name)
  _setMediaTitle(channel) {
    try {
      if (navigator.mediaSession && typeof MediaMetadata === "function") {
        navigator.mediaSession.metadata = new MediaMetadata({ title: String(channel).startsWith("vod:") ? "Past broadcast" : String(channel || ""), artist: "Mosaic" });
      }
    } catch { /* best effort */ }
  }

  togglePause() {
    if (this.videoEl.paused || this.videoEl.ended) {
      this.videoEl.play().catch((err) => console.error("play() failed:", err));
    } else {
      this.videoEl.pause();
    }
    // setPauseIcon is also called by the 'play'/'pause' listeners in bindEvents, calling it here too keeps the icon snappy rather than waiting for the event, while the listeners stay the source of truth
    this.setPauseIcon(this.videoEl.paused);
  }

  setPauseIcon(paused) {
    this.playIcon.style.display = paused ? "block" : "none";
    this.pauseIcon.style.display = paused ? "none" : "block";
    this.centerPlayBtn.style.display = paused ? "flex" : "none";
  }

  toggleMute() {
    this.isMuted = !this.isMuted;
    this.videoEl.muted = this.isMuted;
    this.setMuteIcon(this.isMuted);
  }

  setMuteIcon(muted) {
    this.volumeIcon.style.display = muted ? "none" : "block";
    this.muteIcon.style.display = muted ? "block" : "none";
    this._syncPipMuteIcon(muted);
  }

  // ---- per-channel volume (Settings > Player) ----
  // a channel you've adjusted starts at its own volume; others at the default. applied WITHOUT touching mute
  // (setVolume() unmutes above 0, which must not happen just because a stream started)
  _volumeKey(channel) {
    return String(channel || "").toLowerCase().replace(/^vod:.*/, "vod"); // VODs share one volume
  }
  _applyChannelVolume(channel) {
    let v = Number(getSetting("defaultVolume"));
    if (getSetting("rememberVolume")) {
      try {
        const map = JSON.parse(localStorage.getItem("channelVolumes") || "{}");
        const saved = map[this._volumeKey(channel)];
        if (Number.isFinite(saved)) v = saved;
      } catch { /* ignore */ }
    }
    if (!Number.isFinite(v)) return;
    v = Math.min(100, Math.max(0, v));
    this.videoEl.volume = v / 100;
    this.volumeSlider.value = v;
    if (this._pipEls) this._pipEls.slider.value = v;
  }
  _rememberChannelVolume(v) {
    if (!getSetting("rememberVolume") || !this.currentChannel) return;
    clearTimeout(this._volSaveTimer);
    this._volSaveTimer = setTimeout(() => {
      try {
        const map = JSON.parse(localStorage.getItem("channelVolumes") || "{}");
        map[this._volumeKey(this.currentChannel)] = Math.round(v);
        const keys = Object.keys(map);
        if (keys.length > 300) delete map[keys[0]]; // keep it small
        localStorage.setItem("channelVolumes", JSON.stringify(map));
      } catch { /* ignore */ }
    }, 400);
  }

  // volume is 0 to 100, matching the slider. it used to run to 130 (the old mpv --volume-max=130 boost), but the
  // web <video> can't amplify past 100, so the top quarter of the slider did nothing and scrolling up stopped
  // at 100 three quarters of the way along (issue #5)
  setVolume(volume) {
    const clamped = Math.min(100, Math.max(0, volume));
    volume = clamped;
    this.videoEl.volume = clamped / 100;
    // the same value onto both sliders so the main and Document PiP volume UIs agree whichever was dragged, assigning .value doesn't re-fire 'input', so no feedback loop
    this.volumeSlider.value = volume;
    if (this._pipEls) {
      this._pipEls.slider.value = volume;
      // keep the tooltip in step on plain volume drags too, _syncPipMuteIcon (which also writes this title) only runs on mute-state changes, and most drags don't change it
      if (!this.isMuted || volume > 0) {
        this._pipEls.slider.title = `${Math.round(volume)}%`;
      }
    }
    if (volume > 0 && this.isMuted) {
      this.isMuted = false;
      this.videoEl.muted = false;
      this.setMuteIcon(false);
    }
  }

  // seekable spans the WHOLE stream (0 to live edge) even after trimBuffered() evicted old data, it reflects the MediaSource's duration, not what's still present to play. so reachability checks use this (the real appended ranges), the contiguous window playback can reach without stalling on evicted data
  _getActualBufferedRange() {
    const buffered = this.videoEl.buffered;
    if (!buffered || buffered.length === 0) return null;
    const currentTime = this.videoEl.currentTime;
    for (let i = 0; i < buffered.length; i++) {
      if (buffered.start(i) <= currentTime && currentTime <= buffered.end(i)) {
        return { start: buffered.start(i), end: buffered.end(i) };
      }
    }
    // fallback: the playhead isn't inside any buffered range (shouldn't normally happen), use the most recent range, nearest the live edge
    const last = buffered.length - 1;
    return { start: buffered.start(last), end: buffered.end(last) };
  }

  // Kick's live session runs on hls.js, which computes `seekable` from the live playlist's own sliding window (Kick's CDN retains more so its player can rewind), independent of the decode buffer. trusting seekable lets a Kick session rewind as far as the manifest allows. falls back to the buffered range if seekable is empty
  _getKickSeekableRange() {
    const seekable = this.videoEl.seekable;
    if (seekable && seekable.length > 0) {
      const end = seekable.end(seekable.length - 1);
      return { start: seekable.start(0), end };
    }
    return this._getActualBufferedRange();
  }

  // Twitch live is limited to what the MSE feeder buffered (one byte stream from the live edge, no on-demand segments, trimBuffered() evicts past TRAILING_WINDOW). Kick shares this branch but has a real server-side DVR window via hls.js, so it can seek anywhere in that window
  seekToClickPosition(event) {
    const rect = this.seekBarTrack.getBoundingClientRect();
    this.seekToRatio(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)));
  }

  // where along the seek bar (0 = start, 1 = now / the end) to go: the click above, and the phone's own timeline
  // (mobile.js), which has its own bar since the desktop one is hidden there
  seekToRatio(clickRatio) {
    if (this.isVod) {
      const total = this.videoEl.duration || this.vodTotalSeconds || 0;
      if (total <= 0) return;
      this.videoEl.currentTime = clickRatio * total;
      this.onSeek(this.videoEl.currentTime);
    } else if (this._liveDvr) {
      // already in live-DVR mode: the seek bar spans stream start to now
      const streamStartedAt = this._liveDvr.streamStartedAt;
      const totalSecs = (Date.now() - streamStartedAt) / 1000;
      const targetVodOffset = clickRatio * totalSecs;
      // at the end of the bar (the last minute, or the last 2.5% of it, so a finger reaching the end gets there):
      // that's live (the recording trails it by ~45s, so it can't play that part anyway)
      if (totalSecs - targetVodOffset < Math.max(60, totalSecs * 0.025) && this.onLiveDvrSeek) { this.onLiveDvrSeek(0); return; }
      this.videoEl.currentTime = targetVodOffset;
      this.onSeek(this.videoEl.currentTime);
    } else {
      // live: seek within the reachable window, OR trigger live-DVR
      const seekable = this.videoEl.seekable;
      if (!seekable || seekable.length === 0) return;
      const end = seekable.end(seekable.length - 1);

      // Twitch's raw MSE relay: seekable spans the whole session even after trimming, so the actually-buffered range (not seekable's start) is the real earliest reachable point. Kick's hls.js seekable IS accurate for a live playlist
      const actualRange = this._isKickSession || this._nativeHlsLive // hls.js gets what's left the buffer again
        ? this._getKickSeekableRange()
        : this._getActualBufferedRange();
      const start = actualRange ? actualRange.start : end;
      const bufferDuration = end - start;
      if (bufferDuration <= 0) return;

      console.log(`[live-dvr] seekToClickPosition: clickRatio=${clickRatio.toFixed(3)} liveDvrStreamStartedAt=${this.liveDvrStreamStartedAt} onLiveDvrSeek=${!!this.onLiveDvrSeek} start=${start.toFixed(1)} end=${end.toFixed(1)} currentTime=${this.videoEl.currentTime.toFixed(1)}`);

      if (this.liveDvrStreamStartedAt && this.onLiveDvrSeek) {
        // seek bar spans the full stream: map clickRatio to VOD time
        const streamDuration = (Date.now() - this.liveDvrStreamStartedAt) / 1000;
        const targetStreamPos = clickRatio * streamDuration;
        const secondsBehindLive = streamDuration - targetStreamPos;

        console.log(`[live-dvr] streamDuration=${streamDuration.toFixed(1)} targetStreamPos=${targetStreamPos.toFixed(1)} secondsBehindLive=${secondsBehindLive.toFixed(1)} bufferDuration=${bufferDuration.toFixed(1)}`);

        if (secondsBehindLive < 10) {
          // near the live edge: just jump to the live edge in the buffer
          console.log(`[live-dvr] → jumping to live edge`);
          this.videoEl.currentTime = end;
        } else if (secondsBehindLive <= bufferDuration) {
          // within the actually-buffered window: seek directly without switching to DVR
          const absoluteTarget = end - secondsBehindLive;
          console.log(`[live-dvr] → seeking within buffer to ${absoluteTarget.toFixed(1)}`);
          this.videoEl.currentTime = Math.min(end, Math.max(start, absoluteTarget));
        } else if (this._isKickSession && !this.kickDvrAvailable) {
          // Kick session with no resolved recording to swap onto (VODs disabled, or the lookup hasn't succeeded): the furthest back is whatever hls.js still has, so clamp there with a notice. when kickDvrAvailable IS set, this falls through to the same onLiveDvrSeek Twitch uses
          console.log(`[live-dvr] → Kick (no DVR source): clamping to earliest buffered point (${start.toFixed(1)})`);
          this.videoEl.currentTime = start;
          if (this.onLiveDvrClamped) {
            this.onLiveDvrClamped({
              requestedSecondsBehindLive: secondsBehindLive,
              landedSecondsBehindLive: end - start,
            });
          }
        } else {
          // past the actually-buffered window: trigger live-DVR
          console.log(`[live-dvr] → triggering DVR with secondsBehindLive=${secondsBehindLive.toFixed(1)}`);
          this.onLiveDvrSeek(secondsBehindLive);
        }
      } else {
        // no DVR info: plain live seek within the actually-buffered window
        const target = start + clickRatio * bufferDuration;
        console.log(`[live-dvr] → no DVR, seeking within buffer window to ${target.toFixed(1)}`);
        this.videoEl.currentTime = Math.min(end, Math.max(start, target));
      }
    }
  }

  // backs the ArrowLeft/Right shortcuts. mirrors seekToClickPosition() (same live/VOD branching and live-buffer limit), just driven by a relative delta instead of an absolute click-ratio
  seekRelative(deltaSeconds) {
    if (this.isVod || this._liveDvr) {
      // VOD or live-DVR: HLS.js handles arbitrary seeking
      const total = this._liveDvr
        ? (Date.now() - this._liveDvr.streamStartedAt) / 1000
        : (this.videoEl.duration || this.vodTotalSeconds || 0);
      if (total <= 0) return;
      const target = this.videoEl.currentTime + deltaSeconds;
      // skipping ahead into the last minute of a rewound live stream: back to live (the recording trails it)
      if (this._liveDvr && deltaSeconds > 0 && total - target < 60 && this.onLiveDvrSeek) { this.onLiveDvrSeek(0); return; }
      this.videoEl.currentTime = Math.min(total, Math.max(0, target));
      this.onSeek(this.videoEl.currentTime);
    } else {
      const seekable = this.videoEl.seekable;
      if (!seekable || seekable.length === 0) return;
      const end = seekable.end(seekable.length - 1);

      // same fix as seekToClickPosition: Kick's hls.js seekable is accurate (the live manifest's DVR window); Twitch's raw MSE relay needs the actually-buffered range, since its seekable reports the whole session even after trimming
      const actualRange = this._isKickSession || this._nativeHlsLive // hls.js gets what's left the buffer again
        ? this._getKickSeekableRange()
        : this._getActualBufferedRange();
      const start = actualRange ? actualRange.start : end;
      if (end - start <= 0) return;
      const target = this.videoEl.currentTime + deltaSeconds;
      // ArrowLeft past the buffer start: trigger live-DVR if available. for Kick that means kickDvrAvailable (a recording was resolved); without one it clamps with a notice
      if (target < start && this.onLiveDvrSeek && (!this._isKickSession || this.kickDvrAvailable)) {
        // how far behind the live edge the user is trying to go, current position minus the delta, measured from live edge
        const secondsBehindLive = (end - this.videoEl.currentTime) + Math.abs(deltaSeconds);
        this.onLiveDvrSeek(secondsBehindLive);
      } else {
        if (target < start && this._isKickSession && !this.kickDvrAvailable && this.onLiveDvrClamped) {
          const secondsBehindLive = (end - this.videoEl.currentTime) + Math.abs(deltaSeconds);
          this.onLiveDvrClamped({
            requestedSecondsBehindLive: secondsBehindLive,
            landedSecondsBehindLive: end - start,
          });
        }
        this.videoEl.currentTime = Math.min(end, Math.max(start, target));
      }
    }
    this.showControls();
  }

  // Draws the VOD chat heatmap above the seek bar: levels 0..1 per evenly spaced sample (null = not
  // loaded yet, drawn as a gap-free zero), peaks = sample indexes of the biggest chat spikes. Pass null
  // to clear. videoId guards against a slow load painting onto a different VOD.
  renderChatHeatmap(data, videoId) {
    const el = this.seekBarHeatmap;
    if (!el) return;
    if (!data || !this.isVod || (videoId && this.currentChannel !== `vod:${videoId}`)) {
      if (!data) { el.innerHTML = ""; el.classList.remove("has-data"); this._heatPeaksSec = []; }
      return;
    }
    const { levels, peaks, total } = data;
    const n = levels.length;
    if (!n) return;
    const pts = levels.map((v, i) => `${i + 0.5},${(100 - (v || 0) * 100).toFixed(1)}`);
    const area = `M0,100 L0.5,${pts[0].split(",")[1]} L${pts.join(" L")} L${n},${pts[n - 1].split(",")[1]} L${n},100 Z`;
    const line = `M${pts.join(" L")}`;
    const markers = peaks.map((i) => {
      const left = ((i + 0.5) / n) * 100;
      const bottom = Math.max(0, Math.min(100, (levels[i] || 0) * 100));
      return `<span class="seek-heat-peak" style="left:${left}%;bottom:${bottom}%"></span>`;
    }).join("");
    el.innerHTML =
      `<svg viewBox="0 0 ${n} 100" preserveAspectRatio="none" aria-hidden="true">` +
        `<path class="seek-heat-area" d="${area}"/>` +
        `<path class="seek-heat-line" d="${line}"/>` +
      `</svg>${markers}`;
    el.classList.add("has-data");
    this._heatPeaksSec = total > 0 ? peaks.map((i) => ((i + 0.5) / n) * total) : [];
  }

  updateSeekTooltip(event) {
    const duration = this.lastKnownDuration;
    if (duration <= 0) {
      this.seekBarTooltip.classList.remove("visible");
      this.seekBarThumbnail.classList.remove("visible");
      return;
    }

    const rect = this.seekBarTrack.getBoundingClientRect();
    const hoverRatio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const hoverSeconds = hoverRatio * duration;

    if (this.isVod) {
      const total = this.vodTotalSeconds || duration;
      const absSeconds = hoverRatio * total;
      const muted = getSetting("mutedSegments") && this._mutedSegments.some(
        (seg) => absSeconds >= (seg.offset ?? 0) && absSeconds < (seg.offset ?? 0) + (seg.duration ?? 0)
      );
      // near one of the heatmap's chat spikes (within ~1.5% of the VOD): say so
      const nearSpike = this._heatPeaksSec.some((p) => Math.abs(p - absSeconds) <= total * 0.015);
      // over one of the top-clip markers: show that clip's title
      const clip = this._clipNear(absSeconds);
      const clipTitle = clip ? (clip.title || "Clip").slice(0, 60) : "";
      // a bookmark here (vod-bookmarks.js) takes priority over the clip / spike label
      const bookmark = this.bookmarkLabelAt ? this.bookmarkLabelAt(absSeconds, total) : "";
      this.seekBarTooltip.textContent =
        this.formatDuration(absSeconds) + (muted ? " (Muted)" : "") +
        (bookmark ? ` · ${bookmark}` : clip ? ` · Clipped: ${clipTitle}` : nearSpike ? " · Chat spike" : "");

      this._updateSeekThumbnail(absSeconds);
    } else {
      // for live, show how far behind the live edge the cursor is
      const behindSeconds = Math.max(0, duration - hoverSeconds);
      this.seekBarTooltip.textContent = behindSeconds < 1 ? "live" : `-${this.formatDuration(behindSeconds)}`;
      // no storyboard exists for live, including live-DVR, Twitch's CDN 403s for the underlying VOD while the broadcast is in progress
      this._updateSeekThumbnail(null);
    }

    // position the tooltip AND thumbnail horizontally at the cursor, clamped so neither overflows past either edge of the track
    const offsetX = event.clientX - rect.left;
    const clampedOffsetX = Math.min(Math.max(offsetX, 20), rect.width - 20);
    this.seekBarTooltip.style.left = `${clampedOffsetX}px`;
    this.seekBarThumbnail.style.left = `${clampedOffsetX}px`;
    this.seekBarTooltip.classList.add("visible");
  }

  // shared by updateSeekTooltip's VOD and live-DVR branches. pass null to force-hide (e.g. live, no storyboard there)
  _updateSeekThumbnail(absSeconds) {
    const frame = absSeconds == null ? null : this._storyboard.frameFor(absSeconds);
    if (frame) {
      this.seekBarThumbnail.style.width = `${frame.width}px`;
      this.seekBarThumbnail.style.height = `${frame.height}px`;
      this.seekBarThumbnail.style.backgroundImage = `url("${frame.url}")`;
      this.seekBarThumbnail.style.backgroundPosition = `${frame.backgroundX}px ${frame.backgroundY}px`;
      this.seekBarThumbnail.classList.add("visible");
    } else {
      this.seekBarThumbnail.classList.remove("visible");
    }
  }

  formatDuration(totalSeconds) {
    const total = Math.max(0, Math.round(totalSeconds));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  // normal live: seeks to the end of the MSE buffer. live-DVR mode (watching the in-progress VOD via HLS.js): fires onLiveDvrSeek(0) to signal "go back to live relay", main.js tears down HLS.js and reconnects the MSE feeder
  // live through hls.js: how many seconds playback is behind where hls.js aims to play (null otherwise), for the
  // phone's "Go live" (mobile.js)
  // a live stream's place for the phone's timeline: { pos, dur } in seconds from when the stream started, or null
  // (a past broadcast, or the stream's start not known yet). Rewound past what's buffered (live-DVR), playback is
  // in the stream's recording, whose time is the stream's
  liveTimeline() {
    if (this.isVod) return null;
    if (this._liveDvr) {
      const dur = (Date.now() - this._liveDvr.streamStartedAt) / 1000;
      return { pos: Math.min(dur, this.videoEl.currentTime || 0), dur };
    }
    if (!this.liveDvrStreamStartedAt) return null;
    const dur = (Date.now() - this.liveDvrStreamStartedAt) / 1000;
    const seekable = this.videoEl.seekable;
    const edge = seekable && seekable.length ? seekable.end(seekable.length - 1) : this.videoEl.currentTime;
    const behind = Math.max(0, edge - (this.videoEl.currentTime || 0));
    return { pos: Math.max(0, dur - behind), dur };
  }

  liveLag() {
    // rewound into the recording: as far behind as that is
    if (this._liveDvr && !this.isVod) {
      const t = this.liveTimeline();
      return t ? Math.max(0, t.dur - t.pos) : null;
    }
    const h = this._nativeHlsLive && !this.isVod && !this._liveDvr ? this._hlsVod : null;
    if (!h) return null;
    const details = h.latestLevelDetails || h.levels?.[h.loadLevel]?.details;
    if (!details?.live || !Number.isFinite(h.latency) || !Number.isFinite(h.targetLatency)) return null;
    return Math.max(0, h.latency - h.targetLatency);
  }

  // ---- catch up to live ----
  _catchUpEnabled() {
    try { return localStorage.getItem("catchUpToLive") !== "0"; } catch { return true; } // default on
  }

  // Runs every progress tick. Speeds playback up (1.06-1.2x, faster the further behind) while a Twitch
  // live stream has drifted behind the live edge (after a pause, a buffering hiccup, a tab switch), back
  // to 1x once caught up. Chromium keeps voices at their normal pitch at these rates. Kick is excluded: hls.js deliberately
  // plays several seconds behind its buffer end, so the same rule would keep pushing it into stalls.
  _updateCatchUp() {
    const v = this.videoEl;
    const current = this._catchUpRate || 1;
    let rate = 1;
    const eligible = this._catchUpEnabled() && !this.isVod && !this._liveDvr && !this._isKickSession &&
      !!this.mseController && !v.paused && !this._catchUpSuspended;
    if (eligible) {
      const r = this._getActualBufferedRange();
      if (r) {
        const behind = r.end - v.currentTime;
        if (behind <= CATCHUP_MAX_BEHIND) {
          const step = CATCHUP_STEPS.find(([over]) => behind > over)
            // the built-in loader gets newer video in steadier: less in hand is enough
            || (!isAndroid && getSetting("builtinLoader") && behind > CATCHUP_TARGET + 1.5 ? [0, CATCHUP_RATE_FINAL] : null);
          if (step) rate = step[1];
          // already catching up: keep going (gently) until within target + 0.5s
          else if (current > 1 && behind > CATCHUP_TARGET + 0.5) rate = CATCHUP_RATE_FINAL;
        }
      }
    }
    if (rate !== current) v.playbackRate = rate;
    this._catchUpRate = rate;
    if (this.timeDisplay) {
      this.timeDisplay.classList.toggle("catching-up", rate > 1);
      this.timeDisplay.dataset.rate = rate > 1 ? `${+rate.toFixed(2)}×` : "";
      this.timeDisplay.title = rate > 1 ? "Catching up to live" : "";
    }
  }

  // back to normal speed and a clean slate (new stream, VOD, stop)
  _resetCatchUp() {
    if ((this._catchUpRate || 1) !== 1) this.videoEl.playbackRate = 1;
    this._catchUpRate = 1;
    this._catchUpSuspended = false;
    if (this.timeDisplay) {
      this.timeDisplay.classList.remove("catching-up");
      this.timeDisplay.dataset.rate = "";
      this.timeDisplay.title = "";
    }
  }

  jumpToLive() {
    this._catchUpSuspended = false; // explicitly going live: catch-up applies again
    if (this._liveDvr) {
      // signal main.js to switch back to the live relay (0 = live edge)
      if (this.onLiveDvrSeek) this.onLiveDvrSeek(0);
      return;
    }
    // live through hls.js (macOS, Android): its own idea of where live playback belongs, a little behind the
    // newest segment, so playback doesn't land at the very end of what's loaded and stall
    if (this._nativeHlsLive && this._hlsVod) {
      const t = this._hlsVod.liveSyncPosition;
      if (Number.isFinite(t) && t > this.videoEl.currentTime) {
        this.videoEl.currentTime = t;
        this.videoEl.play().catch(() => {});
        return;
      }
    }
    // uses the ACTUAL buffered range, not videoEl.seekable, seekable reports the whole MediaSource range regardless of what trimBuffered() evicted. jumping to seekable's stale "end" would seek into a gap with nothing to play, confirmed as why clicking Live did nothing during a stall
    const actualRange = this._getActualBufferedRange();
    if (!actualRange) return;
    this.videoEl.currentTime = actualRange.end;
    // drop the behind-live anchor so pollProgress re-derives it against this position. without it the readout kept accumulated drift and stayed stuck at something like "-11:36" after going live
    this._liveSessionAbsoluteStart = null;
    // force a resume in case the element got stuck "waiting" during the stall in a way a bare currentTime change doesn't clear (see the stall-recovery watchdog in stream-player.js)
    this.videoEl.play().catch(() => {});
  }

  // stores the raw list so updateSeekTooltip can label muted ranges on hover
  // timeupdate (a few times a second): a muted range that playback has just run into gets skipped ("auto")
  // or a Skip prompt ("ask"); see muted-skip.js
  _maybeSkipMuted() {
    const v = this.videoEl;
    const t = v.currentTime;
    const mode = mutedSkipMode(getSetting("skipMutedSegments"));
    if (!this.isVod || this._isKickSession || !this._mutedRanges.length || mode === "off") {
      this._mutedLastT = t;
      return;
    }
    // a seek still settling: wait for where it lands. paused: just remember where we are
    if (v.seeking) return;
    if (mode === "ask") {
      // the prompt is up for as long as you're in a muted range, however you got there (playing into it,
      // clicking into it, resuming in it, paused in it), and goes when you leave it. x puts it away for
      // that range. it used to appear only when playback ran into a range, and only for 10 seconds
      this._mutedLastT = t;
      const at = mutedRangeAt(this._mutedRanges, t, this._mutedAllowed, this._vodDuration());
      const shown = this._mutedNoticeRange;
      if (!at) { if (shown?.ask) this._hideMutedNotice(); return; }
      if (!shown || !shown.ask || shown.from !== at.from || shown.to !== at.to) this._showMutedNotice(at, { ask: true });
      return;
    }
    if (this._mutedNoticeRange?.ask) this._hideMutedNotice(); // switched from Ask to Skip with a prompt up
    if (v.paused) { this._mutedLastT = t; return; }
    const hit = mutedSkipTarget(this._mutedRanges, t, this._mutedLastT, this._mutedAllowed, this._vodDuration());
    if (!hit) { this._mutedLastT = t; return; }
    this._skipMutedTo(hit.to);
    this._showMutedNotice(hit);
  }

  _skipMutedTo(to) {
    this._mutedSkipSeeking = true;
    this.videoEl.currentTime = to;
    this._mutedLastT = to;
    this.onSeek(to); // chat replay follows
  }

  // one small box at the bottom-left of the video, two uses:
  //   after a skip:  "Skipped a muted section (1:23)  [Watch it]"        6 seconds
  //   ask mode:      "Muted section (1:23)  [Skip]  [x]"                 while you're in the range
  _showMutedNotice({ from, to }, { ask = false } = {}) {
    if (!this._mutedNotice) {
      const el = document.createElement("div");
      el.className = "muted-skip-notice";
      el.setAttribute("role", "status");
      const text = document.createElement("span");
      text.className = "muted-skip-text";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "muted-skip-watch";
      const close = document.createElement("button");
      close.type = "button";
      close.className = "muted-skip-close";
      close.title = "Keep watching";
      close.setAttribute("aria-label", "Dismiss");
      close.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
      el.append(text, btn, close);
      // clicks here are for the box, not the video underneath (which would toggle play/pause)
      for (const type of ["click", "dblclick", "mousedown"]) el.addEventListener(type, (e) => e.stopPropagation());
      btn.addEventListener("click", () => {
        const r = this._mutedNoticeRange;
        this._hideMutedNotice();
        if (!r) return;
        if (r.ask) {
          // Skip: only if playback is still in that range (it may have been left meanwhile)
          const now = this.videoEl.currentTime;
          if (now >= r.from - 0.5 && now < r.to) this._skipMutedTo(r.to);
        } else {
          // Watch it: back to the start of what was skipped, and let it play this time
          this._mutedAllowed.add(r.from);
          this._seekToVodPosition(r.from);
        }
      });
      // x: keep watching this one, don't offer it again
      close.addEventListener("click", () => {
        const r = this._mutedNoticeRange;
        if (r) this._mutedAllowed.add(r.from);
        this._hideMutedNotice();
      });
      (this.videoRegionEl || this.videoRegion)?.appendChild(el);
      this._mutedNotice = el;
    }
    const el = this._mutedNotice;
    this._mutedNoticeRange = { from, to, ask };
    const len = this.formatDuration(to - from);
    el.classList.toggle("ask", ask);
    el.querySelector(".muted-skip-text").textContent = ask ? `Muted section (${len})` : `Skipped a muted section (${len})`;
    const btn = el.querySelector(".muted-skip-watch");
    btn.textContent = ask ? "Skip" : "Watch it";
    btn.title = ask ? "Jump to where the sound comes back" : "Go back and play this section (its sound stays muted)";
    el.classList.add("visible");
    clearTimeout(this._mutedNoticeTimer);
    // the after-skip notice goes by itself; the prompt stays while you're in the range
    if (!ask) this._mutedNoticeTimer = setTimeout(() => this._hideMutedNotice(), 6000);
  }

  _hideMutedNotice() {
    clearTimeout(this._mutedNoticeTimer);
    this._mutedNoticeRange = null;
    this._mutedNotice?.classList.remove("visible");
  }

  // the VOD's muted ranges. kept for Skip muted sections whatever the markers setting; drawn on the seek bar
  // only with Muted-segment markers on. an empty list (a different VOD, or playback stopped) also forgets
  // the "Watch it" choices and takes the notice down
  renderMutedSegments(segments, totalDurationSecs) {
    this._mutedSegments = Array.isArray(segments) ? segments : [];
    this._mutedRanges = mutedRanges(this._mutedSegments);
    this._mutedLastT = null;
    if (this._mutedNoticeRange?.ask) this._hideMutedNotice(); // about the old list; the next timeupdate re-offers
    if (!this._mutedSegments.length) {
      this._mutedAllowed = new Set();
      this._hideMutedNotice();
    }
    this.mutedSegmentsContainer.innerHTML = "";
    if (!getSetting("mutedSegments")) return;
    if (!totalDurationSecs || totalDurationSecs <= 0 || this._mutedSegments.length === 0) return;

    for (const seg of this._mutedSegments) {
      const offset = seg.offset ?? 0;
      const duration = seg.duration ?? 0;
      if (duration <= 0) continue;
      // clamp to the bar's [0, total] range, Twitch's data has included a segment extending slightly past a VOD's reported duration (rounding on their end), which would overflow the bar past 100%
      const startPct = Math.max(0, Math.min(100, (offset / totalDurationSecs) * 100));
      const endPct = Math.max(0, Math.min(100, ((offset + duration) / totalDurationSecs) * 100));
      if (endPct <= startPct) continue;

      const marker = document.createElement("div");
      marker.className = "seek-bar-muted-segment";
      marker.style.left = `${startPct}%`;
      marker.style.width = `${endPct - startPct}%`;
      this.mutedSegmentsContainer.appendChild(marker);
    }
  }

  pollProgress() {
    if (!this.active) return;
    this._updateCatchUp();

    const position = this.videoEl.currentTime;
    let duration;

    if (this.isVod) {
      duration = this.vodTotalSeconds || this.videoEl.duration || 0;
    } else if (this._liveDvr) {
      // live-DVR: duration is the full stream length so far
      duration = (Date.now() - this._liveDvr.streamStartedAt) / 1000;
    } else {
      const seekable = this.videoEl.seekable;
      if (seekable && seekable.length > 0) {
        duration = seekable.end(seekable.length - 1) - seekable.start(seekable.length - 1);
      } else {
        duration = 0;
      }
    }

    this.lastKnownPosition = position;
    this.lastKnownDuration = duration;

    if (this.isVod || this._liveDvr) {
      const vodPosSecs = position;
      const total = this._liveDvr ? duration : (this.videoEl.duration || this.vodTotalSeconds || 0);
      const ratio = total > 0 ? Math.min(1, Math.max(0, vodPosSecs / total)) : 0;
      this.seekBarFill.style.width = `${ratio * 100}%`;
      if (this._liveDvr) {
        const behindLive = Math.max(0, duration - position);
        this.timeDisplay.textContent = behindLive < 5
          ? "" // at the live edge the Live button says it; the readout only shows how far behind
          : `-${this.formatDuration(Math.round(behindLive))}`;
        this.liveBtn.classList.toggle("at-live-edge", behindLive < 5);
      } else {
        this.timeDisplay.textContent =
          `${this.formatDuration(vodPosSecs)} / ${this.formatDuration(total)}`;
      }
    } else {
      // normal live, not yet in DVR. currentTime is session-relative (ffmpeg rebases timestamps to ~0), so seekable.end() - currentTime measures buffering lag, not distance behind the broadcast. anchor against wall-clock (liveDvrStreamStartedAt) instead, derived from currentTime when first available
      if (this.liveDvrStreamStartedAt) {
        // re-anchor whenever playback sits at the buffered live edge. otherwise behindSeconds banks every stall/pause permanently and drifts unbounded. sitting at the buffered end is "live" for this session, so re-anchoring there self-corrects; seeking back freezes the anchor so it correctly reports how far back the user went
        const liveRange = this._getActualBufferedRange();
        const atBufferedLiveEdge =
          liveRange && position >= liveRange.end - LIVE_EDGE_THRESHOLD_SECONDS;
        if (this._liveSessionAbsoluteStart == null || atBufferedLiveEdge) {
          // the broadcast-relative position at videoEl.currentTime === 0, how far into the broadcast this session started, working back from now
          this._liveSessionAbsoluteStart =
            (Date.now() - this.liveDvrStreamStartedAt) / 1000 - position;
        }
        const absolutePosition = this._liveSessionAbsoluteStart + position;
        const broadcastElapsedNow = (Date.now() - this.liveDvrStreamStartedAt) / 1000;
        // the hover tooltip reads lastKnownDuration as the scale the bar's width represents, it was still holding the ~120s MSE buffer value even though the bar spans the full broadcast once DVR info exists, producing tooltip values like "-1:15" near the start of a multi-hour bar. override it so fill and tooltip share the broadcast scale
        this.lastKnownDuration = broadcastElapsedNow;
        const behindSeconds = Math.max(0, broadcastElapsedNow - absolutePosition);
        const ratio = broadcastElapsedNow > 0
          ? Math.min(1, Math.max(0, absolutePosition / broadcastElapsedNow))
          : 1;
        this.seekBarFill.style.width = `${ratio * 100}%`;
        this.timeDisplay.textContent = behindSeconds < LIVE_EDGE_THRESHOLD_SECONDS
          ? "" // at the live edge the Live button says it; the readout only shows how far behind
          : `-${this.formatDuration(behindSeconds)}`;
        this.liveBtn.classList.toggle("at-live-edge", behindSeconds < LIVE_EDGE_THRESHOLD_SECONDS);
      } else {
        // no DVR info yet, the first ~30-60s before Twitch's VOD-ready check resolves. falls back to the session-relative calc, harmless this early since real behind-live distance is small moments after joining
        const seekable = this.videoEl.seekable;
        const liveEdge = seekable && seekable.length > 0
          ? seekable.end(seekable.length - 1)
          : position;
        const behindSeconds = Math.max(0, liveEdge - position);
        const ratio = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 1;
        this.seekBarFill.style.width = `${ratio * 100}%`;
        this.timeDisplay.textContent = behindSeconds < LIVE_EDGE_THRESHOLD_SECONDS
          ? "" // at the live edge the Live button says it; the readout only shows how far behind
          : `-${this.formatDuration(behindSeconds)}`;
        this.liveBtn.classList.toggle("at-live-edge", behindSeconds < LIVE_EDGE_THRESHOLD_SECONDS);
      }
    }
  }
}
