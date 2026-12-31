// The tour: short chapters you pick from a menu (or run in one go). A stop either lights up a part of the app
// with a note beside it, or plays a small scene, for the things that aren't on screen on a first start: the
// player, chat and MultiView; its tips say how to do each thing: [keys, or the name of something to click or do,
// what happens]. Opened at the end of the welcome (welcome.js), from Settings › App › Welcome tour
// and from the command palette; loaded only then.
//
// The scenes are little drawings of the app, not the app: nothing is played, opened or changed.

import { getSetting } from "./settings.js";
import { pushEscape } from "./escape-stack.js";

const SEEN_KEY = "tourSeen"; // the chapters you've finished, for the ticks in the menu
const readSeen = () => { try { const a = JSON.parse(localStorage.getItem(SEEN_KEY) || "[]"); return new Set(Array.isArray(a) ? a : []); } catch { return new Set(); } };
const markSeen = (id) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify([...readSeen().add(id)])); } catch { /* ignore */ } };

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const button = (cls, text) => { const b = el("button", cls, text); b.type = "button"; return b; };
const icon = (d) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const calm = () => !!getSetting("reduceMotion") || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// ---- the scenes ----
// Each fills the stage with its drawing (html) and lists how long each step lasts (steps, ms). The stage's
// data-step counts through them, over and over, and styles.css moves things to match. rest: the step to stand
// still on with Reduce motion.
const CURSOR = '<svg class="ts-cursor" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l13.5 8.2-6 1.3-3.2 5.6z" fill="#fff" stroke="#0b0d12" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>';
const picture = (n = 1) => `<span class="ts-pic ts-pic-${n}"><i></i><b></b></span>`;
const line = (who, color, text, cls = "") => `<div class="ts-line ${cls}"><b style="color:${color}">${who}</b> ${text}</div>`;
const BLUE = "#7fb5ff", GREEN = "#86d9a8", GOLD = "#e8c07a", ROSE = "#f0a0b4";

const SCENES = {
  rewind: {
    steps: [1300, 1000, 1700, 1500, 1000, 1400], rest: 2,
    html: `<div class="ts-player">${picture(1)}
      <div class="ts-over"><b>nightowl</b><span>Late night speedruns</span></div>
      <div class="ts-controls"><span class="ts-ico">${PLAY}</span><span class="ts-seek"><i></i><em></em></span><span class="ts-behind">-24:10</span><span class="ts-live">Live</span></div>
      <div class="ts-press"><kbd>←</kbd><kbd>←</kbd></div>
    </div>${CURSOR}`,
  },
  room: {
    steps: [1700, 2300, 2500], rest: 1,
    html: `<div class="ts-app"><div class="ts-app-top"><i></i><i></i><i></i></div><div class="ts-app-side"><i></i><i></i><i></i><i></i></div>
      <div class="ts-app-page"><i></i><i></i><i></i><i></i><i></i><i></i></div><div class="ts-app-chat"><i></i><i></i><i></i><i></i><i></i></div>
      <div class="ts-app-video">${picture(1)}</div></div>
      <div class="ts-caption"><span>Normal</span><span>Theater mode</span><span>Mini player</span></div>`,
  },
  keys: {
    steps: [1100, 1100, 1100, 1100, 1100, 1100, 1100, 1100], rest: 8,
    html: `<div class="ts-keys">${[
      [["Space"], "Play or pause"], [["←", "→"], "Seek"], [["J", "L"], "Skip 10 seconds"], [["M"], "Mute"],
      [["F"], "Fullscreen"], [["T"], "Theater mode"], [["Ctrl", "K"], "Search"], [["?"], "Every shortcut"],
    ].map(([k, t]) => `<div class="ts-key"><span>${k.map((x) => `<kbd>${x}</kbd>`).join("")}</span>${t}</div>`).join("")}</div>`,
  },
  emotes: {
    steps: [900, 900, 2000, 1800], rest: 2,
    html: `<div class="ts-chat"><div class="ts-lines">${line("tide", BLUE, "what a run")}${line("ember", ROSE, "new best split")}${line("juno", GOLD, "he is flying")}${line("tide", BLUE, "two minutes ahead")}${line("pixelpaws", BLUE, "that jump was perfect")}${line("mossy", GREEN, "no way he makes the next one")}${line("juno", GOLD, "he always makes it")}${line("you", "#eef1f6", "😺", "ts-sent")}</div>
      <div class="ts-suggest"><span class="on"><u>😺</u>hypeCat</span><span><u>🎉</u>hypeParty</span><span><u>🔥</u>hypeFire</span></div>
      <div class="ts-box"><span class="ts-typed"><i>h</i><i>y</i><i>p</i></span><span class="ts-hint">Send a message</span><kbd class="ts-tabkey">Tab</kbd></div></div>`,
  },
  mentions: {
    steps: [1200, 1400, 1500, 900, 2600], rest: 4,
    html: `<div class="ts-chat"><div class="ts-chat-head">Chat<span class="ts-at">@<b>1</b></span></div>
      <div class="ts-lines ts-scroll">${line("mossy", GREEN, "first time here, hi")}${line("juno", GOLD, "welcome!")}${line("pixelpaws", BLUE, "<mark>@you</mark> are you watching the race later?", "ts-hit")}${line("mossy", GREEN, "what game is next")}${line("ember", ROSE, "the long one")}${line("juno", GOLD, "finally")}${line("tide", BLUE, "I brought snacks")}${line("ember", ROSE, "share please")}${line("mossy", GREEN, "same")}</div>
      <div class="ts-list"><div>Mentions<small>Clear all</small></div><p><b>pixelpaws</b><small>2m</small><br>@you are you watching the race later?</p></div></div>${CURSOR}`,
  },
  person: {
    steps: [1300, 900, 2800], rest: 2,
    html: `<div class="ts-chat"><div class="ts-lines">${line("juno", GOLD, "good evening everyone")}${line("pixelpaws", BLUE, "made it just in time", "ts-pick")}${line("ember", ROSE, "hey pixel")}${line("mossy", GREEN, "chat is quick tonight")}</div>
      <div class="ts-person"><span class="ts-face"></span><div><b>pixelpaws</b><small>On Twitch since 2019</small></div><div class="ts-person-lines"><i></i><i></i><i></i></div></div></div>${CURSOR}`,
  },
  pick: {
    steps: [900, 900, 900, 900, 2500], rest: 4,
    html: `<div class="ts-picks">${["nightowl", "pixelpaws", "mossy", "juno", "ember", "tide"].map((n, i) => `<div class="ts-pickcard">${picture(i % 4 + 1)}<em></em><span>${n}</span></div>`).join("")}<div class="ts-watch">Watch 3 streams</div></div>
      <div class="ts-mv"><div>${picture(2)}</div><div>${picture(1)}</div><div>${picture(4)}</div></div>${CURSOR}`,
  },
  dock: {
    steps: [1300, 1700, 900, 1500, 1500], rest: 1,
    html: `<div class="ts-mv ts-mv-live"><div>${picture(2)}</div><div>${picture(1)}</div><div>${picture(4)}</div><span class="ts-handle"></span></div>
      <div class="ts-dock"><span><i style="background:${BLUE}"></i>pixelpaws<u><s></s></u></span><span><i style="background:${GOLD}"></i>nightowl</span><span><i style="background:${GREEN}"></i>juno</span></div>${CURSOR}`,
  },
  drops: {
    steps: [700, 2300, 900, 2300], rest: 3,
    html: `<div class="ts-drops"><div class="ts-drop-head"><span class="ts-box-art"></span><div><b>Skyline Drift</b><small>Winter drops, ends in 3 days</small></div></div>
      <div class="ts-drop"><span class="ts-reward"></span><div><b>Frosted wheels</b><span class="ts-bar"><i></i></span><small class="ts-a">Watching counts down the time left</small><small class="ts-b">Claimed</small></div><span class="ts-tick">${icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>')}</span></div></div>`,
  },
  link: {
    steps: [2000, 1600, 2000], rest: 0,
    html: `<div class="ts-drops"><div class="ts-drop-head"><span class="ts-box-art"></span><div><b>Skyline Drift</b><small>Winter drops, ends in 3 days</small></div></div>
      <div class="ts-unlinked">Your Skyline Drift account isn't linked, so these rewards can't be claimed yet.<span>Link game account</span></div></div>${CURSOR}`,
  },
  looks: {
    steps: [1500, 1500, 1500, 1500], rest: 1,
    html: `<div class="ts-app ts-looks"><div class="ts-app-top"><i></i><i></i><i></i></div><div class="ts-app-side"><i></i><i></i><i></i><i></i></div>
      <div class="ts-app-chat"><i></i><i></i><i></i><i></i><i></i></div><div class="ts-app-video">${picture(1)}</div></div>`,
  },
};

// ---- the chapters ----
const CHAPTERS = [
  { id: "find", title: "Finding streams", sub: "Channels, tabs, search", icon: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/>', stops: [
    { target: ["#channels-sidebar"], title: "Your channels",
      text: "The channels you follow, live ones first. Hover one for a preview, or right-click it to add it to Favorites, set up alerts or see its past broadcasts." },
    { target: ["#home-tab", "#browse-tab", "#videos-tab"], title: "Home, Browse and Videos",
      text: "Home has your live channels and picks for you. Browse has every category. Videos lists new past broadcasts from the channels you follow." },
    { target: ["#channel-input", "#watch-btn"], fallback: ["#header-search-btn"], title: "Go straight to a channel",
      text: "Type a name or paste a link and press Enter. Ctrl+K opens a search for channels, pages and settings from anywhere." },
    { target: ["#platform-toggle"], fallback: ["#login-btn", "#kick-login-btn"], title: "Twitch or Kick",
      text: "Switches what Home, Browse and search show. A stream you're watching keeps playing." },
  ] },
  { id: "watch", title: "Watching", sub: "Rewind, layouts, keys", icon: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m10.5 9.5 4 2.5-4 2.5z"/>', stops: [
    { scene: "rewind", title: "Rewind a live stream",
      text: "Missed something? Go back without leaving the stream. When the channel saves its broadcasts you can go all the way to the start, and chat replays from that moment.",
      tips: [
        [["←", "→"], "Back or forward 5 seconds. Hold Shift for 10."],
        [["J", "L"], "Back or forward 10 seconds."],
        ["Seek bar", "Click or drag to any point."],
        [["Space", "K"], "Pause and play."],
        ["Live", "Return to what's happening now."],
      ] },
    { scene: "room", title: "More room, or less",
      text: "Give the video the whole window, or keep it going in a corner while you look for something else.",
      tips: [
        [["T"], "Theater mode: the video and chat fill the window."],
        [["F"], "Fullscreen, just the video."],
        [["F11"], "Fullscreen for all of Mosaic, with chat and the sidebar."],
        ["Mini player", "Opens by itself when you go to another page. Drag it anywhere, or shrink it to a bar."],
        ["Scroll down", "Under the player is the channel's About."],
      ] },
    { scene: "keys", title: "Worth remembering",
      text: "These work whenever something is playing. Single keys are ignored while you're typing, so chat is safe.",
      tips: [
        [["Alt", "+", "X"], "Clip the stream."],
        [["B"], "Bookmark a moment in a past broadcast."],
        [["<", ">"], "Slow down or speed up a past broadcast."],
        [["Ctrl", "+", ","], "Open Settings."],
        [["?"], "The full list, any time."],
      ] },
  ] },
  { id: "chat", title: "Chat", sub: "Emotes, mentions, people", icon: '<path d="M4 5.5h16v10.5H10l-4.5 3.5V16H4z"/>', stops: [
    { scene: "emotes", title: "Emotes as you type",
      text: "Type the start of an emote's name and press Tab to see what matches. No colon needed. Twitch, 7TV, BetterTTV and FrankerFaceZ emotes are all in there.",
      tips: [
        [["Tab"], "After two or more letters: show matching emotes."],
        [["↑", "↓"], "Move through the list."],
        [["Tab", "Enter"], "Put the chosen one in your message."],
        [[":"], "A colon and two letters opens the list without Tab. You can turn that off in Settings › Chat."],
        [["@"], "Start a name with @ to pick a person."],
      ] },
    { scene: "mentions", title: "Never miss a mention",
      text: "When someone writes your name, the @ button at the top of chat counts it, even once the message has scrolled away.",
      tips: [
        ["@ button", "Opens the list of your mentions in this channel."],
        ["Click one", "Chat jumps to that message."],
        ["Clear", "Take one off with its ×, or all of them at once."],
        ["More", "Settings › Chat can highlight other words too, and play a sound."],
      ] },
    { scene: "person", title: "See who's talking",
      text: "Every name in chat opens a card about that person.",
      tips: [
        ["Click a name", "When their account was made, their badges and their latest messages here."],
        ["Private note", "Write something to remember them by. Only you see it."],
        ["Moderators", "Time out, ban or delete from the same card."],
      ] },
  ] },
  { id: "multi", title: "MultiView", sub: "Several streams at once", icon: '<rect x="3" y="4" width="11" height="16" rx="2"/><rect x="16.5" y="4" width="4.5" height="7" rx="1.5"/><rect x="16.5" y="13" width="4.5" height="7" rx="1.5"/>', stops: [
    { target: ["#multiview-tab"], fallback: ["#nav-more-btn"], title: "MultiView", text: "Watch several streams together, from Twitch, Kick or both. It lives here." },
    { scene: "pick", title: "Pick your streams",
      text: "Open MultiView and choose from the live channels you follow. Several at once is fine.",
      tips: [
        ["Click", "Pick a stream. The numbers show the order."],
        ["First pick", "Becomes the main stream, the big one."],
        ["Watch", "Opens them all together."],
        ["Add", "Type any channel's name to add it, on Twitch or Kick."],
      ] },
    { scene: "dock", title: "Everything's on the bar",
      text: "Move the mouse and a bar shows at the top, with every stream on it.",
      tips: [
        ["Click a stream", "Hear it, and see its chat."],
        ["Hover it", "Its volume, title and viewers."],
        ["Drag", "The edge of the main stream resizes it. Drag one stream onto another to swap them."],
        [["M"], "Mute. Space, J, L and the arrows work here too."],
        [["Esc", "Esc"], "Twice to close MultiView."],
      ] },
  ] },
  { id: "drops", title: "Drops and points", sub: "Rewards while you watch", icon: '<path d="M4 11h16v9H4z"/><path d="M3 7h18v4H3z"/><path d="M12 7v13"/><path d="M12 7C9 7 7 6 7 4.5S9.5 2.5 12 7c2.5-4.5 5-4 5-2.5S15 7 12 7z"/>', stops: [
    { target: ["#drops-tab"], fallback: ["#nav-more-btn"], title: "Drops", text: "Your progress and every campaign running now. Drops and channel points need your account linked: Settings › Twitch account." },
    { scene: "drops", title: "Claimed for you",
      text: "Watch any stream with drops for that game and the time counts by itself.",
      tips: [
        ["Drops", "Claimed the moment they're ready, with a notification."],
        ["Points", "The channel points bonus is claimed while you watch."],
        ["Stream ends", "Mosaic offers another one with the same drops."],
        ["Your choice", "Each of these can be turned off in Settings › Twitch account."],
      ] },
    { scene: "link", title: "If something's missing",
      text: "Some games only hand over rewards once your game account is linked to Twitch.",
      tips: [
        ["Red note", "Means the account for that game isn't linked yet."],
        ["Link game account", "Opens the game's own page to connect it."],
        ["Then", "Come back and claim, or let Mosaic do it."],
      ] },
  ] },
  { id: "yours", title: "Make it yours", sub: "Themes and settings", icon: '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.3 0 1.8-.9 1.4-1.9-.5-1.3.2-2.4 1.6-2.4h2a3.5 3.5 0 0 0 3.5-3.6c-.2-5-4-9.1-8.5-9.1z"/><circle cx="8" cy="11" r=".9"/><circle cx="11.5" cy="7.8" r=".9"/><circle cx="15.7" cy="9.8" r=".9"/>', stops: [
    { scene: "looks", title: "Your colors",
      text: "Everything about how Mosaic looks is in Settings › Appearance.",
      tips: [
        ["Themes", "One click changes the whole app."],
        ["Card size", "Bigger or smaller stream cards."],
        ["Customize", "Customize parts lets you click any part of the app to recolor or hide it."],
        ["Saved looks", "Keep a few and switch between them."],
      ] },
    { target: ["#settings-open-btn"], fallback: ["#login-btn", "#kick-login-btn"], title: "Settings",
      text: "Search at the top finds any setting by name. This tour is under App, whenever you want it again." },
  ] },
];

let layer = null;

function unionRect(selectors) {
  let r = null;
  for (const s of selectors || []) {
    const e = document.querySelector(s);
    if (!e) continue;
    const b = e.getBoundingClientRect();
    if (!b.width || !b.height || getComputedStyle(e).visibility === "hidden") continue;
    r = r ? { left: Math.min(r.left, b.left), top: Math.min(r.top, b.top), right: Math.max(r.right, b.right), bottom: Math.max(r.bottom, b.bottom) }
      : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  }
  return r;
}
const spotOf = (s) => unionRect(s.target) || unionRect(s.fallback);
// a tab that's turned off or a header that's hidden (theater mode) has nothing to light up: that stop is left out
const usable = (s) => !!s.scene || !!spotOf(s);

// fresh: straight after the first setup, which changes the menu's words
// onSetup: runs the welcome's setup again (the menu's link)
export function openTour({ fresh = false, onSetup = null } = {}) {
  if (layer) return;
  const still = calm();
  layer = el("div", "tour" + (still ? " welcome-still" : ""));
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-modal", "true");
  layer.setAttribute("aria-label", "Tour of Mosaic");
  const shade = el("div", "tour-shade");
  const hole = el("div", "tour-hole");
  const card = el("div", "tour-card");
  layer.append(shade, hole, card);
  document.body.append(layer);

  let run = null;       // { queue: [chapters], c, i } while stops are showing; null on the menu
  let sceneTimer = null;
  const before = document.activeElement;

  const enter = () => {
    card.classList.remove("tour-card-in");
    void card.offsetWidth; // restart the entrance
    card.classList.add("tour-card-in");
  };

  // ---- the menu ----
  const showMenu = () => {
    run = null;
    clearTimeout(sceneTimer);
    layer.dataset.mode = "menu";
    card.removeAttribute("style");
    const seen = readSeen();
    const left = CHAPTERS.filter((c) => !seen.has(c.id));
    const again = seen.size > 0;
    card.replaceChildren();
    card.append(el("h2", "tour-menu-title", fresh && !again ? "You're all set" : left.length ? "What would you like to see?" : "That's everything"));
    card.append(el("p", "tour-text", fresh && !again ? "Have a look around, or jump straight in. Each part takes under a minute."
      : left.length ? "Each part takes under a minute." : "You can come back to any part of it."));
    const grid = el("div", "tour-chapters");
    for (const c of CHAPTERS) {
      const b = button("tour-chapter" + (seen.has(c.id) ? " seen" : ""));
      const ic = el("span", "tour-chapter-icon"); ic.innerHTML = icon(c.icon);
      const words = el("span", "tour-chapter-words");
      words.append(el("b", null, c.title), el("small", null, c.sub));
      b.append(ic, words);
      if (seen.has(c.id)) { const t = el("span", "tour-chapter-tick"); t.innerHTML = icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>'); t.title = "Seen"; b.append(t); }
      b.addEventListener("click", () => start([c]));
      grid.append(b);
    }
    card.append(grid);
    const foot = el("div", "tour-foot");
    if (onSetup && !fresh) {
      const s = button("tour-skip", "Run the setup again");
      s.addEventListener("click", () => { end(); onSetup(); });
      foot.append(s);
    }
    const nav = el("div", "tour-nav");
    // the main button runs what's left; with every part seen, it's Done instead
    const close = button(left.length ? "welcome-ghost" : "welcome-primary", !left.length ? "Done" : fresh ? "Start watching" : "Close");
    close.addEventListener("click", end);
    const all = button(left.length ? "welcome-primary" : "welcome-ghost", !again ? "Show me everything" : left.length ? "Show me the rest" : "Watch it all again");
    all.addEventListener("click", () => start(left.length ? left : CHAPTERS));
    nav.append(...(left.length ? [close, all] : [all, close]));
    foot.append(nav);
    card.append(foot);
    enter();
    (left.length ? all : close).focus({ preventScroll: true });
  };

  // ---- the stops ----
  const stopsOf = (c) => c.stops.filter(usable);
  const start = (chapters) => {
    const queue = chapters.filter((c) => stopsOf(c).length);
    if (!queue.length) return;
    run = { queue, c: 0, i: 0 };
    render();
  };
  const go = (d) => {
    if (!run) return;
    let { c, i } = run;
    i += d;
    if (i < 0) {
      if (c === 0) { showMenu(); return; }
      c -= 1;
      i = stopsOf(run.queue[c]).length - 1;
    } else if (i >= stopsOf(run.queue[c]).length) {
      markSeen(run.queue[c].id);
      if (c === run.queue.length - 1) { showMenu(); return; }
      c += 1;
      i = 0;
    }
    Object.assign(run, { c, i });
    render();
  };

  const playScene = (stage, scene) => {
    clearTimeout(sceneTimer);
    if (still) { stage.dataset.step = String(scene.rest); return; }
    let n = 0;
    const tick = () => {
      stage.dataset.step = String(n);
      sceneTimer = setTimeout(() => { n = (n + 1) % scene.steps.length; tick(); }, scene.steps[n]);
    };
    tick();
  };

  const place = () => {
    if (!run || layer?.dataset.mode !== "spot") return;
    const r = spotOf(stopsOf(run.queue[run.c])[run.i] || {});
    if (!r) return;
    const pad = 8;
    const box = { left: r.left - pad, top: r.top - pad, width: r.right - r.left + pad * 2, height: r.bottom - r.top + pad * 2 };
    Object.assign(hole.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    // the note goes below the spot if there's room, else right, left, above; kept inside the window
    const vw = window.innerWidth, vh = window.innerHeight, m = 16, gap = 14;
    const cw = card.offsetWidth, ch = card.offsetHeight;
    const clampX = (x) => Math.max(m, Math.min(vw - cw - m, x));
    const clampY = (y) => Math.max(m, Math.min(vh - ch - m, y));
    let x, y;
    if (box.top + box.height + gap + ch + m <= vh && box.height < vh * 0.6) { x = clampX(box.left); y = box.top + box.height + gap; }
    else if (box.left + box.width + gap + cw + m <= vw) { x = box.left + box.width + gap; y = clampY(box.top + 40); }
    else if (box.left - gap - cw >= m) { x = box.left - gap - cw; y = clampY(box.top + 40); }
    else { x = clampX(box.left); y = Math.max(m, box.top - gap - ch); }
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
  };

  const render = () => {
    clearTimeout(sceneTimer);
    const chapter = run.queue[run.c];
    const stops = stopsOf(chapter);
    run.i = Math.min(run.i, stops.length - 1); // the window can get narrower part way
    const s = stops[run.i];
    const lastStop = run.i === stops.length - 1;
    const nextChapter = run.queue[run.c + 1];
    layer.dataset.mode = s.scene ? "scene" : "spot";
    card.replaceChildren();
    if (s.scene) {
      card.removeAttribute("style");
      const stage = el("div", `tour-stage tour-stage-${s.scene}`);
      stage.setAttribute("aria-hidden", "true");
      stage.innerHTML = SCENES[s.scene].html;
      card.append(stage);
      playScene(stage, SCENES[s.scene]);
    }
    const head = el("div", "tour-head");
    head.append(el("span", "tour-count", chapter.title));
    const dots = el("span", "tour-dots");
    dots.setAttribute("role", "img");
    dots.setAttribute("aria-label", `${run.i + 1} of ${stops.length}`);
    stops.forEach((_, n) => dots.append(el("i", n < run.i ? "done" : n === run.i ? "on" : "")));
    head.append(dots);
    const words = el("div", "tour-words");
    words.setAttribute("aria-live", "polite");
    words.append(el("h3", "tour-title", s.title), el("p", "tour-text", s.text));
    const foot = el("div", "tour-foot");
    const menu = button("tour-skip", "All parts");
    menu.addEventListener("click", showMenu);
    const nav = el("div", "tour-nav");
    const back = button("welcome-ghost", "Back");
    back.addEventListener("click", () => go(-1));
    const next = button("welcome-primary", !lastStop ? "Next" : nextChapter ? `Next: ${nextChapter.title}` : "Done");
    next.addEventListener("click", () => go(1));
    nav.append(back, next);
    foot.append(menu, nav);
    if (s.tips) {
      const list = el("dl", "tour-tips");
      for (const [how, what] of s.tips) {
        const dt = el("dt");
        if (Array.isArray(how)) for (const k of how) dt.append(k === "+" ? el("i", null, "+") : el("kbd", null, k));
        else dt.append(el("span", null, how));
        list.append(dt, el("dd", null, what));
      }
      words.append(list);
    }
    // a scene and its words sit side by side (one above the other in a narrow window)
    if (s.scene) { const side = el("div", "tour-side"); side.append(head, words, foot); card.append(side); }
    else card.append(head, words, foot);
    enter();
    place();
    next.focus({ preventScroll: true });
  };

  const end = () => {
    if (!layer) return;
    clearTimeout(sceneTimer);
    window.removeEventListener("resize", place);
    window.removeEventListener("keydown", onKey, true);
    popEscape();
    const t = layer;
    layer = null;
    t.classList.add("tour-leaving");
    setTimeout(() => t.remove(), still ? 0 : 360);
    if (before?.isConnected) before.focus?.({ preventScroll: true });
  };
  const onKey = (e) => {
    // Tab stays inside the tour: the app behind it is covered
    if (e.key === "Tab") {
      const all = [...card.querySelectorAll("button")];
      const at = all.indexOf(document.activeElement);
      e.preventDefault();
      all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
      return;
    }
    if (run && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      e.preventDefault();
      go(e.key === "ArrowRight" ? 1 : -1);
    }
    // the app's own single-key shortcuts don't run behind the tour (Enter, Space and Esc still do their job here)
    if (!["Enter", " ", "Escape"].includes(e.key)) e.stopPropagation();
  };
  window.addEventListener("resize", place);
  window.addEventListener("keydown", onKey, true);
  // Esc on a stop goes back to the menu, and from there closes
  const popEscape = pushEscape(() => { if (run) showMenu(); else end(); });
  // Enter and Space press the tour's buttons, and nothing in the app behind
  layer.addEventListener("keydown", (e) => e.stopPropagation());
  requestAnimationFrame(() => { layer?.classList.add("tour-on"); if (layer) showMenu(); });
}
