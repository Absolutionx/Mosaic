// The About section under the player, as on twitch.tv: scroll down past the stream for the channel's bio,
// follower count, social links and panels. Twitch's comes from get_channel_about (public GQL, no login);
// Kick has no panels, so a Kick channel shows its bio and social links from the stream lookup.
//
// It shows and hides with the channel info bar (channel-info-bar.js calls setChannelAboutVisible) and never in
// theater mode or fullscreen. Panel text is Twitch's markdown, drawn here from a small safe subset: links
// (web addresses only, opened in the browser), bold, italics, headings and lists. Nothing from a panel is
// ever inserted as HTML.

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

const column = document.getElementById("video-column");
const infoBar = document.getElementById("channel-info-bar");
const section = document.createElement("section");
section.id = "channel-about";
section.className = "channel-about";
section.setAttribute("aria-label", "About this channel");
section.hidden = true;
infoBar?.after(section);

// one answer per channel for half an hour: the info bar refreshes every minute and About rarely changes
const cache = new Map();
const FRESH_MS = 30 * 60_000;
let current = null; // "twitch:login" or "kick:slug" being shown
let visible = false;

const LINK_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/></svg>';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
// 12.7M followers, as twitch.tv writes it
const compact = (n) => { try { return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n); } catch { return String(n); } };
const isWebUrl = (u) => typeof u === "string" && /^https?:\/\//i.test(u.trim());

// links open in the browser (target=_blank does nothing in the app's webview)
section.addEventListener("click", (e) => {
  const a = e.target.closest?.("a[href]");
  if (!a || !section.contains(a)) return;
  e.preventDefault();
  if (isWebUrl(a.href)) openUrl(a.href).catch((err) => console.error("[about] couldn't open link:", err));
});

// ---- markdown, the subset panels use ----

// inline: [text](url), bare web addresses, **bold**, *italic* / _italic_, appended as nodes (never HTML)
function inline(text, parent) {
  const re = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|(?<![\w])_([^_\n]+)_(?![\w])/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) parent.append(text.slice(last, m.index));
    if (m[1] != null || m[3] != null) {
      const a = el("a", null);
      a.href = m[2] || m[3];
      a.rel = "noopener noreferrer";
      a.title = a.href;
      // a bare address is its own text; only [text](url) text can hold more markup
      if (m[1] != null) inline(m[1], a);
      else a.textContent = m[3];
      parent.append(a);
    } else if (m[4] != null || m[5] != null) {
      const b = el("strong", null);
      inline(m[4] ?? m[5], b);
      parent.append(b);
    } else {
      const i = el("em", null);
      inline(m[6] ?? m[7], i);
      parent.append(i);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parent.append(text.slice(last));
}

// blocks: headings (#), lists (- * + or 1.), horizontal rules, paragraphs with their line breaks kept
export function renderMarkdown(src) {
  const out = document.createDocumentFragment();
  const lines = String(src || "").replace(/\r\n?/g, "\n").split("\n");
  let para = null, list = null;
  const endPara = () => { para = null; };
  const endList = () => { list = null; };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) { endPara(); endList(); continue; }
    let m;
    if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/))) {
      endPara(); endList();
      const h = el("div", `about-md-h about-md-h${Math.min(m[1].length, 3)}`);
      inline(m[2].replace(/\s#+$/, ""), h);
      out.append(h);
    } else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      endPara(); endList();
      out.append(el("hr", "about-md-hr"));
    } else if ((m = line.match(/^\s*([-*+\u2022]|\d+[.)])\s+(.*)$/))) {
      endPara();
      const tag = /\d/.test(m[1]) ? "ol" : "ul";
      if (!list || list.tagName.toLowerCase() !== tag) { list = el(tag, "about-md-list"); out.append(list); }
      const li = el("li", null);
      inline(m[2], li);
      list.append(li);
    } else {
      endList();
      if (para) para.append(el("br"));
      else { para = el("p", "about-md-p"); out.append(para); }
      inline(line.replace(/^\s*>\s?/, ""), para);
    }
  }
  return out;
}

// ---- past broadcasts above About (Settings > Player > Past broadcasts under the player; issue #5) ----
// main.js supplies the row (its cards are the VODs page's): (login, isStillCurrent) => an element, filled in as
// the videos arrive, or null for none
let vodRow = null;
export function setPastBroadcastsRow(fn) { vodRow = fn; }

// ---- drawing ----

function render(name, data, { twitch = false } = {}) {
  section.replaceChildren();
  const key = current;
  const row = twitch && vodRow ? vodRow(String(name || "").toLowerCase(), () => current === key) : null;
  if (row) {
    // none to show after all: out it goes, and with nothing else there the section goes too
    row.addEventListener("empty", () => {
      row.remove();
      if (!section.childElementCount) section.hidden = true;
      syncColumn();
    }, { once: true });
    section.append(row);
  }
  const bio = (data.description || "").trim();
  const socials = (data.socials || []).filter((s) => isWebUrl(s.url));
  const panels = data.panels || [];
  if (!bio && !socials.length && !panels.length && typeof data.followers !== "number") {
    section.hidden = !row || !visible;
    syncColumn();
    return;
  }

  const head = el("div", "channel-about-card");
  const main = el("div", "channel-about-main");
  main.append(el("h2", "channel-about-title", `About ${data.display_name || name}`));
  if (typeof data.followers === "number") {
    const f = el("div", "channel-about-followers");
    f.append(el("strong", null, compact(data.followers)), ` follower${data.followers === 1 ? "" : "s"}`);
    main.append(f);
  }
  if (bio) main.append(el("p", "channel-about-bio", bio));
  head.append(main);
  if (socials.length) {
    const list = el("ul", "channel-about-socials");
    for (const s of socials) {
      const li = el("li", null);
      const a = el("a", "channel-about-social");
      a.href = s.url;
      a.rel = "noopener noreferrer";
      a.title = s.url;
      a.innerHTML = LINK_ICON; // a fixed icon, not channel text
      a.append(el("span", null, s.title || s.name));
      li.append(a);
      list.append(li);
    }
    head.append(list);
  }
  section.append(head);

  if (panels.length) {
    const grid = el("div", "channel-about-panels");
    for (const p of panels) {
      const card = el("article", "channel-about-panel");
      if (p.title) card.append(el("h3", "channel-about-panel-title", p.title));
      if (isWebUrl(p.image)) {
        const img = el("img", "channel-about-panel-img");
        img.src = p.image;
        img.alt = p.title || "";
        img.loading = "lazy";
        img.decoding = "async";
        img.addEventListener("error", () => img.remove());
        if (isWebUrl(p.link)) {
          const a = el("a", "channel-about-panel-link");
          a.href = p.link;
          a.rel = "noopener noreferrer";
          a.title = p.link;
          a.append(img);
          card.append(a);
        } else {
          card.append(img);
        }
      }
      if (p.description && p.description.trim()) {
        const body = el("div", "channel-about-panel-text");
        body.append(renderMarkdown(p.description));
        card.append(body);
      }
      grid.append(card);
    }
    section.append(grid);
  }
  section.hidden = !visible;
  syncColumn();
}

// the column scrolls only while there's an About section to scroll to, so nothing else about the player changes
function syncColumn() {
  const on = visible && !section.hidden && section.childElementCount > 0;
  column?.classList.toggle("has-about", on);
  if (on) measureBar();
}

// the info bar's height, so the player leaves it room (styles.css, #video-column.has-about > #video-frame)
function measureBar() {
  if (!column || !infoBar) return;
  column.style.setProperty("--about-bar-h", `${infoBar.offsetHeight || 0}px`);
}
if (infoBar && "ResizeObserver" in window) new ResizeObserver(() => { if (column?.classList.contains("has-about")) measureBar(); }).observe(infoBar);

function clear() {
  section.replaceChildren();
  section.hidden = true;
  syncColumn();
}

// a different channel starts at the top again, with the player in view
function switchTo(key) {
  if (current === key) return false;
  current = key;
  clear();
  if (column) column.scrollTop = 0;
  return true;
}

// Twitch: called with every info bar update (the minute refresh too); fetches once per channel
export async function showTwitchAbout(login) {
  const name = String(login || "").toLowerCase();
  if (!name) return;
  const key = `twitch:${name}`;
  const fresh = switchTo(key);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) {
    if (fresh) render(login, hit.data, { twitch: true });
    return;
  }
  try {
    const data = await invoke("get_channel_about", { login: name });
    cache.set(key, { at: Date.now(), data });
    if (current === key) render(login, data, { twitch: true });
  } catch (err) {
    console.warn("[about] couldn't load", name, err);
  }
}

// Kick: the bio and links come with the stream lookup (kick.rs KickLiveInfo)
export function showKickAbout(slug, info) {
  const key = `kick:${String(slug || "").toLowerCase()}`;
  switchTo(key);
  render(slug, {
    display_name: info?.display_name || slug,
    description: info?.bio || "",
    followers: typeof info?.followers_count === "number" ? info.followers_count : null,
    socials: Array.isArray(info?.socials) ? info.socials : [],
    panels: [],
  });
}

// follows the info bar: shown while watching, hidden on Home / Browse / VODs and when playback stops
export function setChannelAboutVisible(show) {
  visible = !!show;
  if (!visible && column) column.scrollTop = 0;
  section.hidden = !visible || section.childElementCount === 0;
  syncColumn();
}

// the row's setting changed: draw the current channel again (from the cache, no new lookup)
export function redrawChannelAbout() {
  if (!current?.startsWith("twitch:")) return;
  const hit = cache.get(current);
  if (hit) render(current.slice(7), hit.data, { twitch: true });
}

export function resetChannelAbout() {
  current = null;
  visible = false;
  clear();
}
