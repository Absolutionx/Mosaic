// Ambient glow (Settings > Player, off by default): a soft glow around the video that follows the stream's
// colors, like YouTube's ambient mode / a TV's bias lighting.
//
// A few times a second the current frame is drawn into a tiny canvas (48x27) placed under the picture in the
// video column; CSS scales it up and blurs it heavily, so it spills into the dark space around the player
// (above / below it, and the letterbox bars) without shrinking the picture. The column clips it, so it never
// reaches the chat or sidebar. Each update blends 35% toward the new frame, so colors drift instead of
// flickering. Costs ~7 tiny drawImage calls a second; nothing runs when off, paused, or hidden. Only drawing
// happens (no pixel reads), so cross-origin video is fine.

import { getSetting, onSettingChange } from "./settings.js";
import { pictureBox } from "./chat-overlay.js";
import { isAway } from "./lurk-mode.js";

// the glow is made smooth IN THE CANVAS, so it doesn't depend on the CSS blur (which WebView2 didn't apply
// together with the fade mask + scaling: the glow showed sharp streaks from the frame's top edge). the frame
// is averaged down in two steps (64x36, then 24x14: soft color zones that keep the scene's color variety,
// not detail), then drawn with the
// canvas's own blur, oversized so the edges don't darken, into the visible 192x108 glow canvas
// the glow canvas now covers the WHOLE column (192 wide, height follows the column's shape): the picture's
// edge colors are extended outward to the column's borders (like an Ambilight TV lighting the wall), and the
// CSS mask fades them from full strength at the picture to exactly zero AT the borders, however much room
// there is on each side
const W = 192, MID_W = 64, MID_H = 36, SAMPLE_W = 24, SAMPLE_H = 14;
let H = 108;
let pic = { x: 0, y: 0, w: W, h: H }; // the picture's rectangle in glow-canvas pixels
let seeded = false;                   // after a resize, the first paint is full strength (no fade-in from black)
const CANVAS_BLUR = "blur(9px)", PAD = 18, EVERY_MS = 150, BLEND = 0.35;
// Settings > Player > Animated glows off (the default): the CSS filter on the column-sized glow is skipped
// (styles.css), so the canvas does the softening and the color itself, and it updates 4 times a second
// instead of ~7 (blending a little more each time, so colors still drift at the same pace). Each mode's
// saturation / brightness, as in styles.css
const LITE_EVERY_MS = 250, LITE_BLEND = 0.5;
const LITE_LOOK = { subtle: "saturate(1) brightness(.8)", normal: "saturate(1.1) brightness(.9)", strong: "saturate(1.25) brightness(1)" };
const rich = () => !!getSetting("richGlow");
function canvasFilter() {
  if (rich()) return CANVAS_BLUR;
  return `blur(14px) ${LITE_LOOK[getSetting("ambientGlow")] || LITE_LOOK.normal}`;
}
let video = null, host = null, wrap = null, canvas = null, ctx = null, timer = null, isPlaying = () => true;
let mid = null, midCtx = null, sample = null, sampleCtx = null;
// the glow before its edges are faded out (Animated glows off, see fadeOut)
let soft = null, softCtx = null;

function smallCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const x = c.getContext ? c.getContext("2d") : null;
  if (x) { x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high"; }
  return [c, x];
}

export function initAmbientGlow(opts) {
  video = opts.video;
  host = opts.host;
  isPlaying = opts.isPlaying || isPlaying;
  canvas = document.createElement("canvas");
  canvas.id = "ambient-glow";
  canvas.width = W;
  canvas.height = H;
  canvas.setAttribute("aria-hidden", "true");
  // a full-size wrapper whose EDGES fade out (CSS mask): the glow tapers off before the header, sidebar and
  // chat like it naturally does where there's room, instead of being cut off in a straight line where the
  // space around the player is narrower than the blur
  wrap = document.createElement("div");
  wrap.id = "ambient-glow-wrap";
  wrap.setAttribute("aria-hidden", "true");
  wrap.appendChild(canvas);
  host.insertBefore(wrap, host.firstChild); // host: the video column, behind the player
  ctx = canvas.getContext ? canvas.getContext("2d") : null;
  if (ctx) { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high"; }
  [mid, midCtx] = smallCanvas(MID_W, MID_H);
  [sample, sampleCtx] = smallCanvas(SAMPLE_W, SAMPLE_H);
  [soft, softCtx] = smallCanvas(W, H);
  onSettingChange((id) => { if (id === "ambientGlow" || id === "richGlow") { seeded = false; apply(); } });
  for (const ev of ["loadedmetadata", "resize", "playing"]) video.addEventListener(ev, place);
  video.addEventListener("emptied", () => { ctx?.clearRect(0, 0, W, H); softCtx?.clearRect(0, 0, W, H); });
  new ResizeObserver(() => place()).observe(host);
  document.addEventListener("visibilitychange", apply);
  document.addEventListener("mosaic:away", apply); // minimized: Windows doesn't mark the page hidden (lurk-mode.js)
  apply();
}

export function glowEnabled() { return (getSetting("ambientGlow") || "off") !== "off"; }

function apply() {
  const mode = getSetting("ambientGlow") || "off";
  const on = mode !== "off";
  document.body.classList.toggle("ambient-glow", on);
  document.body.dataset.ambient = mode;
  clearInterval(timer);
  timer = null;
  if (!on) { ctx?.clearRect(0, 0, W, H); seeded = false; return; }
  requestAnimationFrame(place);
  if (!isAway()) timer = setInterval(draw, rich() ? EVERY_MS : LITE_EVERY_MS);
}

// the canvas covers the column; record where the picture sits in it (in canvas pixels, for drawing) and as
// percentages (CSS vars for the fade mask: it's opaque over the picture and fades out to each border)
function place() {
  if (!canvas || !host) return;
  const hr = host.getBoundingClientRect();
  if (!hr.width || !hr.height) return;
  const vr = video.getBoundingClientRect();
  const box = pictureBox(hr.width, hr.height, video.videoWidth, video.videoHeight,
    vr.width && vr.height ? { left: vr.left - hr.left, top: vr.top - hr.top, width: vr.width, height: vr.height } : null);
  const newH = Math.max(27, Math.round(W * hr.height / hr.width));
  if (newH !== H || canvas.height !== newH) { H = newH; canvas.width = soft.width = W; canvas.height = soft.height = H; seeded = false; }
  const sx = W / hr.width, sy = H / hr.height;
  pic = { x: box.left * sx, y: box.top * sy, w: box.width * sx, h: box.height * sy };
  const pct = (v) => `${Math.max(0, Math.min(100, v * 100)).toFixed(3)}%`;
  canvas.style.setProperty("--pt", pct(box.top / hr.height));
  canvas.style.setProperty("--pb", pct((box.top + box.height) / hr.height));
  canvas.style.setProperty("--pl", pct(box.left / hr.width));
  canvas.style.setProperty("--pr", pct((box.left + box.width) / hr.width));
}

// Animated glows off: the glow with its edges faded out to the column's borders, the same fade as the CSS mask in
// styles.css. done in this small canvas a few times a second: a mask over the whole column is worked out again for
// every frame of the video, and tripled what drawing the stream costs
function fadeOut() {
  const c = Math.max(0, Math.min(1, pic.x / W)), d = Math.max(0, Math.min(1, (pic.x + pic.w) / W));
  const a = Math.max(0, Math.min(1, pic.y / H)), b = Math.max(0, Math.min(1, (pic.y + pic.h) / H));
  ctx.globalCompositeOperation = "copy";
  ctx.drawImage(soft, 0, 0);
  ctx.globalCompositeOperation = "destination-in";
  for (const [g, from, to] of [[ctx.createLinearGradient(0, 0, 0, H), a, b], [ctx.createLinearGradient(0, 0, W, 0), c, d]]) {
    for (const [at, o] of [[0, 0], [.25, .1], [.5, .32], [.75, .62], [1, 1]]) {
      g.addColorStop(from * at, `rgba(0, 0, 0, ${o})`);
    }
    for (const [at, o] of [[0, 1], [.25, .62], [.5, .32], [.75, .1], [1, 0]]) {
      g.addColorStop(to + (1 - to) * at, `rgba(0, 0, 0, ${o})`);
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.globalCompositeOperation = "source-over";
}

// Home / Browse / the VOD page cover the column while open
function inOtherPage() {
  return ["home-feed", "browse-page", "vods-page", "videos-page"].some((id) => {
    const p = document.getElementById(id);
    return p && p.style.display !== "none" && p.getClientRects().length > 0;
  });
}

export function draw() {
  if (!ctx || !video || isAway() || !glowEnabled()) return;
  // only while the stream is in the player itself: not behind Home / Browse, nor in the mini player
  const inPlayer = isPlaying() && video.closest("#video-region") && video.getClientRects().length > 0 && !inOtherPage();
  if (!inPlayer) { canvas.classList.add("idle"); return; }
  if (canvas.classList.contains("idle")) { canvas.classList.remove("idle"); place(); }
  if (video.paused || video.readyState < 2) return; // keep the last glow while paused / buffering
  try {
    // 1. average the frame down into a few soft color zones (two steps average better than one jump)
    midCtx.drawImage(video, 0, 0, MID_W, MID_H);
    sampleCtx.drawImage(mid, 0, 0, SAMPLE_W, SAMPLE_H);
    // 2. paint it soft into the glow, blending toward it so colors drift smoothly: the picture area (it feeds
    // the blur at the picture's edges), then the edge rows / columns stretched out to the borders
    const { x, y, w, h } = pic, P = PAD, lite = !rich(), g = lite ? softCtx : ctx;
    g.globalAlpha = seeded ? (lite ? LITE_BLEND : BLEND) : 1;
    seeded = true;
    if ("filter" in g) g.filter = canvasFilter();
    g.drawImage(sample, x - P, y - P, w + P * 2, h + P * 2);
    g.drawImage(sample, 0, 0, SAMPLE_W, 1, x - P, -P, w + P * 2, y + P + 1);                                  // top edge -> up
    g.drawImage(sample, 0, SAMPLE_H - 1, SAMPLE_W, 1, x - P, y + h - 1, w + P * 2, H - (y + h) + P + 1);      // bottom edge -> down
    if (x > 0.5) g.drawImage(sample, 0, 0, 1, SAMPLE_H, -P, y - P, x + P + 1, h + P * 2);                      // left edge -> left
    if (W - (x + w) > 0.5) g.drawImage(sample, SAMPLE_W - 1, 0, 1, SAMPLE_H, x + w - 1, y - P, W - (x + w) + P + 1, h + P * 2); // right
    if ("filter" in g) g.filter = "none";
    g.globalAlpha = 1;
    if (lite) fadeOut();
  } catch { /* frame not drawable yet */ }
}
