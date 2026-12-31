// Card pictures at the size they're shown. Settings > Appearance > Card size, a wide window or a scaled display can
// make a card several times its usual width, and one fixed picture size came out blurry there. Twitch's image server
// makes any size asked for; a few set ones are used, so the same picture isn't fetched again for every few pixels.
import { sizedImage } from "./format.js";

const WIDE = [[320, 180], [440, 248], [640, 360], [960, 540], [1280, 720], [1920, 1080]]; // streams and videos
const TALL = [[188, 250], [285, 380], [600, 800]];                                        // category art
const SLACK = 1.1; // stretched by up to this much still looks sharp

const info = new WeakMap(); // img -> { url, sizes, at }

function fit(img, width) {
  const it = info.get(img);
  if (!it || !width) return; // not on screen: nothing to load yet
  const want = (width * (window.devicePixelRatio || 1)) / SLACK;
  let i = it.sizes.findIndex(([w]) => w >= want);
  if (i < 0) i = it.sizes.length - 1;
  if (i <= it.at) return; // what it has is big enough
  const first = it.at < 0;
  it.at = i;
  const src = sizedImage(it.url, it.sizes[i][0], it.sizes[i][1], 1);
  if (first) { img.src = src; return; }
  // made bigger: the picture it has stays up until the sharper one is here (and stays if that one won't load)
  const next = new Image();
  next.onload = () => { if (info.get(img) === it && it.at === i && img.hasAttribute("src")) img.src = src; };
  next.src = src;
}

const ro = "ResizeObserver" in window
  ? new ResizeObserver((entries) => { for (const e of entries) fit(e.target, e.contentRect.width); })
  : null;

// the shimmer (styles.css) only runs on cards in view: the ones further down load once you get there, and hundreds of
// them shimmering out of sight kept the page busy
const view = "IntersectionObserver" in window
  ? new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (target.classList.contains("loaded")) { target.classList.remove("in-view"); view.unobserve(target); }
        else target.classList.toggle("in-view", isIntersecting);
      }
    })
  : null;

// img's picture, picked by how wide img is once it's laid out (before it's first painted), and swapped for a sharper
// one if it grows. url: a Twitch picture, a size template or with a size already in it (others are used as they are)
export function sizeThumb(img, url, { tall = false } = {}) {
  view?.observe(img);
  if (!/jtvnw\.net\//.test(url)) { img.src = url; return; }
  const sizes = tall ? TALL : WIDE;
  if (!ro) { img.src = sizedImage(url, sizes[1][0], sizes[1][1]); return; }
  info.set(img, { url, sizes, at: -1 });
  ro.observe(img);
}
