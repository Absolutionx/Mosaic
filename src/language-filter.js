// Browse's Language filter (GitHub issue #3): a button beside Sort by that opens a list of Twitch's stream
// languages, several can be ticked, "All languages" clears them. The choice is a setting (browseLanguages),
// so it's kept between launches, and it goes to Twitch with each request (browse.js), not only applied to the
// streams already loaded. Twitch only: Kick's lists don't say a stream's language.
//
// Each tick applies as you go (a moment after the last one, so ticking three quickly is one reload), and the
// list stays open meanwhile: Browse redraws only the streams under it.

import { pushEscape } from "./escape-stack.js";
import { getSetting, setSetting } from "./settings.js";

// Twitch's broadcaster languages, most common first (twitch.tv's own Language list, ISO 639-1 codes)
const LANGS = ["en", "es", "pt", "de", "fr", "ja", "ko", "ru", "zh", "zh-hk", "it", "pl", "tr", "ar", "th", "nl", "sv",
  "cs", "hu", "fi", "da", "no", "el", "uk", "vi", "id", "ms", "tl", "hi", "bg", "ro", "sk", "ca", "he", "asl", "other"];

const CHECK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5 10 17 19 7"/></svg>';
const GLOBE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>';

let names = null;
export function languageName(code) {
  if (code === "asl") return "American Sign Language";
  if (code === "other") return "Other";
  try {
    names ||= new Intl.DisplayNames(["en"], { type: "language" });
    return names.of(code) || code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

// the languages Browse asks for: [] = every language
export function browseLanguages() {
  const v = getSetting("browseLanguages");
  return Array.isArray(v) ? v.filter((c) => LANGS.includes(c)) : [];
}

// streams in the chosen languages only (all of them with no filter). a stream's language is a code ("en"),
// any case
export function inBrowseLanguages(streams, langs = browseLanguages()) {
  if (!langs.length) return streams;
  const set = new Set(langs);
  return streams.filter((s) => set.has(String(s.language || "").toLowerCase()));
}

function buttonText(langs) {
  if (!langs.length) return "All languages";
  if (langs.length === 1) return languageName(langs[0]);
  if (langs.length === 2) return `${languageName(langs[0])}, ${languageName(langs[1])}`;
  return `${langs.length} languages`;
}

// the button; onChange(langs) runs after the list closes with a different choice
export function languageFilterButton(onChange) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "tsel-btn browse-sort-select browse-ctl browse-lang-btn";
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");
  btn.setAttribute("aria-label", "Language");
  const icon = document.createElement("span");
  icon.className = "browse-ctl-icon";
  icon.innerHTML = GLOBE;
  const text = document.createElement("span");
  text.className = "tsel-label";
  btn.append(icon, text);
  const sync = () => {
    const langs = browseLanguages();
    text.textContent = buttonText(langs);
    btn.classList.toggle("is-filtered", langs.length > 0);
    btn.title = langs.length ? `Showing streams in ${langs.map(languageName).join(", ")}` : "Show streams in any language";
  };
  sync();

  let menu = null, popEscape = null, hi = 0, before = "";
  let picked = [];
  let applyTimer = null;
  // the ticks so far, if they differ from what's showing: saved and handed to Browse
  const apply = () => {
    clearTimeout(applyTimer); applyTimer = null;
    // in the list's own order, so the same choice made in another order isn't a change
    const now = LANGS.filter((c) => picked.includes(c));
    if (now.join(",") === browseLanguages().join(",")) return;
    setSetting("browseLanguages", now);
    sync();
    onChange?.(now);
  };
  const items = () => (menu ? [...menu.querySelectorAll(".tsel-item")] : []);
  const highlight = (i) => {
    const all = items();
    if (!all.length) return;
    hi = (i + all.length) % all.length;
    all.forEach((it, k) => it.classList.toggle("hi", k === hi));
    all[hi].scrollIntoView({ block: "nearest" });
  };
  const close = (refocus = false) => {
    if (!menu) return;
    menu.remove();
    menu = null;
    btn.setAttribute("aria-expanded", "false");
    btn.classList.remove("open");
    popEscape?.(); popEscape = null;
    document.removeEventListener("mousedown", onOutside, true);
    window.removeEventListener("resize", onAway);
    window.removeEventListener("scroll", onAway, true);
    if (refocus) btn.focus();
    if (applyTimer) apply(); // a tick still waiting
  };
  const onOutside = (e) => { if (menu && !menu.contains(e.target) && !btn.contains(e.target)) close(); };
  // the page under it scrolled (you, or the streams being redrawn shortened it): the list follows its button,
  // and closes only once the button has left the view. a resize closes it
  const onAway = (e) => {
    if (e && e.type === "scroll") {
      if (e.target instanceof Node && (menu?.contains(e.target) || !e.target.contains(btn))) return;
      const r = btn.getBoundingClientRect();
      if (!btn.isConnected || r.bottom < 0 || r.top > window.innerHeight) close();
      else place();
      return;
    }
    close();
  };
  const place = () => {
    if (!menu) return;
    const r = btn.getBoundingClientRect();
    const h = menu.offsetHeight;
    const below = r.bottom + 6 + h <= window.innerHeight - 8;
    menu.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - 6 - h)}px`;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth))}px`;
  };

  const draw = () => {
    const keep = menu.scrollTop;
    menu.replaceChildren();
    const row = (code, label, on) => {
      const it = document.createElement("div");
      it.className = "tsel-item" + (on ? " selected" : "");
      it.setAttribute("role", "option");
      it.setAttribute("aria-selected", String(on));
      const check = document.createElement("span");
      check.className = "tsel-check";
      if (on) check.innerHTML = CHECK;
      const t = document.createElement("span");
      t.textContent = label;
      it.append(check, t);
      it.addEventListener("mousedown", (e) => e.preventDefault()); // focus stays on the button
      it.addEventListener("click", () => toggle(code));
      return it;
    };
    menu.appendChild(row(null, "All languages", picked.length === 0));
    const sep = document.createElement("div");
    sep.className = "browse-lang-sep";
    menu.appendChild(sep);
    // the ones you picked when it opened stay at the top while it's open (they don't jump as you tick)
    const first = LANGS.filter((c) => before.split(",").includes(c));
    for (const c of [...first, ...LANGS.filter((c) => !first.includes(c))]) menu.appendChild(row(c, languageName(c), picked.includes(c)));
    items().forEach((it, k) => it.addEventListener("mouseenter", () => highlight(k)));
    menu.scrollTop = keep;
    highlight(hi);
  };
  const toggle = (code) => {
    if (code === null) picked = [];
    else picked = picked.includes(code) ? picked.filter((c) => c !== code) : [...picked, code];
    draw();
    clearTimeout(applyTimer);
    applyTimer = setTimeout(apply, 450);
  };

  const open = () => {
    if (menu) return;
    picked = browseLanguages();
    before = picked.join(",");
    menu = document.createElement("div");
    menu.className = "tsel-menu browse-lang-menu";
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-multiselectable", "true");
    document.body.appendChild(menu);
    hi = 0;
    draw();
    menu.style.minWidth = `${Math.max(btn.getBoundingClientRect().width, 220)}px`;
    place();
    btn.setAttribute("aria-expanded", "true");
    btn.classList.add("open");
    popEscape = pushEscape(() => close(true));
    setTimeout(() => {
      document.addEventListener("mousedown", onOutside, true);
      window.addEventListener("resize", onAway);
      window.addEventListener("scroll", onAway, true);
    }, 0);
  };
  btn.addEventListener("click", () => (menu ? close() : open()));
  btn.addEventListener("keydown", (e) => {
    if (!menu) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) { e.preventDefault(); open(); }
      return;
    }
    if (e.key === "ArrowDown") { e.preventDefault(); highlight(hi + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); highlight(hi - 1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); items()[hi]?.click(); }
    else if (e.key === "Tab") close();
  });
  return btn;
}
