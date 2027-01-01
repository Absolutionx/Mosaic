// Mosaic on Android phones. The layout and behavior follow Frosty (github.com/tommyxchow/frosty), a Twitch app
// for phones: its design, not its code (Frosty is AGPL; nothing here is taken from it).
//   bottom tabs        Following, Top, Search
//   header             the page's name, large, on the left; your profile picture on the right opens Settings
//   Following          Pinned (your favorites), All (live), Offline (folded away); long-press a stream to pin it
//   stream rows        thumbnail with uptime; channel, title, category, "1,234 viewers"
//   Top                the app's Browse page, as Streams and Categories
//   Search             your recent searches; channels and categories as you type
//   watching           no header and no bar under the video: everything is on the video, shown with a tap.
//                      Top: back, who's streaming, quality. Middle: play/pause. Bottom: uptime and viewers;
//                      refresh, rotate, and (sideways) full screen. Chat fills the rest, with one input row:
//                      emotes, the message, send, and ⋯ for chat options
//   sideways           video and chat side by side; full screen (or a double tap) gives the video the screen,
//                      with a chat button to lay chat over it, see-through
//   leaving a stream   stops it (back arrow, Android's back button or swipe)
// Body classes the CSS keys off (styles.css, "Phones"): mobile, m-watching, m-vods, m-full, m-chatover, and
// data-mtab. Desktop never runs any of this: isAndroid is false there and initMobile returns at once.

import { invoke } from "@tauri-apps/api/core";
import { escapeCount, onEscapeChange, closeTopEscape, pushEscape } from "./escape-stack.js";
import { getSetting, setSetting } from "./settings.js";
import { initPhoneUpdate } from "./phone-update.js";
import { isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";
import { accountLinked, onLinkChange } from "./pin-auth.js";
import { recommendedStreams } from "./personal.js";
import { isHidden } from "./hidden-channels.js";

export const isAndroid = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

const ICONS = {
  moreV: '<circle cx="12" cy="5" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="19" r="1.6" fill="currentColor"/>',
  points: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10"/><path d="M8.5 9.5 12 7l3.5 2.5"/>',
  drops: '<path d="M20 12v9H4v-9"/><path d="M2 7h20v5H2z"/><path d="M12 21V7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
  gavel: '<path d="m14 13-7.5 7.5a2.1 2.1 0 0 1-3-3L11 10"/><path d="m16 16 6-6"/><path d="m8 8 6-6"/><path d="m9 7 8 8"/><path d="m21 11-8-8"/>',
  download: '<path d="M12 4v11"/><path d="m7 10.5 5 5 5-5"/><path d="M5 20h14"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.2a5 5 0 0 1 5.5 5.8"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  videos: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>',
  clips: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9"/><path d="M14.5 14.5 20 20"/><path d="M8.1 8.1 12 12"/>',
  category: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  following: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>',
  top: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  back: '<path d="M15 18 9 12l6-6"/>',
  clear: '<path d="M18 6 6 18M6 6l12 12"/>',
  rotate: '<rect x="2" y="7" width="20" height="10" rx="2"/><path d="M8 3.5a9 9 0 0 1 8.5 0"/><path d="m15 2 1.5 1.5L15 5"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  pause: '<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  full: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  fullExit: '<path d="M9 3v3a2 2 0 0 1-2 2H4M15 3v3a2 2 0 0 0 2 2h3M9 21v-3a2 2 0 0 0-2-2H4M15 21v-3a2 2 0 0 1 2-2h3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  pin: '<path d="M12 17v5"/><path d="M9 3h6l-1 6 4 4H6l4-4z"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  pip: '<rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="11" width="8" height="6" rx="1" fill="currentColor"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M9 2h6"/>',
};
const svg = (d, size = 22) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const TITLES = { following: "Following", browse: "Top", search: "Search" };
const TAB_ICON = { following: "following", browse: "top", search: "search" };

let deps = {};
let tabs = null;
let titleEl = null;
let followingEl = null;
let searchEl = null;

// d: what the app shell provides (main.js)
//   getFollowed()            the sidebar's followed channels: { login, name, avatar, live, viewers, game, title, thumbnail, startedAt }
//   isPinned(login)          is it one of your favorites (Following's Pinned)
//   togglePin(login)         add it to, or take it out of, your favorites
//   watch(login)             start watching a channel
//   stop()                   stop the stream (the full stop the Stop button does)
//   liveLag()                seconds a live stream is behind where it should play (null: not known)
//   backgroundAudioOnly(on)  out of sight with Background audio: switch to Audio only (on), or back (off)
//   jumpToLive()             back to the live edge
//   showMini()               float the stream as the mini player (mini-player.js)
//   expandStream()           from the mini player back to the full stream
//   currentChannel()         the channel playing now ("" when none)
//   searchChannels(q)        Twitch channels matching q: [{ login, name, live, game, title, avatar }]
//   searchCategories(q)      Twitch categories matching q: [{ name, box_art_url }]
//   openCategory(game)       Top's page for that category
//   openVods(login, {clips}) that channel's videos page (vods.js), on its Clips tab with clips
//   vodsChannel()            the channel whose videos page is (or was last) open
//   chatMenuInfo()           { modes: ["Slow Mode (30s)", ...], users: [names], isMod } for the ⋮ menu
//   openMentions()           the list of messages that mentioned you in this channel
//   onMentions(fn)           fn(unseen) whenever that count changes
//   openUser(login)          that person's user card
//   openSettings()           the Settings page
export function initMobile(d = {}) {
  if (!isAndroid) return;
  deps = d;
  document.body.classList.add("mobile");
  buildHeader();
  buildPages();
  buildTabBar();
  watchPlayer();
  buildPlayerOverlay();
  buildChatRow();
  placePausedPill();
  wireChatFold();
  wireMini();
  wireSwipeDown();
  wireBack();
  wireWake();
  wireKeyboard();
  wireDialogDrag();
  wireEmotePanel();
  wirePullToRefresh(followingEl, "following");
  wirePullToRefresh(document.getElementById("browse-page"), "top");
  wirePullToRefresh(document.getElementById("vods-page"), "videos");
  initPhoneUpdate({ sheet: openSheet });
  setTab("following");
}

// the keyboard: the app fits the space above it (as Twitch's does), so the video stays at the top and chat gets
// shorter, instead of the whole page sliding up out of sight. index.html asks the web view to resize for the
// keyboard (interactive-widget=resizes-content); this covers web views that only shrink the visible area
function wireKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const fit = () => {
    document.documentElement.style.setProperty("--m-vh", `${Math.round(vv.height)}px`);
    // the web view scrolls the page to show the chat box; the layout already puts it in view
    if (window.scrollY || document.documentElement.scrollTop) window.scrollTo(0, 0);
  };
  vv.addEventListener("resize", fit);
  vv.addEventListener("scroll", fit);
  fit();
}

// a phone drops Mosaic's connections while it's in the background or switching networks. chat reconnects on
// its own with a growing wait; coming back on screen or getting the network back makes it try right away
function wireWake() {
  const wake = () => invoke("chat_wake").catch(() => {});
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") wake(); });
  window.addEventListener("online", wake);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function iconBtn(cls, icon, label, onClick, size = 22) {
  const b = el("button", cls);
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.title = label;
  b.innerHTML = svg(ICONS[icon], size);
  b.addEventListener("click", (e) => { e.stopPropagation(); onClick(e); });
  return b;
}

// ---- dragging a bottom sheet down closes it (its grip at the top says it can) ----
// Down from the grip or the title, or from anywhere in the sheet while it's scrolled to its top. The sheet follows
// the finger; let go past a quarter of its height (or with a quick flick) and it slides away and closes, otherwise
// it springs back. A tap still taps: nothing moves until the finger has gone a few pixels down
// `startsAt(e)`, when given, decides where a drag may begin (the app's older dialogs: only their top, so
// scrolling a list inside them never closes them)
function dragToClose(sheet, close, startsAt = null) {
  let start = null;
  sheet.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    if (startsAt) { if (!startsAt(e)) return; } else {
      const onTop = e.target.closest?.(".m-sheet-grip, .m-sheet-title");
      if (!onTop && sheet.scrollTop > 0) return;
    }
    start = { y: e.touches[0].clientY, t: performance.now(), dy: 0, moving: false };
  }, { passive: true });
  sheet.addEventListener("touchmove", (e) => {
    if (!start || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - start.y;
    if (!start.moving) {
      if (dy < 6) { if (dy < -6) start = null; return; } // a tap, or scrolling the sheet up: leave it
      start.moving = true;
      sheet.style.setProperty("transition", "none", "important");
    }
    e.preventDefault();
    start.dy = Math.max(0, dy);
    // "important": some sheets (the emote picker, the quality menu) are pinned in place by the stylesheet
    sheet.style.setProperty("transform", `translateY(${start.dy}px)`, "important");
  }, { passive: false });
  const end = () => {
    if (!start) return;
    const { dy, moving, t } = start;
    start = null;
    if (!moving) return;
    const fast = dy > 40 && dy / Math.max(1, performance.now() - t) > 0.6;
    sheet.style.setProperty("transition", "transform .18s ease-out", "important");
    const clear = () => { sheet.style.removeProperty("transform"); sheet.style.removeProperty("transition"); };
    if (dy > sheet.offsetHeight / 4 || fast) {
      sheet.style.setProperty("transform", "translateY(100%)", "important");
      setTimeout(() => { close(); clear(); }, 170);
    } else {
      sheet.style.setProperty("transform", "translateY(0)", "important");
      setTimeout(clear, 190);
    }
  };
  sheet.addEventListener("touchend", end);
  sheet.addEventListener("touchcancel", end);
}

// the app's own dialogs that a phone shows as bottom sheets upright (styles.css "dialogs as bottom sheets"):
// whispers, notifications, Points & Drops, the Drops hub, the chat filter, hidden channels, the mod menu.
// Each gets the same drag down to close, from its grip or header; closing goes through Escape, which every
// one of them already answers (the back button does the same)
// The user card, the emote picker and the quality menu are sheets too (the last two sideways as well, as the
// floating card over chat); the quality menu closes when it loses "open" rather than on Escape
const SHEET_DIALOGS = ".whisper-modal, .notif-panel, .rewards-modal, .hub-panel, .chat-filter-modal, .hidden-channels-modal, .modmenu, .user-card, .emote-picker-menu, .quality-menu";
const SHEET_HEADS = ".whisper-header, .notif-head, .hub-head, .chat-filter-header, .rw-tabs, .user-card-header";
const SHEET_ANY_WAY = ".emote-picker-menu, .quality-menu, .user-card";
function wireDialogDrag() {
  const seen = new WeakSet();
  const attach = (d) => {
    if (seen.has(d)) return;
    seen.add(d);
    dragToClose(d, () => {
      if (d.matches(".quality-menu")) d.classList.remove("open");
      else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    }, (e) => {
      // sideways the app's dialogs are ordinary centered ones; only the menus and the card stay sheets
      if (window.matchMedia(SIDEWAYS).matches && !d.matches(SHEET_ANY_WAY)) return false;
      if (e.target.closest?.("input, textarea, select")) return false;
      const fromTop = e.touches[0].clientY - d.getBoundingClientRect().top;
      return fromTop < 28 || !!e.target.closest?.(SHEET_HEADS);
    });
  };
  const scan = (root) => {
    if (!(root instanceof Element)) return;
    if (root.matches(SHEET_DIALOGS)) attach(root);
    root.querySelectorAll?.(SHEET_DIALOGS).forEach(attach);
  };
  // chat adds lines all the time; nothing in it is one of these dialogs
  const chatPane = document.getElementById("chat-pane");
  new MutationObserver((list) => {
    for (const m of list) if (!chatPane?.contains(m.target)) m.addedNodes.forEach(scan);
  }).observe(document.body, { childList: true, subtree: true });
  scan(document.body);
}

// the emote picker on a phone stands where the keyboard would (as in Twitch's and Frosty's apps): the chat box
// stays in sight just above it, showing each emote as it's added, with chat and the stream above that.
// Opening it puts the keyboard away; tapping the chat box brings the keyboard back (the picker closes on any
// tap outside it)
function wireEmotePanel() {
  const menu = document.getElementById("emote-picker-menu");
  if (!menu) return;
  const sync = () => {
    const open = menu.classList.contains("open");
    if (open && !document.body.classList.contains("m-emotes")) {
      const a = document.activeElement;
      if (a && a.id === "chat-input") a.blur();
    }
    document.body.classList.toggle("m-emotes", open);
    fit();
  };
  // sideways it fills exactly the chat column (whose width depends on the screen), not over the video
  const fit = () => {
    const pane = document.getElementById("chat-pane");
    const sideways = window.matchMedia(SIDEWAYS).matches && document.body.classList.contains("m-watching");
    if (menu.classList.contains("open") && sideways && pane) {
      const r = pane.getBoundingClientRect();
      menu.style.setProperty("left", `${Math.round(r.left)}px`, "important");
      menu.style.setProperty("width", `${Math.round(r.width)}px`, "important");
      menu.style.setProperty("right", "auto", "important");
    } else {
      for (const k of ["left", "width", "right"]) menu.style.removeProperty(k);
    }
  };
  new MutationObserver(sync).observe(menu, { attributes: true, attributeFilter: ["class"] });
  window.addEventListener("resize", fit);
  sync();
}

// ---- a bottom sheet of choices (long-press on a stream, as in Frosty) ----
function openSheet(title, items, text = "") {
  const shade = el("div", "m-sheet-shade");
  const sheet = el("div", "m-sheet");
  sheet.setAttribute("role", "dialog");
  sheet.appendChild(el("div", "m-sheet-grip"));
  if (title) sheet.appendChild(el("div", "m-sheet-title", title));
  if (text) sheet.appendChild(el("p", "m-sheet-text", text));
  let popEsc = null;
  const close = () => { shade.remove(); popEsc?.(); popEsc = null; };
  for (const it of items) {
    const b = el("button", "m-sheet-item");
    b.type = "button";
    b.innerHTML = it.icon ? svg(ICONS[it.icon], 20) : "";
    b.appendChild(el("span", null, it.label));
    b.addEventListener("click", () => { close(); it.run(); });
    sheet.appendChild(b);
  }
  shade.appendChild(sheet);
  shade.addEventListener("click", (e) => { if (e.target === shade) close(); });
  dragToClose(sheet, close);
  document.body.appendChild(shade);
  // Escape and Android's back button close it (escape-stack counts it as a dialog)
  popEsc = pushEscape(close);
}

// ---- header: the page's name, and your picture for Settings ----
function buildHeader() {
  const header = document.querySelector("#app > header");
  if (!header) return;
  titleEl = document.createElement("h1");
  titleEl.className = "m-title";
  header.prepend(titleEl);
  // the account button: logged in it's your picture and opens Settings (signing out lives there); logged out it
  // starts the code login (auth.js). runs before auth.js's own click handler
  const loginBtn = document.getElementById("login-btn");
  loginBtn?.addEventListener("click", (e) => {
    if (!loginBtn.classList.contains("logged-in")) return;
    e.stopImmediatePropagation();
    deps.openSettings?.();
  }, true);
}

// ---- the bottom tabs ----
function buildTabBar() {
  tabs = document.createElement("nav");
  tabs.className = "m-tabs";
  tabs.setAttribute("aria-label", "Sections");
  for (const id of ["following", "browse", "search"]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "m-tab";
    b.dataset.tab = id;
    b.innerHTML = `${svg(ICONS[TAB_ICON[id]])}<span>${TITLES[id]}</span>`;
    b.addEventListener("click", () => {
      // tapping the tab you're on takes you back to its top, as phone apps do
      if (document.body.dataset.mtab === id && !document.body.classList.contains("m-vods")) scrollTabTop(id);
      setTab(id);
    });
    tabs.appendChild(b);
  }
  document.body.appendChild(tabs);
}

function scrollTabTop(id) {
  const target = id === "following" ? followingEl : id === "search" ? searchEl : document.getElementById("browse-page");
  target?.scrollTo?.({ top: 0, behavior: "smooth" });
}

// the tab bar and title showing a tab, without asking the app to open its page (it already has)
function showTab(id) {
  document.body.dataset.mtab = id;
  if (titleEl) titleEl.textContent = TITLES[id];
  tabs?.querySelectorAll(".m-tab").forEach((b) => b.classList.toggle("on", b.dataset.tab === id));
  if (id === "browse") topTabs();
}

function setTab(id) {
  showTab(id);
  // Top is the app's own Browse page; the others are ours, shown over the (hidden) Home page. switching also
  // closes a channel's Videos page if one is open
  document.getElementById(id === "browse" ? "browse-tab" : "home-tab")?.click();
  if (id === "following") renderFollowing();
  if (id === "search") showSearchStart();
}

// Top is the app's Browse page with Frosty's two tabs: Streams (Browse's Live, first and opened first) and
// Categories. Browse redraws its tabs as you use it, so they're renamed each time they appear
let topOpened = false;
function topTabs() {
  const page = document.getElementById("browse-page");
  if (!page) return;
  const fix = () => {
    const tabsEls = [...page.querySelectorAll(".browse-tab")];
    for (const t of tabsEls) {
      if (/^Live/.test(t.textContent.trim())) t.textContent = "Streams";
    }
    // the first time Top opens, it opens on Streams, as in Frosty
    const streams = tabsEls.find((t) => t.textContent.trim() === "Streams");
    if (!topOpened && streams && document.body.dataset.mtab === "browse") {
      topOpened = true;
      if (!streams.classList.contains("is-active")) streams.click();
    }
  };
  if (!page._mTabs) {
    page._mTabs = true;
    new MutationObserver(fix).observe(page, { childList: true, subtree: true });
  }
  fix();
}

// ---- Following and Search pages ----
function buildPages() {
  const column = document.getElementById("video-column");
  if (!column) return;
  followingEl = el("div", "m-page");
  followingEl.id = "m-following";
  searchEl = el("div", "m-page");
  searchEl.id = "m-search";
  column.prepend(followingEl, searchEl);
  buildSearch();
  // the sidebar refreshes the followed list every so often (and when you log in or out); redraw with it
  const side = document.getElementById("channels-sidebar");
  let t = null;
  if (side) new MutationObserver(() => { clearTimeout(t); t = setTimeout(renderFollowing, 250); })
    .observe(side, { childList: true, subtree: true });
  const loginBtn = document.getElementById("login-btn");
  if (loginBtn) new MutationObserver(() => renderFollowing()).observe(loginBtn, { attributes: true, attributeFilter: ["class"] });
  // the app opening its Browse page by itself (the Drops hub's Find streams, a category link elsewhere) is the
  // Top tab here: switch the tabs to it, or the page stays hidden under the tab you were on
  const browse = document.getElementById("browse-page");
  if (browse) new MutationObserver(() => {
    if (browse.style.display !== "block" || document.body.dataset.mtab === "browse") return;
    topOpened = true; // it opened on something (a category): don't turn it to Streams
    showTab("browse");
  }).observe(browse, { attributes: true, attributeFilter: ["style"] });
}

function fmtUptime(startedAt) {
  const t = Date.parse(startedAt || "");
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

function thumbUrl(t) {
  return String(t || "").replace("{width}", "440").replace("{height}", "248");
}

// long-press a stream (as in Frosty): pin or unpin it
// a short vibration, as Android's own controls give (app_extras.rs haptic; follows the phone's touch feedback
// setting): "tick" small, "hold" a long press, "confirm" done
export function haptic(kind = "tick") {
  if (isAndroid) invoke("haptic", { kind }).catch(() => {});
}

function onLongPress(node, run) {
  let timer = null;
  let fired = false;
  const cancel = () => { clearTimeout(timer); timer = null; };
  let from = null;
  node.addEventListener("pointerdown", (e) => {
    fired = false; cancel(); from = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => { fired = true; haptic("hold"); run(); }, 500);
  });
  // a finger that moves (scrolling, pulling to refresh) isn't holding still
  for (const ev of ["pointerup", "pointerleave", "pointercancel", "pointermove"]) {
    node.addEventListener(ev, (e) => {
      if (ev !== "pointermove" || !from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 10) cancel();
    });
  }
  node.addEventListener("contextmenu", (e) => e.preventDefault());
  // the click that ends a long press isn't a tap
  node.addEventListener("click", (e) => { if (fired) { e.stopImmediatePropagation(); e.preventDefault(); fired = false; } }, true);
}

function streamActions(c) {
  const pinned = !!deps.isPinned?.(c.login);
  const items = [
    { icon: "pin", label: pinned ? "Unpin" : "Pin", run: () => { deps.togglePin?.(c.login); renderFollowing(); } },
    { icon: "videos", label: "Past broadcasts", run: () => openChannelVideos(c.login) },
    { icon: "clips", label: "Clips", run: () => openChannelVideos(c.login, true) },
  ];
  // the category opens its streams in Top, as in Frosty (only from here: a tap on the row always watches)
  if (c.live !== false && c.game) items.push({ icon: "category", label: `Go to ${c.game}`, run: () => { setTab("browse"); deps.openCategory?.({ name: c.game }); } });
  openSheet(c.name || c.login, items);
}

// a channel's videos page (vods.js): its past broadcasts, or its clips. Watching, the stream shrinks to the mini
// player first, so it keeps playing while you look; back returns to where you were
function openChannelVideos(login, clips = false) {
  if (!login) return;
  if (document.body.classList.contains("m-watching")) minimizePlayer();
  deps.openVods?.(login, { clips });
}

// one live channel, as Frosty draws it: the thumbnail with its uptime, then who, what, the category and viewers
function liveRow(c) {
  const row = el("button", "m-row");
  row.type = "button";
  const thumb = el("div", "m-thumb");
  // a hype train on the channel lights the thumbnail up, as the desktop's cards do (hype-badges.js)
  if (c.id) thumb.dataset.hypeId = c.id;
  if (c.thumbnail) {
    const img = el("img");
    img.loading = "lazy";
    img.alt = "";
    img.src = thumbUrl(c.thumbnail);
    thumb.appendChild(img);
  }
  const up = fmtUptime(c.startedAt);
  if (up) thumb.appendChild(el("span", "m-uptime", up));
  const text = el("div", "m-row-text");
  const who = el("div", "m-row-who");
  if (c.avatar) {
    const a = el("img", "m-avatar");
    a.alt = "";
    a.loading = "lazy";
    a.src = c.avatar;
    who.appendChild(a);
  }
  who.appendChild(el("span", "m-row-name", c.name || c.login));
  text.append(who, el("div", "m-row-title", c.title || ""));
  // the category: a hold on the row offers "Go to" it (streamActions); a tap anywhere on the row watches
  if (c.game) text.appendChild(el("div", "m-row-game", c.game));
  text.appendChild(el("div", "m-row-viewers", `${(Number(c.viewers) || 0).toLocaleString()} viewers`));
  row.append(thumb, text);
  row.addEventListener("click", () => deps.watch?.(c.login));
  onLongPress(row, () => streamActions(c));
  return row;
}

function offlineRow(c) {
  const row = el("button", "m-row m-row-offline");
  row.type = "button";
  const a = el("img", "m-avatar");
  a.alt = "";
  a.loading = "lazy";
  if (c.avatar) a.src = c.avatar;
  row.append(a, el("span", "m-row-name", c.name || c.login));
  // nothing live to watch: its past broadcasts, as Twitch's app opens an offline channel's page
  row.addEventListener("click", () => openChannelVideos(c.login));
  onLongPress(row, () => streamActions({ ...c, live: false }));
  return row;
}

// ---- Following's "Recommended": Twitch's picks for you (personal.js), or the offer to link the account they need ----
const PICKS_SHOWN = 5;
let picks = []; // as liveRow draws them
let picksOpen = false;
let picksAsked = 0;
async function loadPicks() {
  if (!getSetting("phoneRecommended") || Date.now() - picksAsked < 5000) return; // this page redraws in bursts
  picksAsked = Date.now();
  let rows;
  try { rows = (await recommendedStreams()) || []; } catch (err) { console.warn("[following] couldn't load the recommendations:", err); return; }
  const next = rows.map((s) => ({
    id: s.user_id, login: s.user_login, name: s.user_name, avatar: s.profile_image_url, live: true, viewers: s.viewer_count,
    game: s.game_name, title: s.title, thumbnail: s.thumbnail_url, startedAt: s.started_at,
  }));
  if (JSON.stringify(next) === JSON.stringify(picks)) return;
  picks = next;
  renderFollowing();
}

function linkCard() {
  const box = el("div", "link-card m-link-card");
  const x = el("button", "link-card-close", "\u2715");
  x.type = "button";
  x.setAttribute("aria-label", "Don't show this again");
  x.addEventListener("click", () => {
    try { localStorage.setItem("linkCardClosed", "1"); } catch { /* back next time */ }
    box.remove();
  });
  const go = el("button", "link-card-btn", "Link account");
  go.type = "button";
  go.addEventListener("click", () => deps.linkAccount?.());
  box.append(x, el("div", "link-card-title", "Channels picked for you"),
    el("div", "link-card-text", "Link your account to get recommendations, drops and channel points."), go);
  return box;
}
const linkCardClosed = () => { try { return localStorage.getItem("linkCardClosed") === "1"; } catch { return false; } };
onLinkChange((linked) => { if (!linked) picks = []; picksAsked = 0; renderFollowing(); });

function appendPicks() {
  if (accountLinked() === false) { if (!linkCardClosed()) followingEl.appendChild(linkCard()); return; }
  if (!getSetting("phoneRecommended")) return;
  loadPicks();
  const followed = new Set((deps.getFollowed?.() || []).map((c) => c.login));
  const list = picks.filter((c) => !followed.has(c.login) && !isHidden(c.login));
  if (!list.length) return;
  followingEl.appendChild(el("div", "m-section", "Recommended"));
  const box = el("div", "m-list");
  list.slice(0, picksOpen ? undefined : PICKS_SHOWN).forEach((c) => box.appendChild(liveRow(c)));
  followingEl.appendChild(box);
  if (list.length > PICKS_SHOWN) {
    const more = el("button", "m-show-more", picksOpen ? "Show less" : "Show more");
    more.type = "button";
    more.addEventListener("click", () => { picksOpen = !picksOpen; renderFollowing(); });
    followingEl.appendChild(more);
  }
}

let offlineOpen = false; // Frosty keeps Offline folded until you open it
function renderFollowing() {
  if (!followingEl || document.body.dataset.mtab !== "following") return;
  const loggedIn = document.getElementById("login-btn")?.classList.contains("logged-in");
  const all = (deps.getFollowed?.() || []).filter((c) => c && c.login);
  const byViewers = (a, b) => (b.viewers || 0) - (a.viewers || 0);
  const live = all.filter((c) => c.live).sort(byViewers);
  const pinned = live.filter((c) => deps.isPinned?.(c.login));
  const rest = live.filter((c) => !deps.isPinned?.(c.login));
  const offline = all.filter((c) => !c.live).sort((a, b) => String(a.name || a.login).localeCompare(String(b.name || b.login)));
  const scroll = followingEl.scrollTop;
  followingEl.replaceChildren();
  if (!loggedIn) {
    const box = el("div", "m-empty");
    box.append(el("div", "m-empty-title", "See who you follow"), el("div", "m-empty-text", "Log in with Twitch to see the channels you follow that are live."));
    const btn = el("button", "m-empty-btn", "Log in");
    btn.type = "button";
    btn.addEventListener("click", () => document.getElementById("login-btn")?.click());
    box.appendChild(btn);
    followingEl.appendChild(box);
    return;
  }
  if (!all.length) {
    followingEl.appendChild(el("div", "m-empty-text m-loading", "Loading the channels you follow…"));
    return;
  }
  const section = (label, list) => {
    followingEl.appendChild(el("div", "m-section", label));
    const box = el("div", "m-list");
    list.forEach((c) => box.appendChild(liveRow(c)));
    followingEl.appendChild(box);
  };
  if (pinned.length) section("Pinned", pinned);
  if (rest.length) section(pinned.length ? "All" : "Live", rest);
  if (!live.length) followingEl.appendChild(el("div", "m-empty-text m-pad", "None of the channels you follow are live right now."));
  appendPicks();
  if (offline.length) {
    const head = el("button", "m-section m-section-toggle" + (offlineOpen ? " open" : ""));
    head.type = "button";
    head.append(el("span", null, `Offline · ${offline.length}`));
    head.insertAdjacentHTML("beforeend", svg(ICONS.chevron, 16));
    head.addEventListener("click", () => { offlineOpen = !offlineOpen; renderFollowing(); });
    followingEl.appendChild(head);
    if (offlineOpen) {
      const list = el("div", "m-list m-list-offline");
      offline.forEach((c) => list.appendChild(offlineRow(c)));
      followingEl.appendChild(list);
    }
  }
  followingEl.scrollTop = scroll;
}

// ---- Search: recent searches until you type, then channels and categories ----
const HISTORY_KEY = "mobileSearchHistory";
function readHistory() {
  try { const a = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]"); return Array.isArray(a) ? a.filter((x) => typeof x === "string") : []; } catch { return []; }
}
function saveHistory(term) {
  const t = String(term || "").trim();
  if (!t) return;
  const list = [t, ...readHistory().filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, 15);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}
let showSearchStart = () => {};

function buildSearch() {
  const bar = el("div", "m-search-bar");
  bar.innerHTML = svg(ICONS.search, 18);
  const input = el("input", "m-search-input");
  input.type = "search";
  input.placeholder = "Search";
  input.setAttribute("enterkeyhint", "search");
  input.autocomplete = "off";
  input.spellcheck = false;
  const clear = el("button", "m-search-clear");
  clear.type = "button";
  clear.setAttribute("aria-label", "Clear");
  clear.innerHTML = svg(ICONS.clear, 16);
  bar.append(input, clear);
  const results = el("div", "m-search-results");
  searchEl.append(bar, results);

  const renderHistory = () => {
    const list = readHistory();
    results.replaceChildren();
    if (!list.length) { results.appendChild(el("div", "m-empty-text m-loading", "No recent searches")); return; }
    const head = el("div", "m-section m-section-row");
    head.appendChild(el("span", null, "History"));
    const clr = el("button", "m-text-btn", "Clear");
    clr.type = "button";
    clr.addEventListener("click", () => { try { localStorage.removeItem(HISTORY_KEY); } catch { /* ignore */ } renderHistory(); });
    head.appendChild(clr);
    results.appendChild(head);
    for (const term of list) {
      const row = el("button", "m-row m-row-history");
      row.type = "button";
      row.innerHTML = svg(ICONS.history, 20);
      row.appendChild(el("span", "m-row-name", term));
      row.addEventListener("click", () => { input.value = term; run(); });
      results.appendChild(row);
    }
  };

  let seq = 0;
  let timer = null;
  const run = async () => {
    const q = input.value.trim();
    const mine = ++seq;
    clear.style.visibility = q ? "visible" : "hidden";
    if (!q) { renderHistory(); return; }
    const [chans, cats] = await Promise.all([
      Promise.resolve(deps.searchChannels?.(q)).catch(() => null),
      Promise.resolve(deps.searchCategories?.(q)).catch(() => null),
    ]);
    if (mine !== seq) return; // a newer search started meanwhile
    results.replaceChildren();
    const channels = Array.isArray(chans) ? chans : [];
    results.appendChild(el("div", "m-section", "Channels"));
    const list = el("div", "m-list");
    for (const c of channels) {
      const row = el("button", "m-row m-row-offline");
      row.type = "button";
      const a = el("img", "m-avatar");
      a.alt = "";
      if (c.avatar) a.src = c.avatar;
      const text = el("div", "m-row-text");
      const name = el("div", "m-row-who");
      name.appendChild(el("span", "m-row-name", c.name || c.login));
      if (c.live) name.appendChild(el("span", "m-live-dot", "LIVE"));
      text.append(name, el("div", "m-row-game", c.live ? (c.game || c.title || "") : "Offline"));
      row.append(a, text);
      row.addEventListener("click", () => { saveHistory(q); deps.watch?.(c.login); });
      list.appendChild(row);
    }
    // no exact match among them: go to the channel by its name anyway, as Frosty offers
    const login = q.toLowerCase().replace(/^.*twitch\.tv\//, "").split(/[/?#\s]/)[0];
    if (/^[a-z0-9_]{2,25}$/.test(login) && !channels.some((c) => String(c.login).toLowerCase() === login)) {
      const go = el("button", "m-row m-row-direct");
      go.type = "button";
      go.append(el("span", "m-direct-label", "Go to channel"), el("span", "m-row-name", login));
      go.addEventListener("click", () => { saveHistory(q); deps.watch?.(login); });
      list.appendChild(go);
    }
    if (!list.children.length) list.appendChild(el("div", "m-empty-text m-pad", chans === null ? "Log in to search channels." : "Unable to find channel"));
    results.appendChild(list);
    results.appendChild(el("div", "m-section", "Categories"));
    const categories = Array.isArray(cats) ? cats : [];
    if (!categories.length) {
      results.appendChild(el("div", "m-empty-text m-pad", cats === null ? "Unable to load categories" : "No matching categories"));
      return;
    }
    const grid = el("div", "m-cat-grid");
    for (const g of categories.slice(0, 18)) {
      const card = el("button", "m-cat");
      card.type = "button";
      const art = el("img");
      art.alt = "";
      art.loading = "lazy";
      art.src = String(g.box_art_url || "").replace(/\d+x\d+(?=\.\w+$)/, "188x250").replace("{width}", "188").replace("{height}", "250");
      card.append(art, el("span", "m-cat-name", g.name || ""));
      card.addEventListener("click", () => { saveHistory(q); setTab("browse"); deps.openCategory?.(g); });
      grid.appendChild(card);
    }
    results.appendChild(grid);
  };
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(run, 300); });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); clearTimeout(timer); saveHistory(input.value); run(); input.blur(); } });
  clear.addEventListener("click", () => { input.value = ""; run(); input.focus(); });
  showSearchStart = () => { if (!input.value.trim()) renderHistory(); };
  run();
}

// ---- watching ----
function watchPlayer() {
  const frame = document.getElementById("video-frame");
  const vods = document.getElementById("vods-page");
  const app = document.getElementById("app");
  if (!frame) return;
  const sync = () => {
    const watching = getComputedStyle(frame).display !== "none" && !app?.classList.contains("mini-player-active");
    const inVods = !!vods && getComputedStyle(vods).display !== "none";
    const was = document.body.classList.contains("m-watching");
    const wasVods = document.body.classList.contains("m-vods");
    // a past broadcast picked on a channel's videos page: leaving it goes back to that page (minimizePlayer)
    if (watching && !was) cameFromVideos = wasVods ? (deps.vodsChannel?.() || "") : "";
    document.body.classList.toggle("m-watching", watching);
    document.body.classList.toggle("m-vods", inVods && !watching);
    // the stream floating over the pages as the mini player (mini-player.js; placed by placeMini)
    const mini = !!app?.classList.contains("mini-player-active");
    const wasMini = document.body.classList.contains("m-mini");
    document.body.classList.toggle("m-mini", mini);
    if (mini && !wasMini) requestAnimationFrame(() => placeMini());
    // back from the mini player into a floating window: the floating layout applies now it's the full player
    document.body.classList.toggle("m-pip", floatingNow && watching);
    if (!watching) document.body.classList.remove("m-full", "m-chatover");
    // a stream that ends any way (not just the back arrow) hands the screen's turning back to the phone
    if (!watching && was) setOrientation("auto");
    syncSystemBars();
    if (watching !== was || mini !== wasMini) { syncAutoPip(); syncBackground(); }
    // the sleep timer runs while the stream plays, full size or as the mini player
    if (!watching && !mini && (was || wasMini)) stopSleepTimer();
    if (titleEl) titleEl.textContent = inVods && !watching ? "Videos" : TITLES[document.body.dataset.mtab] || "";
    if (watching !== was || inVods !== wasVods) {
      if (!watching && was && document.body.dataset.mtab === "following") renderFollowing();
      syncHistory();
    }
  };
  new MutationObserver(sync).observe(frame, { attributes: true, attributeFilter: ["style", "class"] });
  if (vods) new MutationObserver(sync).observe(vods, { attributes: true, attributeFilter: ["style", "class"] });
  if (app) new MutationObserver(sync).observe(app, { attributes: true, attributeFilter: ["class"] });
  sync();
}

// leaving the stream (back, the overlay's back arrow, swiping the video down) shrinks it to the mini player
// over the tab you came from, as Twitch's app does; the mini player's ✕ stops it
// the channel whose videos page the stream was opened from, or "" (watchPlayer)
let cameFromVideos = "";
function minimizePlayer() {
  heldFor = null;
  setOrientation("auto");
  document.body.classList.remove("m-full", "m-chatover");
  document.activeElement?.blur?.(); // the keyboard goes away with chat
  // the tab's page (the app's Home or Browse) takes the screen; the app then floats the stream (mini-player.js)
  setTab(document.body.dataset.mtab || "following");
  // even with the desktop's Mini player setting off, or its ✕ used on desktop this session
  if (!document.getElementById("app")?.classList.contains("mini-player-active")) deps.showMini?.();
  // opened from a channel's videos page: back to that page, with the video floating over it
  if (cameFromVideos) deps.openVods?.(cameFromVideos);
}

// stopping the stream outright (the sleep timer, the mini player's ✕): back to the tab you came from
function leavePlayer() {
  heldFor = null;
  setOrientation("auto");
  if (deps.stop) deps.stop();
  else document.getElementById("home-tab")?.click();
  setTab(document.body.dataset.mtab || "following");
}

// the screen's turning (app_extras.rs set_orientation): "landscape", "portrait", or "auto" (the phone decides)
function setOrientation(mode) {
  invoke("set_orientation", { mode }).catch(() => {});
}
// sideways: a screen at least 13:9 wide. A squarish screen (a Z Flip's cover screen) counts as upright, with chat
// under the video (styles.css uses the same test)
const SIDEWAYS = "(min-aspect-ratio: 13/9)";
const isLandscape = () => window.matchMedia(SIDEWAYS).matches;

// the phone's status and navigation bars hide while watching sideways, as in Frosty (app_extras.rs
// set_system_bars); a swipe from the edge shows them for a moment
let barsHidden = false;
function syncSystemBars() {
  const hide = document.body.classList.contains("m-watching") && isLandscape();
  if (hide === barsHidden) return;
  barsHidden = hide;
  invoke("set_system_bars", { visible: !hide }).catch(() => {});
}
window.matchMedia(SIDEWAYS).addEventListener("change", () => syncSystemBars());

// the rotate button turns the screen and holds it there only until the phone itself is turned that way (as
// YouTube's and Twitch's apps do): from then on the phone's own turning takes over again, so turning it later
// switches between upright and sideways as usual
let heldFor = null; // "landscape" or "portrait" while the button's choice is held
function rotate() {
  heldFor = isLandscape() ? "portrait" : "landscape";
  if (heldFor === "portrait") document.body.classList.remove("m-full", "m-chatover");
  setOrientation(heldFor);
}
// how the phone is actually held, from its motion sensor (the screen's orientation is held, so it can't say)
window.addEventListener("deviceorientation", (e) => {
  if (!heldFor || e.beta == null || e.gamma == null) return;
  const beta = Math.abs(e.beta), gamma = Math.abs(e.gamma);
  const heldSideways = gamma > 55 && beta < 40;
  const heldUpright = beta > 55 && gamma < 35;
  if ((heldFor === "landscape" && heldSideways) || (heldFor === "portrait" && heldUpright)) {
    heldFor = null;
    setOrientation("auto");
  }
});

// back from picture-in-picture or another app: the phone's own turning takes over again. A rotate-button hold
// from before is dropped (the motion sensor that ends it stops while Mosaic is out of sight), and Android is made
// to look at how the phone is held again, as it can lose track after picture-in-picture
function releaseRotation() {
  heldFor = null;
  setOrientation("refresh");
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && document.body.classList.contains("m-watching")) releaseRotation();
});

// seconds as a clock: 4:05, or 1:04:05 past an hour
function clockTime(sec) {
  const t = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
// "−10s" / "+10s" for a moment on the side that was double-tapped
function showSkip(region, step) {
  const b = el("div", `m-skip ${step < 0 ? "m-skip-back" : "m-skip-ahead"}`, `${step < 0 ? "−" : "+"}${Math.abs(step)}s`);
  region.appendChild(b);
  setTimeout(() => b.remove(), 650);
}

function toggleFull() {
  if (!isLandscape()) return; // upright, the video already spans the width
  const on = document.body.classList.toggle("m-full");
  if (!on) document.body.classList.remove("m-chatover");
}

// the player's overlay, laid out as Frosty's. Shown with the controls (a tap on the video); it drives the app's
// own player (the hidden desktop controls) so playback works exactly as on desktop
function buildPlayerOverlay() {
  const region = document.getElementById("video-region");
  const frame = document.getElementById("video-frame");
  const video = document.getElementById("video-element");
  if (!region || region.querySelector(".m-ov")) return;
  const ov = el("div", "m-ov");

  const top = el("div", "m-ov-top");
  top.appendChild(iconBtn("m-ov-btn", "back", "Back", () => minimizePlayer(), 24));
  const info = el("div", "m-ov-info");
  const avatar = el("img", "m-ov-avatar");
  avatar.alt = "";
  const words = el("div", "m-ov-words");
  const name = el("div", "m-ov-name");
  const title = el("div", "m-ov-title");
  const game = el("div", "m-ov-game");
  words.append(name, title, game);
  info.append(avatar, words);
  top.appendChild(info);
  const chatBtn = iconBtn("m-ov-btn m-ov-chat", "chat", "Chat over the video", () => document.body.classList.toggle("m-chatover"));
  // quality and the rest of the player's settings (the app's quality menu, as a sheet)
  // the player's Options (quality, and Twitch's external playback options), as a sheet
  const qualityBtn = iconBtn("m-ov-btn", "gear", "Options", () => openPlayerOptions());
  top.append(chatBtn, qualityBtn);

  const play = el("button", "m-ov-play");
  play.type = "button";
  play.setAttribute("aria-label", "Play or pause");
  const drawPlay = () => { play.innerHTML = svg(video && !video.paused ? ICONS.pause : ICONS.play, 34); };
  play.addEventListener("click", (e) => { e.stopPropagation(); document.getElementById("play-pause-btn")?.click(); setTimeout(drawPlay, 50); });
  if (video) for (const ev of ["play", "pause", "playing"]) video.addEventListener(ev, drawPlay);
  drawPlay();

  const bottom = el("div", "m-ov-bottom");
  const stats = el("div", "m-ov-stats");
  const uptime = el("span", "m-ov-uptime");
  const viewers = el("span", "m-ov-viewers");
  // fallen behind live (after a pause, a buffering hiccup, time in the background): the red dot goes grey and
  // "Go live" jumps back to the live edge, as the desktop's Live button does
  const goLive = el("button", "m-ov-golive", "Go live");
  goLive.type = "button";
  goLive.addEventListener("click", (e) => { e.stopPropagation(); deps.jumpToLive?.(); setTimeout(syncLive, 300); });
  stats.append(goLive, uptime, viewers);
  const right = el("div", "m-ov-right");
  const fullBtn = iconBtn("m-ov-btn m-ov-full", "full", "Full screen", () => toggleFull());
  right.append(
    iconBtn("m-ov-btn", "pip", "Picture-in-picture", () => enterPip()),
    iconBtn("m-ov-btn m-ov-refresh", "refresh", "Refresh", () => { const c = deps.currentChannel?.(); if (c) deps.watch?.(c); }),
    iconBtn("m-ov-btn", "rotate", "Turn the screen", () => rotate()),
    fullBtn,
  );
  bottom.append(stats, right);
  // a past broadcast's timeline: where you are, how long it is, and a bar to drag (live streams don't have one)
  const timeline = el("div", "m-ov-timeline");
  const cur = el("span", "m-ov-time", "0:00");
  const track = el("div", "m-ov-track");
  const fillBar = el("div", "m-ov-track-fill");
  const knob = el("div", "m-ov-track-knob");
  track.append(fillBar, knob);
  const total = el("span", "m-ov-time", "0:00");
  timeline.append(cur, track, total);
  let dragTo = null; // seconds while dragging, so the bar follows the finger, not the video
  // a past broadcast's place, or a live stream's since it started (the desktop's live seek bar: rewinding plays
  // what's still in memory, and further back the stream's recording so far)
  const timeNow = () => {
    const v = deps.vodTime?.();
    if (v) return { ...v, live: false };
    const l = deps.liveTime?.();
    return l ? { ...l, live: true } : null;
  };
  const drawTimeline = () => {
    const t = timeNow();
    region.classList.toggle("m-has-timeline", !!t);
    region.classList.toggle("m-timeline-live", !!t?.live);
    if (!t) return;
    const pos = dragTo ?? t.pos;
    const ratio = t.dur > 0 ? Math.min(1, Math.max(0, pos / t.dur)) : 0;
    fillBar.style.width = `${ratio * 100}%`;
    knob.style.left = `${ratio * 100}%`;
    cur.textContent = clockTime(pos);
    if (!t.live) total.textContent = clockTime(t.dur);
    else {
      // live: "LIVE" at the edge, else how far behind it you are
      const behind = Math.max(0, t.dur - pos);
      total.textContent = behind < 15 ? "LIVE" : `-${clockTime(behind)}`;
    }
  };
  const secondsAt = (x) => {
    const t = timeNow();
    const r = track.getBoundingClientRect();
    return t && r.width ? Math.min(1, Math.max(0, (x - r.left) / r.width)) * t.dur : 0;
  };
  track.addEventListener("pointerdown", (e) => {
    if (!timeNow()) return;
    e.stopPropagation();
    track.setPointerCapture(e.pointerId);
    timeline.classList.add("m-dragging");
    dragTo = secondsAt(e.clientX);
    drawTimeline();
  });
  track.addEventListener("pointermove", (e) => { if (dragTo != null) { dragTo = secondsAt(e.clientX); drawTimeline(); } });
  const endDrag = () => {
    if (dragTo == null) return;
    const to = dragTo;
    dragTo = null;
    timeline.classList.remove("m-dragging");
    const t = timeNow();
    if (t?.live) deps.seekLive?.(t.dur > 0 ? to / t.dur : 1);
    else deps.seekVod?.(to);
    haptic("tick");
    drawTimeline();
  };
  track.addEventListener("pointerup", endDrag);
  track.addEventListener("pointercancel", () => { dragTo = null; timeline.classList.remove("m-dragging"); drawTimeline(); });
  // taps on the timeline mustn't reach the video (which would hide the controls)
  timeline.addEventListener("click", (e) => e.stopPropagation());
  if (video) for (const ev of ["timeupdate", "durationchange", "loadedmetadata", "seeked"]) video.addEventListener(ev, drawTimeline);
  // a live stream's length keeps growing: redraw while the controls are showing
  setInterval(() => { if (frame?.classList.contains("controls-visible")) drawTimeline(); }, 1000);
  bottom.prepend(timeline);
  ov.append(top, play, bottom);
  region.appendChild(ov);

  // Android's web view draws its own big grey play-button picture in a video that has no picture yet (while the
  // stream starts); a see-through poster replaces it, so the player is plain black until the first frame
  if (video) video.poster = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  // and while the stream starts or buffers, a spinner in the middle instead of the play/pause button
  const spinner = el("div", "m-spinner");
  spinner.setAttribute("role", "status");
  spinner.setAttribute("aria-label", "Loading");
  region.appendChild(spinner);
  const setLoading = (on) => region.classList.toggle("m-is-loading", on);
  if (video) {
    // the media notification shows play or pause to match; its button plays or pauses the stream here
    for (const ev of ["play", "pause"]) video.addEventListener(ev, syncBackground);
    window.__mosaicMediaButton = (play) => {
      if (play) video.play().catch(() => {});
      else video.pause();
    };
    for (const ev of ["loadstart", "waiting", "stalled"]) video.addEventListener(ev, () => { if (!video.paused || ev === "loadstart") setLoading(true); });
    for (const ev of ["playing", "canplay", "pause", "error", "emptied", "ended"]) video.addEventListener(ev, () => setLoading(false));
    // a channel that turns out offline never loads: its message shows instead of the spinner
    const placeholder = document.getElementById("video-placeholder");
    if (placeholder) new MutationObserver(() => { if (getComputedStyle(placeholder).display !== "none") setLoading(false); })
      .observe(placeholder, { attributes: true, attributeFilter: ["style"] });
  }

  // who's streaming, from the same data the desktop overlay uses (channel-info-bar.js)
  let startedAt = "";
  window.addEventListener("mosaic:stream-info", (e) => {
    const { channel, stream, avatarUrl } = e.detail || {};
    name.textContent = stream?.user_name || channel || "";
    bgTitle = name.textContent;
    // the stream's preview picture for the phone's media player (avatar when there isn't one)
    bgArt = stream?.thumbnail_url ? stream.thumbnail_url.replace("{width}", "640").replace("{height}", "360") : (avatarUrl || "");
    syncBackground();
    title.textContent = stream?.title || "";
    game.textContent = stream?.game_name || "";
    if (avatarUrl) avatar.src = avatarUrl;
    avatar.style.visibility = avatarUrl ? "visible" : "hidden";
    startedAt = stream?.started_at || "";
    viewers.innerHTML = typeof stream?.viewer_count === "number" ? svg(ICONS.eye, 15) : "";
    if (typeof stream?.viewer_count === "number") viewers.append(stream.viewer_count.toLocaleString());
    tick();
  });
  // more than this many seconds behind where the player aims to be counts as behind (small drifts catch up
  // by themselves, vod-player.js closeToLive)
  const BEHIND_SECS = 4;
  function syncLive() {
    const lag = deps.liveLag?.();
    stats.classList.toggle("m-behind", typeof lag === "number" && lag > BEHIND_SECS);
  }
  const tick = () => {
    const up = fmtUptime(startedAt);
    uptime.textContent = up;
    uptime.style.display = up ? "" : "none";
    syncLive();
  };
  setInterval(() => { if (frame?.classList.contains("controls-visible")) tick(); }, 1000);
  const drawFull = () => { fullBtn.innerHTML = svg(document.body.classList.contains("m-full") ? ICONS.fullExit : ICONS.full, 22); };
  new MutationObserver(drawFull).observe(document.body, { attributes: true, attributeFilter: ["class"] });

  // double tap: full screen, sideways only (upright, the video already spans the width)
  // on a past broadcast, a double tap on the left or right third skips back or ahead 10 seconds (as YouTube's)
  region.addEventListener("dblclick", (e) => {
    e.stopImmediatePropagation();
    e.preventDefault();
    const t = deps.vodTime?.();
    const live = !t && deps.liveTime?.();
    const r = region.getBoundingClientRect();
    const side = (e.clientX - r.left) / (r.width || 1);
    if ((t || live) && (side < 0.35 || side > 0.65)) {
      const step = side < 0.35 ? -10 : 10;
      // live, ahead only goes as far as live
      if (live) deps.seekBy?.(step);
      else deps.seekVod?.(Math.min(Math.max(0, t.pos + step), Math.max(0, t.dur - 1)));
      showSkip(region, step);
      haptic("tick");
      return;
    }
    if (isLandscape()) toggleFull();
  }, true);
  // the desktop's theater and full-screen buttons (hidden here, but their shortcuts still reach them)
  document.getElementById("theater-btn")?.addEventListener("click", (e) => { e.stopImmediatePropagation(); e.preventDefault(); rotate(); }, true);
  document.getElementById("fullscreen-btn")?.addEventListener("click", (e) => { e.stopImmediatePropagation(); e.preventDefault(); toggleFull(); }, true);
  // the desktop's PiP opens its own window, which a phone can't: Android's floating player instead
  document.getElementById("pip-btn")?.addEventListener("click", (e) => { e.stopImmediatePropagation(); e.preventDefault(); enterPip(); }, true);
  // turned upright by hand: full screen is a sideways thing
  window.matchMedia(SIDEWAYS).addEventListener("change", (e) => {
    if (!e.matches) document.body.classList.remove("m-full", "m-chatover");
  });
}

// ---- Twitch's external playback options: background audio, picture-in-picture, sleep timer ----
const PREFS_KEY = "mobilePlayback";
function readPrefs() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") || {}; } catch { /* defaults */ }
  // Background audio is When locked unless you've picked otherwise
  const bg = p.backgroundAudio === "always" || p.backgroundAudio === "never" ? p.backgroundAudio : "locked";
  return { backgroundAudio: bg, pip: p.pip !== false, lowLatency: p.lowLatency === true };
}

// Background audio for Android itself (app_extras.rs set_background_playback): whether to keep the stream
// going with the screen locked or the app in the background, and whether one is playing, so MainActivity keeps
// the web view running and its playback service holds Android awake (build-android.yml). Sent when any of it
// changes: the option, a stream starting or stopping (full size or the mini player), pausing or playing it, the
// channel's name and picture
let bgTitle = "";
let bgArt = "";
let lastBg = "";
let bgTimer = null;
// a moment's wait, so a stream starting (which flickers between states) starts the service once
function syncBackground() {
  clearTimeout(bgTimer);
  bgTimer = setTimeout(sendBackground, 400);
}
function sendBackground() {
  const b = document.body.classList;
  const playing = b.contains("m-watching") || b.contains("m-mini");
  const paused = !!document.getElementById("video-element")?.paused;
  const mode = { never: 0, locked: 1, always: 2 }[readPrefs().backgroundAudio] ?? 0;
  const key = `${mode}|${playing}|${bgTitle}|${paused}|${bgArt}`;
  if (key === lastBg) return;
  lastBg = key;
  invoke("set_background_playback", { mode, playing, title: bgTitle, paused, art: bgArt }).catch(() => {});
  // the notification that shows while it plays in the background (and takes you back to Mosaic) needs Android's
  // permission to show notifications (Android 13+): ask the first time it's needed. Android itself stops asking
  // after you've said no twice
  if (mode > 0 && playing && !askedNotifications) {
    askedNotifications = true;
    isPermissionGranted().then((ok) => ok || requestPermission()).catch(() => {});
  }
}
let askedNotifications = false;
// Low latency (the player's Options sheet, under the gear; off unless turned on): Twitch's prefetched segments played too, closer to
// live (stream_relay.rs prefetch_as_segments); main.js asks for the stream with it, vod-player.js plays it
export function phoneLowLatency() {
  return readPrefs().lowLatency;
}
function savePrefs(p) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* ignore */ }
}

// picture-in-picture (app_extras.rs set_pip): with the option on, leaving the app while watching shrinks Mosaic
// to a floating video (Android 12+); the player's PiP button goes into it on any Android 8+
function syncAutoPip() {
  const b = document.body.classList;
  const on = (b.contains("m-watching") || b.contains("m-mini")) && readPrefs().pip;
  invoke("set_pip", { auto: on, enterNow: false }).catch(() => {});
}
function enterPip() {
  invoke("set_pip", { auto: readPrefs().pip, enterNow: true }).catch(() => {});
}
// while floating, only the video shows, at whatever size the floating window is (Android lets you pinch it,
// drag its corner, or double-tap it to resize). Whether the app is floating comes from Android itself
// (app_extras.rs pip_keep_playing), not from the window's size: a floating window pinched large is still
// floating, and the layout must not turn back into the whole app inside it
let floatLoop = null;
let floatingNow = false;
function setFloating(on) {
  floatingNow = on;
  document.body.classList.toggle("m-pip", on && document.body.classList.contains("m-watching"));
}
function syncPipLayout() {
  const b = document.body.classList;
  if (!b.contains("m-watching") && !b.contains("m-mini")) { setFloating(false); return; }
  // a quick first guess so the layout switches at once; Android's answer settles it right after
  const small = window.innerWidth < 520 && window.innerHeight < 360 && window.innerWidth > window.innerHeight;
  if (small && !floatingNow) setFloating(true);
  keepPlayingWhileFloating();
}
window.addEventListener("resize", syncPipLayout);

// Android pauses the app (and its web view, which stops the video) when it starts floating. While it floats,
// pip_keep_playing resumes the web view (MainActivity does too, build-android.yml), and the stream plays on;
// once a second it also asks whether the app is still floating, since closing the floating window tells the
// page nothing. Closed, the stream pauses unless Background audio is Always
function keepPlayingWhileFloating() {
  if (floatLoop) return; // already checking
  const tick = async () => {
    let floating = false;
    try { floating = await invoke("pip_keep_playing"); } catch { /* not Android */ }
    const video = document.getElementById("video-element");
    if (floating) {
      // floating from the mini player: the floating window shows the stream, not the page under it
      if (document.body.classList.contains("m-mini")) deps.expandStream?.();
      setFloating(true);
      if (video?.paused) document.getElementById("play-pause-btn")?.click();
      return;
    }
    clearInterval(floatLoop);
    floatLoop = null;
    const wasFloating = floatingNow;
    setFloating(false);
    if (wasFloating) releaseRotation();
    // not floating any more: back to full size, or the floating window was closed (the window stays small,
    // or the page is hidden). Closed with Background audio on anything but Always: pause
    const small = window.innerWidth < 520 && window.innerHeight < 360;
    const closed = wasFloating && (small || document.visibilityState === "hidden");
    if (closed && readPrefs().backgroundAudio !== "always" && video && !video.paused) {
      pausedForBackground = true;
      document.getElementById("play-pause-btn")?.click();
    }
  };
  tick();
  floatLoop = setInterval(tick, 1000);
}
// background audio: "Never" pauses the stream when you leave the app (unless it's floating), and plays it
// again when you come back; "Always" lets it keep playing. Android can still stop an app in the background
let pausedForBackground = false;
document.addEventListener("visibilitychange", () => {
  const video = document.getElementById("video-element");
  const playing = document.body.classList.contains("m-watching") || document.body.classList.contains("m-mini");
  if (!video || (!playing && !pausedForBackground)) return;
  if (document.visibilityState === "hidden") {
    if (!playing) return;
    if (readPrefs().backgroundAudio !== "never") return;
    // going into the floating window hides the page for a moment before it shrinks: wait to see which it is
    setTimeout(() => {
      if (document.visibilityState !== "hidden" || document.body.classList.contains("m-pip")) return;
      if (!video.paused) {
        pausedForBackground = true;
        document.getElementById("play-pause-btn")?.click();
      }
    }, 800);
  } else if (pausedForBackground && !document.body.classList.contains("m-pip")) {
    pausedForBackground = false;
    if (video.paused) document.getElementById("play-pause-btn")?.click();
  }
});

// Background audio "When locked" / "Always": Android stops a video, picture and sound, the moment Mosaic is out
// of sight, but lets sound alone keep playing. So out of sight (with the screen locked, for When locked;
// anywhere, for Always) the stream switches to Audio only, as Twitch's app does, and back to its quality when you
// return. A floating window (picture-in-picture) is in sight and keeps the video
let audioOnlyForBackground = false;
document.addEventListener("visibilitychange", () => {
  const b = document.body.classList;
  if (document.visibilityState !== "hidden") {
    if (audioOnlyForBackground) {
      audioOnlyForBackground = false;
      deps.backgroundAudioOnly?.(false);
    }
    return;
  }
  if (!b.contains("m-watching") && !b.contains("m-mini")) return;
  const mode = readPrefs().backgroundAudio;
  if (mode === "never") return;
  // going into the floating window hides the page for a moment too: wait to see which it is
  setTimeout(async () => {
    if (document.visibilityState !== "hidden" || b.contains("m-pip")) return;
    if (mode === "locked" && await invoke("screen_on").catch(() => true)) return; // another app, not the lock
    if (document.visibilityState !== "hidden") return;
    audioOnlyForBackground = true;
    deps.backgroundAudioOnly?.(true);
  }, 700);
});

// sleep timer: stops the stream after a while
let sleepTimer = null;
let sleepEndsAt = 0;
function stopSleepTimer() {
  clearTimeout(sleepTimer);
  sleepTimer = null;
  sleepEndsAt = 0;
}
function startSleepTimer(minutes) {
  stopSleepTimer();
  if (!minutes) return;
  sleepEndsAt = Date.now() + minutes * 60000;
  sleepTimer = setTimeout(() => {
    stopSleepTimer();
    const b = document.body.classList;
    if (b.contains("m-watching") || b.contains("m-mini")) leavePlayer();
  }, minutes * 60000);
}
function sleepLabel() {
  if (!sleepEndsAt) return "Off";
  const m = Math.max(1, Math.round((sleepEndsAt - Date.now()) / 60000));
  return `Stops in ${m} min`;
}

// the Options sheet, laid out as Twitch's: Quality, then External playback options
function openPlayerOptions() {
  const prefs = readPrefs();
  const shade = el("div", "m-sheet-shade");
  const sheet = el("div", "m-sheet m-options");
  sheet.setAttribute("role", "dialog");
  sheet.appendChild(el("div", "m-sheet-grip"));
  sheet.appendChild(el("div", "m-sheet-title", "Options"));
  let popEsc = null;
  const close = () => { shade.remove(); popEsc?.(); popEsc = null; };

  const row = (title, sub, control, onClick) => {
    const r = el(onClick ? "button" : "div", "m-opt-row");
    if (onClick) { r.type = "button"; r.addEventListener("click", onClick); }
    const text = el("div", "m-opt-text");
    text.appendChild(el("div", "m-opt-title", title));
    if (sub) text.appendChild(el("div", "m-opt-sub", sub));
    r.appendChild(text);
    if (control) r.appendChild(control);
    sheet.appendChild(r);
    return r;
  };
  const toggle = (on, change) => {
    const t = el("button", "m-switch" + (on ? " on" : ""));
    t.type = "button";
    t.setAttribute("role", "switch");
    t.setAttribute("aria-checked", String(on));
    t.addEventListener("click", (e) => { e.stopPropagation(); const now = !t.classList.contains("on"); t.classList.toggle("on", now); t.setAttribute("aria-checked", String(now)); change(now); });
    return t;
  };
  const segmented = (options, value, change) => {
    const g = el("div", "m-seg");
    for (const [v, label] of options) {
      const b = el("button", "m-seg-btn" + (v === value ? " on" : ""), label);
      b.type = "button";
      b.addEventListener("click", () => { g.querySelectorAll(".m-seg-btn").forEach((x) => x.classList.toggle("on", x === b)); change(v); });
      g.appendChild(b);
    }
    return g;
  };

  const q = String(deps.currentQuality?.() || "");
  const qualityLabel = !q ? "" : q === "best" ? "Source" : q === "worst" ? "Lowest" : q === "auto" ? "Auto"
    : q === "audio_only" ? "Audio only" : q.split(",")[0];
  row("Quality", qualityLabel || "Choose the stream's quality", null, () => {
    close();
    setTimeout(() => document.getElementById("settings-btn")?.dispatchEvent(new MouseEvent("click", { bubbles: true })), 0);
  });
  // takes effect at once: the stream restarts with it (as the player's refresh button does)
  row("Low latency", "Plays a few seconds closer to live. It can buffer more often on a weak connection.",
    toggle(prefs.lowLatency, (on) => {
      prefs.lowLatency = on; savePrefs(prefs);
      const c = deps.currentChannel?.();
      if (c) deps.watch?.(c);
    }));
  // rewinding a live stream (the timeline): that moment's chat, or keep the live chat to talk in (Settings >
  // Video has it too); changing it while rewound switches chat at once (main.js)
  const live = !deps.vodTime?.() && deps.liveTime?.();
  if (live) {
    const dvr = row("Chat while rewound", "When you rewind this stream: keep the live chat so you can still talk, or see chat from that moment.", null);
    dvr.classList.add("m-opt-stack");
    dvr.appendChild(segmented([["live", "Live chat"], ["replay", "Chat replay"]], getSetting("dvrChat") === "replay" ? "replay" : "live",
      (v) => setSetting("dvrChat", v)));
  }
  // the channel being watched (not a past broadcast's "vod:" id)
  const login = String(deps.currentChannel?.() || "");
  if (/^[a-z0-9_]{2,25}$/i.test(login)) {
    sheet.appendChild(el("div", "m-opt-section", "Channel"));
    row("Past broadcasts", "The channel's earlier streams. This one keeps playing in the mini player.", null, () => { close(); openChannelVideos(login); });
    row("Clips", "The channel's most watched moments.", null, () => { close(); openChannelVideos(login, true); });
  }
  sheet.appendChild(el("div", "m-opt-section", "External playback options"));
  // When locked: keeps playing with the screen off, pauses when you switch to another app (unless it floats);
  // Always: keeps playing either way. Android shows a notification while it plays in the background
  const bg = row("Background audio", "Keep the stream's sound playing when you lock your phone or leave Mosaic.", null);
  bg.classList.add("m-opt-stack");
  bg.appendChild(segmented([["never", "Never"], ["locked", "When locked"], ["always", "Always"]], prefs.backgroundAudio,
    (v) => { prefs.backgroundAudio = v; savePrefs(prefs); syncBackground(); }));
  row("Picture-in-Picture", "Automatically continue playing in a floating window when you leave the app.",
    toggle(prefs.pip, (on) => { prefs.pip = on; savePrefs(prefs); syncAutoPip(); }));
  const sleep = row("Sleep timer", "Stop the stream after a while.", null);
  sleep.classList.add("m-opt-stack");
  const sleepNow = el("div", "m-opt-sub m-sleep-now", sleepLabel());
  sleep.querySelector(".m-opt-text").appendChild(sleepNow);
  sleep.appendChild(segmented([[0, "Off"], [15, "15m"], [30, "30m"], [60, "1h"], [120, "2h"]], sleepEndsAt ? -1 : 0,
    (v) => { startSleepTimer(v); sleepNow.textContent = sleepLabel(); }));

  shade.appendChild(sheet);
  shade.addEventListener("click", (e) => { if (e.target === shade) close(); });
  dragToClose(sheet, close);
  document.body.appendChild(shade);
  popEsc = pushEscape(close);
}

// ---- the mini player ----
// The app's own mini player (mini-player.js) floats the same video over the pages. On a phone it sits above the
// tab bar on the right; a tap on it returns to the stream, its ✕ stops the stream (a phone has no stream playing
// out of sight), and it can be dragged up and down the screen
function placeMini(top) {
  const frame = document.getElementById("video-frame");
  const bar = document.querySelector(".m-tabs");
  if (!frame) return;
  const barTop = bar && getComputedStyle(bar).display !== "none" ? bar.getBoundingClientRect().top : window.innerHeight;
  const h = frame.offsetHeight || 0;
  const lowest = Math.max(8, window.innerHeight - barTop + 10);
  const highest = Math.max(lowest, window.innerHeight - h - 8);
  // where it was dragged to, kept for this run of Mosaic; otherwise just above the tabs
  const want = top != null ? window.innerHeight - top - h : (miniBottom ?? lowest);
  miniBottom = Math.max(lowest, Math.min(highest, want));
  frame.style.setProperty("bottom", `${miniBottom}px`, "important");
  frame.style.setProperty("right", "10px", "important");
  frame.style.setProperty("left", "auto", "important");
  frame.style.setProperty("top", "auto", "important");
}
let miniBottom = null;
function wireMini() {
  const frame = document.getElementById("video-frame");
  if (!frame) return;
  // the ✕ (mini-player.js would only hide it): stop the stream
  document.addEventListener("click", (e) => {
    if (!e.target.closest?.(".mini-player-close") || !document.body.classList.contains("m-mini")) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    leavePlayer();
  }, true);
  // drag it up or down by the video; a tap (no real movement) goes on to open the stream
  let start = null;
  let moved = false;
  frame.addEventListener("touchstart", (e) => {
    if (!document.body.classList.contains("m-mini") || e.touches.length !== 1) return;
    if (e.target.closest?.(".mini-player-btn")) return;
    start = { y: e.touches[0].clientY, top: frame.getBoundingClientRect().top };
    moved = false;
  }, { passive: true });
  frame.addEventListener("touchmove", (e) => {
    if (!start) return;
    const dy = e.touches[0].clientY - start.y;
    if (!moved && Math.abs(dy) < 8) return;
    moved = true;
    e.preventDefault();
    placeMini(start.top + dy);
  }, { passive: false });
  const end = (e) => {
    if (start && moved) { e.preventDefault?.(); suppressClick = true; setTimeout(() => { suppressClick = false; }, 350); }
    start = null;
  };
  frame.addEventListener("touchend", end);
  frame.addEventListener("touchcancel", end);
  let suppressClick = false;
  frame.addEventListener("click", (e) => { if (suppressClick) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  window.addEventListener("resize", () => { if (document.body.classList.contains("m-mini")) placeMini(); });
}

// ---- swiping the video down shrinks it to the mini player (Twitch's gesture) ----
function wireSwipeDown() {
  const region = document.getElementById("video-region");
  if (!region) return;
  let start = null;
  const reset = () => {
    region.style.transform = "";
    region.style.transition = "";
    start = null;
  };
  region.addEventListener("touchstart", (e) => {
    if (!document.body.classList.contains("m-watching") || e.touches.length !== 1) { start = null; return; }
    // the overlay's buttons take their own taps
    if (e.target.closest?.("button, input, .m-ov-bottom")) { start = null; return; }
    // a swipe from the very top edge is Android's own (the notification shade, the hidden bars sideways), not
    // a drag of the video
    if (e.touches[0].clientY < 56) { start = null; return; }
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY, down: false };
  }, { passive: true });
  region.addEventListener("touchmove", (e) => {
    if (!start || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - start.x;
    const dy = e.touches[0].clientY - start.y;
    // a mostly-downward drag; anything sideways or upward is left alone
    if (!start.down) {
      if (dy < 12) { if (Math.abs(dx) > 12 || dy < -12) start = null; return; }
      if (Math.abs(dx) > dy) { start = null; return; }
      start.down = true;
    }
    e.preventDefault();
    // past the point where letting go shrinks it: a tick, and another if you drag back (as Frosty)
    const armed = dy > 70;
    if (armed !== !!start.armed) { start.armed = armed; haptic(armed ? "hold" : "tick"); }
    region.style.transition = "none";
    region.style.transform = `translateY(${Math.min(dy, 160) * 0.5}px) scale(${1 - Math.min(dy, 160) / 1600})`;
  }, { passive: false });
  const end = (e) => {
    if (!start) return;
    const t = e.changedTouches?.[0];
    const dy = t ? t.clientY - start.y : 0;
    const wasDown = start.down;
    region.style.transition = "transform .15s ease";
    region.style.transform = "";
    setTimeout(reset, 160);
    start = null;
    if (wasDown && dy > 70) minimizePlayer();
  };
  region.addEventListener("touchend", end);
  region.addEventListener("touchcancel", reset);
}

// ---- Background playback log (Settings › Other): what Android did the last few times a stream went into the
// background (app_extras.rs background_log), for troubleshooting Background audio ----
export async function openBackgroundLog() {
  const overlay = el("div", "chat-filter-overlay");
  const modal = el("div", "chat-filter-modal");
  const head = el("div", "chat-filter-header");
  head.appendChild(el("span", null, "Background playback log"));
  const x = el("button", "chat-filter-close", "\u2715");
  x.type = "button";
  head.appendChild(x);
  const body = el("pre", "m-bglog-lines", "Loading…");
  const clear = el("button", "pin-auth-btn", "Clear");
  clear.type = "button";
  modal.append(head, body, clear);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  let popEsc = null;
  const close = () => { overlay.remove(); popEsc?.(); popEsc = null; };
  x.addEventListener("click", close);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  popEsc = pushEscape(close);
  const show = async (wipe) => {
    try {
      const text = await invoke("background_log", { clear: wipe });
      const lines = String(text || "").split("\n").filter(Boolean);
      // newest first, the "Notifications allowed" line stays on top
      body.textContent = lines.length > 1 ? [lines[0], ...lines.slice(1).reverse()].join("\n")
        : (lines[0] || "") + "\n\nNothing yet. Play a stream, lock the phone for about 20 seconds, then come back here.";
    } catch (e) {
      body.textContent = `Couldn't read the log: ${e}`;
    }
  };
  clear.addEventListener("click", () => show(true));
  show(false);
}

// ---- folding chat away on a small, squarish screen (a Z Flip's cover screen) ----
// There chat sits under the video with room for a few messages; a bar on top of it folds it away (and back), and
// the choice is remembered. The bar only shows on screens that short (styles.css)
const FOLD_KEY = "mobileChatFolded";
function wireChatFold() {
  const pane = document.getElementById("chat-pane");
  if (!pane || pane.querySelector(".m-chat-fold")) return;
  const bar = el("button", "m-chat-fold");
  bar.type = "button";
  bar.setAttribute("aria-label", "Fold chat away");
  bar.innerHTML = `<span>Chat</span>${svg(ICONS.chevron, 16)}`;
  const apply = (folded) => {
    document.body.classList.toggle("m-chatfold", folded);
    bar.setAttribute("aria-expanded", String(!folded));
    bar.setAttribute("aria-label", folded ? "Show chat" : "Fold chat away");
  };
  let folded = false;
  try { folded = localStorage.getItem(FOLD_KEY) === "1"; } catch { /* not folded */ }
  apply(folded);
  bar.addEventListener("click", () => {
    folded = !folded;
    apply(folded);
    try { localStorage.setItem(FOLD_KEY, folded ? "1" : "0"); } catch { /* not remembered */ }
  });
  pane.prepend(bar);
}

// ---- "Chat paused due to scroll": just above the chat box ----
// On desktop the pill sits the chat box's height above the bottom. The phone's row is taller (the send arrow, the
// points button, the gap for Android's own buttons, sideways its extra line), so the pill measures where the
// messages actually end and sits above that instead of overlapping the box
function placePausedPill() {
  const pane = document.getElementById("chat-pane");
  const messages = document.getElementById("chat-messages");
  if (!pane || !messages || typeof ResizeObserver === "undefined") return;
  let frame = 0;
  const measure = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const below = Math.max(0, Math.round(pane.getBoundingClientRect().bottom - messages.getBoundingClientRect().bottom));
      pane.style.setProperty("--m-chat-below", `${below}px`);
    });
  };
  const ro = new ResizeObserver(measure);
  ro.observe(pane);
  ro.observe(messages);
  const row = document.getElementById("chat-input-row");
  if (row) ro.observe(row);
  window.addEventListener("resize", measure);
  window.visualViewport?.addEventListener("resize", measure);
  measure();
}

// ---- chat's input row, as Frosty has it: emotes, the message, send, ⋯ ----
function buildChatRow() {
  const row = document.getElementById("chat-input-row");
  const wrapper = document.getElementById("chat-input-wrapper");
  const input = document.getElementById("chat-input");
  const gear = document.getElementById("chat-settings-btn");
  if (!row || !wrapper || !input || row.querySelector(".m-send")) return;
  // Frosty's box just says "Chat" (the app rewrites its placeholder as chat connects; keep it short here, it
  // has to fit in the narrow sideways chat). "Log in to chat" and other states stay as the app writes them
  const shortPlaceholder = () => {
    if (/^Send a (message|reply)/i.test(input.placeholder)) input.placeholder = "Chat";
  };
  new MutationObserver(shortPlaceholder).observe(input, { attributes: true, attributeFilter: ["placeholder"] });
  shortPlaceholder();
  input.setAttribute("enterkeyhint", "send");
  // Frosty's send arrow, outside the box; it presses the app's own Send (hidden on a phone)
  const send = iconBtn("m-send", "send", "Send", () => {
    const own = document.getElementById("chat-send-btn");
    if (own && !own.disabled) own.click();
    else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  }, 20);
  row.appendChild(send);
  // channel points and the mod tools live in the ⋮ menu (openChatMenu), not as buttons by the box, so chat keeps
  // the room; their buttons stay in the page, out of sight, and the menu presses them
  const extras = el("div", "m-chat-extras");
  for (const id of ["modmenu-btn", "modlog-btn", "rewards-btn"]) {
    const b = document.getElementById(id);
    if (b) { b.classList.add("m-chat-extra"); extras.appendChild(b); }
  }
  row.appendChild(extras);
  // the chat settings button becomes a ⋮ at the end of the row, opening the chat menu
  if (gear) {
    gear.innerHTML = svg(ICONS.moreV, 22);
    gear.title = "Chat menu";
    gear.setAttribute("aria-label", "Chat menu");
    gear.addEventListener("click", (e) => { e.stopImmediatePropagation(); e.preventDefault(); openChatMenu(); }, true);
    row.appendChild(gear);
    // the mod log's unread dot shows on ⋮ too, since its own button is out of sight
    // (and a dot for a new mention of you)
    const log = document.getElementById("modlog-btn");
    let mentions = 0;
    const syncDot = () => gear.classList.toggle("m-has-unread", !!log?.classList.contains("has-unread") || (mentions > 0 && getSetting("mentionsButton") !== "hidden"));
    if (log) new MutationObserver(syncDot).observe(log, { attributes: true, attributeFilter: ["class"] });
    deps.onMentions?.((n) => { mentions = n; syncDot(); });
    syncDot();
  }
  const syncSend = () => row.classList.toggle("m-has-text", !!input.value.trim());
  input.addEventListener("input", syncSend);
  input.addEventListener("keyup", syncSend);
  syncSend();
}

// ---- pull to refresh (Frosty's): at the top of a list, drag down and let go to load it again ----
function wirePullToRefresh(list, which) {
  if (!list) return;
  const ring = el("div", "m-ptr");
  ring.innerHTML = svg(ICONS.refresh, 20);
  document.body.appendChild(ring);
  let start = null;
  let pulled = 0;
  let busy = false;
  const PULL = 70; // how far to drag before letting go refreshes
  const place = (dy) => {
    const top = list.getBoundingClientRect().top;
    ring.style.top = `${top + Math.min(dy, PULL + 20) * 0.6 - 30}px`;
    ring.style.opacity = String(Math.min(1, dy / PULL));
    ring.style.transform = `translateX(-50%) rotate(${dy * 3}deg)`;
    ring.classList.toggle("m-ptr-ready", dy >= PULL);
  };
  const hide = () => { ring.style.opacity = "0"; ring.classList.remove("m-ptr-ready", "m-ptr-busy"); };
  list.addEventListener("touchstart", (e) => {
    // only from the very top of the list, with one finger, and not while a refresh runs
    if (busy || list.scrollTop > 0 || e.touches.length !== 1 || list.offsetParent === null) { start = null; return; }
    start = { y: e.touches[0].clientY, x: e.touches[0].clientX, armed: false };
    pulled = 0;
  }, { passive: true });
  list.addEventListener("touchmove", (e) => {
    if (!start) return;
    const dy = e.touches[0].clientY - start.y;
    const dx = e.touches[0].clientX - start.x;
    if (dy <= 0 || Math.abs(dx) > dy || list.scrollTop > 0) { if (pulled) hide(); start = dy < 0 || Math.abs(dx) > 12 ? null : start; pulled = 0; return; }
    e.preventDefault();
    pulled = dy;
    place(dy);
    // past the point where letting go refreshes: a tick, as Frosty
    const armed = dy >= PULL;
    if (armed !== start.armed) { start.armed = armed; if (armed) haptic("tick"); }
  }, { passive: false });
  const end = async () => {
    if (!start) return;
    const go = pulled >= PULL;
    start = null;
    pulled = 0;
    if (!go) { hide(); return; }
    busy = true;
    ring.classList.add("m-ptr-busy");
    place(PULL);
    try { await Promise.all([deps.refreshList?.(which), new Promise((r) => setTimeout(r, 600))]); } catch { /* the page shows its own error */ }
    busy = false;
    hide();
  };
  list.addEventListener("touchend", end);
  list.addEventListener("touchcancel", () => { start = null; pulled = 0; hide(); });
}

// ---- chat's ⋮ menu (Frosty's chat details): the chat's modes, then channel points, drops, the mod tools, who's in
// chat, and settings ----
function openChatMenu() {
  const info = deps.chatMenuInfo?.() || {};
  const shade = el("div", "m-sheet-shade");
  const sheet = el("div", "m-sheet m-chat-menu");
  sheet.setAttribute("role", "dialog");
  sheet.appendChild(el("div", "m-sheet-grip"));
  sheet.appendChild(el("div", "m-sheet-title", "Chat"));
  // slow mode, subscribers only and the like, as chips under the title (nothing when chat's open to everyone)
  if (info.modes?.length) {
    const chips = el("div", "m-chat-modes");
    for (const m of info.modes) chips.appendChild(el("span", "m-chat-mode", m));
    sheet.appendChild(chips);
  }
  let popEsc = null;
  const close = () => { shade.remove(); popEsc?.(); popEsc = null; };
  const item = (icon, label, run, { sub = "", dot = false } = {}) => {
    const b = el("button", "m-sheet-item");
    b.type = "button";
    b.innerHTML = svg(ICONS[icon], 20);
    const words = el("span", "m-sheet-words");
    words.appendChild(el("span", null, label));
    if (sub) words.appendChild(el("span", "m-sheet-sub", sub));
    b.appendChild(words);
    if (dot) b.appendChild(el("span", "m-sheet-dot"));
    b.addEventListener("click", () => { close(); setTimeout(run, 0); });
    sheet.appendChild(b);
  };
  const press = (id) => document.getElementById(id)?.click();
  const shown = (id) => { const b = document.getElementById(id); return !!b && b.style.display !== "none" && !b.hidden; };
  const kick = document.body.classList.contains("kick-mode");
  if (!kick && shown("rewards-btn")) {
    const bal = document.getElementById("rewards-balance")?.textContent?.trim();
    item("points", "Channel points", () => press("rewards-btn"), { sub: bal ? `${bal} points` : "" });
  }
  if (!kick) item("drops", "Drops", () => document.querySelector('#chat-settings-menu [data-action="drops"]')?.click());
  if (shown("modmenu-btn")) item("shield", "Moderator controls", () => press("modmenu-btn"));
  if (shown("modlog-btn")) item("gavel", "Mod actions log", () => press("modlog-btn"), { dot: document.getElementById("modlog-btn").classList.contains("has-unread") });
  if (getSetting("mentionsButton") !== "hidden") {
    const n = info.mentions || { total: 0, unseen: 0 };
    item("at", "Mentions", () => deps.openMentions?.(), { sub: n.unseen ? `${n.unseen} new` : n.total ? `${n.total}` : "None yet", dot: n.unseen > 0 });
  }
  item("people", "Chatters", () => openChatters(), { sub: info.users?.length ? `${info.users.length.toLocaleString()} seen` : "" });
  item("sliders", "All settings", () => document.querySelector('#chat-settings-menu [data-action="settings"]')?.click());
  shade.appendChild(sheet);
  shade.addEventListener("click", (e) => { if (e.target === shade) close(); });
  dragToClose(sheet, close);
  document.body.appendChild(shade);
  popEsc = pushEscape(close);
}

// who's been in chat (Frosty's Chatters): everyone who's talked since you joined, and for a moderator everyone
// connected. A filter on top; a tap opens that person's card
function openChatters() {
  const info = deps.chatMenuInfo?.() || {};
  const users = [...(info.users || [])].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  const shade = el("div", "m-sheet-shade");
  const sheet = el("div", "m-sheet m-chatters");
  sheet.setAttribute("role", "dialog");
  sheet.appendChild(el("div", "m-sheet-grip"));
  sheet.appendChild(el("div", "m-sheet-title", "Chatters"));
  const filter = el("input", "m-chatters-filter");
  filter.type = "search";
  filter.placeholder = "Filter chatters";
  filter.setAttribute("autocomplete", "off");
  const count = el("div", "m-chatters-count");
  const list = el("div", "m-chatters-list");
  sheet.append(filter, count, list);
  let popEsc = null;
  const close = () => { shade.remove(); popEsc?.(); popEsc = null; };
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const hits = q ? users.filter((u) => u.toLowerCase().includes(q)) : users;
    count.textContent = !users.length ? (info.isMod ? "Loading chatters…" : "Nobody has chatted since you joined")
      : q ? `${hits.length.toLocaleString()} of ${users.length.toLocaleString()}`
      : `${users.length.toLocaleString()} ${info.isMod ? "in chat" : "chatted since you joined"}`;
    list.replaceChildren();
    for (const name of hits.slice(0, 300)) {
      const b = el("button", "m-chatter", name);
      b.type = "button";
      b.addEventListener("click", () => { close(); deps.openUser?.(name); });
      list.appendChild(b);
    }
    if (hits.length > 300) list.appendChild(el("div", "m-chatters-count", `and ${(hits.length - 300).toLocaleString()} more: filter to find someone`));
  };
  filter.addEventListener("input", draw);
  draw();
  shade.appendChild(sheet);
  shade.addEventListener("click", (e) => { if (e.target === shade) close(); });
  dragToClose(sheet, close);
  document.body.appendChild(shade);
  popEsc = pushEscape(close);
}

// ---- Android's back button ----
// The webview's back button walks its history, and with nothing left it closes Mosaic. So every layer that's
// open (the player, a channel's Videos page, a dialog) keeps one history step: back takes the top one off and
// closes that layer. When a layer closes some other way (its X, a tab), its step is taken back off too, so back
// never needs pressing twice. The tabs themselves add no steps: back on a tab leaves Mosaic, as in other apps.
// Dialogs that use the shared Escape stack are counted exactly; older ones are found by their overlay class.
const DIALOGS = ".chat-filter-overlay, .whisper-overlay, .modmenu-overlay, .hidden-channels-overlay, .cp-backdrop, .m-sheet-shade";
let steps = 0;      // history steps Mosaic has added
let skipPops = 0;   // pops Mosaic caused itself (taking steps back off), to ignore
const dialogOpen = () => escapeCount() > 0 || !!document.querySelector(DIALOGS);
function layers() {
  const b = document.body.classList;
  return (b.contains("m-watching") ? 1 : 0) + (b.contains("m-vods") ? 1 : 0) + (dialogOpen() ? 1 : 0);
}
function syncHistory() {
  const want = layers();
  while (steps < want) {
    try { history.pushState({ mosaic: steps + 1 }, ""); } catch { break; }
    steps++;
  }
  if (steps > want) {
    skipPops++;
    const n = steps - want;
    steps = want;
    history.go(-n);
  }
}
function closeTop() {
  if (dialogOpen()) {
    if (!closeTopEscape()) document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return;
  }
  const b = document.body.classList;
  if (b.contains("m-watching")) { minimizePlayer(); return; }
  if (b.contains("m-vods")) setTab(document.body.dataset.mtab || "following");
}
function wireBack() {
  window.addEventListener("popstate", () => {
    if (skipPops) { skipPops--; return; }
    steps = Math.max(0, steps - 1);
    closeTop();
    // whatever closing did (or didn't) change, line history back up with what's open
    setTimeout(syncHistory, 0);
  });
  onEscapeChange(() => setTimeout(syncHistory, 0));
  new MutationObserver(() => syncHistory()).observe(document.body, { childList: true });
  syncHistory();
}
