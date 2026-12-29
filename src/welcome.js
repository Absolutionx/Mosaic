// Welcome: the first start after installing Mosaic. A short logo reveal, then three setup cards (get streams
// playing, sign in, pick a look) and a spotlight tour of the app. Skip leaves at any point, Esc too.
//
// Shown once, to new installs only: nothing saved yet (no settings, no lastSeenVersion from What's new).
// Settings › App › Welcome tour and the command palette replay it. Everything it changes is a normal
// setting or the usual sign-in, so skipping part way leaves nothing half done.

import { invoke } from "@tauri-apps/api/core";
import { installHint } from "./stream-tools.js";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getSetting, setSetting } from "./settings.js";
import { THEME_PRESETS } from "./themes.js";
import { pushEscape } from "./escape-stack.js";

const DONE_KEY = "welcomeDone";
const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

// read at startup, before What's new writes lastSeenVersion: true only for a fresh install
export function isNewInstall() {
  return !read(DONE_KEY) && !read("lastSeenVersion") && !read("mosaicSettings");
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const button = (cls, text) => { const b = el("button", cls, text); b.type = "button"; return b; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const calm = () => !!getSetting("reduceMotion") || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// the logo as three tiles that fly in and lock together (public/mosaic-icon.svg, without its metadata)
const LOGO = `<svg class="welcome-logo" viewBox="112 112 288 288" aria-hidden="true">
  <defs>
    <linearGradient id="welcome-grad" gradientUnits="userSpaceOnUse" x1="112" y1="112" x2="400" y2="400">
      <stop offset="0" stop-color="#b47bff"/><stop offset=".4" stop-color="#7c5cff"/><stop offset=".72" stop-color="#22c9b8"/><stop offset="1" stop-color="#5afc2a"/>
    </linearGradient>
    <mask id="welcome-cut" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
      <rect width="512" height="512" fill="#fff"/>
      <path class="welcome-logo-play" d="M 172 214 L 172 298 L 236 256 Z" fill="#000" stroke="#000" stroke-width="10" stroke-linejoin="round"/>
    </mask>
    <linearGradient id="welcome-shine" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
    <clipPath id="welcome-clip">
      <rect x="112" y="112" width="156" height="288" rx="30"/><rect x="290" y="112" width="110" height="133" rx="28"/><rect x="290" y="267" width="110" height="133" rx="28"/>
    </clipPath>
  </defs>
  <g fill="url(#welcome-grad)" mask="url(#welcome-cut)">
    <rect class="welcome-tile welcome-tile-1" x="112" y="112" width="156" height="288" rx="30"/>
    <rect class="welcome-tile welcome-tile-2" x="290" y="112" width="110" height="133" rx="28"/>
    <rect class="welcome-tile welcome-tile-3" x="290" y="267" width="110" height="133" rx="28"/>
  </g>
  <g clip-path="url(#welcome-clip)"><rect class="welcome-logo-shine" x="0" y="100" width="120" height="320" fill="url(#welcome-shine)"/></g>
</svg>`;

const ICON = {
  check: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  // the Streamlink / FFmpeg rows: plain status marks, none of them looks like something to tick
  status_ok: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  status_missing: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="M7 10.5l5 5 5-5"/><path d="M5 20h14"/></svg>',
  status_queued: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8" stroke-dasharray="2 4"/></svg>',
  status_working: '<svg class="welcome-spin" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 4a8 8 0 1 1-7.4 5"/></svg>',
  status_checking: '<svg class="welcome-spin" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 4a8 8 0 1 1-7.4 5"/></svg>',
  status_failed: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 7v6"/><circle cx="12" cy="17" r=".6" fill="currentColor"/><path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
  twitch: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 3h16v11l-4 4h-4l-3 3H7v-3H4V3zm2 2v9h3v3l3-3h4l2-2V5H6zm5 2h2v5h-2V7zm5 0h2v5h-2V7z" fill="currentColor"/></svg>',
  kick: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M5 3h4.5v6.2L14.3 3H20l-6.2 8.1L20 21h-5.8l-4.7-7.4V21H5z" fill="currentColor"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>',
  min: '<svg viewBox="0 0 12 12" width="12" height="12"><path d="M2 6h8" stroke="currentColor" stroke-width="1.2"/></svg>',
  close: '<svg viewBox="0 0 12 12" width="12" height="12"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" stroke-width="1.2"/></svg>',
};

// hooks from main.js: { twitch: { loggedIn(), login() }, kick: { available(), loggedIn(), login() }, depsChanged() }
let hooks = {};
export function configureWelcome(h) { hooks = h || {}; }

let root = null;

// opens the welcome. replay: from Settings or the palette (the setup cards then just show where you stand)
// cover: at startup, shown at full strength from the first frame instead of fading in over the app
export async function openWelcome({ replay = false, cover = false } = {}) {
  if (root) return;
  write(DONE_KEY, "1"); // marked now, so a crash or a quick restart doesn't show it twice
  const still = calm();

  root = el("div", "welcome" + (still ? " welcome-still" : ""));
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Welcome to Mosaic");
  const bg = el("div", "welcome-bg");
  bg.append(el("div", "welcome-blob welcome-blob-1"), el("div", "welcome-blob welcome-blob-2"), el("div", "welcome-blob welcome-blob-3"), el("div", "welcome-grain"));

  // the app's own title bar is underneath: a strip to move the window by, and minimize / close
  const bar = el("div", "welcome-titlebar");
  const winBtns = el("div", "welcome-win");
  const minBtn = button("welcome-win-btn", null); minBtn.innerHTML = ICON.min; minBtn.title = "Minimize"; minBtn.setAttribute("aria-label", "Minimize");
  const closeBtn = button("welcome-win-btn welcome-win-close", null); closeBtn.innerHTML = ICON.close; closeBtn.title = "Close"; closeBtn.setAttribute("aria-label", "Close");
  minBtn.addEventListener("click", () => document.getElementById("titlebar-min")?.click());
  closeBtn.addEventListener("click", () => document.getElementById("titlebar-close")?.click());
  winBtns.append(minBtn, closeBtn);
  bar.append(winBtns);
  bar.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;
    getCurrentWindow().startDragging().catch(() => {});
  });

  const stage = el("div", "welcome-stage");
  const skip = button("welcome-skip", "Skip setup");
  root.append(bg, bar, stage, skip);
  document.body.append(root);
  const popEscape = pushEscape(() => finish());
  skip.addEventListener("click", () => finish());

  let closed = false;
  let poll = null;
  function finish() {
    if (closed) return;
    closed = true;
    clearInterval(poll);
    popEscape();
    hooks.depsChanged?.();
    root.classList.add("welcome-leaving");
    const r = root;
    root = null;
    setTimeout(() => r.remove(), still ? 0 : 520);
  }

  // ---- the opening: tiles lock together, the name, a line, Get started ----
  const intro = el("div", "welcome-intro");
  intro.innerHTML = LOGO;
  const name = el("h1", "welcome-name");
  [..."Mosaic"].forEach((ch, i) => { const s = el("span", null, ch); s.style.setProperty("--i", i); name.append(s); });
  const tagline = el("p", "welcome-tagline", "Twitch and Kick, without the ads.");
  const start = button("welcome-primary welcome-start", replay ? "Start the tour" : "Get started");
  intro.append(name, tagline, start);
  stage.append(intro);
  if (cover) root.classList.add("welcome-on");
  else requestAnimationFrame(() => root?.classList.add("welcome-on"));
  setTimeout(() => start.focus({ preventScroll: true }), still ? 0 : 2300);

  await new Promise((resolve) => start.addEventListener("click", resolve, { once: true }));
  if (closed) return;

  // the logo rises into a small mark over the cards; the backdrop thins so the app shows through
  root.classList.add("welcome-setup");
  intro.classList.add("welcome-intro-out");
  await wait(still ? 0 : 420);
  intro.remove();
  if (closed) return;

  const head = el("div", "welcome-mark");
  head.innerHTML = LOGO;
  // the cards share one grid cell, so the outgoing card fades out right where the new one comes in
  const deck = el("div", "welcome-deck");
  stage.append(head, deck);

  const steps = [streamsStep, signInStep, lookStep, tourStep];
  let index = 0;
  let card = null;

  const show = async (i, dir = 1) => {
    clearInterval(poll);
    const old = card;
    if (old) {
      old.classList.add(dir > 0 ? "welcome-card-out" : "welcome-card-out-back");
      setTimeout(() => old.remove(), still ? 0 : 320);
    }
    index = i;
    // on Pick a look the backdrop thins further, so the theme you click shows on the app behind
    root?.classList.toggle("welcome-peek", steps[i] === lookStep);
    card = el("section", "welcome-card" + (dir > 0 ? "" : " welcome-card-back"));
    // three setup steps; the last card (the tour offer) shows them all done
    const progress = el("div", "welcome-progress");
    for (let n = 0; n < 3; n++) progress.append(el("span", n < i ? "done" : n === i ? "on" : ""));
    card.append(progress);
    await steps[i](card);
    if (closed) return;
    deck.append(card);
    setTimeout(() => card?.querySelector(".welcome-primary-like, .welcome-primary:not(.welcome-quiet)")?.focus({ preventScroll: true }), still ? 0 : 260);
  };

  // the footer every card shares: Back on the left, the main button on the right
  const footer = (cardEl, primaryText, onPrimary, { back = true } = {}) => {
    const foot = el("div", "welcome-card-foot");
    const b = button("welcome-ghost", "Back");
    b.addEventListener("click", () => show(index - 1, -1));
    if (!back) b.style.visibility = "hidden";
    const p = button("welcome-primary", primaryText);
    p.addEventListener("click", onPrimary);
    foot.append(b, p);
    cardEl.append(foot);
    return p;
  };
  const next = () => show(index + 1, 1);
  const heading = (cardEl, eyebrow, title, text) => {
    cardEl.append(el("div", "welcome-eyebrow", eyebrow), el("h2", "welcome-title", title), el("p", "welcome-text", text));
  };

  // 1) Streamlink and FFmpeg: what plays streams (and keeps the ads out). install them here if they're missing
  async function streamsStep(c) {
    const hint = installHint();
    heading(c, "Step 1 of 3", "Get streams playing",
      "Mosaic plays streams through two free tools, Streamlink and FFmpeg. Streamlink is also what keeps the ads out.");
    const TOOLS = [["streamlink", "Streamlink"], ["ffmpeg", "FFmpeg"]];
    const box = el("div", "welcome-status");
    c.append(box);
    // each row's icon says where the tool stands; it's a status, not something to click
    const rows = {};
    for (const [key, label] of TOOLS) {
      const row = el("div", "welcome-status-row");
      const icon = el("span", "welcome-status-icon");
      icon.setAttribute("aria-hidden", "true");
      const state = el("span", "welcome-status-state");
      row.append(icon, el("span", "welcome-status-name", label), state);
      box.append(row);
      rows[key] = { row, icon, state, label };
    }
    const setRow = (key, kind, text) => {
      const r = rows[key];
      // the icon is redrawn only when the state changes: the progress updates four times a second, and
      // redrawing the spinner each time restarted its turn, so it only ever got a quarter of the way round
      if (r.row.dataset.state !== kind) {
        r.row.dataset.state = kind;
        r.row.classList.toggle("ok", kind === "ok");
        r.icon.innerHTML = ICON[`status_${kind}`] || "";
      }
      if (r.state.textContent !== text) r.state.textContent = text;
    };

    // the install's progress: which tool, how far its download is, and one bar for the whole job
    const prog = el("div", "welcome-install");
    prog.hidden = true;
    const progHead = el("div", "welcome-install-head");
    const progLabel = el("span", "welcome-install-label");
    const progDetail = el("span", "welcome-install-detail");
    progHead.append(progLabel, progDetail);
    const bar = el("div", "welcome-install-bar");
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    const fill = el("span");
    bar.append(fill);
    prog.append(progHead, bar);
    c.append(prog);

    const note = el("p", "welcome-note");
    c.append(note);
    const primary = footer(c, "Continue", next, { back: false });
    const install = button("welcome-secondary", "Install them");
    primary.before(install);
    install.style.display = "none";

    let ok = null;
    const check = async () => {
      TOOLS.forEach(([k]) => setRow(k, "checking", "Checking…"));
      try {
        const st = await invoke("check_stream_deps");
        ok = st.streamlink && st.ffmpeg;
        TOOLS.forEach(([k]) => setRow(k, st[k] ? "ok" : "missing", st[k] ? "Installed" : "Not installed"));
        return st;
      } catch {
        ok = null;
        TOOLS.forEach(([k]) => setRow(k, "missing", "Not installed"));
        note.textContent = hint || "Couldn't check right now. Mosaic will offer to install them when you start a stream.";
        return null;
      }
    };
    const s = await check();
    if (hint && !ok) {
      note.textContent = hint;
      install.style.display = "";
      install.textContent = "Check again";
    } else if (s && !ok) {
      install.style.display = "";
      note.textContent = "Installing uses winget and takes a minute or two. Windows may ask for permission.";
      // Install is the main button here; carrying on without it is the quiet one
      primary.textContent = "Skip for now";
      primary.classList.add("welcome-quiet");
      install.classList.add("welcome-primary-like");
    } else if (ok) {
      note.textContent = "You're ready to watch.";
    }

    install.addEventListener("click", async () => {
      const st = await check();
      if (hint) {
        if (ok) {
          install.style.display = "none";
          note.textContent = "You're ready to watch.";
        }
        return;
      }
      const todo = TOOLS.filter(([k]) => !st?.[k]).map(([k]) => k);
      if (!todo.length) { install.style.display = "none"; return; }
      install.disabled = true;
      install.textContent = "Installing…";
      primary.disabled = true;
      note.textContent = "Windows may ask for permission while this runs.";
      todo.forEach((k, n) => setRow(k, n ? "queued" : "working", n ? "Waiting" : "Starting…"));

      // Progress, per tool and overall. The download shows winget's own percent when it prints one. Nothing
      // reports an installer's progress, so the install (and a download without a percent) is estimated from
      // the time it has taken against how long it usually takes, shown as "about", and never reaches 100
      // before it's actually done. Each tool is an equal share of the bar: download 70%, install 30%
      const USUAL_S = { streamlink: { download: 15, install: 20 }, ffmpeg: { download: 30, install: 10 } };
      const st8 = {};
      todo.forEach((k) => { st8[k] = { phase: "waiting", since: 0, real: null, sizes: "", rate: null, first: null }; });
      const failed = new Set();
      let current = todo[0];
      const estimate = (secs, usual) => 95 * (1 - Math.exp(-secs / usual)); // ~63% at the usual time, then slows
      const phasePct = (k) => {
        const t = st8[k];
        const secs = (Date.now() - t.since) / 1000;
        const usual = USUAL_S[k] || { download: 20, install: 15 };
        if (t.phase === "download") return t.real != null ? { pct: t.real, est: false } : { pct: estimate(secs, usual.download), est: true };
        if (t.phase === "installing") return { pct: estimate(secs, usual.install), est: true };
        return { pct: 0, est: true };
      };
      const toolShare = (k) => {
        const t = st8[k];
        if (t.phase === "done" || t.phase === "failed") return 1;
        const { pct } = phasePct(k);
        if (t.phase === "download") return 0.7 * pct / 100;
        if (t.phase === "installing") return 0.7 + 0.3 * pct / 100;
        return 0;
      };
      const secsLeft = (k) => {
        const t = st8[k];
        if (t.phase !== "download" || t.real == null || !t.first || t.real <= t.first.pct) return null;
        const per = (Date.now() - t.first.at) / 1000 / (t.real - t.first.pct); // seconds per percent so far
        const left = Math.round(per * (100 - t.real));
        return left > 0 && left < 3600 ? left : null;
      };
      const tick = () => {
        const k = current;
        const t = k && st8[k];
        const overall = Math.round(todo.reduce((sum, x) => sum + toolShare(x), 0) / todo.length * 100);
        fill.style.width = `${Math.max(3, overall)}%`;
        bar.setAttribute("aria-valuenow", String(overall));
        if (!t || t.phase === "done" || t.phase === "failed") return;
        const name = rows[k].label;
        const step = todo.length > 1 ? ` (${todo.indexOf(k) + 1} of ${todo.length})` : "";
        const { pct, est } = phasePct(k);
        // an estimate only once there's something to say: "Downloading…" reads better than "about 0%"
        const p = est && pct < 1 ? "…" : ` ${est ? "about " : ""}${Math.round(pct)}%`;
        bar.classList.toggle("indeterminate", t.phase !== "download" || t.real == null);
        if (t.phase === "download") {
          setRow(k, "working", `Downloading${p}`);
          progLabel.textContent = `Downloading ${name}${step}`;
          const left = secsLeft(k);
          progDetail.textContent = [t.sizes, left != null ? `about ${left < 60 ? `${left} s` : `${Math.ceil(left / 60)} min`} left` : ""].filter(Boolean).join(" · ") || `${overall}% overall`;
        } else if (t.phase === "installing") {
          setRow(k, "working", `Installing${p}`);
          progLabel.textContent = `Installing ${name}${step}`;
          progDetail.textContent = `${overall}% overall`;
        } else {
          setRow(k, "working", t.phase === "retry" ? "Repairing…" : "Starting…");
          progLabel.textContent = `${t.phase === "retry" ? "Repairing" : "Getting"} ${name}${step}`;
          progDetail.textContent = `${overall}% overall`;
        }
      };
      const setPhase = (k, phase) => {
        const t = st8[k];
        if (t.phase === phase) return;
        Object.assign(t, { phase, since: Date.now(), real: null, sizes: "", first: null });
      };
      prog.hidden = false;
      setPhase(todo[0], "start");
      tick();
      const ticker = setInterval(tick, 250);

      const unlisten = await listen("deps-install-progress", ({ payload: e }) => {
        const key = e?.tool;
        if (!rows[key] || !st8[key]) return;
        const pct = typeof e.percent === "number" ? e.percent : null;
        switch (e.phase) {
          case "start":
          case "retry":
            current = key;
            setPhase(key, e.phase);
            break;
          case "download":
            current = key;
            setPhase(key, "download");
            if (pct != null) {
              const t = st8[key];
              t.real = pct;
              if (!t.first) t.first = { pct, at: Date.now() };
              t.sizes = e.detail && e.detail !== `${Math.round(pct)}%` ? e.detail : "";
            }
            break;
          case "installing":
            current = key;
            setPhase(key, "installing");
            // the installer is what asks Windows for permission, and from a background program that prompt
            // can wait in the taskbar instead of popping up
            note.textContent = "Windows may ask for permission now. If nothing pops up, look for a flashing shield in the taskbar and choose Yes.";
            break;
          case "done":
            setPhase(key, "done");
            setRow(key, "ok", "Installed");
            note.textContent = "Windows may ask for permission while this runs.";
            { const nextKey = todo.find((k) => st8[k].phase === "waiting"); if (nextKey) { current = nextKey; setPhase(nextKey, "start"); } }
            break;
          case "failed":
            failed.add(key);
            setPhase(key, "failed");
            setRow(key, "failed", "Didn't install");
            { const nextKey = todo.find((k) => st8[k].phase === "waiting"); if (nextKey) { current = nextKey; setPhase(nextKey, "start"); } }
            break;
        }
        tick();
      }).catch(() => () => {});

      try {
        await invoke("install_stream_deps");
        const after = await check();
        if (after && after.streamlink && after.ffmpeg) {
          install.style.display = "none";
          note.textContent = "Installed. You're ready to watch.";
          primary.textContent = "Continue";
          primary.classList.remove("welcome-quiet");
        } else {
          install.textContent = "Try again";
          note.textContent = "Not everything installed. You can try again, or carry on and install later from the banner at the top.";
        }
        hooks.depsChanged?.();
      } catch (err) {
        install.textContent = "Try again";
        // where each tool stands now (one can install while the other fails), keeping the failed ones marked
        await check();
        for (const k of failed) setRow(k, "failed", "Didn't install");
        note.textContent = `Couldn't install: ${err}`;
      }
      unlisten();
      clearInterval(ticker);
      prog.hidden = true;
      install.disabled = false;
      primary.disabled = false;
      (install.style.display === "none" ? primary : install).focus({ preventScroll: true });
    });
  }

  // 2) accounts: both optional. a sign-in opens the browser; the card notices when it finishes
  async function signInStep(c) {
    heading(c, "Step 2 of 3", "Sign in",
      "Optional. Signing in brings your followed channels, chat and channel points. Watching works without it.");
    const list = el("div", "welcome-accounts");
    c.append(list);
    const rows = [];
    const account = (key, label, icon, api) => {
      if (!api) return;
      const row = el("div", `welcome-account welcome-account-${key}`);
      const logo = el("span", "welcome-account-logo"); logo.innerHTML = icon;
      const text = el("div", "welcome-account-text");
      const title = el("div", "welcome-account-title", label);
      const sub = el("div", "welcome-account-sub");
      text.append(title, sub);
      const go = button("welcome-secondary welcome-account-btn", "Sign in");
      go.addEventListener("click", () => {
        go.disabled = true;
        go.textContent = "Waiting for the browser…";
        try { api.login(); } catch { go.disabled = false; go.textContent = "Sign in"; }
        setTimeout(() => { if (!api.loggedIn()) { go.disabled = false; go.textContent = "Open again"; } }, 8000);
      });
      row.append(logo, text, go);
      list.append(row);
      rows.push({ row, sub, go, api, key });
    };
    account("twitch", "Twitch", ICON.twitch, hooks.twitch);
    if (hooks.kick?.available?.()) account("kick", "Kick", ICON.kick, hooks.kick);
    const refresh = () => {
      for (const r of rows) {
        const who = r.api.loggedIn();
        r.row.classList.toggle("ok", !!who);
        r.sub.textContent = who ? `Signed in as ${who}` : r.key === "twitch" ? "Follows, chat, points and drops" : "Follows and chat";
        r.go.style.display = who ? "none" : "";
        if (who && !r.row.querySelector(".welcome-account-check")) {
          const ck = el("span", "welcome-account-check"); ck.innerHTML = ICON.check; r.row.append(ck);
        }
      }
    };
    refresh();
    poll = setInterval(refresh, 600);
    footer(c, "Continue", next);
  }

  // 3) a theme, applied live: the app shows through the backdrop behind the card
  async function lookStep(c) {
    heading(c, "Step 3 of 3", "Pick a look", "You can fine-tune every color later in Settings › Appearance.");
    const grid = el("div", "welcome-themes");
    grid.setAttribute("role", "radiogroup");
    grid.setAttribute("aria-label", "Theme");
    const current = () => getSetting("theme");
    for (const p of THEME_PRESETS) {
      const b = button("welcome-theme", null);
      b.setAttribute("role", "radio");
      const sw = el("span", "welcome-theme-swatch");
      sw.style.setProperty("--bg", p.colors.bg);
      sw.style.setProperty("--surface", p.colors.surface);
      sw.style.setProperty("--raised", p.colors.raised);
      sw.style.setProperty("--text", p.colors.text);
      sw.style.setProperty("--accent", p.accent || "#9146ff");
      sw.append(el("i", "a"), el("i", "b"), el("i", "c"), el("i", "d"));
      b.append(sw, el("span", "welcome-theme-name", p.name));
      b.dataset.id = p.id;
      b.addEventListener("click", () => {
        setSetting("theme", p.id);
        for (const x of grid.children) {
          x.classList.toggle("on", x.dataset.id === p.id);
          x.setAttribute("aria-checked", String(x.dataset.id === p.id));
        }
      });
      grid.append(b);
    }
    for (const x of grid.children) {
      x.classList.toggle("on", x.dataset.id === current());
      x.setAttribute("aria-checked", String(x.dataset.id === current()));
    }
    c.append(grid);
    footer(c, "Continue", next);
  }

  // 4) the end of setup: the tour, or straight in
  async function tourStep(c) {
    c.classList.add("welcome-card-final");
    c.append(el("div", "welcome-eyebrow", "All set"),
      el("h2", "welcome-title", "Want a quick look around?"),
      el("p", "welcome-text", "Seven stops, under a minute. It shows where everything lives."));
    const foot = el("div", "welcome-card-foot");
    const no = button("welcome-ghost", "Not now");
    const yes = button("welcome-primary", "Show me around");
    foot.append(no, yes);
    c.append(foot);
    no.addEventListener("click", () => finish());
    yes.addEventListener("click", () => { finish(); setTimeout(() => startTour(), still ? 0 : 420); });
  }

  show(0, 1);
}

// ---- the spotlight tour: the app dims, one part at a time lights up with a note beside it ----

const TOUR = [
  { target: ["#channels-sidebar"], title: "Your channels",
    text: "Channels you follow, live ones first. A channel's bell sets live alerts and adds it to Favorites. The arrow at the top shrinks this to avatars." },
  { target: ["#home-tab", "#browse-tab"], title: "Find something to watch",
    text: "Home picks live channels for you. Browse has every category and the top streams." },
  { target: ["#channel-input", "#watch-btn"], title: "Go straight to a channel",
    text: "Type a name and press Enter. Press Ctrl+K anywhere to search channels, pages and settings in one box." },
  { target: ["#multiview-tab"], title: "MultiView",
    text: "Watch several streams side by side. Click a tile to hear it, or turn on multi-audio." },
  { target: ["#drops-tab"], title: "Drops",
    text: "Your Twitch Drops progress and campaigns. Finished drops are claimed for you." },
  { target: ["#platform-toggle"], title: "Twitch or Kick",
    text: "Switch which platform Home, Browse and search show. A stream you're watching keeps playing." },
  { target: ["#settings-open-btn"], title: "Settings",
    text: "Themes, playback, chat and more. You can replay this welcome from Settings › App." },
];

let tourLayer = null;

function unionRect(selectors) {
  let r = null;
  for (const s of selectors) {
    const e = document.querySelector(s);
    if (!e) continue;
    const b = e.getBoundingClientRect();
    if (!b.width || !b.height || getComputedStyle(e).visibility === "hidden") continue;
    r = r ? { left: Math.min(r.left, b.left), top: Math.min(r.top, b.top), right: Math.max(r.right, b.right), bottom: Math.max(r.bottom, b.bottom) }
      : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  }
  return r;
}

export function startTour() {
  if (tourLayer) return;
  const still = calm();
  const stops = TOUR.filter((s) => unionRect(s.target));
  if (!stops.length) return;

  tourLayer = el("div", "tour" + (still ? " welcome-still" : ""));
  tourLayer.setAttribute("role", "dialog");
  tourLayer.setAttribute("aria-modal", "true");
  tourLayer.setAttribute("aria-label", "Tour of Mosaic");
  const hole = el("div", "tour-hole");
  const card = el("div", "tour-card");
  card.setAttribute("aria-live", "polite");
  const count = el("div", "tour-count");
  const title = el("h3", "tour-title");
  const text = el("p", "tour-text");
  const foot = el("div", "tour-foot");
  const skip = button("tour-skip", "End tour");
  const back = button("welcome-ghost", "Back");
  const nextBtn = button("welcome-primary", "Next");
  const nav = el("div", "tour-nav");
  nav.append(back, nextBtn);
  foot.append(skip, nav);
  card.append(count, title, text, foot);
  tourLayer.append(hole, card);
  document.body.append(tourLayer);

  let i = 0;
  const place = () => {
    const s = stops[i];
    const r = unionRect(s.target);
    if (!r) return;
    const pad = 8;
    const box = { left: r.left - pad, top: r.top - pad, width: r.right - r.left + pad * 2, height: r.bottom - r.top + pad * 2 };
    Object.assign(hole.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    // the note goes below the spot if there's room, else right, left, above; kept inside the window
    const vw = window.innerWidth, vh = window.innerHeight, m = 16, gap = 14;
    const cw = card.offsetWidth, ch = card.offsetHeight;
    const clampX = (x) => Math.max(m, Math.min(vw - cw - m, x));
    const clampY = (y) => Math.max(m, Math.min(vh - ch - m, y));
    let x, y, side;
    if (box.top + box.height + gap + ch + m <= vh && box.height < vh * 0.6) { side = "below"; x = clampX(box.left); y = box.top + box.height + gap; }
    else if (box.left + box.width + gap + cw + m <= vw) { side = "right"; x = box.left + box.width + gap; y = clampY(box.top + 40); }
    else if (box.left - gap - cw >= m) { side = "left"; x = box.left - gap - cw; y = clampY(box.top + 40); }
    else { side = "above"; x = clampX(box.left); y = Math.max(m, box.top - gap - ch); }
    card.dataset.side = side;
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
  };
  const render = () => {
    const s = stops[i];
    count.textContent = `${i + 1} of ${stops.length}`;
    title.textContent = s.title;
    text.textContent = s.text;
    back.style.visibility = i === 0 ? "hidden" : "";
    nextBtn.textContent = i === stops.length - 1 ? "Done" : "Next";
    card.classList.remove("tour-card-in");
    void card.offsetWidth; // restart the note's entrance
    card.classList.add("tour-card-in");
    place();
    nextBtn.focus({ preventScroll: true });
  };
  const end = () => {
    if (!tourLayer) return;
    window.removeEventListener("resize", place);
    window.removeEventListener("keydown", onKey, true);
    popEscape();
    const t = tourLayer;
    tourLayer = null;
    t.classList.add("tour-leaving");
    setTimeout(() => t.remove(), still ? 0 : 360);
  };
  const go = (d) => {
    const n = i + d;
    if (n < 0) return;
    if (n >= stops.length) { end(); return; }
    i = n;
    render();
  };
  const onKey = (e) => {
    if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
  };
  nextBtn.addEventListener("click", () => go(1));
  back.addEventListener("click", () => go(-1));
  skip.addEventListener("click", end);
  window.addEventListener("resize", place);
  window.addEventListener("keydown", onKey, true);
  const popEscape = pushEscape(end);
  requestAnimationFrame(() => { tourLayer?.classList.add("tour-on"); render(); });
}
