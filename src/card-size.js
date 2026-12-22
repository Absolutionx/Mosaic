// Settings > Appearance > Card size (issue #5): how big the cards in the stream, video and category grids are.
// the grids always fill the whole row, so a card's size really comes down to how many go on one: a slider over plain
// sizes had stretches where nothing changed. each stop of this one is one card fewer per row of streams, for the
// window as it is now; what's saved is that size relative to normal (cardSize, %), so other window sizes, and the
// grids with wider or narrower cards, come out in proportion.
import { getSetting, onSettingChange } from "./settings.js";

const GAP = 16;
// each grid's narrowest card at the normal size, as in styles.css (which lays them out itself at 100%)
const BASE = { streams: 220, games: 150, resume: 292 }; // streams: videos too
const PAGES = ["home-feed", "browse-page", "vods-page", "videos-page"];

const normalCols = (width, base) => Math.max(1, Math.floor((width + GAP) / (base + GAP)));

// the width the grids have: the page on screen, or, while the player is, the space a page would get
function gridWidth() {
  let parent = null;
  for (const id of PAGES) {
    const page = document.getElementById(id);
    if (!page) continue;
    parent ||= page.parentElement;
    if (!page.clientWidth) continue;
    const cs = getComputedStyle(page);
    return page.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  }
  return Math.max(200, (parent?.clientWidth || window.innerWidth) - 60);
}

const savedSize = () => {
  const n = Number(getSetting("cardSize"));
  return Number.isFinite(n) && n > 0 ? n : 100;
};
const streamCols = (normal, size) => Math.max(1, Math.round((normal * 100) / size));

// the slider's stops: streams per row, most (smallest cards) to fewest, and which one is current / normal
export function cardStops() {
  const normal = normalCols(gridWidth(), BASE.streams);
  const most = Math.max(normal + 1, Math.round(normal * 1.6));
  const fewest = normal > 2 ? 2 : 1;
  const now = Math.min(most, Math.max(fewest, streamCols(normal, savedSize())));
  return { normal, most, fewest, now };
}
export const sizeForCols = (cols) => Math.round((normalCols(gridWidth(), BASE.streams) * 100) / cols);

function apply() {
  const width = gridWidth();
  const normal = normalCols(width, BASE.streams);
  const cols = streamCols(normal, savedSize());
  const { style, classList } = document.body;
  classList.toggle("cards-sized", cols !== normal);
  if (cols === normal) return;
  // rounded away from normal, so these grids change at each stop too
  const scale = (base) => {
    const exact = (normalCols(width, base) * cols) / normal;
    return String(Math.max(1, cols < normal ? Math.floor(exact) : Math.ceil(exact)));
  };
  style.setProperty("--cols-streams", String(cols));
  style.setProperty("--cols-games", scale(BASE.games));
  style.setProperty("--cols-resume", scale(BASE.resume));
}

export function initCardSize() {
  apply();
  onSettingChange((id) => { if (id === "cardSize") apply(); });
  // the window, the sidebar and chat all change the room there is; and a page coming on screen has its own width
  if ("ResizeObserver" in window) {
    const ro = new ResizeObserver(apply);
    for (const id of PAGES) { const el = document.getElementById(id); if (el) ro.observe(el); }
  }
}
