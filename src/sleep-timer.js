// Sleep timer: stop playback after 15/30/60/90 minutes, or when the VOD you're on ends. Off by default and
// never remembered, so every launch starts with it off (falling asleep to a stream shouldn't carry over to
// tomorrow's). Set from the player's settings menu (playback-controls.js, appendSleepRow); main.js gives it
// the stop to run (configureSleepTimer) and cancels it when playback is stopped any other way.
//
// The last 20 seconds turn the volume down gently before the stop, and a toast says a minute ahead.

import { showAppToast } from "./app-toast.js";

const FADE_MS = 20_000;
let mode = null; // null (off), a number of minutes, or "end" (the end of this VOD)
let deadline = 0;
let tick = null;
let warned = false;
let faded = null; // { el, volume } while the volume is being lowered, to put it back
let onFire = () => {};
let getVideo = () => null;
let isVod = () => false;
const listeners = new Set();

export function configureSleepTimer(opts) {
  onFire = opts.onFire || onFire;
  getVideo = opts.getVideo || getVideo;
  isVod = opts.isVod || isVod;
}

export function sleepMode() { return mode; }
export function sleepRemainingMs() { return typeof mode === "number" ? Math.max(0, deadline - Date.now()) : 0; }
export function onSleepChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const changed = () => { for (const fn of listeners) { try { fn(mode); } catch { /* a listener's problem */ } } };

function restoreVolume() {
  if (faded) { try { faded.el.volume = faded.volume; } catch { /* element gone */ } faded = null; }
}

function stopTicking() {
  clearInterval(tick); tick = null;
  getVideo()?.removeEventListener("ended", onEnded);
}

export function cancelSleepTimer() {
  if (mode == null) return;
  stopTicking();
  restoreVolume();
  mode = null; deadline = 0; warned = false;
  changed();
}

function fire() {
  stopTicking();
  mode = null; deadline = 0; warned = false;
  changed();
  try { onFire(); } finally {
    restoreVolume(); // the stream is stopped by now; the next one plays at the volume you had
    showAppToast("Sleep timer: playback stopped", { ms: 6000 });
  }
}

function onEnded() { if (mode === "end" && isVod()) fire(); }

function step() {
  if (typeof mode !== "number") return;
  const left = deadline - Date.now();
  if (left <= 0) { fire(); return; }
  if (!warned && left <= 60_000) { warned = true; showAppToast("Sleep timer: stopping in a minute", { ms: 4000 }); }
  if (left <= FADE_MS) {
    const el = getVideo();
    if (el) {
      if (!faded || faded.el !== el) faded = { el, volume: el.volume };
      el.volume = Math.max(0, faded.volume * (left / FADE_MS));
    }
  } else restoreVolume(); // (the timer was moved later while fading)
  changed();
}

// choice: null/"off", 15, 30, 60, 90, or "end"
export function setSleepTimer(choice) {
  stopTicking();
  restoreVolume();
  warned = false;
  if (choice == null || choice === "off") { mode = null; deadline = 0; changed(); return; }
  if (choice === "end") {
    if (!isVod()) { mode = null; changed(); return; }
    mode = "end"; deadline = 0;
    getVideo()?.addEventListener("ended", onEnded);
    changed();
    return;
  }
  const mins = Number(choice);
  if (!(mins > 0)) return;
  mode = mins;
  deadline = Date.now() + mins * 60_000;
  tick = setInterval(step, 1000);
  changed();
}

// a new stream or VOD started: "end of this VOD" doesn't follow you to a live stream, it stays only on
// a VOD (and listens on the same <video>, which is reused)
export function sleepTimerNewSession(vod) {
  if (mode === "end" && !vod) cancelSleepTimer();
}

// "42 min" / "1 min" / "End of VOD", for the menu and the button's tooltip
export function sleepLabel() {
  if (mode === "end") return "at the end";
  if (typeof mode !== "number") return "";
  return `${Math.max(1, Math.ceil(sleepRemainingMs() / 60_000))} min left`;
}
