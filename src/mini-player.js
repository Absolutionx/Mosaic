// In-app floating stream preview ("mini player").
//
// When a stream is playing and you navigate to Home / Browse / VODs, the page modules hide the video
// frame (inline display:none) but the stream keeps running in the background. This controller instead
// shows that SAME #video-frame as a small draggable box pinned bottom-right, so you can keep an eye on
// the stream while browsing. It's the same DOM element and the same running stream — nothing is
// duplicated, no second connection is opened.
//
// How it coexists with the pages' inline display:none: activating adds .mini-player-active to #app,
// and the CSS for that class forces the frame visible + floating with !important, which beats the
// inline style the pages set. Deactivating removes the class and the inline style takes over again.
//
// Controls: drag to move, an expand button and a click both return to the full stream, an X stops the
// stream (the same as the header's Stop button) and closes the preview.

import { session } from "./session.js";
import { isAndroid } from "./mobile.js";

const POS_KEY = "miniPlayerPos"; // {right, bottom} in px, persisted so it reopens where dragged
const MIN_KEY = "miniPlayerMinimized"; // shrunk to a small pill (still playing)
const EDGE = 16;          // the room kept around it when it covers the end of a page

let appEl = null;
let frameEl = null;      // #video-frame — the element we relocate
let overlayEl = null;    // our controls overlay layered on top of the frame while floating
let onExpand = null;     // callback to return to the full stream (wired from main.js)
let onStop = null;       // callback to stop playback (main.js's stopPlayback, without changing page)
let active = false;
let closedThisSession = false; // user hit X; stay closed until next full-stream visit

// --- dragging state ---
let dragging = false;
let dragDX = 0, dragDY = 0;

function loadPos() {
  try {
    const p = JSON.parse(localStorage.getItem(POS_KEY) || "null");
    if (p && typeof p.right === "number" && typeof p.bottom === "number") return p;
  } catch { /* ignore */ }
  return null;
}
function savePos(right, bottom) {
  try { localStorage.setItem(POS_KEY, JSON.stringify({ right, bottom })); } catch { /* ignore */ }
}

// Build the small controls overlay (expand / close + a drag surface) once, appended into the frame.
function ensureOverlay() {
  if (overlayEl) return overlayEl;
  overlayEl = document.createElement("div");
  overlayEl.className = "mini-player-overlay";
  overlayEl.innerHTML = `
    <div class="mini-player-bar">
      <button class="mini-player-btn mini-player-expand" title="Back to stream" aria-label="Back to stream">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>
      </button>
      <div class="mini-player-drag" title="Drag to move"><span class="mini-player-pill-name"></span></div>
      <button class="mini-player-btn mini-player-min" title="Minimize" aria-label="Minimize">
        <svg class="mp-min-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 12h12"/></svg>
        <svg class="mp-restore-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="4" y="6" width="16" height="12" rx="2"/></svg>
      </button>
      <button class="mini-player-btn mini-player-close" title="Stop and close" aria-label="Stop and close">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </div>
    <div class="mini-player-clickcatch" title="Back to stream"></div>
  `;

  overlayEl.querySelector(".mini-player-expand").addEventListener("click", (e) => { e.stopPropagation(); returnToStream(); });
  overlayEl.querySelector(".mini-player-close").addEventListener("click", (e) => { e.stopPropagation(); closePreview(); });
  overlayEl.querySelector(".mini-player-min").addEventListener("click", (e) => { e.stopPropagation(); setMinimized(!minimized); });
  // clicking the video area (but not the buttons/drag bar) returns to the stream
  overlayEl.querySelector(".mini-player-clickcatch").addEventListener("click", (e) => { e.stopPropagation(); returnToStream(); });

  // dragging via the drag surface
  const dragEl = overlayEl.querySelector(".mini-player-drag");
  dragEl.addEventListener("mousedown", startDrag);

  return overlayEl;
}

function startDrag(e) {
  if (!active || !frameEl) return;
  dragging = true;
  const rect = frameEl.getBoundingClientRect();
  // track offset of the cursor within the frame so it doesn't jump on grab
  dragDX = e.clientX - rect.left;
  dragDY = e.clientY - rect.top;
  document.addEventListener("mousemove", onDrag, true);
  document.addEventListener("mouseup", endDrag, true);
  e.preventDefault();
}
function onDrag(e) {
  if (!dragging || !frameEl) return;
  const w = frameEl.offsetWidth;
  const h = frameEl.offsetHeight;
  // convert cursor to a top-left, then to right/bottom insets (our CSS positions by right/bottom)
  let left = e.clientX - dragDX;
  let top = e.clientY - dragDY;
  // clamp to viewport with an 8px margin
  const margin = 8;
  left = Math.max(margin, Math.min(window.innerWidth - w - margin, left));
  top = Math.max(margin, Math.min(window.innerHeight - h - margin, top));
  const right = Math.max(margin, window.innerWidth - left - w);
  const bottom = Math.max(margin, window.innerHeight - top - h);
  frameEl.style.setProperty("right", right + "px", "important");
  frameEl.style.setProperty("bottom", bottom + "px", "important");
  frameEl.style.setProperty("left", "auto", "important");
  frameEl.style.setProperty("top", "auto", "important");
}
function endDrag() {
  if (!dragging) return;
  dragging = false;
  document.removeEventListener("mousemove", onDrag, true);
  document.removeEventListener("mouseup", endDrag, true);
  // stays where you dropped it
  const right = parseInt(frameEl.style.right, 10);
  const bottom = parseInt(frameEl.style.bottom, 10);
  if (Number.isFinite(right) && Number.isFinite(bottom)) savePos(right, bottom);
  updatePageSpace();
}

// parked near the bottom it covers the end of the page: the pages get that much extra room at the bottom
// (styles.css, --mini-space), so the last row can always be scrolled out from under it
function updatePageSpace() {
  const r = frameEl.getBoundingClientRect();
  const nearBottom = active && window.innerHeight - r.bottom < r.height;
  appEl.classList.toggle("mini-player-bottom", nearBottom);
  appEl.style.setProperty("--mini-space", nearBottom ? `${Math.round(window.innerHeight - r.top + EDGE)}px` : "0px");
}

// keep it fully on screen (after a resize, or when it grows back from the pill), anchored by its right/bottom
function clampToWindow() {
  if (isAndroid) return; // mobile.js placeMini puts it above the tabs
  const w = frameEl.offsetWidth, h = frameEl.offsetHeight, margin = 8;
  let right = parseInt(frameEl.style.right, 10); if (!Number.isFinite(right)) right = 20;
  let bottom = parseInt(frameEl.style.bottom, 10); if (!Number.isFinite(bottom)) bottom = 20;
  right = Math.max(margin, Math.min(window.innerWidth - w - margin, right));
  bottom = Math.max(margin, Math.min(window.innerHeight - h - margin, bottom));
  frameEl.style.setProperty("right", right + "px", "important");
  frameEl.style.setProperty("bottom", bottom + "px", "important");
  frameEl.style.setProperty("left", "auto", "important");
  frameEl.style.setProperty("top", "auto", "important");
  updatePageSpace();
}

let minimized = false;
// shrunk to a pill with the channel's name: out of the way, still playing; the same button brings it back
function setMinimized(on) {
  minimized = on;
  try { localStorage.setItem(MIN_KEY, on ? "1" : "0"); } catch { /* ignore */ }
  frameEl.classList.toggle("mini-player-minimized", on);
  const btn = overlayEl?.querySelector(".mini-player-min");
  if (btn) { btn.title = on ? "Restore" : "Minimize"; btn.setAttribute("aria-label", btn.title); }
  const name = overlayEl?.querySelector(".mini-player-pill-name");
  if (name) {
    const ch = String(session.intendedChannel || "");
    name.textContent = on ? (ch.startsWith("vod:") ? "Video" : ch) : "";
  }
  if (active) clampToWindow();
}

function applyStoredPos() {
  if (isAndroid) return;
  const p = loadPos();
  frameEl.style.setProperty("right", (p ? p.right : 20) + "px", "important");
  frameEl.style.setProperty("bottom", (p ? p.bottom : 20) + "px", "important");
  frameEl.style.setProperty("left", "auto", "important");
  frameEl.style.setProperty("top", "auto", "important");
  clampToWindow();
}

function clearInlinePos() {
  for (const prop of ["right", "bottom", "left", "top"]) frameEl.style.removeProperty(prop);
}

// Show the floating preview. Called when navigating to a menu page while a stream plays.
export function activateMiniPlayer() {
  if (!appEl || !frameEl) return;
  if (closedThisSession) return;      // user dismissed it for this browsing session
  if (!session.playing) return;       // nothing to preview
  if (active) return;
  active = true;
  ensureOverlay();
  if (!overlayEl.parentElement) frameEl.appendChild(overlayEl);
  appEl.classList.add("mini-player-active");
  minimized = !isAndroid && localStorage.getItem(MIN_KEY) === "1"; // no pill on a phone
  setMinimized(minimized);
  applyStoredPos();
}

// Hide the floating preview and let the frame return to its normal (or page-hidden) state.
export function deactivateMiniPlayer() {
  if (!appEl || !frameEl) return;
  active = false;
  appEl.classList.remove("mini-player-active", "mini-player-bottom");
  appEl.style.removeProperty("--mini-space");
  frameEl.classList.remove("mini-player-minimized");
  clearInlinePos();
  if (overlayEl && overlayEl.parentElement) overlayEl.remove();
}

// X on the preview stops the stream: hiding it left the stream playing (and audible) with no way to stop
// it short of going back to it (issue #5). stopPlayback also takes the preview down
function closePreview() {
  if (typeof onStop === "function") { onStop(); return; }
  closedThisSession = true;
  deactivateMiniPlayer();
}

// Expand / click / "continue watching": go back to the full stream. Delegates to the callback that
// main.js already uses for backToStreamBtn, so all return paths share one code path.
function returnToStream() {
  if (typeof onExpand === "function") onExpand();
}

// Reset the per-session "closed" flag — call when the user returns to the full stream, so the preview
// is available again next time they navigate away.
export function resetMiniPlayerDismissal() {
  closedThisSession = false;
}

export function initMiniPlayer({ expandToStream, stop } = {}) {
  appEl = document.getElementById("app");
  frameEl = document.getElementById("video-frame");
  onExpand = expandToStream;
  onStop = stop;
  // keep the box on-screen if the window is resized while it's floating
  window.addEventListener("resize", () => {
    if (!active || !frameEl || dragging) return;
    clampToWindow();
  });
}
