// Audio normalization (Settings > Player > Normalize volume, off by default): evens out loud and quiet
// moments in the main player, the pop-out (pip.js) and the MultiView streams you hear (normalizeTile).
//
//   video -> compressor -> make-up gain -> limiter -> speakers
//
// The compressor turns loud parts down (above its threshold, by its ratio), the make-up gain lifts
// everything back up so quiet speech gets louder too, and the limiter catches anything that would clip.
// The player's own volume and mute still apply first, so the volume slider works as before.
//
// Nothing is rerouted until the setting is first turned on. A media element can't be un-routed from
// Web Audio once connected, so turning the setting off afterwards switches to a straight pass-through
// (original sound) rather than tearing the graph down.

import { getSetting, onSettingChange } from "./settings.js";

// strength presets: [threshold dB, ratio, knee dB, attack s, release s, make-up gain (linear)]
export const PRESETS = {
  light:    { threshold: -24, ratio: 3,  knee: 18, attack: 0.010, release: 0.25, makeup: 1.6 },  // ~+4 dB
  balanced: { threshold: -32, ratio: 6,  knee: 24, attack: 0.005, release: 0.30, makeup: 2.2 },  // ~+7 dB
  strong:   { threshold: -40, ratio: 12, knee: 30, attack: 0.003, release: 0.35, makeup: 4.5 },  // ~+13 dB
};

let video = null, ctx = null, source = null, comp = null, makeup = null, limiter = null, wired = null;

export function initAudioNormalizer(videoEl) {
  video = videoEl;
  onSettingChange((id) => { if (id === "audioNormalize" || id === "audioNormalizeStrength") apply(); });
  video.addEventListener("play", () => {
    if (!ctx) startWhenAllowed();
    // an AudioContext created without a click may start suspended; playback resumes it
    else if (ctx.state === "suspended") ctx.resume().catch(() => {});
  });
  if (!video.paused) startWhenAllowed(); // the pop-out opens playing
}

// already on when something starts to play: the sound can only be rerouted once an audio context runs, since it goes
// THROUGH that and a stopped one is silent. one is tried right away (it may run in the app, so a stream that starts
// by itself, like the one reopened at startup, is evened out from the beginning too) and used if it does. one that
// doesn't get going is replaced every second; the first click or key always does it. until then the sound plays as
// it is. turning the setting on in Settings is itself a click, so that goes straight to apply()
let waiting = false;
function startWhenAllowed() {
  if (waiting || !getSetting("audioNormalize")) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  waiting = true;
  let trying = null, timer = null, tries = 0;
  const drop = () => { if (trying) { trying.onstatechange = null; trying.close().catch(() => {}); trying = null; } };
  const start = () => {
    if (!waiting) return;
    waiting = false;
    clearTimeout(timer);
    window.removeEventListener("pointerdown", start, true);
    window.removeEventListener("keydown", start, true);
    const running = trying?.state === "running" ? trying : null;
    if (running) running.onstatechange = null; else drop();
    if (!ctx && getSetting("audioNormalize")) apply(running); else running?.close().catch(() => {});
  };
  const attempt = () => {
    drop();
    if (ctx || !getSetting("audioNormalize")) { start(); return; } // turned on or off in Settings meanwhile
    trying = new AC({ latencyHint: "interactive" });
    trying.onstatechange = () => { if (trying?.state === "running") start(); };
    if (trying.state === "running") { start(); return; }
    // blocked rather than slow, after this many: the click it is
    if (++tries < 10) timer = setTimeout(attempt, 1000);
  };
  window.addEventListener("pointerdown", start, true);
  window.addEventListener("keydown", start, true);
  attempt();
}

// ready: an audio context that's already running
function build(ready) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return false;
  ctx = ready || new AC({ latencyHint: "interactive" });
  source = ctx.createMediaElementSource(video);
  ({ comp, makeup, limiter } = chain(ctx));
  return true;
}

// compressor -> make-up gain -> limiter -> speakers, its settings still to come (tune)
function chain(ctx) {
  const comp = ctx.createDynamicsCompressor();
  const makeup = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  // the limiter: a near-brickwall ceiling just under full scale, fast enough to catch peaks
  limiter.threshold.value = -2;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.1;
  comp.connect(makeup);
  makeup.connect(limiter);
  limiter.connect(ctx.destination);
  return { comp, makeup, limiter };
}

// the chosen strength
function tune({ comp, makeup }, t) {
  const p = PRESETS[getSetting("audioNormalizeStrength")] || PRESETS.balanced;
  comp.threshold.setValueAtTime(p.threshold, t);
  comp.ratio.setValueAtTime(p.ratio, t);
  comp.knee.setValueAtTime(p.knee, t);
  comp.attack.setValueAtTime(p.attack, t);
  comp.release.setValueAtTime(p.release, t);
  makeup.gain.setValueAtTime(p.makeup, t);
}

function apply(ready = null) {
  if (!video) return;
  const on = !!getSetting("audioNormalize");
  if (!ctx) {
    if (!on) return;          // never turned on: the audio isn't rerouted at all
    if (!build(ready)) return;
  }
  tune({ comp, makeup }, ctx.currentTime);
  const want = on ? "normalized" : "bypass";
  if (wired !== want) {
    source.disconnect();
    source.connect(on ? comp : ctx.destination);
    wired = want;
  }
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
}

// ---- MultiView's streams (multiview.js): each one you hear gets the same treatment, or it's quieter than the player you
// came from. one audio context for all of them (the main player's, when it has one). a stream is only rerouted once
// it's audible and that context runs: until then it plays as it is, never silent ----
const tiles = new Map(); // video -> { source, comp, makeup, limiter, on }
const asked = new Set(); // audible ones waiting for the context to get going
let tileCtx = null;

function routeTile(v) {
  const on = !!getSetting("audioNormalize");
  let t = tiles.get(v);
  if (!t) {
    if (!on) return;
    try {
      t = { source: tileCtx.createMediaElementSource(v), ...chain(tileCtx), on: null };
    } catch (err) { console.warn("[normalizer] tile:", err); return; }
    tiles.set(v, t);
  }
  tune(t, tileCtx.currentTime);
  if (t.on === on) return;
  t.on = on;
  t.source.disconnect();
  t.source.connect(on ? t.comp : tileCtx.destination);
}

function tilesWaiting() {
  if (tileCtx?.state !== "running") return;
  for (const v of asked) routeTile(v);
  asked.clear();
}

export function normalizeTile(v) {
  if (tiles.has(v)) { if (tileCtx.state === "suspended") tileCtx.resume().catch(() => {}); return; }
  if (!getSetting("audioNormalize")) return;
  if (!tileCtx || tileCtx.state === "closed") {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    tileCtx = ctx?.state === "running" ? ctx : new AC({ latencyHint: "interactive" });
    tileCtx.addEventListener("statechange", tilesWaiting);
  }
  asked.add(v);
  if (tileCtx.state === "suspended") tileCtx.resume().catch(() => {});
  tilesWaiting();
}

// a stream that's gone: its nodes with it
export function releaseTile(v) {
  asked.delete(v);
  const t = tiles.get(v);
  if (!t) return;
  for (const n of [t.source, t.comp, t.makeup, t.limiter]) n.disconnect();
  tiles.delete(v);
}

onSettingChange((id) => {
  if (id === "audioNormalize" || id === "audioNormalizeStrength") for (const v of tiles.keys()) routeTile(v);
});

// for Stats for nerds / diagnostics: how much the compressor is pulling down right now (dB, <= 0)
export function normalizerReduction() {
  return wired === "normalized" && comp ? comp.reduction : null;
}
