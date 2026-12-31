// VOD playback via HLS.js. live uses the Rust relay + MSE, but for VODs HLS.js is the right
// tool: native fMP4 HLS, its own buffering, instant seeking (set currentTime and it loads
// the segments)

import Hls from "hls.js";
// hls.js unpacks video in this worker. without its address it quietly does that on the page's own thread
import workerPath from "hls.js/dist/hls.worker.js?url";
import { getSetting } from "./settings.js";

export { Hls, workerPath };

function liveRewindSeconds() {
  const v = Number(getSetting("liveRewindSecs"));
  return v === 30 || v === 60 || v === 120 ? v : 120;
}

export function attachHlsVod(videoEl, m3u8Url, {
  startPosition = 0,
  onFatalError   = null,
  // small-window mode (PiP): cap quality to the rendered size and keep buffers modest.
  // without it hls.js's default startLevel grabs the source variant, so a 480px PiP pulled
  // multi-MB segments and fought the main player, which showed as multi-second black screens
  smallPlayer = false,
  // Kick's live session (attachHlsDvr/startKick): a real live m3u8 with its own rolling DVR
  // window, not a finite VOD. the 30s back buffer suits scrubbing a complete Twitch VOD; here
  // a wider one avoids re-fetch churn on repeated backward scrubs within Kick's window
  liveEdge = false,
  // MultiView's tiles: assume a decent connection from the start. hls.js otherwise begins at its lowest quality and
  // climbs, which looked bad each time a tile opened (it still drops when the connection can't keep up)
  startHigh = false,
  // so the PiP window's hls output is distinguishable from the main player's
  logPrefix = "[hls.js]",
  // a phone's Twitch live stream (playback-controls.js): false, or { lowLatency }. hls.js's own default plays 3
  // segments (about 6s) behind the newest one. Without Low latency this plays 2 behind; with it, the playlist
  // also lists the segments Twitch is still making (stream_relay.rs prefetch_as_segments), so 3 behind its end
  // is closer to live than 2 behind the finished ones. Either way it speeds up a little (at most 1.1x, voices
  // keep their pitch) when it drifts further back, and jumps ahead when it's fallen far behind (after the app
  // was in the background, say)
  closeToLive = false,
} = {}) {
  if (!Hls.isSupported()) {
    // native HLS (Safari / some Chromium)
    videoEl.src = m3u8Url;
    if (startPosition > 0) {
      videoEl.addEventListener("loadedmetadata", () => {
        videoEl.currentTime = startPosition;
      }, { once: true });
    }
    videoEl.play().catch(() => {});
    return null;
  }

  const hls = new Hls({
    // jump straight to startPosition instead of buffering from 0
    startPosition,
    enableWorker: true,
    workerPath,

    // 30s back for smooth backward scrubs, 60s ahead for instant in-range seeks. smallPlayer
    // trims all of it (PiP doesn't scrub); liveEdge keeps as much back buffer as Kick's window allows
    // live (Kick): as far back as Settings > Player > Live rewind, like Twitch's relay. it used to be unlimited,
    // growing until the browser's own cap (~150 MB of video); seeking further back within Kick's window refetches
    backBufferLength:   smallPlayer ? 10 : (liveEdge ? liveRewindSeconds() : 30),
    maxBufferLength:    smallPlayer ? 20 : 60,
    maxMaxBufferLength: smallPlayer ? 40 : 120,

    // pick a level matching the rendered size, not the manifest's source variant
    capLevelToPlayerSize: smallPlayer,
    ...(startHigh ? { abrEwmaDefaultEstimate: 8_000_000, abrEwmaDefaultEstimateMax: 8_000_000 } : {}),

    // Twitch fMP4 segments can have big pts/dts gaps at ad/chapter boundaries, don't be strict
    maxFragLookUpTolerance: 0.5,

    // no captions/subtitles: hls.js otherwise decodes closed captions embedded in the video (streamers
    // with a captions extension or Twitch auto-captions) and SHOWS them by default, with no way to turn
    // them off. Twitch's own player keeps captions off unless you ask for them
    enableCEA708Captions: false,
    subtitleDisplay: false,

    ...(closeToLive ? {
      liveSyncDurationCount: closeToLive.lowLatency ? 3 : 2,
      liveMaxLatencyDurationCount: closeToLive.lowLatency ? 10 : 8,
      maxLiveSyncPlaybackRate: 1.1,
    } : {}),
  });

  // a rewound live stream can ask for a moment its recording doesn't have yet (it's written a minute or more behind).
  // the browser then goes to the end, takes the video as finished, and play() starts a finished one from 0:00: so
  // start at the newest part there is instead
  if (startPosition > 0) {
    hls.once(Hls.Events.LEVEL_LOADED, (_, { details }) => {
      const newest = Math.max(0, details.edge - 15);
      if (startPosition <= newest) return;
      console.log(`${logPrefix} ${startPosition.toFixed(0)}s isn't there yet, starting at ${newest.toFixed(0)}s`);
      // from scratch: hls.js can lose a start position that's changed while it's loading
      setTimeout(() => {
        if (hls.media !== videoEl) return; // closed meanwhile
        hls.config.startPosition = newest;
        hls.detachMedia();
        hls.once(Hls.Events.MANIFEST_PARSED, () => { videoEl.play().catch(() => {}); });
        hls.loadSource(m3u8Url);
        hls.attachMedia(videoEl);
      }, 0);
    });
  }

  hls.loadSource(m3u8Url);
  hls.attachMedia(videoEl);

  // when a black screen lingers, these say which stage ate the time (playlist vs fragment vs decode)
  const t0 = performance.now();
  const sinceStart = () => `+${((performance.now() - t0) / 1000).toFixed(1)}s`;
  hls.once(Hls.Events.MANIFEST_PARSED, (_, data) => {
    console.log(`${logPrefix} ${sinceStart()} manifest parsed (${data?.levels?.length ?? "?"} levels)`);
  });
  hls.once(Hls.Events.FRAG_BUFFERED, () => {
    console.log(`${logPrefix} ${sinceStart()} first fragment buffered`);
  });
  videoEl.addEventListener("playing", () => {
    console.log(`${logPrefix} ${sinceStart()} first frame playing`);
  }, { once: true });

  hls.once(Hls.Events.MANIFEST_PARSED, () => {
    videoEl.play().catch(() => {});
  });

  // bounded network-error recovery. the old code retried network errors forever and never
  // reached onFatalError, so a manifest that can never load (dead localhost proxy port) spun
  // ERR_CONNECTION_REFUSED and the caller's fallback never ran. manifest failures get 2 retries,
  // mid-stream errors keep the generous retry, capped at 5 in a row
  let manifestRetries = 0;
  let consecutiveNetErrors = 0;
  hls.on(Hls.Events.FRAG_BUFFERED, () => { consecutiveNetErrors = 0; });
  hls.on(Hls.Events.ERROR, (_, data) => {
    if (!data.fatal) return;
    console.error(`${logPrefix} fatal error:`, data.type, data.details);
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
      const manifestStage = data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR
        || data.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT
        || data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR;
      if (manifestStage ? ++manifestRetries > 2 : ++consecutiveNetErrors > 5) {
        console.error(`${logPrefix} network-error retries exhausted - giving up on this URL`);
        onFatalError?.(data);
        return;
      }
      hls.startLoad();
    } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      hls.recoverMediaError();
    } else {
      onFatalError?.(data);
    }
  });

  return hls;
}
