// What's new: after an update, a window in the style of Settings listing what changed (changelog.js).
// Versions down the left like the settings sections, the selected one's changes on the right grouped
// into New / Improved / Fixed. Shown once per update (Settings › App › Show what's new after updates),
// and on demand from Settings › App and the command palette.
//
// "the version you had before" is localStorage lastSeenVersion. a first install has nothing to compare
// with and shows nothing; an install from before this window existed (settings saved, no lastSeenVersion)
// counts as an update.

import { getVersion } from "@tauri-apps/api/app";
import { getSetting } from "./settings.js";
import { pushEscape } from "./escape-stack.js";
import { isAndroid } from "./mobile.js";
// the changelog (~40 KB) is only read when there's something to show, so it isn't loaded with the app
const loadChangelog = () => import("./changelog.js").then((m) => m.CHANGELOG);

const SEEN_KEY = "lastSeenVersion";
const KINDS = [["new", "New"], ["improved", "Improved"], ["fixed", "Fixed"]];
const X_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';

// -1 / 0 / 1 for dotted version strings ("1.4.10" > "1.4.9"); junk compares as 0.0.0
export function compareVersions(a, b) {
  const pa = String(a || "").split(".").map((x) => parseInt(x, 10) || 0);
  const pb = String(b || "").split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// the changelog entries newer than `seen` and no newer than `current`, newest first
export function unseenEntries(seen, current, log) {
  return log.filter((e) => compareVersions(e.version, current) <= 0 && (!seen || compareVersions(e.version, seen) > 0));
}

const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

// at startup: show the window if this is an update with something to say. returns true when it showed
// onClose: runs when that window is closed, or right away after an update with the window turned off
export async function maybeShowWhatsNew({ version, onClose } = {}) {
  let current = version;
  if (!current) { try { current = await getVersion(); } catch { return false; } }
  const seen = read(SEEN_KEY);
  // a first install: nothing changed for you. (settings already saved = installed before this existed)
  const before = seen || (read("mosaicSettings") ? "0.0.0" : null);
  write(SEEN_KEY, current); // marked now, so a crash or a quick restart doesn't show it twice
  if (!before || compareVersions(current, before) <= 0) return false;
  if (!getSetting("showWhatsNew")) { onClose?.(); return false; } // nothing to close: what follows it comes now
  const fresh = unseenEntries(before, current, await loadChangelog());
  if (!fresh.length) return false;
  openWhatsNew({ select: fresh[0].version, fresh: new Set(fresh.map((e) => e.version)), current, onClose });
  return true;
}

let backdrop = null, popEscape = null, afterClose = null;

// select: the version to show first; fresh: versions that are new to you (a dot in the list)
export async function openWhatsNew({ select, fresh = new Set(), current, onClose = null } = {}) {
  if (backdrop) return;
  const CHANGELOG = await loadChangelog();
  if (backdrop) return; // opened by another call while this one waited
  if (!current) { try { current = await getVersion(); } catch { current = CHANGELOG[0]?.version; } }
  const list = CHANGELOG.filter((e) => compareVersions(e.version, current) <= 0);
  if (!list.length) return;
  let selected = list.find((e) => e.version === select) || list[0];

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  afterClose = onClose;
  backdrop = el("div", "settings-backdrop whatsnew-backdrop");
  const panel = el("div", "settings-panel whatsnew-panel");
  panel.setAttribute("role", "dialog"); panel.setAttribute("aria-modal", "true"); panel.setAttribute("aria-label", "What's new");
  const nav = el("aside", "settings-nav");
  nav.append(el("div", "settings-nav-title", "What's new"));
  const navList = el("nav", "settings-nav-list");
  nav.append(navList);
  const main = el("main", "settings-main");
  const head = el("div", "settings-main-head");
  const title = el("h2", "settings-main-title");
  const close = el("button", "settings-close");
  close.type = "button"; close.title = "Close (Esc)"; close.setAttribute("aria-label", "Close"); close.innerHTML = X_ICON;
  head.append(title, close);
  const rows = el("div", "settings-rows");
  const foot = el("div", "whatsnew-foot");
  const note = el("span", "whatsnew-note", isAndroid ? "Turn this off in Settings › Other." : "Turn this off in Settings › App.");
  const done = el("button", "settings-action whatsnew-done", "Got it");
  done.type = "button";
  foot.append(note, done);
  main.append(head, rows, foot);
  panel.append(nav, main);
  backdrop.append(panel);

  const render = () => {
    navList.replaceChildren();
    for (const e of list) {
      const b = el("button", "settings-nav-item whatsnew-version" + (e === selected ? " active" : ""));
      b.type = "button";
      b.append(el("span", null, `Version ${e.version}`));
      if (e.version === current) b.append(el("span", "whatsnew-tag", "Current"));
      else if (fresh.has(e.version)) b.append(el("span", "whatsnew-dot"));
      // on a phone (Settings' layout there) the versions are a list and a version opens as its own page
      b.addEventListener("click", () => { selected = e; render(); if (isAndroid) panel.classList.add("m-sec"); });
      navList.append(b);
    }
    title.textContent = `Version ${selected.version}`;
    rows.replaceChildren();
    // an item marked top: true leads its version under its own kind's heading (e.g. the fix a release was
    // made for), then the rest follow grouped as usual
    const top = selected.items.filter((i) => i.top);
    const groups = [];
    // consecutive top items of the same kind share one heading
    for (const i of top) {
      const label = KINDS.find(([k]) => k === i.kind)?.[1] || "";
      const last = groups[groups.length - 1];
      if (last && last[0] === label) last[1].push(i);
      else groups.push([label, [i]]);
    }
    for (const [kind, label] of KINDS) {
      const items = selected.items.filter((i) => i.kind === kind && !i.top);
      if (!items.length) continue;
      // the pinned items' heading carries on when the usual grouping starts with the same kind (one "New", not two)
      const last = groups[groups.length - 1];
      if (last && last[0] === label) last[1].push(...items);
      else groups.push([label, items]);
    }
    for (const [label, items] of groups) {
      if (!items.length) continue;
      rows.append(el("div", "settings-group", label));
      for (const i of items) {
        const row = el("div", "settings-row whatsnew-row");
        const text = el("div", "settings-row-text");
        text.append(el("div", "settings-row-title", i.title));
        if (i.desc) text.append(el("div", "settings-row-desc", i.desc));
        row.append(text);
        rows.append(row);
      }
    }
    rows.scrollTop = 0;
  };
  render();
  if (isAndroid) {
    // as in Settings: back on the list closes, back on a version returns to the list
    const back = (onClick) => {
      const b = el("button", "settings-back");
      b.type = "button";
      b.setAttribute("aria-label", "Back");
      b.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18 9 12l6-6"/></svg>';
      b.addEventListener("click", onClick);
      return b;
    };
    nav.querySelector(".settings-nav-title").prepend(back(() => closeWhatsNew()));
    head.prepend(back(() => panel.classList.remove("m-sec")));
  }
  document.body.append(backdrop);
  backdrop.addEventListener("mousedown", (e) => { if (e.target === backdrop) closeWhatsNew(); });
  close.addEventListener("click", closeWhatsNew);
  done.addEventListener("click", closeWhatsNew);
  popEscape = pushEscape(() => {
    if (isAndroid && panel.classList.contains("m-sec")) { panel.classList.remove("m-sec"); return; }
    closeWhatsNew();
  });
  setTimeout(() => holdKeys(panel), 30);
}

// gives a window that opened by itself the keyboard, but none of its buttons: an Enter or space meant for something
// else (chat, the player) then neither closes it nor reaches what's behind it. Tab still goes to its buttons
export function holdKeys(box) {
  box.tabIndex = -1;
  box.style.outline = "none";
  box.addEventListener("keydown", (e) => {
    if (e.target === box && e.key !== "Tab" && e.key !== "Escape") e.stopPropagation();
  });
  box.focus({ preventScroll: true });
}

export function closeWhatsNew() {
  if (!backdrop) return;
  backdrop.remove();
  backdrop = null;
  popEscape?.();
  popEscape = null;
  const then = afterClose;
  afterClose = null;
  then?.();
}
