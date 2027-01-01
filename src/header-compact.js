// two ways to tidy the header (Settings > App > Tabs & header), each on its own. Tabs that stay out: the others slide
// out beside them when the mouse is over the tabs (or from the arrow). Header, Compact: Settings, Luna benefits and
// the Twitch/Kick switch move into a menu under your profile picture. with neither, it's as index.html has it
import { getSetting, onSettingChange } from "./settings.js";
import { pushEscape } from "./escape-stack.js";
import { isKick, togglePlatform, onPlatformChange } from "./platform.js";
import { openLunaPanel, closeLunaPanel } from "./luna-panel.js";

export const isCompactHeader = () => getSetting("headerStyle") === "compact";

const OPEN_MS = 180;  // so it doesn't pop out when the mouse is only passing by
const CLOSE_MS = 280; // ...or shut when it slips off for a moment
const TABS = ["browse", "videos", "multiview", "drops"]; // in header order; Home is always out

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const svg = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  person: '<circle cx="12" cy="8" r="4"/><path d="M5 20c0-3 3-5 7-5s7 2 7 5"/>',
  gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  crown: '<path d="M3 18h18"/><path d="m3 8 4.5 4L12 5l4.5 7L21 8l-2 10H5Z"/>',
  swap: '<path d="M4 7h13l-3-3M20 17H7l3 3"/>',
  out: '<path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2"/>',
  in: '<path d="M14 4h5v16h-5M10 8l4 4-4 4M14 12H4"/>',
};

export function initCompactHeader({ account, openSettings, openChannel }) {
  initFlyout();
  initProfileMenu({ account, openSettings, openChannel });
}

function initFlyout() {
  const nav = document.querySelector(".nav-tabs");
  if (!nav) return;
  const tabs = TABS.map((key) => ({ key, el: document.getElementById(`${key}-tab`) })).filter((t) => t.el);
  const more = el("div", "nav-more");
  const arrow = el("button", "nav-tab nav-more-btn");
  arrow.type = "button";
  arrow.id = "nav-more-btn";
  arrow.setAttribute("aria-label", "More tabs");
  arrow.setAttribute("aria-expanded", "false");
  arrow.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
  const fly = el("div", "nav-flyout");
  more.append(arrow, fly);

  let timer = null;
  const set = (open) => {
    clearTimeout(timer);
    if (open && more.hidden) return;
    nav.classList.toggle("nav-open", open);
    document.body.classList.toggle("nav-flyout-open", open); // "Now watching" makes way for it
    arrow.setAttribute("aria-expanded", String(open));
  };

  // which tabs are out: the ones you keep out, and the one you're on
  const arrange = () => {
    const keep = getSetting("headerTabs") || [];
    const tucked = tabs.filter((t) => !keep.includes(t.key) && !t.el.classList.contains("nav-tab-active"));
    const out = tabs.filter((t) => !tucked.includes(t)).map((t) => t.el);
    const inside = tucked.map((t) => t.el);
    const same = (parent, list) => {
      const now = [...parent.children].filter((c) => tabs.some((t) => t.el === c));
      return now.length === list.length && now.every((c, i) => c === list[i]);
    };
    if (!same(nav, out)) nav.append(...out);
    if (!same(fly, inside)) fly.append(...inside);
    const any = tucked.some((t) => !t.el.classList.contains("tab-off"));
    // hidden rather than taken out: a tab that's turned off still has to be found by its id
    if (nav.lastElementChild !== more) nav.append(more);
    more.hidden = !any;
    if (!any) set(false);
  };
  arrange();
  onSettingChange((id) => { if (id === "headerTabs" || /^show\w+Tab$/.test(id)) arrange(); });
  const seen = new MutationObserver(arrange);
  for (const t of tabs) seen.observe(t.el, { attributes: true, attributeFilter: ["class"] });

  nav.addEventListener("pointerenter", (e) => {
    if (e.pointerType !== "mouse" || more.hidden) return;
    clearTimeout(timer);
    timer = setTimeout(() => set(true), OPEN_MS);
  });
  nav.addEventListener("pointerleave", (e) => {
    if (e.pointerType !== "mouse") return;
    clearTimeout(timer);
    timer = setTimeout(() => set(false), CLOSE_MS);
  });
  // touch and the keyboard
  arrow.addEventListener("click", (e) => {
    set(true);
    if (e.detail === 0) fly.querySelector(".nav-tab:not(.tab-off)")?.focus();
  });
  fly.addEventListener("click", () => set(false));
  document.addEventListener("pointerdown", (e) => { if (!nav.contains(e.target)) set(false); }, true);
  nav.addEventListener("focusout", (e) => { if (e.relatedTarget && !nav.contains(e.relatedTarget)) set(false); });
  nav.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !nav.classList.contains("nav-open")) return;
    e.stopPropagation();
    set(false);
    arrow.focus();
  });
}

function initProfileMenu({ account, openSettings, openChannel }) {
  const twitchBtn = document.getElementById("login-btn");
  const kickBtn = document.getElementById("kick-login-btn");
  const lunaDot = document.getElementById("luna-dot");
  let menu = null;
  let popEscape = null;
  const button = () => (isKick() ? kickBtn : twitchBtn);

  const close = () => {
    if (!menu) return;
    menu.remove();
    menu = null;
    popEscape?.(); popEscape = null;
    document.removeEventListener("pointerdown", onOutside, true);
    window.removeEventListener("resize", close);
    for (const b of [twitchBtn, kickBtn]) b?.setAttribute("aria-expanded", "false");
  };
  const onOutside = (e) => { if (!menu?.contains(e.target) && !button().contains(e.target)) close(); };

  const open = (byKey) => {
    const me = account();
    menu = el("div", "user-menu profile-menu open");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Your account");
    const add = (icon, label, run, { hint, dot, cls } = {}) => {
      const b = el("button", `user-menu-item${cls ? ` ${cls}` : ""}`);
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.innerHTML = svg(ICONS[icon]);
      b.append(el("span", "profile-menu-label", label));
      if (dot) b.append(el("span", "profile-menu-dot"));
      if (hint) b.append(el("span", "profile-menu-hint", hint));
      b.addEventListener("click", () => { close(); run(); });
      menu.append(b);
    };
    if (me.name) {
      menu.append(el("div", "profile-menu-name", me.name));
      add("person", "Your channel", () => openChannel(me));
    }
    if (me.link) add("link", "Link account", me.link, { dot: true });
    add("gear", "Settings", openSettings, { hint: "Ctrl ," });
    if (getSetting("lunaButton")) add("crown", "Luna benefits", () => openLunaPanel(), { dot: lunaDot?.style.display !== "none" });
    add("swap", isKick() ? "Switch to Twitch" : "Switch to Kick", () => togglePlatform());
    if (me.name || me.canLogIn) menu.append(el("div", "profile-menu-sep"));
    if (me.name) add("out", "Sign out", me.signOut, { cls: "destructive" });
    else if (me.canLogIn) add("in", isKick() ? "Log in with Kick" : "Log in with Twitch", me.logIn);
    document.body.append(menu);
    const r = button().getBoundingClientRect();
    menu.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
    menu.style.top = `${r.bottom + 6}px`;
    button().setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("resize", close);
    popEscape = pushEscape(() => { close(); button().focus(); });
    menu.addEventListener("keydown", (e) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      const items = [...menu.querySelectorAll(".user-menu-item")];
      items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
    });
    if (byKey) menu.querySelector(".user-menu-item").focus();
  };

  // ahead of the buttons' own handlers (log in, sign out). a click made in code goes through to those: the menu's
  // own Log in, and the welcome's
  document.addEventListener("click", (e) => {
    if (!e.isTrusted || !isCompactHeader() || !button()?.contains(e.target)) return;
    e.stopPropagation();
    e.preventDefault();
    closeLunaPanel();
    if (menu) close(); else open(e.detail === 0);
  }, true);

  const apply = () => {
    close();
    const compact = isCompactHeader();
    document.body.classList.toggle("header-compact", compact);
    for (const b of [twitchBtn, kickBtn]) {
      if (!b) continue;
      if (compact) b.setAttribute("aria-haspopup", "menu"); else { b.removeAttribute("aria-haspopup"); b.removeAttribute("aria-expanded"); }
    }
  };
  apply();
  onSettingChange((id) => { if (id === "headerStyle") apply(); });
  onPlatformChange(close);
  // the crown's "something new" dot shows on the profile button while the crown is in the menu
  if (lunaDot) {
    const sync = () => document.body.classList.toggle("luna-new", lunaDot.style.display !== "none" && !!getSetting("lunaButton"));
    new MutationObserver(sync).observe(lunaDot, { attributes: true, attributeFilter: ["style"] });
    onSettingChange((id) => { if (id === "lunaButton") sync(); });
    sync();
  }
}
