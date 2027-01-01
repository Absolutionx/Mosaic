import { showAppToast } from "./app-toast.js";
import { parseChannelInput } from "./channel-input.js";
import "./titlebar.js";
// card thumbnails (Home, Browse, Videos, a channel's videos) shimmer until their picture arrives (styles.css,
// .home-grid-thumb:not(.loaded)); load and error don't bubble, so one listener catches them on the way down
for (const ev of ["load", "error"]) {
  document.addEventListener(ev, (e) => {
    if (e.target instanceof HTMLImageElement && e.target.classList.contains("home-grid-thumb")) e.target.classList.add("loaded");
  }, true);
}
import { invoke } from "@tauri-apps/api/core";
import { initStreamlinkUpdate } from "./streamlink-update.js";
import { listen } from "@tauri-apps/api/event";

import { getCurrentWindow, currentMonitor, availableMonitors, cursorPosition } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { TwitchChat } from "./chat.js";
import { openChatFilterModal } from "./chat-filter.js";
import { openPinAuthModal, accountLinked, checkAccountLinked, onLinkChange } from "./pin-auth.js";
import { openRewardsModal } from "./rewards.js";
import { initChannelYou, resetChannelYou } from "./channel-you.js";
import { startSubExpiryReminders, resetSubExpiry } from "./sub-expiry.js";
import { initModLog, openModLogModal } from "./mod-log.js";
import { initModMenu } from "./mod-menu.js";
import { initWhispers, openWhispers } from "./whispers.js";
import { initCommandPalette, openCommandPalette, searchOpen } from "./command-palette.js";
import { showRaidBanner, showRaidArrived, hideRaidBanner } from "./raid-banner.js";
import { dropsAutopilot } from "./drops-autopilot.js";
import { initClips, toggleClipPanel } from "./clips.js";
import { initChatOverlay } from "./chat-overlay.js";
import { openDownloadDialog, saveRecent } from "./vod-downloads.js";
import { initEmoteCards } from "./emote-card.js";
import { startWatchTracking } from "./watch-stats.js";
import { maybeShowWhatsNew, openWhatsNew } from "./whats-new.js";
import { maybeInviteToLoader, sendLoaderFeedback, skipLoaderInvite } from "./loader-invite.js";
import { initNotificationsPanel } from "./notifications-panel.js";
import { initLunaPanel } from "./luna-panel.js";
import { initCompactHeader } from "./header-compact.js";
import { openDropsHub, configureDropsHub } from "./drops-hub.js";
import { initPlayerMenu } from "./player-stats.js";
import { initAudioNormalizer, normalizerReduction } from "./audio-normalizer.js";
import { initAmbientGlow } from "./ambient-glow.js";
import { initVodBookmarks, addBookmarkNow, openBookmarksList } from "./vod-bookmarks.js";
import { PlaybackControls, pipVodLowUrls } from "./playback-controls.js";
import { mutedSkipMode } from "./muted-skip.js";
import { TrackId } from "./track-id.js";
import { startVodHeatmap } from "./vod-heatmap.js";
import { initTooltips } from "./tooltips.js";
import { watchReplay } from "./replay-watch.js";

// themed tooltips app-wide (replaces the OS-drawn `title` tooltips, see tooltips.js)
initTooltips();
import { TwitchAuth } from "./auth.js";
import { ChannelsSidebar } from "./sidebar.js";
import { startHypeBadgePolling } from "./hype-badges.js";
import { startDropsAutoClaim, stopDropsAutoClaim } from "./drops-autoclaim.js";
import { getSetting, setSetting, onSettingChange, applyAppearance } from "./settings.js";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import "./context-menu.js"; // the embedded browser's right-click menu (spelling suggestions) in the app's style
import { exportBackup, importBackup } from "./backup.js";
import { checkForUpdatesNow } from "./update-banner.js";
import { openSettingsPanel, closeSettingsPanel, configureSettingsPanel, getSettingsIndex } from "./settings-panel.js";
import { initPreload, syncPreload, openPreloadPicker } from "./preload.js";
import { isKickFollowed, toggleKickFollow } from "./kick-follows.js";
import { getKickAlias, setKickAlias, kickSlugFor } from "./kick-aliases.js";
import { HomeFeed } from "./home.js";
import { BrowsePage } from "./browse.js";
import { isKick, togglePlatform, onPlatformChange, setPlatform, feedInvoke } from "./platform.js";
import { VodsPage } from "./vods.js";
import { VideosPage } from "./videos-page.js";
import { setPastBroadcastsRow, redrawChannelAbout } from "./channel-about.js";
import { streamHasDropsEnabled } from "./drops.js";
import { session } from "./session.js";
import { initMobile, isAndroid, phoneLowLatency } from "./mobile.js";
import { rememberSession, forgetSession, restoreSession } from "./session-restore.js";
import { formatViewerCount } from "./format.js";
import { checkStreamDeps } from "./deps-banner.js";
import { checkForUpdate } from "./update-banner.js";
import { MultiView } from "./multiview.js";
import { setMvAdd, setMvChannels } from "./mv-add.js";
import { initLurkMode, lurkNow, lurkActive, isAway } from "./lurk-mode.js";
import { configureLurkRecap, hideLurkRecap } from "./lurk-recap.js";
import { updateDropsBanner, hideDropsBanner, resetDropsDismissal, configureDropsBanner } from "./drops-banner.js";
import { openHiddenChannelsModal } from "./hidden-channels.js";
import { initCardSize } from "./card-size.js";
import { initMiniPlayer, activateMiniPlayer, deactivateMiniPlayer, resetMiniPlayerDismissal } from "./mini-player.js";
import { restoreWindowPlace, initWindowMemory } from "./window-memory.js";
import {
  initLayout, switchPage, updateBackToStreamBtn, setTheaterMode,
  toggleTheaterModeAndResync, toggleChatCollapse, toggleFullscreen, toggleWindowFullscreen,
  isAppFullscreen, isWindowFullscreen, fixFullscreenSurface, restoreLayout, theaterOnWatch, playbackStarted,
} from "./layout.js";
import {
  initChannelInfoBar, channelInfoKickAliasBtn,
  updateChannelInfoBar, updateKickChannelInfoBar, updateStreamInfoOverlay,
  hideChannelInfoBar, resyncChannelInfoBarVisibility, refreshKickAliasBtn,
  startChannelInfoRefresh, ensureChannelInfoBarFor, showVodInInfoBar,
  currentChannelFollowState, toggleCurrentFollow,
} from "./channel-info-bar.js";
import { isNewInstall, openWelcome, openTourMenu, configureWelcome } from "./welcome.js";
import { openShortcuts, initShortcuts } from "./shortcuts.js";
import { configureSleepTimer, setSleepTimer, cancelSleepTimer, sleepMode, sleepLabel, onSleepChange } from "./sleep-timer.js";

const channelInput = document.getElementById("channel-input");
const watchBtn = document.getElementById("watch-btn");
// no list of what you typed before (the browser engine's own, drawn over ours) under any text box
document.addEventListener("focusin", (e) => { if (e.target.tagName === "INPUT" && !e.target.hasAttribute("autocomplete")) e.target.autocomplete = "off"; }, true);
const loginBtn = document.getElementById("login-btn");
const statusText = document.getElementById("status-text");
const videoPlaceholder = document.getElementById("video-placeholder");
const chatMessages = document.getElementById("chat-messages");
const chatStatus = document.getElementById("chat-status");
const chatInput = document.getElementById("chat-input");
const chatSendBtn = document.getElementById("chat-send-btn");
const appEl = document.getElementById("app");
const theaterBtn = document.getElementById("theater-btn");
const chatCollapseToggle = document.getElementById("chat-collapse-toggle");
const chatExpandStrip = document.getElementById("chat-expand-strip");
const fullscreenBtn = document.getElementById("fullscreen-btn");
const appWindow = getCurrentWindow();

// the window is created hidden (visible:false) and maximized in Rust setup before its first
// paint. reveal it only after the dark UI has actually painted, so the WebView2 white surface is
// never visible (the real cure for the maximized-launch flash, see tauri#14068). double rAF
// guarantees a rendered frame; the timeout is a failsafe so the window can never stay stuck hidden
{
  let shown = false;
  const revealWindow = () => {
    if (shown) return;
    shown = true;
    appWindow.show().catch(() => {});
  };
  // Settings > App > Remember window position: put the window back where it was first, while it's still hidden
  // (window-memory.js), then reveal it once the UI has painted
  restoreWindowPlace().finally(() => {
    requestAnimationFrame(() => requestAnimationFrame(revealWindow));
    initWindowMemory();
  });
  setTimeout(revealWindow, 3000);
}
// a new install opens on the welcome (welcome.js), covering the app from the first frame. checked this early,
// before anything at startup saves a setting, since "nothing saved yet" is how a new install is told apart
// (desktop only for now: its setup and tour are about the desktop window; the phone layout has its own)
if (!isAndroid && isNewInstall()) { skipLoaderInvite(); openWelcome({ cover: true }); }
if (!isAndroid) initShortcuts(); // a keyboard list: a phone has no keys to list
const homeTab = document.getElementById("home-tab");
const browseTab = document.getElementById("browse-tab");
const backToStreamBtn = document.getElementById("back-to-stream-btn");
// alias-button visibility hook (no-op in production; the DEV "Test failover" button installs
// one). session.vodsChannel / vodsChannelIsKick track which channel's VODs the page opened for and
// whether it's a Kick slug, so Videos re-opens from the right platform

// live-DVR state (all on `session`): liveDvrInfo is the in-progress recording VOD for seeking
// past the MSE buffer; liveDvrM3u8Cache is its prefetched m3u8 (keyed by videoId+quality);
// lastLiveDvrClampNoticeAt throttles the Kick clamp notice

// resolves and caches the DVR VOD's m3u8 in the background. safe to call speculatively, failures are silent since onLiveDvrSeek resolves synchronously on a cache miss
function prefetchLiveDvrM3u8() {
  if (!session.liveDvrInfo) return;
  const { videoId } = session.liveDvrInfo;
  const quality = session.currentQuality;
  invoke("get_vod_m3u8_url", { videoId, quality })
    .then(url => {
      // only cache if still relevant (channel/VOD/quality unchanged while the request was in flight)
      if (session.liveDvrInfo?.videoId === videoId && session.currentQuality === quality) {
        session.liveDvrM3u8Cache = { videoId, quality, url };
        console.log(`[live-dvr] prefetched m3u8 for id=${videoId} quality=${quality}`);
      }
    })
    .catch(err => {
      console.log(`[live-dvr] prefetch failed (will resolve on demand instead): ${err}`);
    });
}
// session.intendedChannel is set synchronously atop watchChannel (before any await) so a late
// Helix lookup can't stomp the info bar after a switch; distinct from currentChannel (set only on
// start success). kickFailover is non-null while on a Kick simulcast; currentQuality is what streamlink last launched with

const chat = new TwitchChat({
  container: chatMessages,
  statusEl: chatStatus,
  inputEl: chatInput,
  sendBtn: chatSendBtn,
});
// dev builds only (Vite drops this from releases): lets the DevTools console fake chat messages for testing,
// e.g. a mention from someone else: __mosaicChat.renderMessage("friend", "#5ab0ff", "hi @you", "", 0, null, null, null, "t1", "1")
if (import.meta.env.DEV) window.__mosaicChat = chat;
// the AutoMod toggle button lives in static HTML, so its click handler is wired here; chat.js still owns its visibility/count badge
const automodToggleBtn = document.getElementById("automod-toggle-btn");
automodToggleBtn?.addEventListener("click", () => chat.toggleAutomodPanel());
// persists across sessions. only applies to live streams

// background-resolves a LOW quality playlist for the current VOD and caches it for PiP. the main
// player's URL is a single-variant media playlist (streamlink resolves one quality), so
// capLevelToPlayerSize can't help and a ~480px PiP pulled source segments. resolving here pays the
// streamlink spawn once per VOD while nothing waits on it. PiP falls back to the main URL if this fails or goes stale
function resolvePipVodUrl(videoId) {
  const key = String(videoId);
  const cached = pipVodLowUrls.get(key);
  if (cached && Date.now() - cached.ts < 3 * 3600_000) return; // still fresh
  invoke("get_vod_m3u8_url", { videoId, quality: "480p,360p,worst" })
    .then((url) => {
      pipVodLowUrls.delete(key);
      pipVodLowUrls.set(key, { url, ts: Date.now() });
      // a long session of VOD hopping: keep the most recent few
      while (pipVodLowUrls.size > 20) pipVodLowUrls.delete(pipVodLowUrls.keys().next().value);
      console.log(`[main] pre-resolved low-quality VOD playlist for PiP (${videoId})`);
    })
    .catch((err) => {
      console.warn("[main] PiP low-quality VOD pre-resolve failed (PiP will use the main-quality URL):", err);
    });
}
// earlier versions kept those in localStorage under "pipVodLowUrl:<vod id>" and never removed them: clear
// out what they left behind (one small dead entry per VOD ever opened)
try {
  const stale = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith("pipVodLowUrl:")) stale.push(k);
  }
  for (const k of stale) localStorage.removeItem(k);
} catch { /* ignore */ }

// auto-recovery guard for onStreamDead: allow a burst of restarts (blips recover on the first),
// but a relay dying right after every restart means something's wrong, give up after 4 attempts in
// a 2-minute window. any 2 minutes of health resets the budget

// schedules the next Twitch reconnect after a stream death that ISN'T a Kick handoff. holds the
// backoff ladder; after the budget is spent it makes one final failover attempt (covers a Kick
// stream that came online partway through the retries)
function scheduleTwitchReconnect(reason) {
  if (session.streamRecoveryAttempts >= 4) {
    // out of Twitch retries. last-ditch: maybe Kick came up during the retries (streamer restarted on Kick a beat after ending Twitch)
    const channel = session.intendedChannel, seq = watchSeq;
    tryKickFailover(channel).then((switched) => { if (!switched && seq === watchSeq) waitForConnection(channel); });
    return;
  }
  const turn = ++reconnectTurn;
  session.streamRecoveryAttempts++;
  session.lastStreamRecoveryAt = Date.now();
  const delaySecs = Math.min(2 * session.streamRecoveryAttempts, 10);
  setStatus(`Stream connection lost (${reason}) - reconnecting in ${delaySecs}s…`);
  const channelAtDeath = session.intendedChannel;
  setTimeout(() => {
    // re-validate: the user may have stopped or switched during the delay, so this recovery may belong to a session that no longer exists
    if (turn === reconnectTurn && session.playing && session.intendedChannel === channelAtDeath && !session.intendedChannel.startsWith("vod:")) {
      console.warn(`[main] auto-restarting stream after relay death (attempt ${session.streamRecoveryAttempts})`);
      restartStreamWithQuality(session.currentQuality, { auto: true });
    }
  }, delaySecs * 1000);
}

// after the quick retries: the internet is out, or Twitch or the streamer is. keeps checking until the stream can
// play again, instead of leaving it stopped. a stream that has ended is only waited for a while (the streamer's own
// connection dropping looks the same), or as long as you stay with "Play when the channel goes live" on
let reconnectTurn = 0; // moves on with each new try and each start, so an older one's timer does nothing
let reconnectWait = 10_000; // grows with each look, back to the start once it plays
const ENDED_WAIT_MS = 10 * 60_000;
function waitForConnection(channel) {
  const turn = ++reconnectTurn, seq = watchSeq;
  const stillWanted = () => turn === reconnectTurn && seq === watchSeq && session.playing && session.intendedChannel === channel && !session.kickFailover;
  let timer = null, busy = false, endedAt = 0;
  const stop = () => { clearTimeout(timer); window.removeEventListener("online", backOnline); };
  const look = async () => {
    if (busy) return;
    clearTimeout(timer);
    if (!stillWanted()) { stop(); return; }
    busy = true;
    let stream; // undefined: couldn't ask
    try { stream = JSON.parse(await invoke("get_stream_for_login", { login: channel })); }
    catch (err) { if (/log(ged)? in/i.test(String(err))) stream = {}; } // only answers when logged in: just try it
    busy = false;
    if (!stillWanted()) { stop(); return; }
    if (stream) {
      stop();
      console.warn("[main] the connection is back, restarting the stream");
      // two quick tries before it comes back here
      session.streamRecoveryAttempts = 3;
      session.lastStreamRecoveryAt = Date.now();
      restartStreamWithQuality(session.currentQuality, { auto: true });
      return;
    }
    if (stream === null) {
      endedAt ||= Date.now();
      setStatus(`${channel} has ended the stream.`);
      if (Date.now() - endedAt > ENDED_WAIT_MS && !getSetting("playWhenLive")) { stop(); return; }
    } else {
      endedAt = 0;
      setStatus("No connection to Twitch. The stream starts again when it's back.");
    }
    again();
  };
  const again = () => {
    clearTimeout(timer);
    timer = setTimeout(look, reconnectWait);
    reconnectWait = Math.min(reconnectWait * 1.5, 60_000);
  };
  const backOnline = () => { clearTimeout(timer); timer = setTimeout(look, 1500); };
  window.addEventListener("online", backOnline);
  setStatus("Lost the connection to the stream. It starts again when it's back.");
  again();
}

// looksLikeStreamEnded is the single source of truth for "did the broadcast end?": streamlink's
// "No playable streams" or "closed without producing data", but NOT byte silence (ambiguous, goes to
// the retry ladder). the "ended" match is anchored so it doesn't also match "appended"
let _endedProbeInFlight = false;

// relay went quiet (5s) but isn't dead yet. ask Helix (authoritative, fast): no stream -> ended,
// fail over to Kick now; still live -> a blip, do nothing (onDead's 20s + retry ladder still run).
// only acts on a definite end, so a wrong guess never tears down a working stream
async function handleStreamSilent(secs) {
  if (_endedProbeInFlight) return;
  if (!session.playing || !session.intendedChannel) return;
  if (session.intendedChannel.startsWith("vod:")) return;
  if (session.kickFailover) return; // already on Kick

  const channelAtSilence = session.intendedChannel;
  _endedProbeInFlight = true;
  try {
    const raw = await invoke("get_stream_for_login", { login: channelAtSilence });
    const stream = JSON.parse(raw);
    // Helix returns no stream object for an offline channel
    if (stream) return; // still live -> a blip, not an end. let it ride

    // re-validate: the probe took real time, and the user may have stopped or switched channels in the meantime
    if (!session.playing || session.intendedChannel !== channelAtSilence) return;

    console.warn(
      `[main] relay silent ${secs}s and Helix reports ${channelAtSilence} offline - stream ended, failing over now`,
    );
    if (await tryKickFailover(channelAtSilence)) return;
    // no Kick simulcast: this IS the end, so say so rather than leaving a frozen frame until the 20s timeout fires
    setStatus(`${channelAtSilence} has ended the stream.`);
    // earning drops here? offer another live stream with the same campaign (not after a raid: that moves you already)
    dropsAutopilot({
      channel: channelAtSilence,
      raidedRecently: () => Date.now() - (session.lastRaidAt || 0) < 180_000,
      stillOnIt: () => session.intendedChannel === channelAtSilence,
      go: (login) => watchChannel(login),
    }).catch((err) => console.warn("[drops-autopilot]", err));
  } catch (err) {
    // probe failed (network, rate limit). not evidence of anything, fall through to the existing onDead/retry path
    console.warn("[main] stream-ended probe failed:", err);
  } finally {
    _endedProbeInFlight = false;
  }
}

function looksLikeStreamEnded(text) {
  return /No playable streams|closed its output without producing any data|offline|stream ended|\bended\b|404|not found/i.test(
    String(text || ""),
  );
}

function handleStreamDead(reason) {
  if (!session.playing || !session.intendedChannel || session.intendedChannel.startsWith("vod:")) return;
  const now = Date.now();
  if (now - session.lastStreamRecoveryAt > 120_000) session.streamRecoveryAttempts = 0;

  // before spending retries, check whether this is the Twitch stream ending with a Kick simulcast still live (the xQc case). only runs on a genuine-looking end, so a blip falls through to the retry ladder
  const looksEnded = looksLikeStreamEnded(reason);
  if (session.streamRecoveryAttempts === 0 && looksEnded) {
    const channelAtDeath = session.intendedChannel;
    tryKickFailover(channelAtDeath).then((switched) => {
      if (switched) return; // now session.playing Kick, done
      // not on Kick (or lookup failed): resume the normal Twitch reconnect, but only if this session is still live and nothing else advanced the retry state
      if (
        session.playing &&
        session.intendedChannel === channelAtDeath &&
        !session.intendedChannel.startsWith("vod:") &&
        session.streamRecoveryAttempts === 0
      ) {
        scheduleTwitchReconnect(reason);
      }
    });
    return;
  }

  scheduleTwitchReconnect(reason);
}

const playbackControls = new PlaybackControls({
  onQualityChange: (quality) => restartStreamWithQuality(quality),
  // the live relay source died (streamlink exited, network dropped, see attachMseStream's onDead).
  // nothing used to handle this, so the video froze indefinitely, half of why a blip made "stream and
  // chat just stop". chat reconnects on the Rust side; this is the video half
  onStreamDead: (reason) => handleStreamDead(reason),
  onStreamSilent: (secs) => handleStreamSilent(secs),
  onLowLatencyChange: (enabled) => {
    session.lowLatency = enabled;
    localStorage.setItem("lowLatency", enabled);
    if (session.playing && session.intendedChannel && !session.intendedChannel.startsWith("vod:")) {
      restartStreamWithQuality(session.currentQuality);
    }
  },
  onSeek: (newPositionSeconds) => chat.notifyVodSeek(newPositionSeconds),
  // fires when the user seeks past the MSE buffer start (further back than the ~2 min buffer), or clicks Live while in DVR mode (secondsBehindLive = 0 means "go live")
  onLiveDvrSeek: async (secondsBehindLive) => {
    if (!session.liveDvrInfo || !session.intendedChannel || session.intendedChannel.startsWith("vod:")) return;

    // same seek semantics as Twitch below, minus Twitch specifics: the recording URL is already
    // resolved, "go live" re-attaches the live playlist (not the MSE relay), and chat STAYS on live Kick
    // chat (no Kick chat-replay API to rewind)
    if (session.liveDvrInfo.kick) {
      // in a failover session intendedChannel is the TWITCH name, but the player/chat/DVR belong to the attached Kick slug. using the Twitch name would, with an alias set, restart under a different channel key and wipe per-channel state
      const kickSlug = session.kickFailover?.channel || session.intendedChannel;
      if (secondsBehindLive <= 0) {
        if (playbackControls._liveDvr) {
          playbackControls._liveDvr = null;
          const saved = session.liveDvrInfo;
          setStatus(`Returning to live…`);
          // startKick re-runs the per-session reset (wiping liveDvrStreamStartedAt, kickDvrAvailable), restore the pieces that still describe this continuing session
          playbackControls.startKick(kickSlug, saved.liveUrl);
          playbackControls.liveDvrStreamStartedAt = saved.streamStartedAt;
          playbackControls.kickDvrAvailable = true;
          session.liveDvrInfo = saved;
          setStatus(`Now playing ${kickSlug} on Kick`);
        }
        return;
      }
      const { vodUrl, streamStartedAt } = session.liveDvrInfo;
      const streamElapsedSecs = (Date.now() - streamStartedAt) / 1000;
      // same live-to-recording lag allowance as the Twitch path, Kick's IVS recordings trail the live edge by ~30-60s, and overshooting the end stalls hls.js
      const KICK_VOD_LIVE_DELAY_SECS = 45;
      const vodOffset = Math.max(0, streamElapsedSecs - secondsBehindLive - KICK_VOD_LIVE_DELAY_SECS);
      setStatus(`Loading DVR…`);
      playbackControls._liveDvr = { channel: kickSlug, videoId: null, streamStartedAt };
      playbackControls.attachHlsDvr(vodUrl, vodOffset);
      setStatus(`DVR: ${kickSlug} (Kick - chat stays live)`);
      return;
    }

    if (secondsBehindLive <= 0) {
      // "go live": tear down HLS.js, back to the live stream
      if (playbackControls._liveDvr) {
        playbackControls._liveDvr = null;
        const channel = session.intendedChannel;
        try {
          setStatus(`Returning to live…`);
          if (session.useNativeHlsForLive) {
            // Android and macOS play live through hls.js too (no streamlink relay, so start_stream isn't there):
            // a fresh live playlist, the way a quality change restarts it. the stream's start stays known, so the
            // phone's timeline stays
            const m3u8Url = await invoke("get_live_m3u8_url", { channel, quality: session.currentQuality, lowLatency: isAndroid ? phoneLowLatency() : null });
            if (session.intendedChannel !== channel) return;
            playbackControls.start(channel, m3u8Url, session.currentQuality, 0, 0, { nativeHlsLive: true });
          } else {
            const relayUrl = await invoke("start_stream", { channel, quality: session.currentQuality, lowLatency: session.lowLatency });
            playbackControls.attachLiveMse(relayUrl);
          }
          setStatus(`Playing: ${channel}`);
        } catch (err) {
          console.error("Failed to return to live:", err);
          setStatus(`Error returning to live: ${err}`);
        }
        // chat back from replay to live, whatever happened to the video (it used to wait on the video, so a
        // failed restart left the chat box hidden for good)
        if (chat._isVodMode && session.intendedChannel === channel) await chat.connect(channel).catch(() => {});
      }
      return;
    }

    // seek further back than the buffer: switch to HLS.js on the live VOD
    const { videoId, streamStartedAt } = session.liveDvrInfo;
    const streamElapsedSecs = (Date.now() - streamStartedAt) / 1000;
    // add 45s for the VOD-to-live delay (the VOD trails the live edge by 30-60s), clamped to 0. without it the HLS.js position would be 45s ahead of the recording's content
    const VOD_LIVE_DELAY_SECS = 45;
    const vodOffset = Math.max(0, streamElapsedSecs - secondsBehindLive - VOD_LIVE_DELAY_SECS);

    try {
      const cached = session.liveDvrM3u8Cache;
      const cacheHit = cached && cached.videoId === videoId && cached.quality === session.currentQuality;
      // only the uncached path spawns a streamlink process and waits, so only it gets a distinct status; a cache hit goes straight to "DVR:"
      setStatus(cacheHit ? `Loading DVR…` : `Resolving DVR…`);
      const m3u8Url = cacheHit
        ? cached.url
        : await invoke("get_vod_m3u8_url", { videoId, quality: session.currentQuality });
      playbackControls._liveDvr = { channel: session.intendedChannel, videoId, streamStartedAt };
      playbackControls.attachHlsDvr(m3u8Url, vodOffset);
      resolvePipVodUrl(videoId);
      // switch chat to VOD replay, using the channel login for badge loading. vodOffset tells replay where playback lands, see setVodMode's initialPositionSecs for why it matters on long streams.
      // Settings > Video > Chat while rewound: "live" keeps the live chat (and the chat box) instead
      if (getSetting("dvrChat") !== "live") {
        await chat.setVodMode(videoId, () => playbackControls.lastKnownPosition, session.intendedChannel, vodOffset);
      }
      setStatus(`DVR: ${session.intendedChannel}`);
    } catch (err) {
      console.error("Failed to enter live-DVR mode:", err);
      setStatus(`DVR error: ${err}`);
      playbackControls._liveDvr = null;
    }
  },
  // fires only for Kick sessions WITHOUT a resolved DVR recording (VODs disabled, or resolveKickDvr
  // couldn't find one), sessions WITH one route into onLiveDvrSeek. here the seek clamps at the
  // earliest buffered point; that clamp used to be silent, so clicking beyond the last ~1-2 min looked
  // like an arbitrary tiny rewind. surface it, throttled so a drag doesn't spam the status line
  onLiveDvrClamped: ({ landedSecondsBehindLive }) => {
    const now = Date.now();
    if (now - session.lastLiveDvrClampNoticeAt < 4000) return;
    session.lastLiveDvrClampNoticeAt = now;
    const behind = playbackControls.formatDuration(Math.round(landedSecondsBehindLive));
    setStatus(`No DVR recording available for this Kick channel - jumped to the earliest buffered point (-${behind})`);
  },
  lowLatency: session.lowLatency,
});
// the sleep timer (sleep-timer.js, set from the player's settings menu): when it runs out, stop as the Stop
// button does. the settings button wears a small dot meanwhile, with the time left in its tooltip
configureSleepTimer({
  onFire: () => stopPlayback(),
  getVideo: () => playbackControls.videoEl,
  isVod: () => !!playbackControls.isVod,
});
{
  const gear = document.getElementById("settings-btn");
  const baseTitle = gear?.title || "Quality settings";
  onSleepChange((mode) => {
    if (!gear) return;
    gear.classList.toggle("sleep-on", mode != null);
    gear.title = mode != null ? `${baseTitle} · Sleep timer: ${sleepLabel()}` : baseTitle;
  });
}

// Track ID button: identifies the music playing off the same <video> the controls drive
const trackId = new TrackId(playbackControls.videoEl, {
  // recorded with each identified song in Track ID's history: the channel (or the VOD's channel)
  getContext: () => {
    const ic = String(session.intendedChannel || "");
    if (ic.startsWith("vod:")) {
      return { channel: session.vodMeta?.channelName || session.vodMeta?.channelLogin || "", vod: true };
    }
    return { channel: ic.replace(/^kick:/, ""), vod: false };
  },
});
// Chat settings gear (in the composer, next to the emote button)
document.getElementById("chat-settings-btn")?.addEventListener("click", () => openSettingsPanel("chat"));
// Chat while rewound changed while rewound: switch chat over now (live chat, or the replay from where playback is)
onSettingChange((id) => {
  if (id !== "dvrChat") return;
  const dvr = playbackControls._liveDvr;
  if (!dvr || !dvr.videoId || session.liveDvrInfo?.kick || session.intendedChannel !== dvr.channel) return;
  if (getSetting("dvrChat") === "live") {
    if (chat._isVodMode) chat.connect(dvr.channel).catch(() => {});
  } else if (!chat._isVodMode) {
    chat.setVodMode(dvr.videoId, () => playbackControls.lastKnownPosition, dvr.channel, playbackControls.lastKnownPosition || 0).catch(() => {});
  }
});
// Points & Drops: Rewards | Ledger | Watch stats (rewards.js). tab picks where it opens
function openPointsPanel(tab) {
  openRewardsModal(chat.channel, chat.roomId, () => {
    openPinAuthModal(() => { if (chat.roomId) chat._startPinPoll(chat.roomId); });
  }, undefined, {
    tab,
    stats: {
      avatarFor: (login) => (sidebar.followed || []).find((c) => String(c.login || "").toLowerCase() === login)?.avatar || "",
      watch: (login) => paletteWatch(login),
    },
  });
}
document.getElementById("rewards-btn")?.addEventListener("click", () => openPointsPanel("rewards"));
configureLurkRecap({ openLedger: () => openPointsPanel("ledger") });
// Mod action log (fills in only on channels you moderate; see mod-log.js + channel.moderate in eventsub.rs)
initModLog(chat);
document.getElementById("modlog-btn")?.addEventListener("click", () => openModLogModal());
initModMenu(chat);
initWhispers(chat);
startHypeBadgePolling();
if (getSetting("autoClaimDrops")) startDropsAutoClaim(); // Settings > App
startSubExpiryReminders(); // Settings > Notifications > Subscription ending reminders
// the shield (room controls) only makes sense where you can moderate
{
  const modmenuBtn = document.getElementById("modmenu-btn");
  const syncModMenu = (isMod) => { if (modmenuBtn) modmenuBtn.style.display = isMod ? "" : "none"; };
  syncModMenu(chat.isMod);
  chat.onModStatusChange(syncModMenu);
}

// what "Choose a part" in the clip panel can clip (clips.js): the Twitch VOD being watched, or the recording
// Twitch is making of the live stream (the one live rewind plays). pos is what's on screen and end how far the
// recording goes, both in seconds of the recording. null: no recording (Kick, or a channel that doesn't save VODs)
function clipRangeContext(live, twitch) {
  const ic = String(session.intendedChannel || "");
  const v = playbackControls.videoEl;
  if (playbackControls.isVod && ic.startsWith("vod:") && /^\d+$/.test(ic.slice(4))) {
    const total = v.duration && Number.isFinite(v.duration) ? v.duration : playbackControls.vodTotalSeconds || 0;
    return { kind: "vod", videoId: ic.slice(4), pos: v.currentTime || 0, end: total };
  }
  const dvr = session.liveDvrInfo;
  if (live && twitch && dvr && !dvr.kick && dvr.videoId) {
    const sinceStart = (Date.now() - dvr.streamStartedAt) / 1000;
    const behind = playbackControls.secondsBehindLive() || 0;
    // the recording trails the live broadcast by up to a minute: the newest part isn't clippable yet
    return { kind: "live", videoId: String(dvr.videoId), pos: Math.max(0, sinceStart - behind), end: Math.max(0, sinceStart - 60) };
  }
  return null;
}

// a live Twitch stream whose last minutes can be saved to this computer (vod-downloads.js, saveRecent), or null.
// Kick and a rewound stream don't come through the built-in loader
function liveToSave() {
  const channel = playbackControls.currentChannel;
  if (!session.playing || !channel || playbackControls.isVod || playbackControls._isKickSession || playbackControls._liveDvr) return null;
  return { channel, title: document.getElementById("channel-info-title")?.textContent?.trim() || "", audioOnly: playbackControls.currentQuality === "audio_only" && !playbackControls.autoQualityMode };
}

// clipping: the clip button opens the clip panel (clips.js), Alt+X clips instantly
initClips({
  getContext: () => {
    const live = !!session.playing && !playbackControls.isVod;
    const twitch = !!chat.roomId && !chat._isKickChat && !playbackControls._isKickSession;
    const canClip = live && twitch && !!currentLogin;
    return {
      canClip,
      reason: !live ? "Clips can only be made from live streams."
        : !twitch ? "Clips work on live Twitch streams."
        : !currentLogin ? "Log in to Twitch to create clips." : "",
      roomId: chat.roomId,
      channel: chat.channel,
      streamTitle: document.getElementById("channel-info-title")?.textContent?.trim() || "",
      save: liveToSave(),
      behindLive: playbackControls.secondsBehindLive(),
      rewound: !!playbackControls._liveDvr,
      // a Twitch stream, known from the player rather than chat's room id (the clip command finds the channel itself)
      range: clipRangeContext(live, !chat._isKickChat && !playbackControls._isKickSession),
    };
  },
  // the clip panel's preview plays with sound: your stream is muted meanwhile. returns whether it muted it
  // (only then is it unmuted after), so a stream you'd muted yourself stays muted
  duckMain: (on) => {
    if (on) { if (playbackControls.isMuted) return false; playbackControls.toggleMute(); return true; }
    if (playbackControls.isMuted) playbackControls.toggleMute();
    return false;
  },
  mainVolume: () => playbackControls.videoEl?.volume ?? 1,
  insertInChat: (text) => {
    const input = chat.inputEl;
    if (!input) return;
    input.value = input.value ? `${input.value.replace(/\s+$/, "")} ${text}` : text;
    input.focus();
    input.dispatchEvent(new Event("input", { bubbles: true }));
  },
  openUrl: (url) => openUrl(url).catch(() => {}),
});
document.getElementById("clip-btn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleClipPanel(e.currentTarget);
});
// logging in WHILE a stream plays enables the input, but the IRC connection is still the anonymous
// one (Twitch IRC can't re-auth an existing connection, PASS only works at handshake), so sending
// fails with a clear error. stopping and restarting picks up the new credentials
// settles when the saved Twitch login has been checked at startup (auth.restored, below), or after 4 s if
// Twitch is slow or unreachable: Home's and the sidebar's first load wait for it, so they fetch once, with the
// right login, instead of logged out first (the logged-out sidebar, then everything again a moment later)
let settleLogin;
const loginSettled = Promise.race([
  new Promise((r) => { settleLogin = r; }),
  new Promise((r) => setTimeout(r, 4000)),
]);
const sidebar = new ChannelsSidebar({
  followedListEl: document.getElementById("followed-channels-list"),
  showMoreBtn: document.getElementById("followed-show-more-btn"),
  loginPromptEl: document.getElementById("followed-login-prompt"),
  topLiveListEl: document.getElementById("top-live-list"),
  // a followed channel's Videos button: its past broadcasts, the same page as the info bar's Videos
  onOpenVideos: (login) => openChannelVideos(login),
  onLinkAccount: () => linkAccount(),
  onOpenCategory: (game) => { document.getElementById("browse-tab")?.click(); browsePage.openGame(game); },
  onChannelSelect: (login, stream) => {
    channelInput.value = login;
    // Kick-sourced cards carry platform:"kick" (set by kick.rs); route those to the Kick watch path. checked on the STREAM, not just the current mode, so an already-rendered Kick card still routes right after a toggle flip
    if ((stream && stream.platform === "kick") || isKick()) {
      watchKickChannel(login);
    } else {
      watchChannel(login, stream);
    }
  },
});
sidebar.init(loginSettled);
// "Link account" (pin-auth.js): the sidebar's card, the profile menu, and what fills in once it's linked
function linkAccount() { openPinAuthModal(() => { if (chat.roomId) chat._startPinPoll(chat.roomId); }); }
document.getElementById("user-menu-link")?.addEventListener("click", () => linkAccount());
onLinkChange((linked, before) => {
  sidebar.updateLinkCard();
  if (before !== null) { sidebar.refreshTopLive(); sidebar.refreshCategories(true); if (homeFeed.loaded) homeFeed.refresh(); } // not at startup: they load by themselves
});
checkAccountLinked();
// phone layout on Android (mobile.js); nothing on desktop
// the quality to go back to when the phone comes back from playing Audio only in the background (initMobile)
let qualityBeforeBackground = null;
initMobile({
  getFollowed: () => sidebar.followed || [],
  isPinned: (login) => sidebar._isFavorite(login),
  togglePin: (login) => {
    if (sidebar.favorites.has(login)) sidebar.favorites.delete(login); else sidebar.favorites.add(login);
    sidebar._saveFavorites();
    sidebar.renderFollowed();
  },
  watch: (login) => paletteWatch(login),
  linkAccount: () => linkAccount(),
  stop: () => stopPlayback({ returnToPage: true }),
  showMini: () => activateMiniPlayer(),
  // Background audio on a phone: Android stops a video (picture and sound) when the app is out of sight but lets
  // sound alone play, so out of sight the stream switches to Audio only and back to its quality on return
  backgroundAudioOnly: (on) => {
    if (!session.playing || playbackControls._isKickSession) return;
    if (on) {
      if (qualityBeforeBackground || session.currentQuality === "audio_only") return;
      qualityBeforeBackground = session.currentQuality || "best";
      restartStreamWithQuality("audio_only");
    } else if (qualityBeforeBackground) {
      const q = qualityBeforeBackground;
      qualityBeforeBackground = null;
      if (session.currentQuality === "audio_only") restartStreamWithQuality(q);
    }
  },
  liveLag: () => playbackControls.liveLag(),
  jumpToLive: () => playbackControls.jumpToLive(),
  // a past broadcast's place and length (null for a live stream), and a jump to a second in it (the phone's timeline)
  vodTime: () => (playbackControls.isVod
    ? { pos: playbackControls.videoEl.currentTime || 0, dur: playbackControls.vodTotalSeconds || playbackControls.videoEl.duration || 0 }
    : null),
  seekVod: (sec) => playbackControls._seekToVodPosition(sec),
  // a live stream's place since it started (null without one), a jump along it (0 the start, 1 live), and a
  // jump by seconds (live or past broadcast), as the desktop's seek bar and arrow keys do
  liveTime: () => playbackControls.liveTimeline(),
  seekLive: (ratio) => playbackControls.seekToRatio(ratio),
  seekBy: (sec) => playbackControls.seekRelative(sec),
  expandStream: () => returnToFullStream(),
  vodsChannel: () => session.vodsChannel || "",
  // pull to refresh on the phone's pages: the followed channels, Top (what's showing there), a channel's videos
  refreshList: (which) => {
    if (which === "following") return sidebar.refresh();
    if (which === "top") return browsePage.refresh();
    if (which === "videos" && session.vodsChannel) {
      vodsPage.openNextOn = vodsPage.tab || null; // stay on Clips if that's what's open
      return vodsPage.show(session.vodsChannel, { kick: session.vodsChannelIsKick });
    }
    return null;
  },
  // the phone's chat menu: the chat's modes (as the desktop's chips read), who's been in chat, and whether you moderate it
  chatMenuInfo: () => ({
    modes: [...document.querySelectorAll("#chat-mode-indicators .chat-mode-chip")].map((c) => c.textContent),
    users: [...(chat._chatUsers?.values() || [])],
    mentions: { total: (chat._mentions || []).length, unseen: (chat._mentions || []).filter((m) => !m.seen).length },
    isMod: !!chat.isMod || (!!chat.ownLogin && chat.ownLogin.toLowerCase() === chat.channel),
  }),
  // your mentions in this channel (chat/chat-mentions.js); the desktop's @ button is in the chat header, which a phone hides
  openMentions: () => chat._toggleMentionList(),
  onMentions: (fn) => { chat._onMentions = fn; },
  // a user card from a name alone (the phone's Chatters list): its Twitch id first, then the card as chat opens it
  openUser: async (login) => {
    try {
      const user = JSON.parse(await invoke("get_user_by_login", { login }));
      if (user?.id) chat._showUserCard(document.getElementById("chat-input-row"), user.id, user.login || login, null, null, null);
    } catch { /* not found */ }
  },
  // a channel's past broadcasts (or clips), as the desktop's Videos button under the player opens them
  openVods: (login, { clips = false } = {}) => {
    session.vodsChannel = login;
    session.vodsChannelIsKick = false;
    if (clips) vodsPage.openNextOn = "clips";
    if (session.lastActivePage === "vods" && session.pageVisible) vodsPage.show(login, { kick: false });
    else switchPage("vods");
  },
  currentChannel: () => (session.playing ? String(playbackControls.currentChannel || "") : ""),
  currentQuality: () => playbackControls.currentQuality || "",
  searchChannels: (q) => invoke("search_twitch_channels", { query: q }),
  searchCategories: async (q) => JSON.parse(await feedInvoke("search_categories", { query: q })),
  // a stream row knows its category only by name: find its id first
  openCategory: async (game) => {
    if (!game?.id && game?.name) {
      try {
        const found = JSON.parse(await feedInvoke("search_categories", { query: game.name })) || [];
        game = found.find((g) => String(g.name).toLowerCase() === game.name.toLowerCase()) || found[0] || game;
      } catch { /* open what we have */ }
    }
    if (game?.id) browsePage.openGame(game);
  },
  openSettings: () => openSettingsPanel(),
  openDrops: () => openDropsHub(),
});
// the channel info bar can start a stream, change page, and write the status line, app-shell concerns it can't import without a cycle, so they're handed to it here
// streamlink (what blocks Twitch ads) and a newer version of it, checked daily. Android plays without it (direct_hls.rs)
if (!isAndroid) { checkStreamDeps(); initStreamlinkUpdate(); }
// Windows-only in practice (the check no-ops on other platforms). fires once at startup; shows the update banner if a newer release exists
checkForUpdate();

// multi-stream grid overlay, seeded with the current channel. self-contained (multiview.js), uses the native-HLS path per tile, so it doesn't disturb the main relay player
const multiview = new MultiView();
initLurkMode({ playbackControls, multiview, chat });
// MultiView is a distinct mode: while open we fully STOP the main player, not pause it, pausing left the relay alive and could leak audio under the grid (double-audio). we remember what was playing and restart it on close
let _multiviewResume = null;
const multiviewHooks = {
  onOpen: () => {
    // what to bring back on close: a VOD or a Kick stream comes back as one (a VOD id or a Kick slug handed to
    // watchChannel was a broken Twitch channel "vod:123", or the wrong platform)
    const cur = session.playing ? session.intendedChannel : null;
    _multiviewResume = !cur ? null
      : cur.startsWith("vod:") ? { kind: isKick() ? "kickVod" : "vod", id: cur.slice(4) }
      : session.kickFailover ? { kind: "kick", id: session.kickFailover.channel }
      : { kind: "twitch", id: cur };
    // a full stop: playbackControls.stop() alone left streamlink downloading the stream and the main chat
    // connected (drawing the grid's focused chat a second time) for as long as the grid was open
    try { stopPlayback({ returnToPage: true }); } catch {}
  },
  onChannels: setMvChannels,
  // you went on to browse: closing the bar later shouldn't start what played before MultiView
  onMinimize: () => { _multiviewResume = null; },
  onClose: () => {
    // restart whatever was playing before, if anything
    const r = _multiviewResume;
    _multiviewResume = null;
    if (!r) return;
    try {
      if (r.kind === "vod") watchVod(r.id);
      else if (r.kind === "kickVod") watchKickVod(r.id);
      else if (r.kind === "kick") watchKickChannel(r.id);
      else watchChannel(r.id);
    } catch {}
  },
};
// closing to the tray: the grid goes too, without bringing back what played before it
function closeMultiviewForTray() {
  _multiviewResume = null;
  if (multiview.isOpen) multiview.close();
}
document.getElementById("multiview-tab")?.addEventListener("click", () => {
  if (multiview.isMini) { multiview.restore(); return; }
  if (multiview.isWindowed) { multiview.setWindowed(false); return; } // its own tab, with the header showing
  if (multiview.isOpen) { multiview.close(); return; }
  const seed = [];
  // only a live Twitch stream can be a tile (not a VOD, not Kick)
  if (session.playing && session.intendedChannel && !session.intendedChannel.startsWith("vod:") && !session.kickFailover) {
    seed.push(session.intendedChannel);
  }
  multiview.open(seed, multiviewHooks);
  if (currentLogin) {
    multiview.setLoggedIn(currentLogin.login, currentLogin.userId, currentLogin.displayName);
  }
});
// Home's MultiView launcher: open MultiView with exactly the streams, layout and audio picked there
function openMultiViewWith(channels, { layout = "grid", audio = null } = {}) {
  if (!channels || !channels.length) return;
  if (multiview.isOpen) multiview.close();
  multiview.setLayout(layout);
  multiview.open(channels, multiviewHooks);
  if (currentLogin) {
    multiview.setLoggedIn(currentLogin.login, currentLogin.userId, currentLogin.displayName);
  }
  // sound from the chosen stream (and, in Focus layout, it's the big one). tiles are registered as soon as
  // open() adds them, before their video loads, so this sticks
  if (audio) multiview.focus(String(audio).toLowerCase());
}

// going to another page with the grid up: its streams carry on in the bar at the bottom (Settings > Home & MultiView >
// Keep playing while you browse), or close
function leaveMultiview() {
  if (!multiview.isOpen || multiview.isMini) return;
  if (getSetting("multiviewKeep")) multiview.minimize(); else multiview.close();
}
for (const tab of [homeTab, browseTab, document.getElementById("videos-tab")]) tab?.addEventListener("click", leaveMultiview);
// turned off while the bar is up: back to the grid rather than losing the streams
onSettingChange((id) => { if (id === "multiviewKeep" && !getSetting(id) && multiview.isMini) multiview.restore(); });

// the + on a stream card (mv-add.js): into MultiView, or out of it. none open yet: it starts as the bar
setMvAdd((channel) => {
  if (multiview.tiles.has(channel)) { multiview.removeChannel(channel); return; }
  if (multiview.isOpen) {
    if (multiview.tiles.size >= 9) showAppToast("MultiView is full (9 streams)");
    else multiview.addChannel(channel);
    return;
  }
  openMultiViewWith([channel], { layout: getSetting("multiviewLayout") === "grid" ? "grid" : "spotlight" });
  multiview.minimize();
});

// one stream opened from a page while the bar is up, or from the sidebar beside MultiView: it makes way, or you'd hear both. one click brings it back
function closeMultiviewBar() {
  if (!multiview.isMini && !multiview.isWindowed) return;
  const channels = [...multiview.tiles.keys()], audio = multiview.focusedChannel, layout = multiview._spotlight ? "spotlight" : "grid";
  multiview.close();
  showAppToast("MultiView closed", { ms: 8000, action: { label: "Reopen", run: () => openMultiViewWith(channels, { layout, audio }) } });
}

// auto-PiP on tab-out (opt-in via the settings toggle): when the window loses focus and something
// plays, pop into PiP; re-focusing closes it. uses Tauri's focus event (fires only for real OS focus
// changes, unlike 'blur'). guarded against typing / nothing playing
let _autoPipActive = false;
let _autoPipPendingTimer = null;

// true if the cursor is on a DIFFERENT monitor than the app window, tells "clicked something on my other screen" (don't PiP) from "alt-tabbed away here" (do PiP). fail-open: returns false if anything can't be resolved
async function cursorIsOnOtherMonitor() {
  try {
    const [cur, appMon, mons] = await Promise.all([
      cursorPosition(),
      currentMonitor(),
      availableMonitors().catch(() => []),
    ]);
    if (!cur || !appMon || !mons.length) return false;
    const inRect = (m) =>
      cur.x >= m.position.x && cur.x < m.position.x + m.size.width &&
      cur.y >= m.position.y && cur.y < m.position.y + m.size.height;
    const cursorMon = mons.find(inRect);
    if (!cursorMon) return false; // cursor off all screens: treat as same
    // compare by origin (monitors are uniquely placed on the virtual desktop)
    return cursorMon.position.x !== appMon.position.x ||
           cursorMon.position.y !== appMon.position.y;
  } catch {
    return false;
  }
}

appWindow.onFocusChanged(async ({ payload: focused }) => {
  // a phone has its own picture-in-picture (mobile.js); the desktop's pop-out window can't open there
  if (isAndroid) return;
  if (localStorage.getItem("autoPipOnBlur") !== "1") return;

  if (!focused) {
    if (_autoPipActive) return;
    // don't fire when the focus loss was us opening a PiP window (creating a Tauri window steals focus), else a manual pop-out cascades into popping out every tile
    if (multiview.isOpeningPip || playbackControls._openingPip) return;
    // skip if the user just clicked onto another monitor (vs genuinely switching away from the app on this screen)
    if (await cursorIsOnOtherMonitor()) return;

    // debounce: a real tab-out keeps focus away, but a screenshot overlay, toast, or quick click steals it only briefly. wait, and only PiP if focus hasn't returned. the re-focus branch clears this timer
    if (_autoPipPendingTimer) clearTimeout(_autoPipPendingTimer);
    _autoPipPendingTimer = setTimeout(async () => {
      _autoPipPendingTimer = null;
      // re-check guards at fire time (state may have changed during the wait)
      if (_autoPipActive) return;
      if (multiview.isOpeningPip || playbackControls._openingPip) return;
      if (multiview.isOpen) {
        if (multiview.focusedChannel) {
          await multiview.popOutToNativePip(multiview.focusedChannel);
          _autoPipActive = true;
        }
      } else if (session.playing) {
        try { await playbackControls.enterNativePip(); _autoPipActive = true; } catch {}
      }
    }, 600);
  } else {
    // focus came back. cancel a pending PiP (the blip was brief), and close any auto-PiP we did open
    if (_autoPipPendingTimer) { clearTimeout(_autoPipPendingTimer); _autoPipPendingTimer = null; }
    if (_autoPipActive) {
      _autoPipActive = false;
      if (!multiview.isOpen) { try { playbackControls.closePipAnyTier?.(); } catch {} }
    }
  }
});

// show the app version in the window title so the live build is visible at a glance (handy for verifying an update applied). getVersion() reads the version from tauri.conf.json
getVersion()
  .then((v) => {
    appWindow.setTitle(`Mosaic v${v}`);
    // the first start after an update: what changed (whats-new.js). a moment after boot, once the app has painted
    setTimeout(() => { maybeShowWhatsNew({ version: v, onClose: isAndroid ? null : maybeInviteToLoader }).catch(() => {}); }, 1500);
  })
  .catch(() => {}); // non-fatal: title just stays the static default
setInterval(maybeSaveVodProgress, 15_000);

const homeFeed = new HomeFeed({
  containerEl: document.getElementById("home-feed"),
  onOpenCategory: (game) => { document.getElementById("browse-tab")?.click(); browsePage.openGame(game); },
  onChannelSelect: (login, stream) => {
    channelInput.value = login;
    // Kick-sourced cards carry platform:"kick"; route those to the Kick watch path. checked on the STREAM so an already-rendered Kick card routes right after a toggle flip
    if ((stream && stream.platform === "kick") || isKick()) {
      watchKickChannel(login);
    } else {
      watchChannel(login, stream);
    }
  },
  // MultiView launcher (top of Home): live favorites come from the sidebar, which already tracks follows,
  // favorites and live status. wrapped in try: the sidebar is created after Home
  getLiveFavorites: () => { try { return sidebar.getLiveFavorites(); } catch { return []; } },
  getLiveFollowed: () => { try { return sidebar.getLiveFollowed(); } catch { return []; } },
  getLiveLogins: () => { try { return sidebar.getLiveLogins(); } catch { return new Set(); } },
  onOpenMultiView: (channels, opts) => openMultiViewWith(channels, opts),
  // "Continue where you left off": jump straight to the saved position (an explicit start offset, so
  // it wins over the resume-prompt logic) and keep recording its metadata
  onVodResume: (item) =>
    openVod(item.videoId, item.totalSecs, item.channelLogin, Math.floor(item.positionSecs), {
      title: item.title, channelName: item.channelName, channelLogin: item.channelLogin, thumbnailUrl: item.thumbnailUrl,
      createdAt: item.createdAt,
    }),
});

const browsePage = new BrowsePage({
  containerEl: document.getElementById("browse-page"),
  following: {
    loggedIn: () => sidebar.loggedIn,
    ready: () => sidebar.followedReady,
    list: () => sidebar.getFollowed(),
    menuItems: (ch, el) => sidebar.followedMenuItems(ch, el),
  },
  onChannelSelect: (login, stream) => {
    channelInput.value = login;
    // Kick-sourced cards carry platform:"kick"; route those to the Kick watch path. checked on the STREAM so an already-rendered Kick card routes right after a toggle flip
    if ((stream && stream.platform === "kick") || isKick()) {
      watchKickChannel(login);
    } else {
      watchChannel(login, stream);
    }
  },
});

// homeFeed and browsePage both toggle the same #video-frame visibility (only one of video/home/browse shows at a time), so browsePage.hide() must run BEFORE homeFeed.show(), else its "hide the video frame" would stomp the one that should stick
// Opens a VOD (Twitch or Kick), remembering its display metadata so progress saves can record it for
// Home's "Continue where you left off" row. Shared by the VODs page and that Home row.
function openVod(videoId, totalSeconds, broadcastLogin, startOffsetSeconds, meta) {
  session.vodMeta = meta ? { videoId: String(videoId), ...meta } : null;
  // Kick cards carry "kick:<uuid>" ids (kick_channel_videos in kick.rs), route those to the Kick VOD path; everything else is a Twitch archive id
  if (String(videoId).startsWith("kick:")) {
    watchKickVod(videoId, totalSeconds, startOffsetSeconds);
  } else {
    watchVod(videoId, totalSeconds, broadcastLogin, startOffsetSeconds);
  }
}

const vodsPage = new VodsPage({
  containerEl: document.getElementById("vods-page"),
  videoFrameEl: document.getElementById("video-frame"),
  onVodSelect: (videoId, totalSeconds, broadcastLogin, startOffsetSeconds, meta) =>
    openVod(videoId, totalSeconds, broadcastLogin, startOffsetSeconds, meta),
  // back to where the channel's videos were opened from (layout.js switchPage notes it): the stream you were
  // watching, or the page you were on (Home when there's nothing to go back to)
  onBack: () => {
    const to = session.vodsReturnTo;
    if (to === "player" && session.playing) { returnToFullStream(); return; }
    switchPage(["home", "browse", "videos"].includes(to) ? to : "home");
  },
});
// an offline channel shows its past broadcasts where the player would be, with its chat and info bar kept
// (Settings > Player > Offline channels; issue #5: the big "is offline" box took a whole player's room to
// say so). its own page, not the Videos page: that one counts as leaving the channel, which would stop
// "Play when the channel goes live" and hide the info bar
const offlineVods = new VodsPage({
  containerEl: document.getElementById("offline-view"),
  videoFrameEl: document.getElementById("video-frame"),
  onVodSelect: (videoId, totalSeconds, broadcastLogin, startOffsetSeconds, meta) =>
    openVod(videoId, totalSeconds, broadcastLogin, startOffsetSeconds, meta),
});
function showOfflineView(channel, kick) {
  if (isAndroid || getSetting("offlineView") === "message") return; // a phone keeps the note and the chat; its videos are on the ⋮ sheet
  if (session.pageVisible) return; // you went to a page while it was being looked up: it would open over that page
  document.getElementById("video-column").classList.add("offline-channel");
  offlineVods.show(channel, { kick, offline: true });
}
// Settings > Player > Past broadcasts under the player: a row of the channel's latest, between the player and its
// About (channel-about.js). not on an offline channel, whose page is its past broadcasts already
const vodRowCards = new VodsPage({
  containerEl: null,
  onVodSelect: (videoId, totalSeconds, broadcastLogin, startOffsetSeconds, meta) =>
    openVod(videoId, totalSeconds, broadcastLogin, startOffsetSeconds, meta),
});
const vodRowCache = new Map(); // login -> { at, vods }
setPastBroadcastsRow((login, stillCurrent) => {
  if (!getSetting("vodsUnderPlayer") || !login) return null;
  if (document.getElementById("video-column")?.classList.contains("offline-channel")) return null;
  const row = document.createElement("div");
  row.className = "about-vods";
  const head = document.createElement("div");
  head.className = "about-vods-head";
  const title = document.createElement("h2");
  title.className = "channel-about-title";
  title.textContent = "Past broadcasts";
  const all = document.createElement("button");
  all.type = "button";
  all.className = "videos-channel-all";
  all.textContent = "All videos";
  all.addEventListener("click", () => openChannelVideos(login));
  head.append(title, all);
  const grid = document.createElement("div");
  grid.className = "home-grid vods-grid about-vods-grid";
  row.append(head, grid);
  (async () => {
    let hit = vodRowCache.get(login);
    if (!hit || Date.now() - hit.at > 10 * 60_000) {
      try {
        const res = JSON.parse(await invoke("get_videos_for_login", { login, after: null }));
        hit = { at: Date.now(), vods: Array.isArray(res) ? res : res?.data || [] };
        vodRowCache.set(login, hit);
      } catch (err) {
        console.warn("[about] past broadcasts:", err);
        hit = { vods: [] };
      }
    }
    if (!stillCurrent() || !row.isConnected) return;
    const playing = session.vodMeta?.videoId;
    const [progress] = await Promise.all([invoke("get_all_vod_progress").catch(() => ({}))]);
    const vods = hit.vods.filter((v) => String(v.id) !== String(playing)).slice(0, 8);
    if (!vods.length) { row.dispatchEvent(new Event("empty")); return; } // channel-about.js takes it out
    for (const v of vods) grid.appendChild(vodRowCards._buildVodCard(v, progress?.[v.id]));
  })();
  return row;
});
function hideOfflineView() {
  document.getElementById("video-column").classList.remove("offline-channel");
  if (offlineVods.currentChannel) offlineVods.hide();
}

// the Videos tab: new past broadcasts from the channels you follow (videos-page.js)
const videosPage = new VideosPage({
  containerEl: document.getElementById("videos-page"),
  videoFrameEl: document.getElementById("video-frame"),
  getFollowed: () => (isKick() ? [] : sidebar.followed || []),
  getFavorites: () => sidebar.getFavorites?.() || [],
  followedReady: () => Boolean(sidebar.followedReady) || !sidebar.loggedIn,
  onVodSelect: (videoId, totalSeconds, broadcastLogin, startOffsetSeconds, meta) =>
    openVod(videoId, totalSeconds, broadcastLogin, startOffsetSeconds, meta),
  onOpenChannel: (login) => openChannelVideos(login),
  getContinue: async (rerender) => {
    await homeFeed._loadContinue();
    const items = homeFeed.continueItems;
    return {
      section: items.length ? homeFeed.buildContinueSection(rerender) : null,
      key: items.map((i) => `${i.videoId}@${i.positionSecs}`).join(),
    };
  },
});
// a channel's own past broadcasts page: the sidebar's Videos button, the Videos tab's "All videos"
function openChannelVideos(login) {
  session.vodsChannel = login;
  session.vodsChannelIsKick = false;
  // already on the Videos page (another channel's): switchPage would see nothing to switch
  if (session.lastActivePage === "vods" && session.pageVisible) vodsPage.show(login, { kick: false });
  else switchPage("vods");
}
browsePage.hide();
videosPage.hide();
// hand the extracted modules the collaborators they can't import without a cycle. must run AFTER the page objects above exist (const TDZ) and before any click handler fires
initLayout({
  homeFeed,
  browsePage,
  vodsPage,
  videosPage,
  // a VOD plays as "vod:<id>": the pill names its channel instead (it read "Now watching: vod:2968…")
  getCurrentChannel: () => {
    const c = playbackControls.currentChannel || "";
    if (!/^[a-z]*vod:/i.test(c)) return c;
    return session.vodMeta?.channelName || session.vodMeta?.channelLogin || "a VOD";
  },
  // Settings > Player > When you leave the player: the corner player, keep playing as is, or stop (issue #5)
  miniPlayerOn: () => {
    const mode = getSetting("leavePlayer");
    if (mode === "stop") stopPlayback({ returnToPage: false });
    else if (mode !== "keep") activateMiniPlayer();
  },
  miniPlayerOff: () => deactivateMiniPlayer(),
  offlineViewOff: () => hideOfflineView(),
});
restoreLayout(); // Settings > Player > Remember my layout (off by default)
// ---- recently watched channels (command palette "Recent") ----
// a Twitch login or Kick slug: what Recent keeps (an older version saved whatever was typed, links included)
const RECENT_LOGIN_RE = /^[a-z0-9_-]{1,25}$/;
function readRecentChannels() {
  try {
    const list = JSON.parse(localStorage.getItem("recentChannels") || "[]");
    return Array.isArray(list) ? list.filter((r) => r && RECENT_LOGIN_RE.test(String(r.login))) : [];
  } catch { return []; }
}
function rememberRecentChannel(login, stream) {
  try {
    const l = String(login).toLowerCase();
    if (!RECENT_LOGIN_RE.test(l)) return;
    const list = readRecentChannels().filter((r) => r.login !== l);
    list.unshift({ login: l, name: (stream && (stream.user_name || stream.display_name)) || login, at: Date.now() });
    localStorage.setItem("recentChannels", JSON.stringify(list.slice(0, 8)));
  } catch { /* ignore */ }
}

// ---- Command palette (Ctrl+K, command-palette.js) ----
function paletteWatch(login) {
  channelInput.value = login;
  if (isKick()) watchKickChannel(login); else watchChannel(login);
}
// actions offered depend on what's playing: stream actions only while something is on
function paletteActions() {
  const out = [];
  const add = (title, sub, run, extra = {}) => out.push({ title, sub, run, ...extra });
  const playing = !!session.playing;
  const cur = String(playbackControls.currentChannel || "");
  const isVod = cur.startsWith("vod:");
  const channel = isVod ? "" : cur;
  const kick = !!playbackControls._isKickSession;
  if (playing) {
    add("Toggle theater mode", "Current stream", () => toggleTheaterModeAndResync(), { keys: ["T"], suggested: true });
    add("Fullscreen", "Current stream", () => toggleFullscreen(), { keys: ["F"] });
    add("Mute / unmute", "Current stream", () => playbackControls.toggleMute(), { keys: ["M"] });
    if (sleepMode() != null) add(`Turn off the sleep timer (${sleepLabel()})`, "Sleep timer", () => setSleepTimer("off"), { suggested: true });
    for (const m of [15, 30, 60, 90]) add(`Sleep timer: stop in ${m} minutes`, "Sleep timer", () => setSleepTimer(m));
    if (isVod) add("Sleep timer: stop when this VOD ends", "Sleep timer", () => setSleepTimer("end"));
    add("Pop out player", "Current stream", () => playbackControls.togglePip());
    if (!kick) {
      if (playbackControls.currentQuality === "audio_only") add("Back to video (Auto)", "Quality", () => playbackControls.selectQuality("auto"), { suggested: true });
      else add("Switch to Audio only", "Quality", () => playbackControls.selectQuality("audio_only"), { suggested: true });
      for (const q of playbackControls.cachedQualities || []) {
        if (q !== "audio_only") add(`Set quality: ${q === "best" ? "Source" : q}`, "Quality", () => playbackControls.selectQuality(q));
      }
      add("Set quality: Auto", "Quality", () => playbackControls.selectQuality("auto"));
    }
    if (currentVodForDownload()) add("Download this VOD", "VOD", () => openDownloadDialog(currentVodForDownload()));
    if (currentTwitchVod()) add("Bookmark this moment", "VOD", () => addBookmarkNow(), { keys: ["B"] });
    if (playbackControls.isVod) {
      for (const sp of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
        add(sp === 1 ? "Playback speed: Normal" : `Playback speed: ${sp}×`, "VOD", () => playbackControls.setVodSpeed(sp), { keys: sp === 1 ? [] : undefined });
      }
    }
    if (!playbackControls.isVod && !kick) {
      add("Create a clip", "Current stream", () => toggleClipPanel(document.getElementById("clip-btn")), { keys: ["Alt", "X"], suggested: true });
      if (liveToSave()) add("Save the last 2 minutes to your PC", "Current stream", () => saveRecent(liveToSave(), 120), { keys: ["Alt", "S"], suggested: true });
    }
    add("Identify song (Track ID)", "Current stream", () => trackId.identify());
    const f = currentChannelFollowState();
    if (f) add(`${f.followed ? "Unfollow" : "Follow"} ${f.channel}`, "Current channel", () => toggleCurrentFollow(), { suggested: !f.followed });
    if (channel && !kick) {
      add(`Add ${channel} to MultiView`, "MultiView", () => {
        if (multiview.isOpen) multiview.addChannel(channel); else openMultiViewWith([channel], { audio: channel });
      }, { suggested: true });
      add("Copy stream link", "Current stream", () => {
        navigator.clipboard.writeText(`https://twitch.tv/${channel}`).then(() => setStatus("Stream link copied")).catch(() => {});
      });
      add(`Past broadcasts of ${channel}`, "Navigation", () => document.getElementById("channel-info-videos-btn")?.click(), { nav: true });
      add(`Clips of ${channel}`, "Navigation", () => {
        session.vodsChannel = channel;
        session.vodsChannelIsKick = false;
        vodsPage.openNextOn = "clips"; // opens on the Clips tab
        document.getElementById("channel-info-videos-btn")?.click();
      }, { nav: true });
    }
    if (session.pageVisible) add("Back to stream", "Navigation", () => backToStreamBtn.click(), { nav: true, suggested: true });
    add("Stop watching", "Current stream", () => stopPlayback({ returnToPage: true, goHome: true }));
  }
  add("Go to Home", "Navigation", () => document.getElementById("home-tab")?.click(), { nav: true, suggested: !playing });
  add("Go to Browse", "Navigation", () => document.getElementById("browse-tab")?.click(), { nav: true, suggested: !playing });
  add("Go to Videos", "Navigation", () => document.getElementById("videos-tab")?.click(), { nav: true });
  add("Open MultiView", "Navigation", () => document.getElementById("multiview-tab")?.click(), { nav: true });
  add("Open whispers", "Navigation", () => openWhispers(), { nav: true });
  add("Open settings", "Navigation", () => openSettingsPanel(), { nav: true, keys: ["Ctrl", ","], suggested: !playing });
  add("Watch stats", "Navigation", () => showWatchStats(), { nav: true });
  add("Drops", "Navigation", () => openDropsHub(), { nav: true });
  add("VOD bookmarks", "Navigation", () => openBookmarksList(), { nav: true });
  add("Check for updates", "App", () => checkForUpdatesNow().then((m) => setStatus(m)).catch(() => {}));
  // dev build only (npm run tauri dev): try raids and lurk mode without waiting for a streamer to raid
  if (import.meta.env.DEV && playing) {
    add("Dev: simulate a raid in 1 minute", "Dev", () => {
      const cur = String(session.intendedChannel || "").toLowerCase();
      const to = (sidebar.followed || []).find((c) => c.live && String(c.login).toLowerCase() !== cur);
      if (!to) { setStatus("Dev: no other live followed channel to raid to."); return; }
      setStatus(`Dev: ${cur} will raid ${to.name || to.login} in 1 minute.`);
      setTimeout(() => handleRaid({ to_login: to.login, to_name: to.name || to.login, viewers: 1234 }), 60_000);
    });
  }
  add("What's new", "App", () => openWhatsNew());
  if (!isAndroid) {
    add("Full screen window", "App", () => toggleWindowFullscreen(), { keys: ["F11"] });
    add("Keyboard shortcuts", "App", () => openShortcuts(), { keys: ["?"] });
    add("Welcome tour", "App", () => openTourMenu());
  }
  return out;
}
initCommandPalette({
  getFollowed: () => (sidebar.followed || []).map((c) => ({
    login: String(c.login || "").toLowerCase(), name: c.name || c.login, live: !!c.live, viewers: c.viewers,
    game: c.game || "", avatar: c.avatar || "", favorite: !!sidebar._isFavorite?.(c.login),
  })),
  getRecent: () => readRecentChannels(),
  watch: paletteWatch,
  // what's typed, as a channel name or a pasted link (the Watch box's rules)
  typed: (raw) => {
    const p = parseChannelInput(raw, isKick() ? "kick" : "twitch");
    if (!p) return null;
    return {
      login: p.channel || "", link: /[/.]/.test(raw),
      title: p.vod ? `Open video ${p.vod}` : `Watch ${p.channel}`,
      sub: p.vod ? "Twitch video" : p.platform === "kick" ? "Kick channel" : "Twitch channel",
      run: () => { channelInput.value = raw; watchFromInput(); },
    };
  },
  searchCategories: async (q) => JSON.parse(await feedInvoke("search_categories", { query: q })),
  openCategory: (game) => { document.getElementById("browse-tab")?.click(); browsePage.openGame(game); },
  getContinue: () => homeFeed.continueItems || [],
  resumeVod: (item) => homeFeed.onVodResume(item),
  getActions: paletteActions,
  getSettingsIndex: () => getSettingsIndex(),
  openSetting: (section, title) => openSettingsPanel(section, title),
});

// Settings > App > Browser right-click menu (off by default): the embedded browser's own context menu,
// everywhere (video: loop / save frame / picture in picture; text boxes: cut / copy / paste / inspect).
// Mosaic's own right-click menus (chat messages, channel cards, ...) are unaffected: they still run and show
// themselves. keyboard shortcuts (Ctrl+C / V / X / A, Win+. for emoji) keep working in text boxes
// the chat box is the exception while Spell check is on: that menu is where spelling suggestions appear
document.addEventListener("contextmenu", (e) => {
  if (getSetting("videoContextMenu")) return;
  if (getSetting("chatSpellcheck") && e.target?.id === "chat-input") return;
  e.preventDefault();
}, true);

// Settings > App > Developer tools (off by default): release builds start with them switched off in Rust
// (app_extras::set_devtools_enabled); this turns them on only when asked. dev builds always have them
invoke("set_devtools_enabled", { on: !!getSetting("devTools") }).catch(() => {});
onSettingChange((id, value) => {
  if (id === "devTools") invoke("set_devtools_enabled", { on: !!value }).catch(() => {});
});
// Ctrl+Shift+I / F12: Rust opens them only while the setting is on (app_extras::open_devtools)
document.addEventListener("keydown", (e) => {
  const combo = e.key === "F12" || (e.ctrlKey && e.shiftKey && !e.altKey && e.code === "KeyI");
  if (!combo || !getSetting("devTools")) return;
  e.preventDefault();
  invoke("open_devtools").catch(() => {});
});

// VOD downloads (vod-downloads.js / downloads.rs): the player bar button and the palette action
function currentVodForDownload() {
  const cur = String(playbackControls.currentChannel || "");
  if (!cur.startsWith("vod:") || playbackControls._isKickSession) return null;
  const videoId = cur.slice(4);
  const meta = session.vodMeta && session.vodMeta.videoId === videoId ? session.vodMeta : {};
  return {
    videoId, title: meta.title || "", channel: meta.channelName || meta.channelLogin || "", createdAt: meta.createdAt || "",
    durationSecs: playbackControls.vodTotalSeconds || 0, currentSecs: playbackControls.videoEl.currentTime || 0,
  };
}
document.getElementById("vod-download-btn")?.addEventListener("click", () => {
  const vod = currentVodForDownload();
  if (vod) openDownloadDialog(vod);
});

// watch stats (watch-stats.js): the main player credits whatever is actually playing (not paused)
startWatchTracking(() => {
  if (!session.playing || playbackControls.videoEl.paused) return null;
  const cur = String(playbackControls.currentChannel || "");
  if (!cur) return null;
  if (cur.startsWith("vod:")) {
    const m = session.vodMeta;
    return m && m.channelLogin ? { login: m.channelLogin, name: m.channelName || m.channelLogin, kind: "vod" } : null;
  }
  const f = (sidebar.followed || []).find((c) => String(c.login || "").toLowerCase() === cur.toLowerCase());
  return { login: cur, name: (f && f.name) || chat.channelDisplayName || cur, kind: "live" };
});
// the command palette and Settings > App > Watch stats open the Points & Drops panel on its Watch stats tab
function showWatchStats() { openPointsPanel("stats"); }
// drops hub (drops-hub.js): the header's Drops tab, the command palette and the Points & Drops popup
document.getElementById("drops-tab")?.addEventListener("click", () => openDropsHub());
configureDropsHub({
  openCategory: (game) => { document.getElementById("browse-tab")?.click(); browsePage.openGame(game); },
  openUrl: (url) => openUrl(url).catch(() => {}),
});

// VOD bookmarks (vod-bookmarks.js): the current Twitch VOD, and opening one at a bookmark
function currentTwitchVod() {
  const cur = String(playbackControls.currentChannel || "");
  if (!cur.startsWith("vod:") || playbackControls._isKickSession) return null;
  const videoId = cur.slice(4);
  const m = session.vodMeta && session.vodMeta.videoId === videoId ? session.vodMeta : {};
  return {
    videoId, title: m.title || "", channelLogin: m.channelLogin || "", channelName: m.channelName || m.channelLogin || "",
    createdAt: m.createdAt || "", thumbnail: m.thumbnailUrl || "", totalSeconds: playbackControls.vodTotalSeconds || 0,
  };
}
initVodBookmarks({
  pc: playbackControls,
  getVod: currentTwitchVod,
  openVod: (meta, seconds) => {
    const cur = currentTwitchVod();
    if (cur && cur.videoId === meta.videoId) { playbackControls.videoEl.currentTime = seconds; return; }
    openVod(meta.videoId, meta.totalSeconds || 0, meta.channelLogin, seconds, {
      title: meta.title, channelName: meta.channelName, channelLogin: meta.channelLogin, thumbnailUrl: meta.thumbnail, createdAt: meta.createdAt,
    });
  },
});

// Settings > Player > Ambient glow (ambient-glow.js): a glow around the video from its colors
initAmbientGlow({ video: playbackControls.videoEl, host: document.getElementById("video-column"), isPlaying: () => !!session.playing });

// Settings > Player > Normalize volume (audio-normalizer.js); the pop-out has its own (pip.js)
initAudioNormalizer(playbackControls.videoEl);

// Settings > Player > Built-in stream loader (native_live.rs)
const applyBuiltinLoader = () => invoke("live_source", { enabled: !!getSetting("builtinLoader") }).catch(() => {});
applyBuiltinLoader();
onSettingChange((id) => { if (id === "builtinLoader") applyBuiltinLoader(); });

// right-click menu on the player: Stats for nerds, Copy link, Pop out (player-stats.js)
function playerLink() {
  const cur = String(playbackControls.currentChannel || "");
  if (!cur) return null;
  if (cur.startsWith("vod:")) {
    if (playbackControls._isKickSession) return null;
    const t = Math.floor(playbackControls.videoEl.currentTime || 0);
    const stamp = `${Math.floor(t / 3600)}h${Math.floor((t % 3600) / 60)}m${t % 60}s`;
    return `https://www.twitch.tv/videos/${cur.slice(4)}?t=${stamp}`;
  }
  return playbackControls._isKickSession ? `https://kick.com/${cur}` : `https://www.twitch.tv/${cur}`;
}
initPlayerMenu(document.getElementById("video-region"), {
  host: document.getElementById("video-region"),
  isPlaying: () => !!session.playing,
  stats: () => ({ ...playbackControls.nerdStats(), normReduction: normalizerReduction() }),
  copyLink: playerLink,
  linkHint: () => {
    const cur = String(playbackControls.currentChannel || "");
    if (!cur.startsWith("vod:")) return "";
    const t = Math.floor(playbackControls.videoEl.currentTime || 0);
    return `at ${Math.floor(t / 3600) ? `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}` : Math.floor((t % 3600) / 60)}:${String(t % 60).padStart(2, "0")}`;
  },
  popOut: () => playbackControls.togglePip(),
});

// emote cards on hover (emote-card.js), for every emote in the app
initEmoteCards();

// Settings > Chat > Chat overlay: chat over the video in theater mode / fullscreen (chat-overlay.js)
initChatOverlay({
  app: document.getElementById("app"), chatBody: chat.container, host: document.getElementById("video-region"),
  video: playbackControls.videoEl,
  // Settings > Chat > Type in the overlay: the real chat box moves into the overlay while it's active
  composer: document.getElementById("chat-input-wrapper"),
  // the chat column comes back (0.2s animation) when the overlay turns off, and the chat box moves home:
  // re-measure it now and once the animation is done, so it's sized for the real width
  onChange: (on) => {
    if (on) return;
    requestAnimationFrame(() => chat._autosizeChatInput?.());
    setTimeout(() => chat._autosizeChatInput?.(), 320);
  },
});


// ---- Settings (settings.js / settings-panel.js) ----
applyAppearance(); // chat font size, emote size, timestamps
// settings that apply live the moment they change (the rest are read where they act)
// a VOD's copyright-muted ranges (get_vod_muted_segments): seek-bar markers and Skip muted sections.
// mutedSegmentsVideo is the VOD they were loaded for, so a setting switched on mid-VOD knows whether to fetch
let mutedSegmentsVideo = null;
function loadMutedSegments(videoId, totalSecs) {
  invoke("get_vod_muted_segments", { videoId })
    .then((raw) => {
      if (playbackControls.currentChannel !== `vod:${videoId}`) return; // moved on to something else meanwhile
      mutedSegmentsVideo = videoId;
      playbackControls.renderMutedSegments(JSON.parse(raw), totalSecs);
    })
    .catch((err) => console.warn("Failed to load muted segments:", err));
}
// either muted-segment setting changed while a Twitch VOD plays: redraw from what's loaded, or load it now
onSettingChange((id, v) => {
  if (id !== "mutedSegments" && id !== "skipMutedSegments") return;
  const ch = playbackControls.currentChannel || "";
  if (!playbackControls.active || !playbackControls.isVod || playbackControls._isKickSession || !ch.startsWith("vod:")) return;
  const videoId = ch.slice(4);
  if (mutedSegmentsVideo === videoId) playbackControls.renderMutedSegments(playbackControls._mutedSegments, playbackControls.vodTotalSeconds);
  else if (id === "mutedSegments" ? v : mutedSkipMode(v) !== "off") loadMutedSegments(videoId, playbackControls.vodTotalSeconds);
});

onSettingChange((id, v) => {
  switch (id) {
    case "lowLatency":
      session.lowLatency = !!v;
      playbackControls.lowLatency = !!v;
      break;
    case "closeToTray":
      invoke("set_close_to_tray", { enabled: !!v }).catch(() => {});
      break;
    case "autoClaimDrops":
      if (v) startDropsAutoClaim(); else stopDropsAutoClaim();
      break;
    case "pinnedBanner":
      chat._renderPin?.(chat._lastPins || []);
      break;
    case "predictionsPolls":
      chat._leRender?.("pred");
      chat._leRender?.("poll");
      break;
    case "hypeGiftBanners":
      if (v) { if (chat._hype) chat._renderHype?.(false); }
      else {
        for (const bid of ["hype-train-banner", "gift-sub-banner"]) {
          const el = document.getElementById(bid);
          if (el) el.style.display = "none";
        }
      }
      break;
    case "homeLauncher":
      homeFeed._refreshLauncher?.();
      break;
    case "homeContinueRow":
      if (homeFeed.loaded) homeFeed.render();
      break;
    case "homeRecommendedRow":
    case "homeCategoryRows":
    case "homeFollowedOnly":
      if (homeFeed.loaded) homeFeed.refresh(); // turning it off has to fetch the recommended streams again
      break;
    case "liveChannelsSource":
    case "sidebarCategories":
      // these need the account linked: offer it (top channels until then)
      if (v !== "top" && v !== "off" && !isKick() && accountLinked() === false) { closeSettingsPanel(); linkAccount(); }
      if (id === "sidebarCategories") sidebar.refreshCategories(true);
      else sidebar.refreshTopLive();
      break;
    case "liveChannelsCount":
      sidebar.refreshTopLive?.();
      break;
    case "vodsUnderPlayer":
      redrawChannelAbout();
      break;
    case "sidebarVideosBtn":
      sidebar.renderFollowed?.(); // the rows carry the button, so they're rebuilt
      break;
    case "showOfflineFollowed":
    case "followedShown":
    case "followedSort":
    case "favoritesOrder":
      sidebar.renderFollowed?.();
      break;
    case "autostart":
      // Windows keeps one startup entry for every copy of Mosaic. a dev build can't open by itself, so it must
      // never put itself in there: that left a cmd window and no Mosaic when the PC started
      if (import.meta.env.DEV) {
        if (v) {
          setSetting("autostart", false);
          showAppToast("The dev build can't start with your computer. Turn this on in the installed Mosaic.", { error: true, ms: 7000 });
        }
        break;
      }
      invoke(v ? "plugin:autostart|enable" : "plugin:autostart|disable").catch((err) => {
        console.warn("[settings] autostart:", err);
        setStatus("Couldn't change the startup setting");
      });
      break;
    case "uiZoom":
      applyZoom();
      break;
  }
});

// Settings > App > Interface zoom (the webview's own zoom, like a browser's)
function applyZoom() {
  const z = Number(getSetting("uiZoom")) || 1;
  getCurrentWebview().setZoom(z).catch((err) => console.warn("[settings] zoom:", err));
}
applyZoom();

// Settings > App > Start with your computer: show the OS's real state (it can be changed outside Mosaic),
// and on a startup launch with "start minimized" on, go straight to the tray
(async () => {
  try {
    if (!import.meta.env.DEV) {
      const enabled = await invoke("plugin:autostart|is_enabled");
      if (!!enabled !== !!getSetting("autostart")) setSetting("autostart", !!enabled);
      // written again each time, so an entry that points at another copy (a dev build did that) is put right
      else if (enabled) await invoke("plugin:autostart|enable");
    }
  } catch { /* plugin unavailable: leave the setting as is */ }
  try {
    if (getSetting("startMinimized") && await invoke("launched_at_startup")) {
      await getCurrentWindow().hide();
      // in the tray the page stops drawing, as when closing to it (main.rs); restoring turns it back on
      invoke("set_page_visible", { visible: false }).catch(() => {});
    }
  } catch (err) { console.warn("[settings] start minimized:", err); }
})();
// the bell in the header: Twitch's own notifications (notifications-panel.js)
initNotificationsPanel({
  watchChannel: (login) => { channelInput.value = login; if (isKick()) setPlatform("twitch"); watchChannel(login); },
  openVod: (id, length, login) => openVod(id, length || 0, login || ""),
  connectTwitch: (done) => openPinAuthModal(() => { if (chat.roomId) chat._startPinPoll(chat.roomId); done?.(); }),
});
// the crown in the header: Amazon Luna benefits (luna-panel.js)
initLunaPanel({
  connectTwitch: (done) => openPinAuthModal(() => { if (chat.roomId) chat._startPinPoll(chat.roomId); done?.(); }),
});
// the panel links to the editors that already exist rather than duplicating them
configureSettingsPanel({
  exportBackup, importBackup, checkForUpdatesNow,
  openWatchStats: () => showWatchStats(),
  openDrops: () => openDropsHub(),
  signOut: () => auth.logout(),
  openWhatsNew: () => openWhatsNew(),
  sendLoaderFeedback,
  openWelcome: () => openTourMenu(),
  openShortcuts: () => openShortcuts(),
  openChatFilter: () => openChatFilterModal(() => chat.reloadChatFilter()),
  openHiddenChannels: () => openHiddenChannelsModal(),
  openTwitchConnection: () => openPinAuthModal(() => { if (chat.roomId) chat._startPinPoll(chat.roomId); }),
  openPreloadPicker: () => openPreloadPicker(),
});
// "Drops aren't counting" bar: its button opens the same Twitch connection editor
configureDropsBanner({
  openTwitchConnection: (opts, onDone) => openPinAuthModal(() => { onDone?.(); if (chat.roomId) chat._startPinPoll(chat.roomId); }, opts),
});
document.getElementById("settings-open-btn")?.addEventListener("click", () => openSettingsPanel());
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === ",") { e.preventDefault(); openSettingsPanel(); }
});

initChannelInfoBar({
  watchChannel, switchPage, setStatus,
  // in-app Twitch follow (channel info bar): state from the sidebar's followed list; after a change,
  // refresh the sidebar so the channel appears in / leaves Followed (short delay: Twitch's follow list
  // takes a moment to catch up)
  isTwitchFollowed: (login) => {
    const l = String(login || "").toLowerCase();
    return (sidebar.followed || []).some((ch) => String(ch.login || "").toLowerCase() === l);
  },
  onTwitchFollowChanged: () => setTimeout(() => sidebar.refreshFollowed().catch?.(() => {}), 2500),
});
// the Subscribe button's "you and this channel" panel (Twitch): subscription, follow age, your stats
initChannelYou({
  button: document.getElementById("channel-info-subscribe-btn"),
  loggedIn: () => !!(currentLogin && currentLogin.login),
  connectTwitch: (done) => openPinAuthModal(() => { if (chat.roomId) chat._startPinPoll(chat.roomId); done?.(); }),
  // "your sub ends in 2 days": one line in the channel's chat (channel-you.js)
  chatChannel: () => (chat.channel ? String(chat.channel).toLowerCase() : null),
  chatNotice: (text) => chat.systemLine(text),
});

vodsPage.hide();
// reopen whatever was playing, but ONLY across an F5/reload, never a genuine launch.
// take_is_fresh_launch is true once per process, so a reload resumes while a cold start lands on
// Home. show Home first so boot never blocks on the backend; a reload swaps the stream in after
homeFeed.setLoginGate(loginSettled);
// Settings > App > Tabs: the header's tabs you've turned off are hidden; Home is always there
const TAB_SETTINGS = { showBrowseTab: "browse-tab", showVideosTab: "videos-tab", showMultiViewTab: "multiview-tab", showDropsTab: "drops-tab" };
function applyTabs() {
  for (const [id, el] of Object.entries(TAB_SETTINGS)) document.getElementById(el)?.classList.toggle("tab-off", !getSetting(id));
}
applyTabs();

// the search box sits centred in the header, but on a narrow window the centre is under the tabs (at 1100px it
// covered MultiView and Drops). this keeps it in the gap between the tabs and the buttons at the right: centred when
// it fits there, otherwise just right of the tabs and as wide as the gap allows (120px at least). narrower still, the
// brand's name and the tabs' padding give way first (header-tight), then the brand mark (header-tighter), then the box
// itself, for a search button that opens the command palette (header-cramped)
function fitHeaderLauncher() {
  const header = document.querySelector("header");
  const launcher = header?.querySelector(".channel-launcher");
  const nav = header?.querySelector(".nav-tabs");
  if (!launcher || !nav) return;
  const acts = header.querySelector(".titlebar-action-buttons");
  // "Now watching" sits between the tabs and the box: it gets the room there is (its play icon at least), and the
  // name shortens to fit. it used to run on underneath the box
  const pill = header.querySelector("#back-to-stream-btn");
  const pillOn = !!pill && pill.style.display !== "none";
  const fitPill = () => {
    if (!pillOn) return;
    const end = launcher.offsetWidth ? launcher.getBoundingClientRect().left : acts.getBoundingClientRect().left;
    const room = Math.floor(end - nav.getBoundingClientRect().right - 18 - 12);
    pill.style.maxWidth = `${Math.max(38, Math.min(240, room))}px`;
    pill.classList.toggle("name-only", room < 225); // just the channel, without "Now watching:"
    pill.classList.toggle("icon-only", room < 90);
  };
  const place = () => {
    launcher.style.left = launcher.style.width = launcher.style.transform = launcher.style.maxWidth = launcher.style.right = launcher.style.minWidth = "";
    const hr = header.getBoundingClientRect();
    if (!hr.width) return true;
    const from = nav.getBoundingClientRect().right - hr.left + 16 + (pillOn ? 52 : 0);
    const to = (acts && acts.offsetWidth ? acts.getBoundingClientRect().left : hr.right - 160) - hr.left - 16;
    const w = 280; // at rest. it's wider while the search is open (styles.css), around the same middle
    const centred = hr.width / 2 - w / 2;
    if (centred >= from && centred + w <= to) return true;
    const room = to - from;
    if (room < (pillOn ? 160 : 120)) return false;
    const width = Math.min(280, room);
    Object.assign(launcher.style, { left: `${from + (room - width) / 2}px`, right: "auto", transform: "none", width: `${width}px`, maxWidth: "none", minWidth: "0" });
    return true;
  };
  // each step gives a little more room; the last one swaps the box for the button
  const steps = ["header-tight", "header-tighter", "header-cramped"];
  header.classList.remove(...steps);
  if (place()) return fitPill();
  for (const step of steps) {
    header.classList.add(step);
    if (step === "header-cramped" || place()) return fitPill();
  }
}
{
  let raf = 0;
  const refit = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fitHeaderLauncher); };
  window.addEventListener("resize", refit);
  // the tabs and the buttons change width too (a tab hidden, the Update button showing, logging in)
  if ("ResizeObserver" in window) {
    const ro = new ResizeObserver(refit);
    for (const el of [document.querySelector(".nav-tabs"), document.querySelector(".titlebar-action-buttons"), document.getElementById("back-to-stream-btn")]) if (el) ro.observe(el);
  }
  document.fonts?.ready.then(refit);
  refit();
  document.getElementById("header-search-btn")?.addEventListener("click", () => openCommandPalette());
}

// the header tabs' tooltips: quicker than the system's own (which waits most of a second), and answering at once
// when you move from one tab to the next. each tab's title becomes its tip
{
  const tip = document.createElement("div");
  tip.className = "nav-tip";
  tip.setAttribute("role", "tooltip");
  document.body.appendChild(tip);
  let timer = null;
  let shownAt = 0;
  const hide = () => {
    clearTimeout(timer);
    if (tip.classList.contains("show")) shownAt = Date.now();
    tip.classList.remove("show");
  };
  for (const tab of document.querySelectorAll(".nav-tabs .nav-tab")) {
    const text = tab.getAttribute("title");
    if (!text) continue;
    tab.removeAttribute("title");
    tab.setAttribute("aria-description", text);
    tab.addEventListener("pointerenter", () => {
      clearTimeout(timer);
      const show = () => {
        const r = tab.getBoundingClientRect();
        if (!r.width) return;
        tip.textContent = text;
        const w = tip.offsetWidth;
        const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
        tip.style.left = `${left}px`;
        tip.style.top = `${r.bottom + 8}px`;
        tip.classList.add("show");
      };
      // moving along the bar: straight away; otherwise a short pause, so passing over it doesn't flash tips
      timer = setTimeout(show, tip.classList.contains("show") || Date.now() - shownAt < 400 ? 0 : 250);
    });
    tab.addEventListener("pointerleave", hide);
    tab.addEventListener("pointerdown", hide);
  }
}

initCardSize(); // Settings > Appearance > Card size

onSettingChange((id) => {
  if (!(id in TAB_SETTINGS)) return;
  applyTabs();
  // turned off the tab you're on: back to Home
  const page = { showBrowseTab: "browse", showVideosTab: "videos" }[id];
  if (page && !getSetting(id) && session.lastActivePage === page && session.pageVisible) switchPage("home");
});
// Settings > App > Tabs > Open on (a tab that's turned off opens Home instead)
{
  const start = getSetting("startTab");
  const ok = (start === "browse" && getSetting("showBrowseTab")) || (start === "videos" && getSetting("showVideosTab"));
  if (ok) switchPage(start); else homeFeed.show();
}
(async () => {
  try {
    const freshLaunch = await invoke("take_is_fresh_launch");
    if (freshLaunch) return; // cold start: stay on Home
    // reload: replay the remembered session. it hides Home itself on success; if there's nothing to restore, Home just stays put
    restoreSession({ watchChannel, watchKickChannel, watchVod, watchKickVod });
  } catch (err) {
    console.warn("[main] fresh-launch check failed, staying on Home:", err);
  }
})();

// tracks whichever of {home, browse} was last shown, so the error and Stop paths restore the right one instead of always jumping to home. starts "home" to match the homeFeed.show() above

// whether Home/Browse is on screen now vs the video. watchChannel() hides both pages directly (not
// via switchPage) when playback starts, and the video keeps playing in the background while browsing.
// session.lastActivePage alone can't say which page is visible (it stays "home" while watching),
// which is why a second click on the already-"active" tab used to no-op

// clicked while its page is showing: back to the top, and in Browse from a category to the front page. only for
// your own clicks: what opens a category from elsewhere "clicks" the tab first
const onPage = (page) => session.pageVisible && session.lastActivePage === page;
homeTab.addEventListener("click", (e) => { if (e.isTrusted && onPage("home")) homeFeed.toTop(); else switchPage("home"); });
browseTab.addEventListener("click", (e) => { if (e.isTrusted && onPage("browse")) browsePage.toFront(); else switchPage("browse"); });
document.getElementById("videos-tab")?.addEventListener("click", () => switchPage("videos"));
document.getElementById("videos-tab")?.addEventListener("pointerenter", () => videosPage.warm());

function returnToFullStream() {
  if (!session.playing) return;
  // leaving the mini-player: restore the frame to full view. deactivate first so its floating
  // inline styles are cleared before the pages' hide() restores normal visibility.
  deactivateMiniPlayer();
  resetMiniPlayerDismissal(); // available again next time they navigate away
  // homeFeed.hide()/browsePage.hide() each restore #video-frame visibility as a side effect, so no need to touch it here. both are no-ops if that page wasn't showing
  homeFeed.hide();
  browsePage.hide();
  videosPage.hide();
  hideOfflineView();
  vodsPage.hide();
  session.pageVisible = false;
  // restore theater mode (switchPage turned it off on the way out) now the video is back and the sidebar collapse is worth it again
  theaterOnWatch(); // Auto theater mode, or theater as you last had it (Remember my layout)
  updateBackToStreamBtn();
  resyncChannelInfoBarVisibility();
}
backToStreamBtn.addEventListener("click", returnToFullStream);
initMiniPlayer({ expandToStream: returnToFullStream, stop: () => stopPlayback({ returnToPage: false }) });

// latest Twitch login info (set on login), so views created lazily, like the MultiView chat, can be marked logged-in when they open
let currentLogin = null;
const auth = new TwitchAuth({
  loginBtn,
  userMenuEl:      document.getElementById("user-menu"),
  userMenuSignout: document.getElementById("user-menu-signout"),
  statusCallback: (login, userId, displayName) => {
    // signed out (auth.logout calls this with nulls). this used to run the LOGIN steps with a null account:
    // the chat box stayed enabled ("Failed to send"), the clip button stayed live, the sidebar kept the old
    // followed list, and the whisper connection was started again
    if (!login) {
      currentLogin = null;
      chat.setLoggedOut();
      multiview?.setLoggedOut(); // open or not: its chat is kept between openings
      sidebar.onLogout();
      resetChannelYou();
      resetSubExpiry(); // the known end dates were that account's
      homeFeed.refresh();
      return;
    }
    chat.setLoggedIn(login, userId, displayName);
    // remember the login so the MultiView chat (created lazily / may not exist yet at first login) can be marked logged-in when it opens
    currentLogin = { login, userId, displayName };
    resetChannelYou(); // subscription / follow answers belong to the account that asked
    if (multiview?.isOpen) multiview.setLoggedIn(login, userId, displayName);
    sidebar.onLogin();
    // a login after Home's first load (logging in later, or a restore slower than the startup wait) reloads it
    // with the account; the restore at startup lands while that first load is still waiting, and it covers it
    if (!homeFeed.waitingForLogin()) homeFeed.refresh();
    // Start the persistent account-level EventSub connection so whispers arrive app-wide, not only
    // while watching a stream. Fires on both fresh login and session restore (both hit this callback).
    invoke("start_account_eventsub").catch((err) => console.warn("[main] account eventsub start failed:", err));
  },
});
auth.restored?.finally(() => settleLogin());
document.getElementById("followed-login-prompt")?.addEventListener("click", () => auth.startLogin());

function setStatus(text) {
  // two non-statuses get no pill: "Idle" (not worth narrating) and "Playing: x" (redundant next to
  // the input reading "x" and a Stop button). Playing lights a small live dot in the launcher instead,
  // so the pill is reserved for real info: resolving, reconnecting, DVR, errors
  const isPlayingStatus = /^Playing: /.test(text);
  // Startup and failure messages are intentionally kept out of the titlebar pill.
  // The player/placeholder and console still provide the relevant feedback without
  // shifting the titlebar controls.
  const isTransientStreamStatus = /^(Starting stream for |Resolving |Couldn't play |Error(?::| switching)|Stream connection lost|Failed to start:)/.test(text);
  // a bare channel indicator ("#xqc", "#xqc (Kick)") is redundant next to the search field, chat
  // header, and channel info bar, so it gets no pill either
  const isChannelPill = /^#/.test(text);
  statusText.textContent = (text === "Idle" || isPlayingStatus || isChannelPill || isTransientStreamStatus) ? "" : text;
  document.querySelector(".channel-launcher")?.classList.toggle("playing", isPlayingStatus);
}

theaterBtn.addEventListener("click", toggleTheaterModeAndResync);

chatCollapseToggle.addEventListener("click", toggleChatCollapse);
chatExpandStrip.addEventListener("click", toggleChatCollapse);
// Settings > Chat > Collapsed chat: the 36px side strip, or chat gone entirely with a "Show chat" button over the
// video's bottom right, shown with the player controls (issue #5: the strip read as stray padding)
document.getElementById("show-chat-btn")?.addEventListener("click", (e) => { e.stopPropagation(); toggleChatCollapse(); });
document.getElementById("show-chat-fallback")?.addEventListener("click", () => toggleChatCollapse());
// theater mode hid the sidebar and top bar with no way back but T or Esc (issue #5): a back button over the video's
// top left, shown with the player controls
document.getElementById("exit-theater-btn")?.addEventListener("click", (e) => { e.stopPropagation(); toggleTheaterModeAndResync(); });
const applyCollapsedChatStyle = () => appEl.classList.toggle("chat-button-mode", getSetting("collapsedChat") !== "strip");
applyCollapsedChatStyle();
onSettingChange((id) => { if (id === "collapsedChat") applyCollapsedChatStyle(); });

fullscreenBtn.addEventListener("click", toggleFullscreen);

// Panels and menus that close on Escape with their own handler, outside the escape stack (escape-stack.js).
// While one of them is open, that Escape is theirs alone. Without this the same press closed the panel AND
// dropped you out of theater mode and fullscreen. The check has to happen in the capture phase: by the time
// the shortcut handler below runs, the panel's own handler has already closed it.
const ESC_OWNERS = ".chat-filter-overlay, .hidden-channels-overlay, .modmenu-overlay, .hide-channel-menu, .chat-context-menu, " +
  ".mod-timeout-menu, .badge-picker, .mv-quality-menu, .mvl-sound-menu, .emote-picker-menu, .emote-autocomplete, #track-id-panel, " +
  "#quality-menu.open, #chapters-menu.open, #clips-menu.open, #speed-menu.open, " +
  "#multiview.multiview-open";
let escapeWasForAPanel = false;
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  escapeWasForAPanel = [...document.querySelectorAll(ESC_OWNERS)]
    .some((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden");
}, true);

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (escapeWasForAPanel) { escapeWasForAPanel = false; return; }
    // MultiView backs out one step per Escape on its own (channel list, its theater, then closing it); exiting
    // the app's fullscreen / theater too made the first Escape do two things at once
    if (document.body.classList.contains("multiview-active")) return;
    // both checked independently (not else-if), theater mode and fullscreen are unrelated states that can be active together, so one Escape exits both at once (like every video app)
    if (appEl.classList.contains("theater-mode")) {
      setTheaterMode(false);
    }
    if (isAppFullscreen()) {
      toggleFullscreen();
    }
    return;
  }

  // "B" bookmarks this moment of the VOD (vod-bookmarks.js), same text-field guard as the others, so typing "b"
  // in chat doesn't add one
  if (e.key.toLowerCase() === "b" && !e.ctrlKey && !e.altKey && !e.metaKey && currentTwitchVod()) {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || document.activeElement?.isContentEditable) return;
    e.preventDefault();
    addBookmarkNow();
    return;
  }
  // "T" toggles theater mode (the official shortcut), only when focus isn't in a text field so typing "t" doesn't trigger it
  // T / F / M are plain keys: with Ctrl, Alt or the Windows key held they're someone else's shortcut
  const plainKey = !e.ctrlKey && !e.altKey && !e.metaKey;
  const typing = () => {
    const a = document.activeElement;
    return a?.tagName === "INPUT" || a?.tagName === "TEXTAREA" || a?.tagName === "SELECT" || !!a?.isContentEditable;
  };
  if (e.key.toLowerCase() === "t") {
    if (!plainKey || typing()) return;
    // MultiView has its own T (multiview.js: show only the focused stream). toggling the app's theater mode as well
    // collapsed the sidebar behind MultiView and left it that way after closing
    if (document.body.classList.contains("multiview-active")) return;
    toggleTheaterModeAndResync();
    return;
  }

  // F11: the whole window full screen with the app's layout kept, as in a browser (layout.js,
  // toggleWindowFullscreen). It types nothing, so it works with the cursor in chat too; Ctrl/Alt/Shift+F11
  // stay free for anything else
  if (e.key === "F11") {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.repeat) return;
    e.preventDefault();
    toggleWindowFullscreen();
    return;
  }

  // "F" toggles fullscreen, matching the official site's shortcut, same text-field guard as "T"
  if (e.key.toLowerCase() === "f") {
    if (!plainKey || typing()) return;
    toggleFullscreen();
    return;
  }

  // "M" toggles mute (the official shortcut), same text-field guard as "T", reusing toggleMute(). no is-anything-playing check needed, toggleMute() is a harmless no-op against an empty <video>
  // < / > : VOD playback speed down / up (Shift+, / Shift+.), like YouTube
  if ((e.key === "<" || e.key === ">") && playbackControls.isVod) {
    // typing < or > anywhere (whispers, a user note, a search box) must still type it
    if (e.ctrlKey || e.altKey || e.metaKey || typing()) return;
    e.preventDefault();
    playbackControls.stepVodSpeed(e.key === ">" ? 1 : -1);
    return;
  }
  if (e.key.toLowerCase() === "m") {
    if (!plainKey || typing()) return;
    playbackControls.toggleMute();
  }

  // Space toggles pause/play (the official shortcut), blocked in text fields so a space in chat doesn't pause the stream
  if (e.key === " ") {
    if (typing()) return;
    e.preventDefault(); // stop the page from scrolling on space
    playbackControls.togglePause();
  }

  // ArrowLeft/Right seek 5s (10s with Shift), the official shortcut, with the same text-field guard (chat.js's own ArrowUp/Down history is scoped to the textarea, so no conflict). skipped entirely when nothing plays so we don't preventDefault() the arrow's normal behavior on pages with no video
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (!session.playing) return;
    e.preventDefault();
    const base = Number(getSetting("seekStep")) || 5; // Settings > Player > Seek step (Shift doubles it)
    const step = e.shiftKey ? base * 2 : base;
    playbackControls.seekRelative(e.key === "ArrowLeft" ? -step : step);
  }

  // J / K / L: back 10s, play or pause, forward 10s, as on Twitch and YouTube (issue #5). plain keys with the same
  // text-field guard, and only while something plays (MultiView has no single player to seek)
  const jkl = e.key.length === 1 ? e.key.toLowerCase() : "";
  if (jkl === "j" || jkl === "k" || jkl === "l") {
    if (!plainKey || typing() || !session.playing) return;
    if (document.body.classList.contains("multiview-active")) return;
    e.preventDefault();
    if (jkl === "k") playbackControls.togglePause();
    else playbackControls.seekRelative(jkl === "j" ? -10 : 10);
  }
});

// clears a stray focused text input (chat, channel field) when the window loses focus (alt-tab, another app, entering PiP). without it, a chat input could stay "focused" but no longer receive keystrokes, silently swallowing the next keypress
window.addEventListener("blur", () => {
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") {
    document.activeElement.blur();
  }
});

// (Removed: the old CONTROLS_BAR_HEIGHT constant and syncVideoRegion() that pushed
// #video-region's pixel rect to Rust to move mpv's native window. The controls bar is a CSS overlay
// now and #video-element is a normal DOM element, so there's no second native surface to sync.)

// Kick live-DVR resolution, called by attachKickStream per Kick session. asks Rust
// (get_kick_live_dvr) for the in-progress recording; on success, arms the same
// session.liveDvrInfo/onLiveDvrSeek machinery Twitch uses (kick-shaped) and flips kickDvrAvailable so
// past-buffer seeks route into the swap. fails soft in every case (the session keeps the clamp-with-notice)
async function resolveKickDvr(channel, info) {
  let dvr = null;
  try {
    dvr = await invoke("get_kick_live_dvr", {
      slug: channel,
      livestreamId: info.livestream_id ?? null,
    });
  } catch (err) {
    console.log(`[kick-dvr] lookup failed (seeks will clamp to buffer): ${err}`);
    return;
  }
  if (!dvr || !dvr.proxied_vod_url) {
    console.log(`[kick-dvr] no in-progress recording for ${channel} (VODs disabled, or not listed yet)`);
    return;
  }
  // stale guard: the user may have stopped or switched during the two Kick lookups. session.intendedChannel is the TWITCH name in failover/offline-entry sessions, which may differ from the Kick slug via an alias, accept either the direct or aliased match
  if (
    !session.playing ||
    !session.kickFailover ||
    session.kickFailover.channel !== channel ||
    (session.intendedChannel !== channel && kickSlugFor(session.intendedChannel) !== channel)
  ) {
    return;
  }
  // the seek-position -> recording-offset math needs the broadcast's start wall clock; without one there's no way to know where a click lands in the recording
  const startedAtMs = info.started_at ? new Date(info.started_at).getTime() : NaN;
  if (Number.isNaN(startedAtMs)) {
    console.log("[kick-dvr] recording found but no stream start time - can't map seeks, keeping clamp behavior");
    return;
  }
  session.liveDvrInfo = {
    kick: true,
    vodUrl: dvr.proxied_vod_url, // already proxied, no resolve step at seek time
    liveUrl: info.proxied_url,   // for the "go live" return trip
    streamStartedAt: startedAtMs,
  };
  playbackControls.kickDvrAvailable = true;
  console.log(`[kick-dvr] DVR armed for ${channel}`);
}

// shared tail of both Kick entry points (tryKickFailover for a mid-session end, watchChannel's
// offline branch for entering a Twitch-offline channel): flips into Kick mode, attaches the feed, and
// swaps chat. callers have already decided to switch and arranged session/UI state; this does the common parts so both land identically
// a Twitch stream keeps downloading after the player lets go of it, until the next start_stream takes over. what
// doesn't go on to start one (a VOD, Kick, an offline channel) has to end it
const endRelay = () => { invoke("stop_stream").catch((err) => console.warn("[main] failed to stop relay:", err)); };

async function attachKickStream(channel, info, statusText) {
  endRelay();
  session.kickFailover = { channel };
  // we're on Kick now, so a reload should resume Kick, not retry the ended Twitch channel. `channel` is the Kick slug the failover resolved to
  rememberSession({ kind: "kickLive", id: channel });
  // flip the whole app into Kick mode so the chrome matches (header, accent, feeds), the manual-toggle treatment. without it, a failover left a Kick stream under a Twitch header. setPlatform no-ops if already Kick
  setPlatform("kick");

  // Drops are Twitch-only, so the banner must never survive a hop to Kick. watchKickChannel() hides it on the way in, but the FAILOVER path starts from a live Twitch session where it may show, this shared tail covers both. no-op if already hidden
  hideDropsBanner();
  // clear any Twitch session's VOD-swap state, a backward seek on Kick must never switch onto the stale Twitch VOD. resolveKickDvr below repopulates liveDvrInfo with Kick-shaped state
  session.liveDvrInfo = null;
  session.liveDvrM3u8Cache = null;
  playbackControls.startKick(channel, info.proxied_url);
  // find this broadcast's in-progress recording in the background (needs two lookups, so never block playback). until it resolves, past-buffer seeks keep the clamp+notice
  resolveKickDvr(channel, info);
  // liveDvrStreamStartedAt is a SEPARATE, display-only mechanism (expands the seek bar to the full
  // broadcast + a "-X:XX" behind-live readout) that Kick can use too, unlike the VOD-swap state above:
  // Kick's stream-start wall clock is in `info` when kick.rs found one
  if (info.started_at) {
    const startedAtMs = new Date(info.started_at).getTime();
    if (!Number.isNaN(startedAtMs)) {
      playbackControls.liveDvrStreamStartedAt = startedAtMs;
    }
  }
  // swap chat too via chat.connectKick(): it disconnects Twitch chat, RE-REGISTERS the listeners
  // disconnect() tears down (the old code skipped that, so Kick events arrived with nobody listening and
  // the pane stayed empty), hides the input row, and starts the Pusher client. no chatroom_id -> keep Twitch chat rather than tearing it down for nothing
  if (info.chatroom_id) {
    await chat
      .connectKick(channel, info.chatroom_id, info.broadcaster_user_id, info.subscriber_badges)
      .catch((err) => console.warn("[kick] failed to start Kick chat:", err));
  }
  updateKickChannelInfoBar(channel, info);
  setStatus(statusText);
  console.warn(
    `[kick] playing Kick stream for ${channel}` +
    (info.viewer_count ? ` (${info.viewer_count.toLocaleString()} viewers)` : ""),
  );
}

// when a Twitch stream ends mid-watch, check if the same slug is live on Kick and swap onto Kick's HLS feed (via the hls.js DVR path). chat stays on Twitch. assumes Kick slug == Twitch login. returns true if now on Kick; a lookup error is "couldn't check"
async function tryKickFailover(channelAtDeath) {
  if (
    !session.playing ||
    !channelAtDeath ||
    session.intendedChannel !== channelAtDeath ||
    channelAtDeath.startsWith("vod:")
  ) {
    return false;
  }
  if (session.kickFailover) return true; // already on Kick for this session

  // the Kick identity may differ from Twitch's (zackrawrr -> asmongold), kick-aliases.js holds the user-set pairings; unset means same-name
  const kickSlug = kickSlugFor(channelAtDeath);
  if (kickSlug !== channelAtDeath) {
    console.log(`[kick] failover alias: ${channelAtDeath} (Twitch) -> ${kickSlug} (Kick)`);
  }

  let info = null;
  try {
    info = await invoke("get_kick_stream", { slug: kickSlug });
  } catch (err) {
    console.warn("[kick] live-status check failed (treating as no-failover):", err);
    return false;
  }
  if (!info) return false; // offline on Kick, or no such Kick channel

  // re-validate after the await: the user may have stopped or switched during the Kick lookup, so this failover may belong to a dead session
  if (!session.playing || session.intendedChannel !== channelAtDeath) return false;

  await attachKickStream(
    kickSlug,
    info,
    `Twitch stream ended - now playing ${kickSlug} on Kick`,
  );
  return true;
}

// VODs save position and resume at the same second; live streams rejoin near the live edge
// After a live quality switch: once the new stream actually plays, show how long it took in the status
// line ("Audio only · switched in 2.3s") and log the split between stream startup (relay: streamlink +
// remux + first chunk) and buffering (player: first second of media). Real numbers from the user's
// machine, so slow switches can be diagnosed instead of guessed at.
function reportQualitySwitchTiming(quality, startedAt, relayReadyAt) {
  const v = playbackControls.videoEl;
  const onPlaying = () => {
    const total = (performance.now() - startedAt) / 1000;
    const relay = (relayReadyAt - startedAt) / 1000;
    const label = quality === "audio_only" ? "Audio only" : quality === "best" ? "Best quality" : quality;
    setStatus(`${label} · switched in ${total.toFixed(1)}s`);
    console.log(`[quality-switch] ${quality}: ${total.toFixed(2)}s total ` +
      `(stream startup ${relay.toFixed(2)}s, buffering ${(total - relay).toFixed(2)}s)`);
  };
  v.addEventListener("playing", onPlaying, { once: true });
}

async function restartStreamWithQuality(quality, { auto = false } = {}) {
  if (!session.playing || !session.intendedChannel) return;
  const previousQuality = session.currentQuality;
  session.currentQuality = quality;

  if (session.intendedChannel.startsWith("vod:")) {
    const videoId = session.intendedChannel.slice("vod:".length);
    const savedPosition = Math.floor(playbackControls.videoEl.currentTime);
    const vodTotalSeconds = playbackControls.vodTotalSeconds;
    try {
      const m3u8Url = await invoke("get_vod_m3u8_url", { videoId, quality });
      // the user may have switched away while the URL resolved; don't reattach a VOD they've navigated off of
      if (session.intendedChannel !== `vod:${videoId}`) return;
      // picked another quality while this one resolved: that newer pick attaches, not this one
      if (session.currentQuality !== quality) return;
      // reattach HLS.js at the saved position, no progress lost
      playbackControls.attachStream(m3u8Url, savedPosition);
    } catch (err) {
      console.error("Failed to switch VOD quality:", err);
      setStatus(`Error switching quality: ${err}`);
    }
  } else if (session.useNativeHlsForLive) {
    // macOS native-HLS live: switch quality by resolving a fresh ad-free m3u8 and reattaching via hls.js, the live counterpart of the VOD switch above. no start_stream (that's the MSE path)
    const restartChannel = session.intendedChannel;
    try {
      const m3u8Url = await invoke("get_live_m3u8_url", { channel: restartChannel, quality, lowLatency: isAndroid ? phoneLowLatency() : null });
      if (session.intendedChannel !== restartChannel || session.currentQuality !== quality) return;
      reconnectTurn++; // playing again: nothing left to retry
      reconnectWait = 10_000;
      playbackControls.start(restartChannel, m3u8Url, quality, 0, 0, { nativeHlsLive: true });
      setStatus(`Playing: ${restartChannel}`);
      if (session.kickFailover) {
        invoke("stop_kick_chat").catch(() => {});
        session.kickFailover = null;
        await chat.connect(restartChannel).catch(() => {});
      }
    } catch (err) {
      if (String(err).includes("superseded")) return;
      console.error("Failed to switch live quality (native HLS):", err);
      // a reconnect that failed: the next one (scheduleTwitchReconnect, then waitForConnection)
      if (auto && session.playing && session.intendedChannel === restartChannel && !session.kickFailover) {
        scheduleTwitchReconnect(String(err));
        return;
      }
      setStatus(`Error switching quality: ${err}`);
    }
  } else {
    // the channel this restart is for, also for the error path below (a newer pick moves intendedChannel)
    const restartChannelForError = session.intendedChannel;
    try {
      // expectRelayTeardown, because the quality restart kills streamlink and EOFs the body the current
      // attachment still reads, and that attachment isn't replaced until start() an await later.
      // unannounced, the EOF would surface as a death -> tryKickFailover, yanking the viewer to Kick on a quality change
      playbackControls.expectRelayTeardown();
      // capture the channel this restart is FOR: start_stream takes a second or two, and a switch mid-flight moves session.intendedChannel, so attaching with the live value would play the new channel through this one's relay URL. bind once, re-check after the await
      const restartChannel = session.intendedChannel;
      const switchStartedAt = performance.now();
      const relayUrl = await invoke("start_stream", { channel: restartChannel, quality, lowLatency: session.lowLatency });
      if (session.intendedChannel !== restartChannel) return; // superseded mid-restart
      reconnectTurn++; // playing again: nothing left to retry
      reconnectWait = 10_000;
      playbackControls.lowLatency = session.lowLatency;
      playbackControls.start(restartChannel, relayUrl, quality);
      reportQualitySwitchTiming(quality, switchStartedAt, performance.now());
      // a successful Twitch start means we're on (or back on) Twitch, if this session had failed over to Kick, stop the Kick chat client and rejoin Twitch chat
      if (session.kickFailover) {
        invoke("stop_kick_chat").catch(() => {});
        chat.connect(restartChannel)
          .catch((err) => console.warn("[kick] failed to rejoin Twitch chat:", err));
        // back on a live Twitch stream, return the chrome to Twitch (undoes attachKickStream's setPlatform("kick"))
        setPlatform("twitch");
      }
      session.kickFailover = null;
      // quality changed: the cached DVR m3u8 is for the old quality, invalidate and re-resolve in the background so DVR seeking stays fast
      session.liveDvrM3u8Cache = null;
      prefetchLiveDvrM3u8();
    } catch (err) {
      // superseded by a newer start (start_relay's ticket guard), expected during rapid switching, not a failure. the newer session owns playback now
      if (String(err).includes("superseded")) return;
      console.error("Failed to restart stream at new quality:", err);
      // "No playable streams" is streamlink's offline message, the Twitch stream ENDED, not blipped, so check for a Kick simulcast. keyed on the offline error specifically: during a simulcast Kick is live too, so failing over on any error would yank a working stream
      const endedOnTwitch = looksLikeStreamEnded(err);
      if (endedOnTwitch) {
        if (session.kickFailover) {
          // already playing the Kick feed and Twitch is still offline (a quality change goes through Twitch). nothing was torn down, start_stream threw before any reattach, so Kick continues; just don't leave a scary error in the status bar
          setStatus(
            `Twitch still offline - continuing ${session.kickFailover.channel} on Kick ` +
            `(quality is automatic on the Kick feed)`,
          );
          return;
        }
        if (await tryKickFailover(session.intendedChannel)) return;
      }
      // an AUTO restart (the retry ladder) that fails must hand back to the ladder, or recovery dies here: nothing else re-arms it, so no attempt 2 and the attempt-4 failover is never reached. a USER quality change just reports the error
      if (
        auto &&
        session.playing &&
        session.intendedChannel &&
        !session.intendedChannel.startsWith("vod:")
      ) {
        scheduleTwitchReconnect(String(err));
        return;
      }
      // a quality switch you picked failed: start_stream left the stream that was playing running, so keep it,
      // and watch it for its end again (it was told to expect one)
      if (session.intendedChannel === restartChannelForError && !session.kickFailover) {
        playbackControls.cancelRelayTeardown();
        if (previousQuality && previousQuality !== quality) {
          session.currentQuality = previousQuality;
          if (!playbackControls.autoQualityMode) playbackControls.currentQuality = previousQuality;
        }
        setStatus(`Couldn't switch to ${quality}, kept the current quality (${err})`);
        return;
      }
      setStatus(`Error switching quality: ${err}`);
    }
  }
}

// shared by the Watch button and sidebar/home/browse card clicks so all paths run the same logic. stream is the Helix stream object if the caller had one (cards do), null for a known-offline entry, undefined for the Watch button (which looks one up via get_stream_for_login)

// a VOD within this many seconds of its end is "finished", not "paused partway", matches Netflix/YouTube not offering to resume something basically watched
const VOD_RESUME_END_THRESHOLD_SECS = 30;

// saves the current VOD's position (no-op for live). called wherever playback is about to tear down (channel/VOD switch, Stop) and every 15s while watching, so a crash loses at most a few seconds
// VOD chat heatmap: one load at a time; a new VOD (or stopping) cancels the previous load so a slow
// one can't paint onto the wrong video. If the VOD's length isn't known yet (e.g. resumed via session
// restore), wait for the player to report it.
let _heatmapHandle = null;
function startChatHeatmap(videoId, totalSeconds) {
  _heatmapHandle?.cancel();
  _heatmapHandle = null;
  const begin = (total) => {
    if (session.intendedChannel !== `vod:${videoId}`) return; // moved on before the duration arrived
    _heatmapHandle = startVodHeatmap(videoId, total, (data) =>
      playbackControls.renderChatHeatmap(data, videoId));
  };
  if (totalSeconds > 0) { begin(totalSeconds); return; }
  const v = playbackControls.videoEl;
  const onMeta = () => { if (v.duration > 0 && Number.isFinite(v.duration)) begin(v.duration); };
  if (v.duration > 0 && Number.isFinite(v.duration)) onMeta();
  else v.addEventListener("loadedmetadata", onMeta, { once: true });
}

// bumped by every watch* start and every stop: a VOD start that waited on its saved position checks it didn't
// change meanwhile (another channel or VOD was picked, or it was stopped, e.g. closed to the tray)
let watchSeq = 0;

let vodSaved = ""; // what was saved last: a paused VOD has nothing new to write
function maybeSaveVodProgress() {
  if (!session.playing || !playbackControls.isVod || !session.intendedChannel?.startsWith("vod:")) return;
  const videoId = session.intendedChannel.slice("vod:".length);
  const positionSecs = playbackControls.lastKnownPosition;
  const totalSecs = playbackControls.vodTotalSeconds;
  if (!totalSecs) return; // nothing meaningful to compare position against
  const now = `${videoId}|${positionSecs}`;
  if (now === vodSaved) return;
  vodSaved = now;
  // attach display metadata (for Home's "Continue where you left off") when we have it for this VOD;
  // when we don't (e.g. a session-restored VOD), the backend keeps whatever it recorded before
  const meta = session.vodMeta && session.vodMeta.videoId === videoId ? session.vodMeta : null;
  invoke("save_vod_progress", {
    videoId, positionSecs, totalSecs,
    title: meta?.title || null,
    channelName: meta?.channelName || null,
    channelLogin: meta?.channelLogin || null,
    thumbnailUrl: meta?.thumbnailUrl || null,
    createdAt: meta?.createdAt || null,
  }).catch((err) => {
    vodSaved = "";
    console.warn("Failed to save VOD progress:", err);
  });
}

// a stream or VOD that couldn't start: back to the page you came from, and say why. the reason only went to the
// status pill (which leaves errors out) and the player's placeholder (hidden again by the page), so a failed
// start looked like a click that did nothing, e.g. on a first install before streamlink is installed
function showPageAfterFailedStart(what, err) {
  if (session.pageVisible) { /* you already went to a page while it loaded: stay there */ }
  else if (session.lastActivePage === "browse") browsePage.show();
  else if (session.lastActivePage === "videos") videosPage.show();
  // a VOD opened from Home has no VODs page to go back to (vodsChannel is empty: that page then asked
  // Twitch for the videos of "null")
  else if (session.lastActivePage === "vods" && session.vodsChannel) vodsPage.show(session.vodsChannel, { kick: session.vodsChannelIsKick });
  else homeFeed.show();
  // DRM: Twitch won't hand a playlist to anything without a browser's DRM module (streamlink: "no_cdm_specified"
  // / "No playable streams"). Prime Video's Thursday Night Football on twitch.tv/primevideo is one. there's no
  // playing it here, so say so plainly and offer twitch.tv, which can
  if (/no_cdm_specified|\bDRM\b|cdm/i.test(String(err))) {
    const login = String(what || "").replace(/[^a-z0-9_]/gi, "");
    showAppToast(`${what} is DRM-protected (Prime Video sports and some premium events are). Mosaic can't play those streams, but twitch.tv can.`, {
      error: true,
      ms: 15000,
      action: login ? { label: "Watch on twitch.tv", run: () => openUrl(`https://www.twitch.tv/${login}`).catch(() => {}) } : null,
    });
    return;
  }
  showAppToast(`Couldn't play ${what}: ${err}`, { error: true, ms: 9000 });
}

// an offline channel you're sitting on (its chat): look every 30 s whether it's gone live, and start it when it has,
// keeping the chat you were reading (Settings > Player > Play when the channel goes live). stops once you open
// anything else (watchSeq moves on, or the channel isn't the one in front anymore)
const OFFLINE_LIVE_CHECK_MS = 30_000;
// announced: already said it's live (a retry after the first start failed), so don't say it again
function watchForGoingLive(channel, firstCheckMs = OFFLINE_LIVE_CHECK_MS, announced = false) {
  const seq = watchSeq;
  const stillHere = () => seq === watchSeq && session.intendedChannel === channel && !session.playing;
  const tick = async () => {
    if (!stillHere()) return;
    // only while the channel's page is in front: from Home or Browse, starting it would yank you back
    if (getSetting("playWhenLive") && !session.pageVisible) {
      let s = null;
      try { s = JSON.parse(await invoke("get_stream_for_login", { login: channel })); } catch { /* not this time */ }
      if (!stillHere()) return;
      if (s && s.type === "live" && !session.pageVisible) {
        if (!announced) {
          showAppToast(`${s.user_name || channel} is live. Starting the stream`, { ms: 5000 });
          chat.systemLine?.(`${s.user_name || channel} is live`);
        }
        watchChannel(channel, s, { keepChat: true });
        return;
      }
    }
    setTimeout(tick, OFFLINE_LIVE_CHECK_MS);
  };
  setTimeout(tick, firstCheckMs);
}

// keepChat: the chat already showing this channel stays as it is (an offline channel that just went live),
// instead of reconnecting, which would clear it
async function watchChannel(channel, stream, { keepChat = false } = {}) {
  if (!channel) return;
  closeMultiviewBar();
  watchSeq++;
  hideRaidBanner(); // a raid banner belongs to the stream you were on
  hideLurkRecap(); // so does "while you lurked"
  session.intendedChannel = channel;
  rememberRecentChannel(channel, stream);
  if (session.kickFailover) {
    invoke("stop_kick_chat").catch(() => {});
    // coming from a failover/Kick session into an explicit Twitch watch, restore Twitch chrome (attachKickStream may have flipped to Kick)
    setPlatform("twitch");
  }
  session.kickFailover = null; // fresh session, any previous Kick failover is over

  // stop any running stream first. without it, clicking a new channel while one played would leave the old feeder/video attached while chat.connect() switched channels, so chat switched but the video kept showing the old stream
  if (session.playing) {
    playbackControls.stop();
    session.playing = false;
    syncWatchBtn();
  }

  // hide BOTH pages, not just the active one, the user could start a stream from either home or Browse
  // starting playback always returns to the full-size player: if the mini player was floating (we
  // came from a page while something played), turn it off first so the new video doesn't open inside
  // it. must run before the pages' hide() so its floating inline styles are cleared first
  deactivateMiniPlayer();
  resetMiniPlayerDismissal();
  homeFeed.hide();
  browsePage.hide();
  videosPage.hide();
  hideOfflineView();
  vodsPage.hide();
  session.pageVisible = false;
  hideDropsBanner();
  hideChannelInfoBar();
  setStatus(`Starting stream for ${channel}...`);
  videoPlaceholder.textContent = "Resolving stream...";
  videoPlaceholder.style.display = "flex";

  // manual Watch: no stream object, so look one up immediately (before chat.connect and start_stream, which don't gate on it) so the info bar populates fast. awaited because we need Helix's live verdict up front: an offline channel skips to chat-only
  let streamPromise;
  if (stream !== undefined) {
    streamPromise = Promise.resolve(stream);
  } else {
    streamPromise = invoke("get_stream_for_login", { login: channel })
      .then((json) => JSON.parse(json))
      .catch((err) => {
        console.error("Failed to look up stream info for", channel, err);
        return null;
      });
  }
  streamPromise.then((s) => {
    // stale guard: if the user switched channels mid-lookup, session.intendedChannel points at the newer one, don't let this older resolution stomp it
    if (session.intendedChannel !== channel) return;
    updateDropsBanner(channel, s);
    updateChannelInfoBar(channel, s);
  });

  const resolvedStream = await streamPromise;
  // stale guard again for this awaited copy, the .then() above only protects the info bar/banner; without this, an old lookup could drive this function's own live/offline branch and start_stream for the channel they left
  if (session.intendedChannel !== channel) return;
  // Helix returns no entry for an offline channel (null here), type !== "live" also catches a channel present but not streaming (Helix has used other type values), so check both
  const isLive = Boolean(resolvedStream) && resolvedStream.type === "live";

  if (!(keepChat && chat.channel === channel.toLowerCase())) await chat.connect(channel);
  if (session.intendedChannel !== channel) return; // stopped or switched while chat connected

  if (!isLive) {
    endRelay(); // the channel you came from
    // Twitch reports offline, but simulcasters often keep Kick going, so check Kick before settling into offline chat-only. doubles as the practical way to exercise failover on demand. lookup errors mean "couldn't check", not "not on Kick" (unofficial API), and fall through
    const kickSlug = kickSlugFor(channel); // alias-aware (see kick-aliases.js)
    let kickInfo = null;
    try {
      kickInfo = await invoke("get_kick_stream", { slug: kickSlug });
    } catch (err) {
      console.warn("[kick] offline-entry live check failed:", err);
    }
    // stale guard for the await, same as the earlier ones: the user may have clicked another channel during the Kick lookup
    if (session.intendedChannel !== channel) return;

    if (kickInfo) {
      // set up live-session state, then hand off to the shared Kick attach. the Twitch chat connected above is swapped for Kick chat, brief churn accepted so the fast path doesn't wait on a Kick lookup
      session.playing = true;
      syncWatchBtn();
      theaterOnWatch(); // Auto theater mode, or theater as you last had it (Remember my layout)
      videoPlaceholder.style.display = "none";
      await attachKickStream(
        kickSlug,
        kickInfo,
        `${channel} is offline on Twitch. Playing on Kick.`,
      );
      playbackStarted();
      resyncChannelInfoBarVisibility();
      return;
    }

    // offline channel: stop here rather than calling start_stream (it would just fail), and crucially WITHOUT touching pageVisible/chat, chat.connect() already succeeded and should stay as visible as for a live channel. this case used to land in the catch below, which restored the page and threw away the chat pane for a video-only problem
    setTheaterMode(false); // no video to give extra width to
    setStatus(`#${channel}`);
    videoPlaceholder.textContent = `${channel} is offline`;
    videoPlaceholder.style.display = "flex";
    showOfflineView(channel, false);
    updateBackToStreamBtn(); // session.playing is still false, the pill stays hidden
    resyncChannelInfoBarVisibility();
    watchForGoingLive(channel);
    return;
  }

  // theater mode: collapse the channels sidebar so the video gets the extra width, same as clicking "Theater Mode" on the official site
  theaterOnWatch(); // Auto theater mode, or theater as you last had it (Remember my layout)
  // Settings > Player > Default quality; still lurking (a raid or drops autopilot moved you while you were away),
  // the new channel starts as audio only too, and lurk-mode.js brings your quality back when you return
  session.currentQuality = lurkActive() ? "audio_only" : getSetting("defaultQuality");

  try {
    // don't spawn a streamlink pipeline for a channel already clicked away from. start_stream takes ~1-2s, so without this guard rapid switching runs every intermediate channel's pipeline in sequence and the player crawls. the Helix lookup is already guarded; this covers the expensive step
    if (session.intendedChannel !== channel) return;

    // macOS native-HLS path: on macOS (WebKit) the MSE byte-relay is unreliable (see stream-player.js),
    // so resolve the ad-free m3u8 and play via hls.js/native HLS through attachHlsDvr, the path Kick and
    // live-DVR already use. Windows keeps the byte-relay (stronger ad splicing). session.useNativeHlsForLive is a runtime toggle (default on for macOS) so both can be compared without a rebuild
    if (session.useNativeHlsForLive) {
      try {
        setStatus(`Resolving ${channel}…`);
        const m3u8Url = await invoke("get_live_m3u8_url", {
          channel,
          quality: session.currentQuality,
          // the phone's Low latency (Options sheet): Twitch's prefetched segments too (stream_relay.rs)
          lowLatency: isAndroid ? phoneLowLatency() : null,
        });
        if (session.intendedChannel !== channel) return;
        session.playing = true;
        rememberSession({ kind: "twitchLive", id: channel });
        session.liveDvrInfo = null;
        session.liveDvrM3u8Cache = null;
        playbackControls.liveDvrStreamStartedAt = null;
        syncWatchBtn();
        setStatus(`Playing: ${channel}`);
        videoPlaceholder.style.display = "none";
        // go through start() (not attachHlsLive directly) so every control it sets up (PiP, overlay, cursor auto-hide, seek bar, quality menu, poller) is initialized. the nativeHlsLive opt just swaps the MSE attach for hls.js inside attachStream
        playbackControls.start(channel, m3u8Url, session.currentQuality, 0, 0, { nativeHlsLive: true });
        if (!playbackStarted()) return;
        resyncChannelInfoBarVisibility();

        // same background live-DVR + info-bar refresh the MSE path sets up, so DVR seeking and the viewer count work here too
        invoke("get_live_vod_info", { login: channel })
          .then((raw) => {
            const info = JSON.parse(raw);
            if (session.intendedChannel === channel && info?.video_id && info?.created_at) {
              session.liveDvrInfo = {
                videoId: info.video_id,
                streamStartedAt: new Date(info.created_at).getTime(),
              };
              playbackControls.liveDvrStreamStartedAt = session.liveDvrInfo.streamStartedAt;
              // chapters of the in-progress recording, so you can jump to an earlier game mid-stream
              playbackControls.loadLiveChapters(info.video_id);
              prefetchLiveDvrM3u8();
            }
          })
          .catch(() => {});
        startChannelInfoRefresh(
          channel,
          () => session.playing && playbackControls.currentChannel === channel,
        );
        return;
      } catch (err) {
        if (String(err).includes("superseded")) return;
        if (session.intendedChannel !== channel) return;
        console.error("[native-hls] failed to start live:", err);
        setStatus(`Couldn't play ${channel}: ${err}`);
        videoPlaceholder.textContent = `Couldn't play ${channel}: ${err}`;
        videoPlaceholder.style.display = "flex";
        return;
      }
    }
    const relayUrl = await invoke("start_stream", { channel, quality: session.currentQuality, lowLatency: session.lowLatency });
    syncPreload(3000); // the channel you came from can be preloaded again
    // again after: the spawn took real time and the user may have switched, don't ATTACH a superseded stream. we don't stop the relay here: whichever channel they land on runs its own start_stream, which reaps the previous pipeline first. calling stop_stream from this stale path could race and kill the NEWER channel's relay
    if (session.intendedChannel !== channel) return;
    session.playing = true;
    rememberSession({ kind: "twitchLive", id: channel });
    session.liveDvrInfo = null; // clear any stale DVR info from previous channel
    session.liveDvrM3u8Cache = null;
    playbackControls.liveDvrStreamStartedAt = null;
    syncWatchBtn();
    setStatus(`Playing: ${channel}`);
    videoPlaceholder.style.display = "none";
    playbackControls.start(channel, relayUrl, session.currentQuality);
    if (!playbackStarted()) return;
    resyncChannelInfoBarVisibility();

    // fetch live VOD info in the background so live-DVR is ready the moment the user seeks past the buffer. fire-and-forget: on failure live-DVR stays unavailable and seeking clamps
    invoke("get_live_vod_info", { login: channel })
      .then(raw => {
        const info = JSON.parse(raw);
        // only store if still watching the same channel
        if (session.intendedChannel === channel && info?.video_id && info?.created_at) {
          session.liveDvrInfo = {
            videoId: info.video_id,
            streamStartedAt: new Date(info.created_at).getTime(),
          };
          // expand the seek bar to cover the full stream immediately
          playbackControls.liveDvrStreamStartedAt = session.liveDvrInfo.streamStartedAt;
          // chapters of the in-progress recording, so you can jump to an earlier game mid-stream
          playbackControls.loadLiveChapters(info.video_id);
          console.log(`[live-dvr] VOD ready: id=${info.video_id} started=${info.created_at}`);
          // resolve the VOD's m3u8 in the background now so it's cached by the time the user seeks past the buffer
          prefetchLiveDvrM3u8();
        }
      })
      .catch(err => {
        console.log(`[live-dvr] No live VOD available: ${err}`);
        // normal, streamer has VODs disabled, or Helix hasn't created the entry yet (can take ~30s after stream start). DVR stays disabled
      });

    // keep the info bar's viewer count fresh while watching (60s cadence)
    startChannelInfoRefresh(
      channel,
      () => session.playing && playbackControls.currentChannel === channel,
    );
  } catch (err) {
    // a "superseded" error is expected: the relay aborts a start_stream whose channel the user clicked away from. the newer channel owns the UI now, so this stale path must do NOTHING
    if (String(err).includes("superseded")) return;
    // started on its own from the offline page (watchForGoingLive): stay there with its chat and try again,
    // instead of leaving the page. Twitch can say "live" a moment before the stream can be played
    if (keepChat && session.intendedChannel === channel) {
      console.warn(`[main] ${channel} went live but didn't start yet:`, err);
      setTheaterMode(false);
      setStatus(`#${channel}`);
      hideOfflineView();
      videoPlaceholder.textContent = `${channel} is going live…`;
      videoPlaceholder.style.display = "flex";
      updateBackToStreamBtn();
      resyncChannelInfoBarVisibility();
      watchForGoingLive(channel, 10_000, true); // sooner than usual: it IS live
      return;
    }
    // this now only fires for a channel Helix said IS live (offline returned above), so a failure here is something else (streamlink missing, network blip), not "offline". falling back to the previous page is still right, no point staying on a watch view with no video and no clear reason chat alone is useful
    setTheaterMode(false);
    setStatus(`Error: ${err}`);
    videoPlaceholder.textContent = `Failed to start: ${err}`;
    showPageAfterFailedStart(channel, err);
    session.pageVisible = true;
    session.intendedChannel = null;
    updateBackToStreamBtn();
    resyncChannelInfoBarVisibility();
  }
}

// fired by Rust (eventsub.rs channel.raid) when the watched channel raids out. auto-follows the raid like Twitch's clients rather than freezing on the last frame. guarded on playing + channel match against a stale event
// Settings > Player > Follow raids: auto (5s countdown banner), ask, or off. the banner is the real feedback:
// following switches channels, which clears chat, so a chat line alone vanished the moment it appeared
listen("eventsub-raid", (event) => handleRaid(event.payload));
// the channel you're watching raided out (EventSub). also the dev-only "simulate a raid" command below
function handleRaid(payload) {
  const { to_login, to_name, viewers } = payload || {};
  if (!session.playing || !to_login) return;
  session.lastRaidAt = Date.now(); // drops autopilot stays out of the way of a raid
  const watching = (playbackControls.currentChannel || "").toLowerCase();
  // currentChannel can be "vod:<id>", which a live raid should never match anyway, but the prefix check makes "not watching a live channel" explicit
  if (!watching || watching.startsWith("vod:")) return;

  const fromName = (sidebar.followed || []).find((c) => String(c.login).toLowerCase() === watching)?.name || watching;
  const toName = to_name || to_login;
  chat.systemLine(`${fromName} is raiding ${toName}${viewers ? ` with ${viewers.toLocaleString()} viewers` : ""}`);
  const stillWatching = () => session.playing && (playbackControls.currentChannel || "").toLowerCase() === watching;
  showRaidBanner({
    fromName, toName, viewers, mode: getSetting("followRaids"), stillWatching,
    go: async () => {
      if (!stillWatching()) return;
      await watchChannel(to_login);
      showRaidArrived(fromName);
    },
  });
}

// play a Twitch VOD via HLS.js pointed at the Twitch CDN M3U8 (from streamlink --stream-url). replaces the old relay approach, instant seeking, correct buffering, no timestamp overflow
async function watchVod(videoId, vodTotalSeconds = 0, broadcastLogin = "", startPositionSecs) {
  if (!videoId) return;
  closeMultiviewBar();
  const seq = ++watchSeq;
  hideRaidBanner(); // a raid banner belongs to the stream you were on
  hideLurkRecap(); // so does "while you lurked"

  // startPositionSecs is undefined for a plain VOD-card click, only then do we consult saved progress. a chapter click or explicit resume always passes a number (including 0 for chapter 1), which wins outright over older saved progress
  if (startPositionSecs == null) {
    startPositionSecs = 0;
    try {
      const saved = await invoke("get_vod_progress", { videoId });
      if (saved && saved.position_secs < saved.total_secs - VOD_RESUME_END_THRESHOLD_SECS) {
        startPositionSecs = saved.position_secs;
      }
    } catch (err) {
      console.warn("Failed to check saved VOD progress:", err);
    }
    // something else was picked, or it was stopped, while the saved position loaded
    if (seq !== watchSeq) return;
  }

  if (session.playing) {
    maybeSaveVodProgress();
    playbackControls.stop();
    session.playing = false;
    syncWatchBtn();
  }
  endRelay();

  // starting playback always returns to the full-size player: if the mini player was floating (we
  // came from a page while something played), turn it off first so the new video doesn't open inside
  // it. must run before the pages' hide() so its floating inline styles are cleared first
  deactivateMiniPlayer();
  resetMiniPlayerDismissal();
  homeFeed.hide();
  browsePage.hide();
  videosPage.hide();
  hideOfflineView();
  vodsPage.hide();
  session.pageVisible = false;
  session.intendedChannel = `vod:${videoId}`;
  if (session.kickFailover) invoke("stop_kick_chat").catch(() => {});
  session.kickFailover = null; // fresh session, any previous Kick failover is over
  setStatus(`Starting VOD ${videoId}…`);
  videoPlaceholder.textContent = "Resolving VOD…";
  videoPlaceholder.style.display = "flex";

  theaterOnWatch(); // Auto theater mode, or theater as you last had it (Remember my layout)
  session.currentQuality = getSetting("defaultQuality"); // Settings > Player > Default quality

  try {
    // chat.setVodMode() and URL resolution are independent (chat needs videoId/login/position, the URL needs videoId/quality), so run both together. this doesn't cut the dominant cost (HLS.js's own manifest fetch, which waits on the URL) but overlaps chat setup with URL resolution
    const [, m3u8Url] = await Promise.all([
      chat.setVodMode(videoId, () => playbackControls.lastKnownPosition, broadcastLogin, startPositionSecs),
      invoke("get_vod_m3u8_url", { videoId, quality: session.currentQuality }),
    ]);
    // URL resolution can take real time and the user may have clicked a different VOD/channel, if intendedChannel moved on, this attach belongs to a dead session and would yank the player onto the wrong VOD. the live paths guard every await; the VOD paths were missing it
    if (session.intendedChannel !== `vod:${videoId}`) return;
    session.playing = true;
    rememberSession({ kind: "twitchVod", id: videoId, vodTotalSeconds, broadcastLogin });
    syncWatchBtn();
    setStatus(`Playing VOD ${videoId}`);
    videoPlaceholder.style.display = "none";
    playbackControls.start(`vod:${videoId}`, m3u8Url, session.currentQuality, vodTotalSeconds, startPositionSecs);
    // report watching it to Twitch like its own VOD player does (replay-watch.js): it counts toward a watch streak
    watchReplay("vod", String(videoId), playbackControls.videoEl,
      () => session.playing && session.intendedChannel === `vod:${videoId}` && playbackControls.currentChannel === `vod:${videoId}`);
    resolvePipVodUrl(videoId);
    if (!playbackStarted()) return;
    // show the VOD's channel in the info bar (Follow / Subscribe / Videos), even when it was opened
    // from Home where no channel info was loaded; keeps existing info when it's already this channel
    if (broadcastLogin) {
      ensureChannelInfoBarFor(broadcastLogin);
      // show the VOD's own title (not the channel's live-stream title/viewers). from the metadata recorded
      // when it was opened (VOD card / Home row); a session-restored VOD has none, so fall back to the
      // title saved with its progress
      const meta = session.vodMeta && session.vodMeta.videoId === String(videoId) ? session.vodMeta : null;
      if (meta?.title) {
        showVodInInfoBar(broadcastLogin, { title: meta.title, channelName: meta.channelName });
      } else {
        invoke("get_vod_progress", { videoId: String(videoId) })
          .then((e) => {
            if (e?.title && session.intendedChannel === `vod:${videoId}`) {
              showVodInInfoBar(broadcastLogin, { title: e.title, channelName: e.channel_name || "" });
            }
          })
          .catch(() => {});
      }
    } else {
      resyncChannelInfoBarVisibility();
    }
    // fire-and-forget: muted-segment markers are a nice-to-have, never something playback waits on. shows none if the user isn't logged in (Helix only returns muted_segments for a user token) or on any failure
    // the same list drives Skip muted sections, so it's fetched when either setting is on
    if (getSetting("mutedSegments") || mutedSkipMode(getSetting("skipMutedSegments")) !== "off") loadMutedSegments(String(videoId), vodTotalSeconds); // Settings > Player
    // chat heatmap on the seek bar (vod-heatmap.js). fire-and-forget like the muted segments
    if (getSetting("vodHeatmap")) startChatHeatmap(videoId, vodTotalSeconds); // Settings > Player
    // most-viewed clips of this VOD: seek-bar markers + the Top clips list (get_vod_top_clips in helix.rs)
    if (getSetting("vodTopClips")) invoke("get_vod_top_clips", { videoId: String(videoId) }) // Settings > Player
      .then((r) => playbackControls.setTopClips(r?.clips || [], videoId))
      .catch((err) => console.warn("Failed to load top clips:", err));
  } catch (err) {
    // something else was picked meanwhile: that one owns the screen now
    if (seq !== watchSeq || session.intendedChannel !== `vod:${videoId}`) return;
    setTheaterMode(false);
    setStatus(`Error: ${err}`);
    videoPlaceholder.textContent = `Failed to start VOD: ${err}`;
    // the VOD's chat replay was already started next to the URL lookup: stop it with the VOD
    chat.disconnect();
    showPageAfterFailedStart("this VOD", err);
    session.pageVisible = true;
    session.intendedChannel = null;
    updateBackToStreamBtn();
    resyncChannelInfoBarVisibility();
  }
}

// Kick counterpart of watchVod: plays a finished Kick recording ("kick:<uuid>") via hls.js on Kick's
// proxied master playlist, no streamlink, no Helix. mirrors watchVod line for line; the real
// differences: URL via kick_vod_playback, chat is a "no replay" notice (setKickVodMode), and start()
// runs with kickVod:true so the Twitch-only side fetches don't fire. resume shares watchVod's store
async function watchKickVod(videoId, vodTotalSeconds = 0, startPositionSecs) {
  hideRaidBanner();
  hideLurkRecap();
  if (!videoId) return;
  closeMultiviewBar();
  const seq = ++watchSeq;

  // same resume rules as watchVod: only a plain card click consults saved progress; an explicit number (even 0) always wins
  if (startPositionSecs == null) {
    startPositionSecs = 0;
    try {
      const saved = await invoke("get_vod_progress", { videoId });
      if (saved && saved.position_secs < saved.total_secs - VOD_RESUME_END_THRESHOLD_SECS) {
        startPositionSecs = saved.position_secs;
      }
    } catch (err) {
      console.warn("Failed to check saved VOD progress:", err);
    }
    // something else was picked, or it was stopped, while the saved position loaded
    if (seq !== watchSeq) return;
  }

  if (session.playing) {
    maybeSaveVodProgress();
    playbackControls.stop();
    session.playing = false;
    syncWatchBtn();
  }
  endRelay();

  // starting playback always returns to the full-size player: if the mini player was floating (we
  // came from a page while something played), turn it off first so the new video doesn't open inside
  // it. must run before the pages' hide() so its floating inline styles are cleared first
  deactivateMiniPlayer();
  resetMiniPlayerDismissal();
  homeFeed.hide();
  browsePage.hide();
  videosPage.hide();
  hideOfflineView();
  vodsPage.hide();
  session.pageVisible = false;
  session.intendedChannel = `vod:${videoId}`;
  if (session.kickFailover) invoke("stop_kick_chat").catch(() => {});
  session.kickFailover = null; // fresh session, any previous Kick live/failover is over
  setStatus("Starting Kick VOD…");
  videoPlaceholder.textContent = "Resolving Kick VOD…";
  videoPlaceholder.style.display = "flex";

  theaterOnWatch(); // Auto theater mode, or theater as you last had it (Remember my layout)
  session.currentQuality = "best";

  try {
    // same overlap as watchVod: the chat swap and the URL resolution are independent, so run them concurrently
    const [, m3u8Url] = await Promise.all([
      chat.setKickVodMode(),
      invoke("kick_vod_playback", { videoId }),
    ]);
    // same stale-session guard as watchVod: a slower resolution here must not clobber a newer session the user started while it was in flight
    if (session.intendedChannel !== `vod:${videoId}`) return;
    session.playing = true;
    rememberSession({ kind: "kickVod", id: videoId, vodTotalSeconds });
    syncWatchBtn();
    setStatus("Playing Kick VOD");
    videoPlaceholder.style.display = "none";
    playbackControls.start(
      `vod:${videoId}`,
      m3u8Url,
      session.currentQuality,
      vodTotalSeconds,
      startPositionSecs,
      { kickVod: true }
    );
    if (!playbackStarted()) return;
    resyncChannelInfoBarVisibility();
  } catch (err) {
    if (seq !== watchSeq || session.intendedChannel !== `vod:${videoId}`) return;
    setTheaterMode(false);
    setStatus(`Error: ${err}`);
    videoPlaceholder.textContent = `Failed to start Kick VOD: ${err}`;
    showPageAfterFailedStart("this VOD", err);
    session.pageVisible = true;
    session.intendedChannel = null;
    updateBackToStreamBtn();
    resyncChannelInfoBarVisibility();
  }
}

// Kick-mode direct watch: the toggle's counterpart to watchChannel(). skips every Twitch step
// (Helix, IRC, streamlink) and goes straight to the Kick lookup + the shared attachKickStream() the
// failover paths use, so it lands in the identical config without ever being a Twitch session. state and stale guards mirror watchChannel's offline->Kick branch
async function watchKickChannel(channel) {
  hideRaidBanner();
  channel = (channel || "").trim().toLowerCase();
  if (!channel) return;
  closeMultiviewBar();
  watchSeq++;
  session.intendedChannel = channel;
  if (session.kickFailover) invoke("stop_kick_chat").catch(() => {});
  session.kickFailover = null;

  if (session.playing) {
    playbackControls.stop();
    session.playing = false;
    syncWatchBtn();
  }
  endRelay();

  // starting playback always returns to the full-size player: if the mini player was floating (we
  // came from a page while something played), turn it off first so the new video doesn't open inside
  // it. must run before the pages' hide() so its floating inline styles are cleared first
  deactivateMiniPlayer();
  resetMiniPlayerDismissal();
  homeFeed.hide();
  browsePage.hide();
  videosPage.hide();
  hideOfflineView();
  vodsPage.hide();
  session.pageVisible = false;
  hideDropsBanner();
  hideChannelInfoBar(); // clear the previous channel's; attachKickStream repopulates from the Kick payload
  setStatus(`Looking up ${channel} on Kick...`);
  videoPlaceholder.textContent = "Resolving Kick stream...";
  videoPlaceholder.style.display = "flex";

  let info = null;
  try {
    info = await invoke("get_kick_stream", { slug: channel });
  } catch (err) {
    console.warn("[kick] direct watch lookup failed:", err);
    if (session.intendedChannel !== channel) return;
    setTheaterMode(false);
    setStatus(`Couldn't reach Kick for ${channel}`);
    videoPlaceholder.textContent = `Couldn't check ${channel} on Kick - try again`;
    updateBackToStreamBtn();
    return;
  }
  if (session.intendedChannel !== channel) return; // user moved on mid-lookup

  if (!info) {
    // live lookup said "not live", but the channel may still EXIST, and Kick chatrooms stay open offline. rather than a dead-end "offline" with no chat, connect chat and show the info bar, like kick.com's offline page. Ok(None) from get_kick_channel_chat_info means a genuine 404
    let chatInfo = null;
    try {
      chatInfo = await invoke("get_kick_channel_chat_info", { slug: channel });
    } catch (err) {
      console.warn("[kick] offline chat-info lookup failed:", err);
    }
    if (session.intendedChannel !== channel) return; // user moved on mid-lookup

    setTheaterMode(false);
    session.playing = false;
    syncWatchBtn();
    videoPlaceholder.style.display = "flex";

    if (chatInfo && chatInfo.chatroom_id) {
      setStatus(`#${channel} (Kick - offline)`);
      videoPlaceholder.textContent = `${channel} is offline - chat is live`;
      showOfflineView(channel, true);
      // chat lives independently of the video: connect it so an offline channel's chat is readable and (logged in) sendable
      await chat
        .connectKick(
          channel,
          chatInfo.chatroom_id,
          chatInfo.broadcaster_user_id,
          chatInfo.subscriber_badges,
        )
        .catch((err) => console.warn("[kick] failed to start offline Kick chat:", err));
      // populate the info bar from the offline identity we already have, so the offline channel still shows its avatar and name
      updateKickChannelInfoBar(channel, {
        display_name: chatInfo.display_name,
        avatar: chatInfo.avatar,
        verified: Boolean(chatInfo.verified),
        title: "",
        category: "",
        viewer_count: undefined,
        tags: [],
        is_mature: false,
      });
      resyncChannelInfoBarVisibility();
    } else {
      // genuine 404 (or no chatroom), the real "doesn't exist" case
      setStatus(`#${channel} (Kick)`);
      videoPlaceholder.textContent = `${channel} doesn't exist on Kick`;
      hideChannelInfoBar();
    }
    updateBackToStreamBtn(); // session.playing is false, the pill stays hidden
    return;
  }

  session.playing = true;
  rememberSession({ kind: "kickLive", id: channel });
  syncWatchBtn();
  theaterOnWatch(); // Auto theater mode, or theater as you last had it (Remember my layout)
  session.liveDvrInfo = null; // stale session state; attachKickStream re-arms Kick DVR via resolveKickDvr
  session.liveDvrM3u8Cache = null;
  videoPlaceholder.style.display = "none";
  await attachKickStream(
    channel,
    info,
    `Now playing ${channel} on Kick`,
  );
  playbackStarted();
  resyncChannelInfoBarVisibility();
}

// the button triggers; platform.js owns the state; this block owns everything VISIBLE about a flip. data rerouting needs no code here, home/browse/sidebar call feedInvoke() (see platform.js)

const platformToggleBtn = document.getElementById("platform-toggle");

// Kick login button + state (used by applyPlatformUi below, so declared first). the full OAuth wiring is further down; these just need to exist before the first applyPlatformUi()
const kickLoginBtn = document.getElementById("kick-login-btn");
const kickUserMenuEl = document.getElementById("kick-user-menu");
const kickUserMenuSignout = document.getElementById("kick-user-menu-signout");
let kickOAuthConfigured = false; // resolved async at startup (below)
let kickLogin = null;

// Kick sign-out dropdown, mirroring TwitchAuth's user menu (auth.js): the username button opens a flyout with an explicit Sign out. same #user-menu CSS and position-from-rect approach
function positionKickUserMenu() {
  const rect = kickLoginBtn.getBoundingClientRect();
  kickUserMenuEl.style.left = "";
  kickUserMenuEl.style.right = `${window.innerWidth - rect.right}px`;
  kickUserMenuEl.style.top = `${rect.bottom + 4}px`;
  kickUserMenuEl.style.bottom = "";
}
function toggleKickUserMenu() {
  const opening = !kickUserMenuEl.classList.contains("open");
  if (opening) positionKickUserMenu();
  kickUserMenuEl.classList.toggle("open", opening);
}
function closeKickUserMenu() {
  kickUserMenuEl.classList.remove("open");
}
// close on any outside click, same as the Twitch menu
document.addEventListener("click", () => closeKickUserMenu());
kickUserMenuSignout.addEventListener("click", async () => {
  closeKickUserMenu();
  await invoke("kick_logout").catch(() => {});
  setKickLoggedInUi(null);
});

// everything about the chrome that reflects the platform: the toggle's label/border, the launcher placeholder, and the Followed section (on both platforms, Twitch's is Helix-backed and needs login, Kick's is the local follow list). called at startup and on every flip
function applyPlatformUi() {
  const kick = isKick();
  // flips every accent color in the stylesheet at once, the CSS variables at the top of styles.css key off body.kick-mode
  document.body.classList.toggle("kick-mode", kick);
  const platformLabel = platformToggleBtn.querySelector(".platform-label");
  if (platformLabel) platformLabel.textContent = kick ? "Kick" : "Twitch";
  else platformToggleBtn.textContent = kick ? "Kick" : "Twitch";
  platformToggleBtn.classList.toggle("platform-kick", kick);
  // icon only in the header: which platform, and what a click does, in the tooltip
  platformToggleBtn.title = kick ? "Kick (click to switch to Twitch)" : "Twitch (click to switch to Kick)";
  platformToggleBtn.setAttribute("aria-label", platformToggleBtn.title);
  platformToggleBtn.classList.toggle("platform-twitch", !kick);
  channelInput.placeholder = kick ? "Kick channel name" : "Search or paste a link";
  // section titles per platform: Kick says "Following", Twitch "Followed Channels". the Twitch login prompt inside applies only to Twitch mode (Kick's local follows need no login)
  const followedTitle = document.getElementById("followed-section-title");
  if (followedTitle) followedTitle.textContent = kick ? "Following" : "Followed Channels";
  const followedPrompt = document.getElementById("followed-login-prompt");
  if (followedPrompt) {
    followedPrompt.style.display = kick || sidebar.loggedIn ? "none" : "";
  }
  // the live rail's label per platform: Twitch keeps "Live Channels"; Kick matches kick.com's "Recommended" (styles.css restyles the header and dots under body.kick-mode)
  const topLiveTitle = document.getElementById("top-live-section-title");
  if (topLiveTitle) topLiveTitle.textContent = kick ? "Recommended" : "Live Channels";
  // login buttons swap with the mode so only the relevant one shows. the Kick button additionally appears only if this build can start a Kick login OR the user has a restored session, see the next line
  loginBtn.style.display = kick ? "none" : "";
  // show the Kick button whenever this build can START a login OR the user is already logged in, else a build that lost its config (or hasn't finished the async check) would hide the logged-in pill along with the button, despite a usable restored session
  kickLoginBtn.style.display = kick && (kickOAuthConfigured || kickLogin) ? "" : "none";
}

platformToggleBtn.addEventListener("click", () => togglePlatform());

onPlatformChange(() => {
  applyPlatformUi();
  // feeds hold the other platform's data, drop and refetch (each hook refetches now only if its page shows, else marks itself stale for its next show())
  homeFeed.reloadForPlatformChange();
  browsePage.reloadForPlatformChange();
  sidebar.refreshTopLive();
  sidebar.refreshCategories();
  sidebar.updateLinkCard();
  sidebar.refreshFollowed(); // platform-branched inside (Kick = local follows)
  // deliberately NOT touched: the currently-playing session. the toggle changes what Home/Browse/search point at going forward; yanking a stream someone's watching because they flipped a browse switch would be hostile
});

// Kick login is its own flow (kick_oauth.rs): a green button (Kick mode only), an OS-browser PKCE
// round-trip, a result event with the username. state here is minimal, the chat pane owns whether
// sending is enabled; this just tracks logged-in/out for the button and tells the pane

// what the welcome's sign-in card needs (welcome.js): who's signed in, and the usual sign-in buttons' flows
configureWelcome({
  link: linkAccount,
  twitch: { loggedIn: () => (auth.login ? loginBtn.title || auth.login : null), login: () => auth.startLogin() },
  kick: { available: () => kickOAuthConfigured, loggedIn: () => kickLogin, login: () => kickLoginBtn.click() },
  depsChanged: () => checkStreamDeps(),
});

// Settings > App > Tabs & header: the tabs that slide out and the menu under your profile picture
if (!isAndroid) initCompactHeader({
  account: () => (isKick()
    ? { kick: true, login: kickLogin, name: kickLogin, canLogIn: kickOAuthConfigured, logIn: () => kickLoginBtn.click(), signOut: () => kickUserMenuSignout.click() }
    : { kick: false, login: auth.login, name: auth.login ? loginBtn.title || auth.login : null, canLogIn: true, logIn: () => loginBtn.click(), signOut: () => document.getElementById("user-menu-signout")?.click(),
        link: auth.login && accountLinked() === false ? () => linkAccount() : null }),
  openSettings: () => openSettingsPanel(),
  openChannel: ({ kick, login }) => { channelInput.value = login; if (kick) watchKickChannel(login); else watchChannel(login); },
});

function setKickLoggedInUi(login) {
  kickLogin = login || null;
  const loggedIn = Boolean(kickLogin);
  kickLoginBtn.classList.toggle("logged-in", loggedIn);
  // icon only in the header (styles.css): the name or "Log in" is the tooltip
  kickLoginBtn.textContent = loggedIn ? kickLogin : "Log in with Kick";
  kickLoginBtn.title = loggedIn ? `${kickLogin} (Kick account)` : "Log in with Kick";
  kickLoginBtn.setAttribute("aria-label", kickLoginBtn.title);
  // the chat pane decides sendability from this plus the broadcaster id
  chat.setKickLoggedIn(loggedIn, kickLogin);
}

kickLoginBtn.addEventListener("click", async (e) => {
  if (kickLogin) {
    // logged in -> open the sign-out dropdown (like the Twitch button). stopPropagation so the outside-click handler doesn't immediately close it
    e.stopPropagation();
    toggleKickUserMenu();
    return;
  }
  try {
    await invoke("start_kick_oauth_login");
    // the browser opens; completion arrives via the kick-oauth-result event below. nothing to await here
  } catch (err) {
    console.warn("[kick] login failed to start:", err);
    showAppToast(`Couldn't start the Kick login: ${typeof err === "string" ? err : err?.message || "try again"}`, { error: true });
  }
});

listen("kick-oauth-result", (event) => {
  const { ok, login, error } = event.payload || {};
  if (ok) {
    setKickLoggedInUi(login || "Kick user");
  } else {
    console.warn("[kick] login failed:", error);
    if (error) showAppToast(`Kick login didn't finish: ${error}`, { error: true });
    setKickLoggedInUi(null);
  }
});

// startup: find out whether Kick login is available in this build, then apply platform UI (which needs kickOAuthConfigured for the button), then restore any existing Kick session
(async () => {
  try {
    kickOAuthConfigured = Boolean(await invoke("kick_oauth_configured"));
  } catch {
    kickOAuthConfigured = false;
  }
  applyPlatformUi(); // re-run now that kickOAuthConfigured is known
  // tell the chat pane too, it decides whether Kick chat's read-only composer shows "log in to chat" (disabled) or hides with an explanation (login unavailable in this build)
  chat.setKickOAuthConfigured(kickOAuthConfigured);
  // always attempt to restore a saved session regardless of kickOAuthConfigured: that flag only gates a NEW login (needs a client secret); restoring an issued token just needs the file + a bearer call. gating this on it dropped otherwise-usable logins when the config check missed
  try {
    // named kickSession, not `session`, `session` is the imported app-state module, and shadowing it here would trap anyone later reaching for playback state
    const kickSession = await invoke("restore_kick_session");
    if (kickSession && kickSession.login) {
      setKickLoggedInUi(kickSession.login);
      applyPlatformUi(); // re-run again: kickLogin now affects the pill's visibility too
    }
  } catch {
    // not logged in / unrecoverable, stay logged out silently
  }
})();

applyPlatformUi();

// a streamlink update (streamlink-update.js) replaces files the running streamlink has open, so a live Twitch
// stream playing through it pauses for the install and restarts afterwards. VODs, Kick and native-HLS live don't
// keep a streamlink running
let restartAfterStreamlinkUpdate = false;
window.addEventListener("mosaic:streamlink-update", async (e) => {
  const phase = e.detail?.phase;
  if (phase === "start") {
    const cur = session.intendedChannel || "";
    restartAfterStreamlinkUpdate = session.playing && !!cur && !cur.startsWith("vod:")
      && !session.useNativeHlsForLive && !session.kickFailover && !playbackControls._isKickSession;
    if (restartAfterStreamlinkUpdate) {
      playbackControls.expectRelayTeardown(); // a planned stop, not a dead stream (no Kick failover)
      await invoke("stop_stream").catch(() => {});
    }
  } else if (phase === "done" && restartAfterStreamlinkUpdate) {
    restartAfterStreamlinkUpdate = false;
    restartStreamWithQuality(session.currentQuality);
  }
});

// WebView2's memory saver (app_extras.rs set_memory_saver): on while the window is hidden (tray, minimized) and
// no video is playing anywhere in it, so WebView2 gives back memory it doesn't need; off the moment it's back
let memorySaverOn = false;
function syncMemorySaver() {
  const playing = [...document.querySelectorAll("video")].some((v) => !v.paused && !v.ended);
  // lurking (lurk-mode.js) plays audio only, which needs little of what the saver takes back
  // isAway(): minimized or in the tray (only the tray reports the page hidden, main.rs)
  const on = isAway() && (!playing || lurkActive());
  if (on === memorySaverOn) return;
  memorySaverOn = on;
  invoke("set_memory_saver", { on }).catch(() => {});
}
document.addEventListener("visibilitychange", syncMemorySaver);
document.addEventListener("mosaic:lurk", syncMemorySaver);
document.addEventListener("mosaic:away", syncMemorySaver);
// hiding to the tray stops playback just before the window hides; a video paused while minimized counts too
document.addEventListener("pause", () => { if (isAway()) syncMemorySaver(); }, true);

// macOS native-HLS toggle: whether Twitch LIVE plays via native HLS/hls.js (get_live_m3u8_url +
// attachHlsDvr) instead of the fMP4 byte-relay + MSE. defaults ON for macOS (WebKit MSE is unreliable),
// OFF elsewhere (byte-relay works and splices ads better)
{
  const isMac = /Mac|iPhone|iPad/i.test(navigator.platform)
    || /Mac OS X/i.test(navigator.userAgent);
  // Android has no streamlink byte-relay: its live playlists come straight from Twitch via the local proxy
  session.useNativeHlsForLive = isMac || isAndroid;

}

function syncWatchBtn() {
  watchBtn.textContent = session.playing ? "Stop" : "Watch";
  watchBtn.closest(".channel-launcher").classList.toggle("idle", !session.playing); // no Watch button on Twitch: it's a search
}

// Enter in the channel input = Watch. NOT routed through watchBtn.click(): while playing that button reads Stop, so Enter would have stopped playback. calling the watch functions directly also makes Enter the way to SWITCH channels mid-playback. the input blurs after so player shortcuts take over
channelInput.addEventListener("keydown", (e) => {
  if (searchOpen()) return; // the search's own keys
  if (e.key === "ArrowDown" && !isKick()) { e.preventDefault(); searchFromBox(); return; }
  if (e.key !== "Enter") return;
  if (!channelInput.value.trim()) return;
  if (watchFromInput()) channelInput.blur();
});

// On Twitch the box is the search (command-palette.js): the results open under it when you click it or type in it. on
// Kick it takes a channel name, as the search is Twitch's. the channel you're watching stays in the box, selected,
// so typing replaces it
const playingName = () => (session.playing ? String(playbackControls.currentChannel || "").replace(/^.*:.*$/, "") : "");
const searchFromBox = (text = "") => openCommandPalette(text, { box: channelInput.closest(".channel-launcher"), restore: playingName() });
channelInput.addEventListener("mousedown", (e) => {
  if (isKick() || e.button !== 0 || searchOpen()) return; // open already: the click places the cursor
  e.preventDefault();
  channelInput.value = playingName();
  channelInput.focus();
  channelInput.select();
  searchFromBox();
});
channelInput.addEventListener("input", (e) => {
  if (isKick() || searchOpen() || !e.isTrusted || e.isComposing || !channelInput.value.trim()) return;
  searchFromBox(channelInput.value);
});

// the Watch box takes a name or a pasted link (channel-input.js): a twitch.tv / kick.com link opens that
// channel on its own platform, a twitch.tv/videos link opens the VOD. anything else used to go out as a
// channel name ("https://www.twitch.tv/x is offline", chat "invalid channel", a Follow button for it)
function watchFromInput() {
  const parsed = parseChannelInput(channelInput.value, isKick() ? "kick" : "twitch");
  if (!parsed) {
    showAppToast("That isn't a channel name or a Twitch / Kick link", { error: true });
    return false;
  }
  if (parsed.vod) {
    channelInput.value = "";
    setPlatform("twitch");
    watchVod(parsed.vod);
    return true;
  }
  setPlatform(parsed.platform);
  channelInput.value = parsed.channel;
  if (parsed.platform === "kick") watchKickChannel(parsed.channel);
  else watchChannel(parsed.channel);
  return true;
}

// Full stop of playback + relay teardown, shared by the Stop button and by hiding to tray (so a
// tray-minimized app is quiet and lightweight rather than streaming in the background).
function stopPlayback({ returnToPage = true, goHome = false } = {}) {
  cancelSleepTimer(); // stopped by hand (or by the timer itself): nothing left to count down to
  syncPreload(3000); // what you were watching can be preloaded again
  watchSeq++; // a VOD still looking up where you left off doesn't start after this
  hideOfflineView(); // an offline channel's past broadcasts go with it
  // a stream still loading counts too: playing is only set once start_stream answers, and clearing
  // intendedChannel below is what makes that in-flight start give up instead of playing on
  if (!session.playing && !session.intendedChannel) return;
  hideRaidBanner();
  _heatmapHandle?.cancel(); // stop sampling a VOD we're leaving
  maybeSaveVodProgress();
  session.intendedChannel = null;
  forgetSession(); // explicit Stop must not be undone by a later reload
  if (session.kickFailover) invoke("stop_kick_chat").catch(() => {});
  session.kickFailover = null;
  session.liveDvrInfo = null;
  session.liveDvrM3u8Cache = null;
  chat.disconnect();
  playbackControls.stop();
  endRelay();
  session.playing = false;
  deactivateMiniPlayer();   // no stream to preview once stopped
  resetMiniPlayerDismissal();
  setTheaterMode(false);
  setStatus("Stopped");
  hideDropsBanner();
  hideChannelInfoBar();
  resetDropsDismissal();
  videoPlaceholder.style.display = "none";
  if (returnToPage) {
    if (goHome) {
      // tray-hide path: always land on Home so reopening shows a clean home page, not the last
      // browse/vods page or a leftover stream frame
      browsePage.hide();
      videosPage.hide();
      vodsPage.hide();
      homeFeed.show();
    } else if (session.lastActivePage === "browse") browsePage.show();
    else if (session.lastActivePage === "videos") videosPage.show();
    else if (session.lastActivePage === "vods") vodsPage.show(session.vodsChannel, { kick: session.vodsChannelIsKick });
    else homeFeed.show();
    session.pageVisible = true;
  }
  updateBackToStreamBtn();
  syncWatchBtn();
}

watchBtn.addEventListener("click", async () => {
  if (session.playing) {
    stopPlayback();
    channelInput.value = ""; // the box is a search: a name left in it couldn't be removed
  } else if (channelInput.value.trim()) {
    watchFromInput();
  }
});

// Settings > Player > Preload favorites (preload.js): live favorites, the picks, and when to pause. after a
// stream starts or stops it's told again a little later, so the channel you left can be preloaded again
let preloadPausedForTray = false;
window.addEventListener("focus", () => { if (preloadPausedForTray) { preloadPausedForTray = false; syncPreload(); } });
initPreload({
  liveFavorites: () => { try { return sidebar.getLiveFavorites(); } catch { return []; } },
  allFavorites: () => { try { return sidebar.getFavorites(); } catch { return []; } },
  lowLatency: () => !!session.lowLatency,
  // the macOS native-HLS path doesn't use the relay, so there's nothing to hand a preload to
  // nor while lurking (lurk-mode.js): background streams would undo what lurking saves
  paused: () => preloadPausedForTray || lurkActive() || !!session.useNativeHlsForLive,
});
document.addEventListener("mosaic:lurk", (e) => syncPreload(e.detail?.on ? 0 : 3000));

// Close-to-tray: push the saved preference to the backend at startup (default on), and stop playback
// whenever the window is hidden to the tray so the app stays quiet and light while still receiving
// whispers and live/category notifications (those run in the still-alive webview).
{
  const closeToTray = getSetting("closeToTray");
  invoke("set_close_to_tray", { enabled: closeToTray }).catch(() => {});
  listen("hidden-to-tray", () => {
    // nothing preloads while Mosaic sits in the tray; it starts again when the window comes back
    preloadPausedForTray = true;
    syncPreload(0);
    // lurk mode keeps a live stream going as audio only instead (lurk-mode.js)
    if (lurkNow()) return;
    // MultiView's tiles are their own players: left open, they kept playing in the tray
    closeMultiviewForTray();
    // Fully stop and return to Home so reopening from the tray shows a clean home page rather than a
    // disconnected chat + empty black stream frame.
    // also a stream or VOD still loading (playing is false until it starts): stopping keeps it from starting in
    // the hidden window. with nothing at all going on, stopPlayback does nothing
    stopPlayback({ returnToPage: true, goHome: true });
    // Strip the previous channel's chat so a restored window doesn't show stale messages.
    try { chat.clearChatMessages(); } catch { /* ignore */ }
  });
  // the toggle UI lives in the chat settings gear menu now (wired where that menu is built)
}

// WebView2 sleep/wake surface-desync recovery. symptom: after sleep the content is stuck at its old
// size in the top-left with black margins (WebView2 missed the resize on resume). acts ONLY on a
// genuine desync, it compares the webview's believed size against the OS window's real inner size, so a
// normal alt-tab is a no-op; only a real mismatch nudges the window a pixel and back to force a surface recompute
{
  let _recovering = false;
  const recoverIfDesynced = async () => {
    if (_recovering) return;
    _recovering = true;
    try {
      const factor = window.devicePixelRatio || 1;
      const webviewPhysW = Math.round(window.innerWidth * factor);
      const webviewPhysH = Math.round(window.innerHeight * factor);
      const inner = await appWindow.innerSize(); // physical px from Tauri
      // fullscreen can't be nudged by size or maximize: re-apply it instead (layout.js)
      if (isAppFullscreen()) { await fixFullscreenSurface(); return; }
      // allow a couple px of rounding slack; a real desync is tens-to-hundreds of px off (the whole black-margin
      // gap). both axes: a missed HEIGHT change leaves a strip at the bottom with the bare window showing
      if (Math.abs(inner.width - webviewPhysW) > 4 || Math.abs(inner.height - webviewPhysH) > 4) {
        console.log(
          `[resize-recovery] desync detected (webview ${webviewPhysW}px vs window ${inner.width}px); nudging`,
        );
        // a maximized window can't be nudged by setSize (Windows un-maximizes it, and inner+1 just clamps back to the work area, so nothing recomputes). toggle maximize instead: the restore<->maximize resize forces the surface recompute AND keeps the window maximized
        if (await appWindow.isMaximized()) {
          await appWindow.unmaximize();
          await appWindow.maximize();
        } else {
          const { PhysicalSize } = await import("@tauri-apps/api/window");
          await appWindow.setSize(new PhysicalSize(inner.width + 1, inner.height));
          await appWindow.setSize(new PhysicalSize(inner.width, inner.height));
        }
      }
    } catch (err) {
      console.warn("[resize-recovery] check failed:", err);
    } finally {
      _recovering = false;
    }
  };
  // check on visibility/focus, when a post-sleep desync first shows. the mismatch guard makes a normal alt-tab a no-op
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") recoverIfDesynced();
  });
  window.addEventListener("focus", recoverIfDesynced);
}

// (Removed: the resize listener, 500ms poll, and onMoved() that kept mpv's native window glued to
// #video-region. #video-element resizes via normal CSS now, with no second native surface.)

// (Removed: the onFocusChanged workaround for a native-mpv repaint bug where restoring from tray
// left the frame black. #video-element is normal webview content, repainted like everything else on
// show, with no native surface to nudge.)

