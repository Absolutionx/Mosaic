// Welcome: the first start after installing Mosaic. A short logo reveal, then four setup cards (sign in, pick
// a look, a few choices, and Streamlink and FFmpeg as an optional backup), and then the tour's menu (tour.js). Skip leaves at any point,
// Esc too.
//
// Shown once, to new installs only: nothing saved yet (no settings, no lastSeenVersion from What's new).
// Settings › App › Welcome tour and the command palette open the tour's menu, which can run this again.
// Everything it changes is a normal setting or the usual sign-in, so skipping part way leaves nothing half done.

import { invoke } from "@tauri-apps/api/core";
import { installHint } from "./stream-tools.js";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getSetting, setSetting } from "./settings.js";
import { THEME_PRESETS } from "./themes.js";
import { pushEscape } from "./escape-stack.js";
import { accountLinked, checkAccountLinked } from "./pin-auth.js";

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
  link: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2"/></svg>',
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

// the tour's menu (tour.js, loaded the first time it's asked for)
export async function openTourMenu({ fresh = false } = {}) {
  const { openTour } = await import("./tour.js");
  openTour({ fresh, onSetup: () => openWelcome({ replay: true }) });
}

// opens the welcome. replay: from the tour's menu (the setup cards then just show where you stand)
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
  const start = button("welcome-primary welcome-start", replay ? "Start" : "Get started");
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

  // with the built-in loader nothing has to be installed: the tools are offered at the end, as a backup
  const builtin = !!getSetting("builtinLoader");
  const steps = builtin ? [signInStep, lookStep, choicesStep, streamsStep] : [streamsStep, signInStep, lookStep, choicesStep];
  const stepName = () => `Step ${index + 1} of ${steps.length}`;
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
    const progress = el("div", "welcome-progress");
    for (let n = 0; n < steps.length; n++) progress.append(el("span", n < i ? "done" : n === i ? "on" : ""));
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
    if (!back || index === 0) b.style.visibility = "hidden";
    const p = button("welcome-primary", primaryText);
    p.addEventListener("click", onPrimary);
    foot.append(b, p);
    cardEl.append(foot);
    return p;
  };
  const next = () => {
    if (index < steps.length - 1) { show(index + 1, 1); return; }
    finish();
    setTimeout(() => openTourMenu({ fresh: true }), still ? 0 : 420);
  };
  const nextText = () => (index < steps.length - 1 ? "Continue" : "Finish");
  const heading = (cardEl, eyebrow, title, text) => {
    cardEl.append(el("div", "welcome-eyebrow", eyebrow), el("h2", "welcome-title", title), el("p", "welcome-text", text));
  };

  // Streamlink and FFmpeg: with the built-in loader off, what plays streams (and keeps the ads out). with it on, an
  // optional backup. install them here if they're missing
  async function streamsStep(c) {
    const hint = installHint();
    const allSet = builtin ? "Your backup is ready." : "You're ready to watch.";
    if (builtin) heading(c, stepName(), "Add a backup",
      "Optional. Mosaic plays streams by itself. If one ever won't play, it can use two free tools instead: Streamlink and FFmpeg.");
    else heading(c, stepName(), "Get streams playing",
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
    const primary = footer(c, nextText(), next);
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
        note.textContent = hint || (builtin ? "Couldn't check right now. You can carry on without them." : "Couldn't check right now. Mosaic will offer to install them when you start a stream.");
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
      // Install is the main button when streams need it; carrying on without it is the quiet one
      if (!builtin) {
        primary.textContent = "Skip for now";
        primary.classList.add("welcome-quiet");
        install.classList.add("welcome-primary-like");
      }
    } else if (ok) {
      note.textContent = allSet;
    }

    install.addEventListener("click", async () => {
      const st = await check();
      if (hint) {
        if (ok) {
          install.style.display = "none";
          note.textContent = allSet;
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
          note.textContent = `Installed. ${allSet}`;
          primary.textContent = nextText();
          primary.classList.remove("welcome-quiet");
        } else {
          install.textContent = "Try again";
          note.textContent = builtin ? "Not everything installed. You can try again, or carry on without them."
            : "Not everything installed. You can try again, or carry on and install later from the banner at the top.";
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

  // accounts: both optional. a sign-in opens the browser; the card notices when it finishes
  async function signInStep(c) {
    heading(c, stepName(), "Sign in",
      "Optional. Signing in brings your followed channels and chat. Watching works without it.");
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
    // the second half of signing in to Twitch, easy to miss otherwise: shown once the first is done
    const linkRow = el("div", "welcome-account welcome-account-link");
    linkRow.hidden = true;
    const linkLogo = el("span", "welcome-account-logo"); linkLogo.innerHTML = ICON.link;
    const linkText = el("div", "welcome-account-text");
    linkText.append(el("div", "welcome-account-title", "One more step: link your account"),
      el("div", "welcome-account-sub", "For drops, channel points and recommendations. Twitch asks for it separately."));
    const linkBtn = button("welcome-secondary welcome-primary-like welcome-account-btn", "Link account");
    linkBtn.addEventListener("click", () => hooks.link?.());
    linkRow.append(linkLogo, linkText, linkBtn);
    rows.find((r) => r.key === "twitch")?.row.after(linkRow);
    checkAccountLinked();
    const refreshLink = () => {
      const isLinked = accountLinked();
      linkRow.hidden = !hooks.twitch?.loggedIn() || isLinked === null;
      if (linkRow.hidden || linkRow.classList.contains("ok") === !!isLinked) return;
      linkRow.classList.toggle("ok", !!isLinked);
      linkRow.querySelector(".welcome-account-title").textContent = isLinked ? "Account linked" : "One more step: link your account";
      linkRow.querySelector(".welcome-account-sub").textContent = isLinked ? "Drops, channel points and recommendations" : "For drops, channel points and recommendations. Twitch asks for it separately.";
      linkBtn.style.display = isLinked ? "none" : "";
      linkRow.querySelector(".welcome-account-check")?.remove();
      if (isLinked) { const ck = el("span", "welcome-account-check"); ck.innerHTML = ICON.check; linkRow.append(ck); }
    };
    const refresh = () => {
      refreshLink();
      for (const r of rows) {
        const who = r.api.loggedIn();
        r.row.classList.toggle("ok", !!who);
        r.sub.textContent = who ? `Signed in as ${who}` : "Follows and chat";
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

  // a theme, applied live: the app shows through the backdrop behind the card
  async function lookStep(c) {
    heading(c, stepName(), "Pick a look", "You can fine-tune every color later in Settings › Appearance.");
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

  // the few settings people change first, already on what most want. each applies as you click it
  async function choicesStep(c) {
    heading(c, stepName(), "Set it up your way", "Everything here, and a lot more, is in Settings whenever you change your mind.");
    const CHOICES = [
      { id: "startTab", title: "When Mosaic opens, show", options: [["home", "Home"], ["browse", "Browse"], ["videos", "Videos"]] },
      { id: "leavePlayer", title: "When you leave a stream for another page", options: [["mini", "Mini player"], ["keep", "Sound only"], ["stop", "Stop it"]] },
      { id: "notifyGoLive", title: "Alert you when a channel with its bell on goes live", options: [[true, "Yes"], [false, "No"]] },
    ];
    const list = el("div", "welcome-choices");
    for (const ch of CHOICES) {
      const row = el("div", "welcome-choice");
      const label = el("div", "welcome-choice-title", ch.title);
      label.id = `welcome-choice-${ch.id}`;
      const group = el("div", "welcome-choice-options");
      group.setAttribute("role", "radiogroup");
      group.setAttribute("aria-labelledby", label.id);
      const mark = () => {
        for (const b of group.children) {
          const on = b.dataset.value === String(getSetting(ch.id));
          b.classList.toggle("on", on);
          b.setAttribute("aria-checked", String(on));
        }
      };
      for (const [value, text] of ch.options) {
        const b = button("welcome-choice-option", text);
        b.setAttribute("role", "radio");
        b.dataset.value = String(value);
        b.addEventListener("click", () => { setSetting(ch.id, value); mark(); });
        group.append(b);
      }
      mark();
      row.append(label, group);
      list.append(row);
    }
    c.append(list);
    footer(c, nextText(), next);
  }

  show(0, 1);
}
