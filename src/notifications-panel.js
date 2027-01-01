// Twitch notifications: the bell in the header, like twitch.tv's. "Emote unlocked", "your gift sub has
// expired", stream streaks, new VODs, drops... Twitch's own list, through the device login (unofficial,
// get_onsite_notifications / notifications_action in helix.rs).
//
// - the bell's count is Twitch's "unseen" count; opening the panel marks everything seen (the count clears,
//   items stay unread until clicked, as on twitch.tv)
// - two tabs like Twitch: My Twitch (VIEWER) and My Channel (CREATOR), each "Last 24 hours" then "Earlier"
// - clicking an item marks it read and opens what it's about: a channel, VOD or clip in Mosaic, anything else
//   on twitch.tv in the browser. a watch streak's notice opens the clip or VOD Twitch picked to save it
// - the count refreshes every 3 minutes, and when Mosaic comes back to the front
// - Twitch posts nothing when a broken watch streak is saved, so Mosaic adds its own "is saved" entry (kept in
//   localStorage for 30 days) when it sees one go through, and tags the "broke!" notice Saved
// Settings > App > Notifications button hides the bell.

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { openClipPlayer, setClipPlayerNote } from "./chat/chat-clips.js";
import { showAppToast } from "./app-toast.js";
import { getSetting, onSettingChange } from "./settings.js";
import { pushEscape } from "./escape-stack.js";
import { fmtDateMDY } from "./format.js";
import { signedIn, logIn } from "./auth.js";

const POLL_MS = 3 * 60 * 1000;
const PAGE = 30;
const DAY = 86400000;

const ICON = (d, size = 16, extra = "") =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
const BELL = '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>';
const MAIL_OPEN = '<path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z"/><path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10"/>';
const GEAR = '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>';
const X = '<path d="M18 6 6 18M6 6l12 12"/>';

// ---- pure helpers ----

// Twitch's notification text is light markdown: **bold** and [text](url). as plain text pieces, no HTML:
// [{ text, bold }]
export function parseBody(md) {
  const s = String(md || "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\\([*_[\]()])/g, "$1");
  const out = [];
  const re = /\*\*([^*]+)\*\*/g;
  let last = 0, m;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), bold: false });
    out.push({ text: m[1], bold: true });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last), bold: false });
  return out.filter((p) => p.text);
}

// "just now" / "6 minutes ago" / "18 hours ago" / "yesterday" / "3 days ago" / "10-02-26"
export function timeAgo(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.floor(h / 24);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return fmtDateMDY(iso);
}

// a Twitch clip or VOD named by a link: { app: "clip", slug, url } | { app: "vod", id, length: 0, login: "" } | null
export function replayFromUrl(url) {
  let u;
  try { u = new URL(String(url || "")); } catch { return null; }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split("/").filter(Boolean);
  const slugOk = (x) => /^[A-Za-z0-9_-]{1,100}$/.test(x || "");
  if (host === "clips.twitch.tv" && slugOk(parts[0]) && parts[0] !== "embed") return { app: "clip", slug: parts[0], url: u.href };
  if (host !== "www.twitch.tv" && host !== "twitch.tv" && host !== "m.twitch.tv") return null;
  if (parts[1] === "clip" && slugOk(parts[2])) return { app: "clip", slug: parts[2], url: u.href };
  if (parts[0] === "videos" && /^\d{1,20}$/.test(parts[1] || "")) return { app: "vod", id: parts[1], length: 0, login: "" };
  return null;
}

// twitch.tv/<channel> (nothing after it) -> the channel's login; Twitch's own pages (directory, settings...) -> null
const NOT_CHANNELS = new Set(["directory", "settings", "downloads", "videos", "search", "subscriptions", "inventory", "drops", "wallet", "friends", "messages", "p", "jobs", "turbo", "prime", "store", "following", "login", "signup", "save-streak", "annual-recap"]);
export function channelFromUrl(url) {
  let u;
  try { u = new URL(String(url || "")); } catch { return null; }
  if (u.protocol !== "https:" || !["www.twitch.tv", "twitch.tv", "m.twitch.tv"].includes(u.hostname.toLowerCase())) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts.length !== 1 || !/^[A-Za-z0-9_]{1,25}$/.test(parts[0])) return null;
  const login = parts[0].toLowerCase();
  return NOT_CHANNELS.has(login) ? null : login;
}

const isStreakItem = (n) => /streak/i.test(`${n && n.category || ""} ${n && n.type || ""}`);

// "Your streak on X broke! Watch a clip, VOD or stream in the next 24h to save it" links to twitch.tv's
// /save-streak/<channel>, which picks what to watch (get_streak_rescue does the same)
export function rescueLogin(n) {
  for (const a of (n && n.actions) || []) {
    const m = /^https:\/\/(?:www\.)?twitch\.tv\/save-streak\/([A-Za-z0-9_]{1,25})\/?(?:[?#]|$)/.exec(String(a && a.url || ""));
    if (m) return m[1].toLowerCase();
  }
  if (n && n.destination === "WatchStreakRescue" && n.target && n.target.kind === "channel" && n.target.login) return String(n.target.login).toLowerCase();
  return null;
}

// what clicking an item does: { app: "channel", login } | { app: "vod", id, length, login } |
// { app: "clip", slug, url } | { app: "rescue", login } | { url } | null
export function itemTarget(n) {
  const t = n && n.target;
  // a broken watch streak is saved by watching a clip, VOD or stream; the channel is usually offline then, so
  // the clip or VOD goes first (it plays in Mosaic, and counts: replay-watch.js)
  const rescue = rescueLogin(n);
  if (rescue) return { app: "rescue", login: rescue };
  if (isStreakItem(n)) {
    if (t && t.kind === "clip" && t.slug) return { app: "clip", slug: String(t.slug), url: t.url || "" };
    if (t && t.kind === "vod" && t.id) return { app: "vod", id: String(t.id), length: t.length || 0, login: t.login || "" };
    for (const a of (n.actions || [])) {
      const r = replayFromUrl(a && a.url);
      if (r) return r.app === "vod" ? { ...r, login: (t && t.login) || (n.creator && n.creator.login) || "" } : r;
    }
  }
  if (t && t.kind === "channel" && t.login) return { app: "channel", login: String(t.login).toLowerCase() };
  if (t && t.kind === "vod" && t.id) return { app: "vod", id: String(t.id), length: t.length || 0, login: t.login || "" };
  if (t && t.kind === "clip" && t.slug) return { app: "clip", slug: String(t.slug), url: t.url || "" };
  if (t && t.kind === "clip" && t.url) return { url: t.url };
  if (t && t.kind === "link" && /^https:\/\//i.test(t.url || "")) return { url: t.url };
  const a = (n && n.actions || []).find((x) => /^https:\/\//i.test(x.url || ""));
  // a link to a channel (twitch.tv/<channel>, e.g. "join the stream to keep your watch streak") opens it here
  const login = a && channelFromUrl(a.url);
  if (login) return { app: "channel", login };
  if (a) return { url: a.url };
  if (t && t.kind === "game" && t.name) return { url: `https://www.twitch.tv/directory/category/${encodeURIComponent(t.name)}` };
  return null;
}

export const badgeText = (n) => (n > 99 ? "99+" : String(n));

// Twitch sends the category as an id ("drops_and_quests", "watch_streaks"): "Drops and quests"
export function categoryLabel(c) {
  const t = String(c || "").replace(/[_-]+/g, " ").trim().toLowerCase();
  return t ? t[0].toUpperCase() + t.slice(1) : "";
}

// ---- streak saves Mosaic saw go through (Twitch sends no notification for them, 10-24-26) ----
const SAVES_KEY = "mosaicStreakSaves";
const SAVES_DAYS = 30;

function readSaves(now = Date.now()) {
  try {
    const a = JSON.parse(localStorage.getItem(SAVES_KEY) || "[]");
    return Array.isArray(a) ? a.filter((x) => x && typeof x.login === "string" && now - x.at < SAVES_DAYS * DAY) : [];
  } catch { return []; }
}
function writeSaves(a) {
  try { localStorage.setItem(SAVES_KEY, JSON.stringify(a.slice(0, 30))); } catch { /* storage off: this run only */ }
}
export function recordSave(login, length = 0, thumbnail = "", now = Date.now()) {
  const a = readSaves(now);
  if (a.some((x) => x.login === login && now - x.at < DAY)) return; // the same save, seen twice
  a.unshift({ login, length: length | 0, thumbnail: thumbnail || "", at: now, read: false, seen: false });
  writeSaves(a);
}

// a save as a notification, shaped like Twitch's
export function saveItem(x) {
  return {
    id: `mosaic-save:${x.login}:${x.at}`, local: true, at: x.at,
    read: !!x.read, created_at: new Date(x.at).toISOString(),
    body: x.length ? `Your **${x.length}-stream** watch streak on **${x.login}** is saved.` : `Your watch streak on **${x.login}** is saved.`,
    note: "Saved in Mosaic", category: "watch_streaks", thumbnail: x.thumbnail || "",
    target: { kind: "channel", login: x.login },
  };
}
const localUnread = () => readSaves().filter((x) => !x.read).length;
const localUnseen = () => readSaves().filter((x) => !x.seen).length;
function updateSave(item, patch) {
  const a = readSaves();
  const x = a.find((y) => `mosaic-save:${y.login}:${y.at}` === item.id);
  if (x) { Object.assign(x, patch); writeSaves(a); }
}

// broken streaks saved since their notice: login -> true, from Mosaic's saves or from asking Twitch
const savedNow = new Map(); // login -> { saved, checked }
export function noticeSaved(n, saves = readSaves()) {
  const login = rescueLogin(n);
  if (!login) return false;
  const t = Date.parse(n.created_at || 0) || 0;
  if (saves.some((x) => x.login === login && x.at >= t)) return true;
  return !!(savedNow.get(login) && savedNow.get(login).saved);
}
// "broke!" notices from the last day (a streak can only be saved for 24 h): ask Twitch once every 5 minutes
// whether it's been saved since (on twitch.tv, by watching the stream...), then tag it
function checkSaved(items) {
  const now = Date.now();
  const logins = new Set();
  for (const n of items) {
    const login = rescueLogin(n);
    if (login && now - (Date.parse(n.created_at || 0) || 0) < DAY + 3600000) logins.add(login);
  }
  for (const login of [...logins].slice(0, 6)) {
    const c = savedNow.get(login);
    if (c && (c.saved || now - c.checked < 5 * 60000)) continue;
    savedNow.set(login, { saved: false, checked: now });
    invoke("get_streak_rescue", { channelLogin: login }).then((r) => {
      if (r && r.state === "recovered") { savedNow.set(login, { saved: true, checked: Date.now() }); if (panel) render(); }
    }).catch(() => { /* not this time */ });
  }
}

// ---- state ----
let deps = { watchChannel: () => {}, openVod: () => {}, connectTwitch: (done) => done?.() };
let btn = null, badge = null, pollTimer = null, lastPoll = 0;
let unseen = 0, userId = null;
const tabs = {
  VIEWER: { label: "My Twitch", items: [], hasMore: false, unread: 0, loaded: false, loading: false },
  CREATOR: { label: "My Channel", items: [], hasMore: false, unread: 0, loaded: false, loading: false },
};
let tab = "VIEWER";
let panel = null, popEscape = null, connected = null;

// n: Twitch's unseen count. Mosaic's own unseen saves count on top
function setBadge(n) {
  unseen = Math.max(0, n | 0);
  if (!badge) return;
  const all = unseen + localUnseen();
  badge.textContent = badgeText(all);
  badge.style.display = all > 0 ? "" : "none";
  if (btn) btn.title = all > 0 ? `Notifications (${all} new)` : "Notifications";
}

function applySummary(r) {
  if (!r) return;
  if (r.user_id) userId = r.user_id;
  tabs.VIEWER.unread = r.unread_viewer || 0;
  tabs.CREATOR.unread = r.unread_creator || 0;
  if (!panel) setBadge(r.unseen || 0);
}

// the background check: the count on the bell (and the first page, so opening the panel is instant)
async function poll() {
  if (!btn || !getSetting("notificationsButton") || panel || document.hidden) return; // back in view: see below
  lastPoll = Date.now();
  let r;
  try { r = await invoke("get_onsite_notifications", { displayType: "VIEWER", first: PAGE }); } catch (e) { console.warn("[notifications]", e); return; }
  if (r === null) { connected = false; setBadge(0); return; } // no device login
  connected = true;
  applySummary(r);
  if (!panel) { tabs.VIEWER.items = r.items || []; tabs.VIEWER.hasMore = !!r.has_more; tabs.VIEWER.loaded = true; }
}

// call once at startup. watchChannel(login), openVod(id, lengthSecs, login), connectTwitch(done)
export function initNotificationsPanel(options = {}) {
  deps = { ...deps, ...options };
  btn = document.getElementById("notifications-btn");
  badge = document.getElementById("notifications-unread");
  if (!btn) return;
  btn.addEventListener("click", (e) => { e.stopPropagation(); if (panel) closeNotificationsPanel(); else openNotificationsPanel(); });
  const applyVisible = () => {
    const on = !!getSetting("notificationsButton");
    btn.style.display = on ? "" : "none";
    if (!on) closeNotificationsPanel();
  };
  applyVisible();
  onSettingChange((id) => { if (id === "notificationsButton") { applyVisible(); if (getSetting("notificationsButton")) poll(); } });
  setTimeout(poll, 4000); // after startup has settled
  pollTimer = setInterval(poll, POLL_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastPoll > 60000) poll(); });
}

// signing in or out of the device login: start over
export function resetNotifications() {
  for (const t of Object.values(tabs)) Object.assign(t, { items: [], hasMore: false, unread: 0, loaded: false, loading: false });
  userId = null; connected = null;
  setBadge(0);
  if (panel) render(); else poll();
}

// ---- the panel ----
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export function openNotificationsPanel() {
  if (panel || !btn) return;
  panel = el("div", "notif-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Notifications");
  document.body.appendChild(panel);
  btn.classList.add("open");
  place();
  window.addEventListener("resize", place);
  setTimeout(() => document.addEventListener("mousedown", onOutside, true), 0);
  popEscape = pushEscape(() => closeNotificationsPanel());
  render();
  load(tab, false);
  // opened: Twitch counts them as seen, the bell's count goes
  if (localUnseen() > 0) { writeSaves(readSaves().map((x) => ({ ...x, seen: true }))); setBadge(unseen); }
  if (unseen > 0) {
    setBadge(0);
    invoke("notifications_action", { action: "seen" }).catch((e) => console.warn("[notifications] seen:", e));
  }
}

export function closeNotificationsPanel() {
  if (!panel) return;
  panel.remove();
  panel = null;
  btn?.classList.remove("open");
  window.removeEventListener("resize", place);
  document.removeEventListener("mousedown", onOutside, true);
  popEscape?.(); popEscape = null;
}

function onOutside(e) {
  if (!panel) return;
  if (panel.contains(e.target) || btn.contains(e.target)) return;
  closeNotificationsPanel();
}

function place() {
  if (!panel || !btn) return;
  const r = btn.getBoundingClientRect();
  const w = Math.min(380, window.innerWidth - 16);
  panel.style.width = `${w}px`;
  panel.style.top = `${Math.round(r.bottom + 8)}px`;
  panel.style.left = `${Math.round(Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)))}px`;
  // half the room below the button (it used to run to the bottom of the window)
  panel.style.maxHeight = `${Math.max(240, Math.round((window.innerHeight - r.bottom - 24) / 2))}px`;
}

async function load(kind, more) {
  const t = tabs[kind];
  if (t.loading) return;
  if (!more && t.loaded && t.items.length && Date.now() - lastPoll < 30000 && kind === "VIEWER") return; // the poll just fetched it
  t.loading = true;
  if (panel) render();
  let r = null, err = null;
  try {
    r = await invoke("get_onsite_notifications", { displayType: kind, first: PAGE, after: more ? (t.items[t.items.length - 1]?.cursor || null) : null });
  } catch (e) { err = e; }
  t.loading = false;
  if (err) { t.error = typeof err === "string" ? err : "Couldn't load notifications"; if (panel) render(); return; }
  t.error = null;
  if (r === null) { connected = false; if (panel) render(); return; }
  connected = true;
  if (r.user_id) userId = r.user_id;
  tabs.VIEWER.unread = r.unread_viewer || 0;
  tabs.CREATOR.unread = r.unread_creator || 0;
  const items = r.items || [];
  if (more) {
    const seen = new Set(t.items.map((i) => i.id));
    t.items = t.items.concat(items.filter((i) => !seen.has(i.id)));
  } else t.items = items;
  t.hasMore = !!r.has_more;
  t.loaded = true;
  if (panel) render();
}

function render() {
  if (!panel) return;
  const keepScroll = panel.querySelector(".notif-list")?.scrollTop || 0;
  panel.replaceChildren();

  const head = el("div", "notif-head");
  const markAll = el("button", "notif-icon-btn");
  markAll.type = "button"; markAll.title = "Mark all as read"; markAll.innerHTML = ICON(MAIL_OPEN, 16);
  markAll.disabled = !connected || !userId || tab !== "VIEWER" || (!tabs.VIEWER.items.some((i) => !i.read) && !localUnread());
  markAll.addEventListener("click", markAllRead);
  const title = el("div", "notif-title", "Notifications");
  const settings = el("button", "notif-icon-btn");
  settings.type = "button"; settings.title = "Notification settings on Twitch"; settings.innerHTML = ICON(GEAR, 16);
  settings.addEventListener("click", () => openUrl("https://www.twitch.tv/settings/notifications").catch(() => {}));
  const close = el("button", "notif-icon-btn");
  close.type = "button"; close.title = "Close (Esc)"; close.setAttribute("aria-label", "Close"); close.innerHTML = ICON(X, 16);
  close.addEventListener("click", closeNotificationsPanel);
  head.append(markAll, title, settings, close);
  panel.append(head);

  if (connected === false) {
    const empty = el("div", "notif-connect");
    empty.append(
      el("div", "notif-connect-title", "Your Twitch notifications"),
      el("div", "notif-connect-text", "Emote unlocks, gift subs, stream streaks, new VODs and more, as on twitch.tv. " + (signedIn() ? "They need your Twitch account linked, like drops and channel points." : "Log in to see them.")),
    );
    const out = !signedIn();
    const go = el("button", "notif-connect-btn", out ? "Log in with Twitch" : "Link account");
    go.type = "button";
    go.addEventListener("click", () => {
      closeNotificationsPanel();
      if (out) { logIn(); return; }
      deps.connectTwitch(() => { resetNotifications(); openNotificationsPanel(); });
    });
    empty.append(go);
    panel.append(empty);
    return;
  }

  const tabRow = el("div", "notif-tabs");
  for (const kind of ["VIEWER", "CREATOR"]) {
    const t = tabs[kind];
    const count = t.unread + (kind === "VIEWER" ? localUnread() : 0);
    const b = el("button", "notif-tab" + (kind === tab ? " active" : ""), count ? `${t.label} (${count})` : t.label);
    b.type = "button";
    b.addEventListener("click", () => { if (tab === kind) return; tab = kind; render(); load(kind, false); });
    tabRow.append(b);
  }
  panel.append(tabRow);

  const list = el("div", "notif-list");
  const t = tabs[tab];
  const saves = readSaves();
  const items = tab === "VIEWER" && t.loaded ? withSaves(t.items, saves, t.hasMore) : t.items;
  if (tab === "VIEWER" && t.loaded) checkSaved(t.items);
  if (!t.loaded && (t.loading || connected === null)) list.append(el("div", "notif-empty", "Loading…"));
  else if (t.error && !items.length) list.append(el("div", "notif-empty", t.error));
  else if (!items.length) list.append(el("div", "notif-empty", tab === "VIEWER" ? "No notifications yet." : "Nothing about your channel yet."));
  else {
    const now = Date.now();
    const recent = items.filter((i) => now - Date.parse(i.created_at || 0) < DAY);
    const older = items.filter((i) => !(now - Date.parse(i.created_at || 0) < DAY));
    for (const [label, group] of [["Last 24 hours", recent], ["Earlier", older]]) {
      if (!group.length) continue;
      list.append(el("div", "notif-group", label));
      for (const n of group) list.append(buildItem(n, now, saves));
    }
    if (t.hasMore) {
      const more = el("div", "notif-more", t.loading ? "Loading…" : "");
      list.append(more);
    }
  }
  list.addEventListener("scroll", () => {
    if (t.hasMore && !t.loading && list.scrollTop + list.clientHeight >= list.scrollHeight - 80) load(tab, true);
  });
  panel.append(list);
  list.scrollTop = keepScroll;
}

// Twitch's list with Mosaic's saves in time order. while there's more to load, only saves newer than the
// oldest loaded notice (the rest come in as you scroll)
export function withSaves(items, saves, hasMore = false) {
  if (!saves.length) return items;
  const oldest = items.length ? Date.parse(items[items.length - 1].created_at || 0) || 0 : 0;
  const mine = saves.filter((x) => !hasMore || x.at >= oldest).map(saveItem);
  return items.concat(mine).sort((a, b) => (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0));
}

function buildItem(n, now, saves = []) {
  const row = el("div", "notif-item" + (n.read ? "" : " unread"));
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  const pic = el("div", "notif-pic");
  if (n.thumbnail) {
    const img = el("img");
    img.src = n.thumbnail; img.alt = ""; img.loading = "lazy";
    img.addEventListener("error", () => img.remove());
    pic.append(img);
  }
  const text = el("div", "notif-text");
  const body = el("div", "notif-body");
  for (const p of parseBody(n.body)) body.append(p.bold ? el("strong", null, p.text) : document.createTextNode(p.text));
  const meta = el("div", "notif-meta", [timeAgo(n.created_at, now), categoryLabel(n.category), n.note].filter(Boolean).join(" · "));
  if (!n.local && noticeSaved(n, saves)) {
    const chip = el("span", "notif-chip");
    chip.innerHTML = ICON('<path d="M20 6 9 17l-5-5"/>', 10, ' stroke-width="3"');
    chip.append("Saved");
    chip.title = "This streak has been saved since";
    meta.append(chip);
  }
  text.append(body, meta);
  const dot = el("span", "notif-dot");
  const del = el("button", "notif-del");
  del.type = "button"; del.title = "Remove"; del.setAttribute("aria-label", "Remove"); del.innerHTML = ICON(X, 13);
  del.addEventListener("click", (e) => { e.stopPropagation(); removeItem(n); });
  row.append(pic, text, dot, del);
  const go = () => openItem(n);
  row.addEventListener("click", go);
  row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  return row;
}

function markRead(n) {
  if (n.read) return;
  n.read = true;
  if (n.local) { updateSave(n, { read: true, seen: true }); return; }
  const t = tabs[tab];
  t.unread = Math.max(0, t.unread - 1);
  invoke("notifications_action", { action: "read", ids: [n.id] }).catch((e) => console.warn("[notifications] read:", e));
}

function openItem(n) {
  markRead(n);
  const target = itemTarget(n);
  if (!target) { render(); return; }
  closeNotificationsPanel();
  if (target.app === "channel") deps.watchChannel(target.login);
  else if (target.app === "vod") deps.openVod(target.id, target.length, target.login);
  else if (target.app === "clip") openClip(target);
  else if (target.app === "rescue") openRescue(target.login, streakLength(n), n.thumbnail || "");
  else if (target.url) openUrl(target.url).catch(() => {});
}

// a clip plays in Mosaic's clip player (chat-clips.js); its details fill in when Twitch answers
async function openClip(target) {
  let info = null;
  try { info = await invoke("get_clip_info", { slug: target.slug }); } catch { /* not logged in, or gone */ }
  openClipPlayer(info && info.slug ? info : { slug: target.slug, url: target.url || `https://clips.twitch.tv/${target.slug}`, title: "Clip" });
}

// "Your 2-stream streak on X broke!": the 2 (Twitch bolds it: "**2-stream** streak")
function streakLength(n) {
  const m = /(\d+)-stream\**\s+streak/i.exec(`${n && n.title || ""} ${n && n.body || ""} ${n && n.text || ""}`);
  return m ? Number(m[1]) : 0;
}

// what twitch.tv's save-streak page would play: a clip, else a past broadcast, else the channel
async function openRescue(login, length = 0, thumbnail = "") {
  let r = null;
  try { r = await invoke("get_streak_rescue", { channelLogin: login }); } catch (e) { console.warn("[notifications] streak rescue:", e); }
  if (r && r.state === "recovered") savedNow.set(login, { saved: true, checked: Date.now() });
  // still to save: say so once Twitch counts it (it sends no notice of its own, 10-24-26)
  const slug = r && r.clip && r.clip.slug ? r.clip.slug : null;
  if (r && r.state === "suspended") watchForSave(login, length, thumbnail, slug);
  if (slug) {
    openClipPlayer(r.clip);
    // in the clip player itself: its backdrop covers the rest of the window
    if (r.state === "suspended") setClipPlayerNote(slug, `Keep this clip playing to save your ${length ? `${length}-stream ` : ""}streak on ${login}…`, "pending");
    else if (r.state === "recovered") setClipPlayerNote(slug, "This watch streak is already saved", "done");
    return;
  }
  if (r && r.vod && r.vod.id) { deps.openVod(String(r.vod.id), r.vod.length || 0, login); return; }
  deps.watchChannel(login);
  if (r && r.state === "recovered") showAppToast("This watch streak is already saved.");
  else if (r && r.state === "expired") showAppToast("This watch streak can't be saved anymore.");
  else if (r && r.state === "suspended") showAppToast("There's no clip or past broadcast to watch yet. Watching the next stream saves the streak.");
}

// after opening something to save a streak: ask Twitch every 20 s (for up to 15 minutes) whether the streak
// is saved yet, and say so when it is. Twitch marks it saved a few seconds after a clip's or VOD's reports
// arrive, but tells nobody: no notification on twitch.tv or here, only its save-streak page if you go back
let saveWatch = null;
function watchForSave(login, length, thumbnail = "", slug = null) {
  if (saveWatch) clearTimeout(saveWatch.timer);
  const w = saveWatch = { login, until: Date.now() + 15 * 60_000, timer: null };
  const tick = async () => {
    if (saveWatch !== w) return;
    let r = null;
    try { r = await invoke("get_streak_rescue", { channelLogin: login }); } catch { /* try again next round */ }
    if (saveWatch !== w) return;
    if (r && r.state === "recovered") {
      saveWatch = null;
      savedNow.set(login, { saved: true, checked: Date.now() });
      recordSave(login, length, thumbnail);
      const text = length ? `Your ${length}-stream watch streak on ${login} is saved` : `Your watch streak on ${login} is saved`;
      setClipPlayerNote(slug, "Streak saved. You can close the clip", "done");
      showAppToast(text, { success: true, ms: 10000 });
      if (panel) render(); else setBadge(unseen);
      return;
    }
    if ((r && r.state === "expired") || Date.now() > w.until) { saveWatch = null; return; }
    w.timer = setTimeout(tick, 20_000);
  };
  w.timer = setTimeout(tick, 20_000);
}

async function removeItem(n) {
  if (n.local) {
    writeSaves(readSaves().filter((x) => `mosaic-save:${x.login}:${x.at}` !== n.id));
    render();
    return;
  }
  const t = tabs[tab];
  const i = t.items.indexOf(n);
  if (i < 0) return;
  t.items.splice(i, 1);
  if (!n.read) t.unread = Math.max(0, t.unread - 1);
  render();
  try {
    await invoke("notifications_action", { action: "delete", ids: [n.id] });
  } catch (e) {
    console.warn("[notifications] delete:", e);
    t.items.splice(i, 0, n); // Twitch said no: put it back
    if (!n.read) t.unread++;
    render();
  }
}

async function markAllRead() {
  if (!userId) return;
  const t = tabs.VIEWER;
  writeSaves(readSaves().map((x) => ({ ...x, read: true, seen: true })));
  const before = t.items.map((i) => i.read);
  for (const i of t.items) i.read = true;
  const prevUnread = t.unread;
  t.unread = 0;
  render();
  try {
    await invoke("notifications_action", { action: "read_all", userId });
  } catch (e) {
    console.warn("[notifications] read all:", e);
    t.items.forEach((i, k) => { i.read = before[k]; });
    t.unread = prevUnread;
    render();
  }
}
