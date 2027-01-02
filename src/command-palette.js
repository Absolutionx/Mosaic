import { smallAvatar } from "./format.js";
// Command palette (Ctrl+K): one search box for channels, categories, actions, settings and VODs.
// - local results (follows, recents, actions, settings, Continue watching) appear instantly
// - Twitch channel + category search runs after a short pause in typing; results merge in without moving
//   your selection, and a stale response can never overwrite a newer query's
// - prefixes: ">" actions only, "@" channels only, "#" categories only
// main.js supplies everything app-specific through initCommandPalette(deps)

import { invoke } from "@tauri-apps/api/core";
import { pushEscape } from "./escape-stack.js";

let deps = {};
let rootEl = null, inputEl = null, listEl = null, scopeEl = null;
let items = [], sel = 0, selKey = null, shown = [];
let remote = { q: "", channels: [], categories: [] };
let searchTimer = null, searchSeq = 0;
let fromBox = false, boxRestore = "", untouched = false, listeners = null;
let popEscape = null; // this palette's entry on the shared Escape stack

const ICONS = {
  act: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  nav: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
  gear: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  cat: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="9" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/><rect x="14" y="15" width="7" height="6" rx="1.5"/>',
  vod: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
};
const svg = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const hue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const fmtViewers = (n) => { n = Number(n) || 0; return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K` : String(n); };

// how well a name answers what was typed: 100 the whole name, 84 its start, 80 the start of a later word, 75 its
// initials ("gta"), 70 every word typed starts one of its words, 60 the same letters but split differently, 50 inside a word, 30 one typo. null: no match.
// spaces, punctuation and accents don't count. returns the score + the letters to highlight
const SOLID = 65; // from here up it's surely what was typed; under it, a guess
const fold = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").toLowerCase();
function match(text, q) {
  const at = [], starts = [], caps = []; // caps: where initials come from, "RuneScape" has two
  let t = "", prev = "";
  [...String(text || "")].forEach((ch, i) => {
    const c = [...fold(ch)][0] || "";
    if (/[\p{L}\p{N}]/u.test(c)) {
      const first = !/[\p{L}\p{N}'\u2019]/u.test(prev);
      if (first) starts.push(t.length);
      if (first || (/\p{Lu}/u.test(ch) && /\p{Ll}/u.test(prev))) caps.push(t.length);
      t += c;
      at.push(i);
    }
    prev = ch;
  });
  const words = fold(q).replace(/['\u2019]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const k = words.join(""), n = k.length;
  if (!n) return null;
  const found = (score, idx) => ({ score: score - t.length * 0.02, hits: idx.map((i) => at[i]) });
  const run = (i, len) => Array.from({ length: len }, (_, j) => i + j);
  if (t === k) return found(100, run(0, n));
  const each = words.map((w) => starts.find((i) => t.startsWith(w, i)));
  const s = starts.find((i) => t.startsWith(k, i));
  if (s != null && each.includes(undefined)) return found(60, run(s, n)); // "dark mode" in "darkmodedan"
  if (s != null) return found(s ? 80 : 84, run(s, n));
  for (const from of [starts, caps]) if (n > 1 && from.map((i) => t[i]).join("").startsWith(k)) return found(75, from.slice(0, n));
  if (words.length > 1 && !each.includes(undefined)) return found(70, each.flatMap((i, w) => run(i, words[w].length)));
  const inside = t.indexOf(k);
  if (n > 2 && inside >= 0 && at[inside + n - 1] - at[inside] === n - 1) return found(50, run(inside, n));
  if (n > 4) for (const i of starts) { // one letter missing, extra, wrong, or two swapped (never the first)
    let p = 0;
    while (p < n && k[p] === t[i + p]) p++;
    const rest = (from, to) => t.startsWith(k.slice(from), i + to);
    if (p && (rest(p, p + 1) || rest(p + 1, p) || rest(p + 1, p + 1) || (k[p] === t[i + p + 1] && k[p + 1] === t[i + p] && rest(p + 2, p + 2)))) return found(30, run(i, p));
  }
  return null;
}
const hl = (text, hits) => [...String(text || "")].map((ch, i) => (hits && hits.includes(i) ? `<b>${esc(ch)}</b>` : esc(ch))).join("");

export function initCommandPalette(d) {
  deps = d;
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (rootEl) closeCommandPalette(); else openCommandPalette();
    }
  }, true);
}

// from the header's search box (box): that box is the input, and only the results open, under it. restore: what the
// box goes back to when it closes (the channel you're watching, if any)
export function openCommandPalette(prefix = "", { box = null, restore = "" } = {}) {
  if (rootEl) return;
  fromBox = !!box;
  listeners = new AbortController();
  const { signal } = listeners;
  if (box) openUnder(box, prefix, restore, signal); else openCentred(prefix);
  listEl = rootEl.querySelector(".cp-list");
  inputEl.addEventListener("input", () => { untouched = false; selKey = null; render(); scheduleRemoteSearch(); }, { signal });
  inputEl.addEventListener("keydown", onKey, { signal });
  popEscape = pushEscape(() => closeCommandPalette());
  remote = { q: "", channels: [], categories: [] };
  selKey = null;
  render();
  if (prefix) scheduleRemoteSearch();
}

const FOOT = '<div class="cp-foot"><span><span class="cp-kbd">↑</span><span class="cp-kbd">↓</span> move</span><span><span class="cp-kbd">Enter</span> open</span>' +
  '<span><span class="cp-kbd">Esc</span> close</span>' +
  '<span><span class="cp-kbd">&gt;</span> actions</span><span><span class="cp-kbd">@</span> channels</span><span><span class="cp-kbd">#</span> categories</span></div>';
function openCentred(prefix) {
  untouched = false;
  rootEl = document.createElement("div");
  rootEl.className = "cp-backdrop";
  rootEl.innerHTML =
    '<div class="cp" role="dialog" aria-label="Command palette">' +
      `<div class="cp-input">${svg(ICONS.search)}<span class="cp-scope"></span>` +
      '<input type="text" placeholder="Search channels, actions, settings…" autocomplete="off" spellcheck="false" aria-label="Search">' +
      '<button type="button" class="cp-close" title="Close (Esc)" aria-label="Close">' +
      svg('<path d="M18 6 6 18M6 6l12 12"/>') + '</button></div>' +
      '<div class="cp-list" role="listbox"></div>' +
      FOOT.replace("</div>", '<span class="cp-foot-right"><span class="cp-kbd">Ctrl</span><span class="cp-kbd">K</span></span></div>') +
    "</div>";
  document.body.appendChild(rootEl);
  inputEl = rootEl.querySelector("input");
  scopeEl = rootEl.querySelector(".cp-scope");
  rootEl.addEventListener("mousedown", (e) => { if (e.target === rootEl) closeCommandPalette(); });
  rootEl.querySelector(".cp-close").addEventListener("click", () => closeCommandPalette());
  inputEl.value = prefix;
  inputEl.focus();
}

function openUnder(box, prefix, restore, signal) {
  untouched = !prefix; // the channel's name is in the box, but nobody searched for it
  boxRestore = restore;
  scopeEl = null;
  inputEl = box.querySelector("input");
  rootEl = document.createElement("div");
  rootEl.className = "cp cp-drop";
  rootEl.innerHTML = '<div class="cp-list" role="listbox" aria-label="Search results"></div>' + FOOT;
  const place = () => {
    const r = box.getBoundingClientRect();
    const w = Math.min(540, window.innerWidth - 16); // the box widens to the same, around its middle
    Object.assign(rootEl.style, { width: `${w}px`, top: `${r.bottom + 6}px`, left: `${Math.max(8, Math.min(r.left + (r.width - w) / 2, window.innerWidth - w - 8))}px` });
  };
  document.body.appendChild(rootEl);
  place();
  box.classList.add("cp-open");
  signal.addEventListener("abort", () => {
    box.classList.replace("cp-open", "cp-closing"); // narrows again as smoothly (styles.css)
    setTimeout(() => box.classList.remove("cp-closing"), 200);
  });
  window.addEventListener("resize", place, { signal });
  rootEl.addEventListener("mousedown", (e) => e.preventDefault()); // the box keeps the cursor
  // a press anywhere else closes it, and does what it does there. so does tabbing away, but not switching apps
  window.addEventListener("mousedown", (e) => { if (!rootEl?.contains(e.target) && e.target !== inputEl && e.target !== box) closeCommandPalette(); }, { capture: true, signal });
  inputEl.addEventListener("focusout", () => { if (document.hasFocus()) closeCommandPalette(); }, { signal });
}
export const searchOpen = () => !!rootEl;

export function closeCommandPalette() {
  if (!rootEl) return;
  clearTimeout(searchTimer);
  searchSeq++;
  rootEl.remove();
  rootEl = null;
  listeners.abort();
  popEscape?.();
  popEscape = null;
  if (fromBox) { inputEl.value = boxRestore; inputEl.blur(); }
}

function onKey(e) {
  if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
  else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
  else if (e.key === "Enter") {
    e.preventDefault();
    runItem(sel);
  }
}
function move(d) {
  if (!items.length) return;
  sel = sel < 0 ? (d > 0 ? 0 : items.length - 1) : (sel + d + items.length) % items.length;
  selKey = items[sel].key;
  paint();
}

function parseQuery() {
  const raw = untouched ? "" : inputEl.value;
  const scope = { ">": "actions", "@": "channels", "#": "categories" }[raw[0]] || null;
  return { scope, q: (scope ? raw.slice(1) : raw).trim() };
}

// Twitch channel + category search, debounced; only the latest query's answer is ever used
function scheduleRemoteSearch() {
  clearTimeout(searchTimer);
  const { scope, q } = parseQuery();
  if (q.length < 2 || scope === "actions") { remote = { q: "", channels: [], categories: [] }; return; }
  const seq = ++searchSeq;
  searchTimer = setTimeout(async () => {
    const [channels, categories] = await Promise.all([
      scope === "categories" ? [] : invoke("search_twitch_channels", { query: q }).catch(() => []),
      scope === "channels" ? [] : deps.searchCategories?.(q).catch(() => []) ?? [],
    ]);
    if (seq !== searchSeq || !rootEl) return; // a newer query (or close) superseded this one
    remote = { q, channels: channels || [], categories: categories || [] };
    render(true);
  }, 220);
}

// ---- building results ----
function channelRow(c, m, source) {
  const avatar = c.avatar
    ? `<img class="cp-av-img" src="${esc(smallAvatar(c.avatar))}" alt="">`
    : `<span class="cp-av-letter" style="background:hsl(${hue(c.login)} 42% 38%)">${esc((c.name || c.login || "?")[0].toUpperCase())}</span>`;
  const sub = c.live ? (c.game || "Live") : (c.game || (source === "twitch" ? "Offline" : "Offline"));
  return {
    key: `ch:${c.login}`,
    html: `<span class="cp-av ${c.live ? "live" : "offline"}">${avatar}</span>` +
      `<span class="cp-main"><span class="cp-title">${hl(c.name || c.login, m && m.hits)}${c.favorite ? ' <span class="cp-star">★</span>' : ""}</span>` +
      `<span class="cp-sub">${esc(sub)}${source === "recent" ? " · recently watched" : ""}</span></span>` +
      `<span class="cp-meta">${c.live && c.viewers != null ? `<span class="cp-viewers">● ${fmtViewers(c.viewers)}</span>` : ""}<span class="cp-kbd cp-enter">↵</span></span>`,
    run: () => deps.watch?.(c.login),
  };
}
function iconRow(key, icon, title, sub, m, run, keys) {
  return {
    key,
    html: `<span class="cp-icon">${svg(icon)}</span><span class="cp-main"><span class="cp-title">${hl(title, m && m.hits)}</span>` +
      `<span class="cp-sub">${esc(sub)}</span></span><span class="cp-meta">${(keys || []).map((k) => `<span class="cp-kbd">${esc(k)}</span>`).join("")}` +
      '<span class="cp-kbd cp-enter">↵</span></span>',
    run,
  };
}

function buildGroups() {
  const { scope, q } = parseQuery();
  const groups = [];
  // also: how well an item's other words answer (a score, 0 for not at all)
  const collect = (title, list, key, toRow, limit, also = null, twitch = false) => {
    const out = [];
    for (const o of list) {
      let m = q ? match(key(o), q) : { score: 0, hits: [] };
      if (!m && o.login) { const byLogin = match(o.login, q); if (byLogin) m = { score: byLogin.score, hits: [] }; } // a name in another script
      const other = q && also ? also(o, q) : 0;
      if (other > (m?.score || 0)) m = { score: other, hits: m?.hits || [] };
      if (m) out.push({ o, m });
    }
    if (q) out.sort((a, b) => b.m.score - a.m.score);
    if (!out.length) return;
    const top = out[0].m.score;
    // next to a sure match, the guesses are only noise (a channel's name inside a word is still worth a row)
    const good = out.filter(({ o, m }) => m.score >= Math.min(top - 2, o.login ? 45 : SOLID));
    // whole names first, then the app's own sure matches, then Twitch's, then guesses. ties keep the order below
    groups.push({ title, best: top > 90 && title !== "On Twitch" ? 300 : top < SOLID ? top : twitch ? 100 : 200, rows: good.slice(0, limit).map(({ o, m }) => toRow(o, q ? m : null)) });
  };
  const followed = deps.getFollowed?.() || [];
  const recent = deps.getRecent?.() || [];

  if (!q) {
    if (!scope || scope === "channels") {
      const liveFavs = followed.filter((c) => c.live && (scope || fromBox || c.favorite));
      collect(scope || fromBox ? "Live now" : "Live favorites", scope ? followed.filter((c) => c.live) : liveFavs, (c) => c.name, (c, m) => channelRow(c, m), scope ? 8 : 4);
      const recentRows = recent.filter((r) => !liveFavs.some((f) => f.login === r.login))
        .map((r) => followed.find((f) => f.login === r.login) || r);
      collect("Recent", recentRows, (c) => c.name, (c, m) => channelRow(c, m, "recent"), 4);
    }
    if (!scope) collect("Continue watching", deps.getContinue?.() || [], (v) => v.title, vodRow, 3);
    if (!scope || scope === "actions") collect(scope ? "Actions" : "Suggested", scope ? actions() : actions().filter((a) => a.suggested), (a) => a.title, actionRow, scope ? 30 : 4);
    if (scope === "categories") groups.push({ title: "", best: 0, rows: [], hint: "Type to search categories" });
    return groups;
  }

  if (!scope || scope === "channels") {
    collect("Your channels", followed, (c) => c.name || c.login, (c, m) => channelRow(c, m), 6);
  }
  if (!scope || scope === "actions") collect("Actions", actions(), (a) => a.title, actionRow, scope ? 30 : 5);
  if (!scope) collect("Settings", deps.getSettingsIndex?.() || [], (s) => s.title, (s, m) =>
    iconRow(`set:${s.section}:${s.title}`, ICONS.gear, s.title, `Settings › ${s.sectionLabel}`, m, () => deps.openSetting?.(s.section, s.title)), 5, settingWords);
  if (!scope) collect("Continue watching", deps.getContinue?.() || [], (v) => v.title, vodRow, 3);
  if ((!scope || scope === "categories") && remote.q === q) {
    collect("Categories", remote.categories, (g) => g.name, (g, m) => iconRow(`cat:${g.id}`, ICONS.cat, g.name, "Category", m, () => deps.openCategory?.(g)), 5, () => 5, true); // Twitch knows other names ("csgo"): kept as its guess
  }
  const searching = remote.q !== q && q.length >= 2 && scope !== "actions";
  // the name as typed (or a pasted link). from the header's box that one row is first, so a full name and Enter
  // still opens it, unless a channel you follow starts that way. only the row: the rest of Twitch's list has to earn
  // its place
  const typed = !scope || scope === "channels" ? deps.typed?.(q) : null;
  let others = scope === "categories" || scope === "actions" || remote.q !== q ? [] : remote.channels.filter((c) => !followed.some((f) => f.login === c.login));
  if (typed) {
    const is = (c) => String(c.login).toLowerCase() === typed.login;
    const yours = groups.find((g) => g.title === "Your channels");
    if (yours && fromBox && followed.some((c) => c.login.startsWith(typed.login))) yours.best = 2e6;
    const listed = typed.link ? null : others.find(is);
    const first = typed.link || fromBox;
    if (typed.link || !followed.some(is)) {
      if (listed && first) {
        others = others.filter((c) => c !== listed);
        groups.push({ title: "Open a channel", best: 1e6, rows: [channelRow(listed, match(listed.name || listed.login, q), "twitch")] });
      } else if (!listed) {
        groups.push({ title: typed.link ? "Link" : "Open a channel", best: first ? 1e6 : -0.5,
          rows: [iconRow(typed.link ? "typed" : `ch:${typed.login}`, ICONS.nav, typed.title, typed.sub, null, typed.run)] });
      }
    }
  }
  collect("On Twitch", others, (c) => c.name || c.login, (c, m) => channelRow(c, m, "twitch"), 5, null, true);
  groups.sort((a, b) => b.best - a.best);
  if (searching) {
    // guesses wait for Twitch's answer, which may have the real thing: shown now, they'd have to move then
    const solid = groups.filter((g) => g.best >= SOLID);
    return [...solid, { title: "", best: -1, rows: [], hint: "Searching Twitch…" }];
  }
  return groups;
}
// a setting's other names (KEYWORDS) count almost like its title; a word in its description is a guess
function settingWords(s, q) {
  if (q.length < 3) return 0;
  const answers = (text) => q.toLowerCase().split(/\s+/).every((w) => ` ${text.toLowerCase()}`.includes(` ${w}`));
  if (answers(`${s.title} ${s.words || ""}`)) return SOLID + 1;
  if (answers(s.sectionLabel)) return SOLID;
  return s.matches?.(q) ? 20 : 0;
}
function actions() { return deps.getActions?.() || []; }
function actionRow(a, m) { return iconRow(`act:${a.title}`, a.nav ? ICONS.nav : ICONS.act, a.title, a.sub || "", m, a.run, a.keys); }
function vodRow(v, m) {
  return iconRow(`vod:${v.videoId}`, ICONS.vod, v.title || "VOD", `${v.channelName || v.channelLogin || ""} · continue watching`, m, () => deps.resumeVod?.(v));
}

// late: Twitch's answer to what's already on screen. everything down to the selected row stays where it is
function render(late = false) {
  if (!rootEl) return;
  const { scope } = parseQuery();
  if (scopeEl) {
    scopeEl.textContent = scope ? { actions: "Actions", channels: "Channels", categories: "Categories" }[scope] : "";
    scopeEl.style.display = scope ? "" : "none";
  }
  let groups = buildGroups();
  const held = late && items[sel] ? shown.slice(0, shown.indexOf(items[sel].group) + 1) : [];
  if (held.length) groups = [...held.map((t) => groups.find((g) => g.title === t)).filter(Boolean), ...groups.filter((g) => !held.includes(g.title))];
  if (late) selKey = items[sel]?.key ?? null;
  shown = groups.map((g) => g.title);
  listEl.replaceChildren();
  items = [];
  for (const g of groups) {
    if (g.title) {
      const h = document.createElement("div");
      h.className = "cp-group";
      h.textContent = g.title;
      listEl.appendChild(h);
    }
    if (g.hint) {
      const hint = document.createElement("div");
      hint.className = "cp-hint";
      hint.textContent = g.hint;
      listEl.appendChild(hint);
    }
    for (const r of g.rows) {
      const el = document.createElement("div");
      el.className = "cp-item";
      el.setAttribute("role", "option");
      el.innerHTML = r.html;
      const idx = items.length;
      el.addEventListener("mousemove", () => { if (sel !== idx) { sel = idx; selKey = r.key; paint(); } });
      el.addEventListener("click", () => runItem(idx));
      listEl.appendChild(el);
      items.push({ ...r, group: g.title });
    }
  }
  if (!items.length && !listEl.querySelector(".cp-hint")) {
    const empty = document.createElement("div");
    empty.className = "cp-empty";
    empty.textContent = "Nothing matches. Try another word.";
    listEl.appendChild(empty);
  }
  // keep the selection on the same item when late Twitch results arrive; otherwise start at the top
  const keep = selKey ? items.findIndex((i) => i.key === selKey) : -1;
  sel = keep >= 0 ? keep : untouched ? -1 : 0; // just opened from the box: nothing picked, so Enter does nothing yet
  paint();
}

function paint() {
  listEl.querySelectorAll(".cp-item").forEach((el, i) => el.classList.toggle("sel", i === sel));
  listEl.querySelector(".cp-item.sel")?.scrollIntoView?.({ block: "nearest" });
}

function runItem(i) {
  const r = items[i];
  if (!r) return;
  closeCommandPalette();
  try { r.run?.(); } catch (err) { console.error("[command palette]", err); }
}
