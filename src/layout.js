// app chrome: page switching, theater mode, header/chat collapse, OS fullscreen. each
// toggles a class on #app and syncs a button. page objects are injected, not imported, to
// dodge a cycle with main.js

import { getCurrentWindow, currentMonitor } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { session, onSessionViewChange } from "./session.js";
import { resyncChannelInfoBarVisibility } from "./channel-info-bar.js";
import { showAppToast } from "./app-toast.js";
import { getSetting, onSettingChange } from "./settings.js";

const appWindow = getCurrentWindow();

const appEl = document.getElementById("app");
const theaterBtn = document.getElementById("theater-btn");
const fullscreenBtn = document.getElementById("fullscreen-btn");
const homeTab = document.getElementById("home-tab");
const browseTab = document.getElementById("browse-tab");
const videosTab = document.getElementById("videos-tab");
const backToStreamBtn = document.getElementById("back-to-stream-btn");
const backToStreamLabel = document.getElementById("back-to-stream-label");

let homeFeed, browsePage, vodsPage, videosPage;

// injected as a getter, not imported, since playbackControls' callbacks reach back into
// layout (a cycle)
let getCurrentChannel = () => "";
// mini-player hooks, injected from main.js (avoids a layout <-> mini-player import cycle)
let miniPlayerOn = () => {};
let miniPlayerOff = () => {};
let offlineViewOff = () => {};

// must run before any nav tab can be clicked
export function initLayout(deps) {
  homeFeed = deps.homeFeed;
  browsePage = deps.browsePage;
  vodsPage = deps.vodsPage;
  videosPage = deps.videosPage;
  getCurrentChannel = deps.getCurrentChannel;
  if (deps.miniPlayerOn) miniPlayerOn = deps.miniPlayerOn;
  if (deps.miniPlayerOff) miniPlayerOff = deps.miniPlayerOff;
  if (deps.offlineViewOff) offlineViewOff = deps.offlineViewOff;
}

// ---- Chat beside pages ----
// on Home, Browse, Videos and a channel's videos there's nothing for chat to go with, so it's hidden and the page
// gets the room. while a stream or VOD plays in the mini-player, Settings > Chat > Chat on other pages can keep it.
// its own class, so the collapse you chose (chat-collapsed, remembered with Remember my layout) is untouched and
// comes back with the player
function syncPageChat() {
  const watching = session.intendedChannel !== null;
  const hide = session.pageVisible && !(watching && getSetting("chatOnPages") === "keep");
  appEl.classList.toggle("chat-page-hidden", hide);
}
onSessionViewChange(syncPageChat);

// the page tabs light up only while that page is on screen: with the stream (or a channel) filling the window,
// none of them is where you are
function syncNavTabs() {
  const page = session.pageVisible ? session.lastActivePage : null;
  homeTab.classList.toggle("nav-tab-active", page === "home");
  browseTab.classList.toggle("nav-tab-active", page === "browse");
  videosTab?.classList.toggle("nav-tab-active", page === "videos");
}
onSessionViewChange(syncNavTabs);
onSettingChange((id) => { if (id === "chatOnPages") syncPageChat(); });
queueMicrotask(syncPageChat);

// ---- Remember my layout (Settings > Player, off by default) ----
// with it on, the chat panel stays collapsed or open as you left it, full screen (F11) comes
// back on launch, and theater mode is whatever you last chose while watching (in place of Auto theater
// mode). stored as one small object; switching the setting off forgets it
const LAYOUT_KEY = "rememberedLayout";
const remembering = () => getSetting("rememberLayout") === true;
function readLayout() {
  try { const v = JSON.parse(localStorage.getItem(LAYOUT_KEY) || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
function saveLayout(patch) {
  if (!remembering()) return;
  try { localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...readLayout(), ...patch })); } catch { /* storage off */ }
}
function snapshotLayout() {
  saveLayout({
    chat: appEl.classList.contains("chat-collapsed"),
    windowFs,
  });
}
onSettingChange((id, on) => {
  if (id !== "rememberLayout") return;
  if (on) snapshotLayout();
  else { try { localStorage.removeItem(LAYOUT_KEY); } catch { /* storage off */ } }
});

// once at startup (main.js), after the window is up
export function restoreLayout() {
  if (!remembering()) return;
  const l = readLayout();
  if (l.chat === true) appEl.classList.add("chat-collapsed");
  if (l.windowFs === true && !windowFs) setTimeout(() => { toggleWindowFullscreen(); }, 400);
}

// a stream or VOD started: theater as you last had it while watching, else Auto theater mode
export function theaterOnWatch() {
  if (session.pageVisible) return; // you went to a page while it loaded: not over that page. returnToFullStream asks again
  if (remembering()) {
    const t = readLayout().theater;
    if (typeof t === "boolean") { setTheaterMode(t); return; }
  }
  if (getSetting("autoTheater")) setTheaterMode(true);
}

// true OS fullscreen (no title bar), distinct from theater mode which only collapses the
// sidebar/header
let isFullscreen = false;

export function isAppFullscreen() {
  return isFullscreen;
}

// only theater mode may auto-restore a header IT collapsed. one the user collapsed by
// hand stays collapsed on exit
let _headerAutoCollapsedByTheater = false;

export function switchPage(page) {
  if (page === session.lastActivePage && session.pageVisible) return;
  offlineViewOff(); // an offline channel's past broadcasts (main.js) don't stay under the page
  // where the channel videos page's Back button goes: the page you came from, or the stream you were watching
  if (page === "vods" && !(session.lastActivePage === "vods" && session.pageVisible)) {
    session.vodsReturnTo = session.pageVisible ? session.lastActivePage : "player";
  }
  // each page's hide() puts the video frame back, so the one being shown goes last
  if (page !== "videos") videosPage?.hide();
  if (page === "browse") {
    homeFeed.hide();
    vodsPage.hide();
    browsePage.show();
  } else if (page === "videos") {
    homeFeed.hide();
    browsePage.hide();
    vodsPage.hide();
    videosPage.show();
  } else if (page === "vods") {
    homeFeed.hide();
    browsePage.hide();
    // vodsPage.show() is driven by the Videos button with a channel; switchPage("vods") only
    // manages visibility
    vodsPage.show(session.vodsChannel, { kick: session.vodsChannelIsKick });
  } else {
    browsePage.hide();
    vodsPage.hide();
    homeFeed.show();
  }
  session.lastActivePage = page;
  session.pageVisible = true;
  syncNavTabs();
  // nothing playing: the channel box shouldn't keep the last channel you opened (an offline one, say) once
  // you've moved on to a page. left alone while you're typing in it
  const box = document.getElementById("channel-input");
  if (box && !session.playing && document.activeElement !== box) box.value = "";
  // theater mode collapses the sidebar for video width, pointless once Home/Browse covers
  // the video (it just cuts off the channel list). only worth it while playing
  // (or while a stream loads: theater comes on before it starts)
  if (session.playing || session.intendedChannel !== null) setTheaterMode(false);
  updateBackToStreamBtn();
  resyncChannelInfoBarVisibility();
  // A stream is playing but we've navigated to a menu page: show the floating preview of it.
  if (session.playing && session.pageVisible) miniPlayerOn();
}

export function updateBackToStreamBtn() {
  const shouldShow = session.playing && session.pageVisible;
  backToStreamBtn.style.display = shouldShow ? "flex" : "none";
  if (shouldShow) {
    // "Now watching:" muted, the channel name emphasised (built with textContent, never parsed as markup)
    const pre = document.createElement("span");
    pre.className = "back-to-stream-pre";
    pre.textContent = "Now watching:";
    const name = document.createElement("span");
    name.className = "back-to-stream-name";
    name.textContent = getCurrentChannel() || "";
    backToStreamLabel.replaceChildren(pre, " ", name);
    backToStreamBtn.title = `Back to ${name.textContent || "the stream"}`; // in a narrow window only the icon shows
  }
}

// a stream or VOD just started. normally its player is in front; if you went to a page while it was still
// loading, do what leaving a playing stream does (switchPage), or it played on with nothing to show for it.
// false: Settings > Player > When you leave the player is Stop, so it was stopped again
export function playbackStarted() {
  updateBackToStreamBtn();
  if (!session.playing || !session.pageVisible) return session.playing;
  miniPlayerOn();
  if (!session.playing) return false;
  // switchPage emptied the channel box, nothing being on yet
  const box = document.getElementById("channel-input");
  const channel = getCurrentChannel();
  if (box && !box.value && document.activeElement !== box && !/^vod:/.test(session.intendedChannel || "")) box.value = channel || "";
  return true;
}

// one path for both the auto on-watch/on-stop toggle and the manual button
export function setTheaterMode(on) {
  appEl.classList.toggle("theater-mode", on);
  theaterBtn.classList.toggle("theater-active", on);

  // auto-hide the top bar when the sidebar enters theater mode, and restore on exit, but
  // ONLY if theater collapsed it. the flag keeps a manual collapse winning
  if (on) {
    // Settings > Player > Top bar in theater mode: Keep leaves the navigation where it is (issue #5)
    if (getSetting("theaterTopBar") !== "keep" && !appEl.classList.contains("header-collapsed")) {
      appEl.classList.add("header-collapsed");
      _headerAutoCollapsedByTheater = true;
    }
  } else if (_headerAutoCollapsedByTheater) {
    appEl.classList.remove("header-collapsed");
    _headerAutoCollapsedByTheater = false;
  }
}

export function toggleTheaterModeAndResync() {
  const on = !appEl.classList.contains("theater-mode");
  setTheaterMode(on);
  if (session.playing) saveLayout({ theater: on }); // your choice while watching, for the next stream
}

// header collapse, theater, and chat collapse are three separate grid dimensions that
// combine freely
export function toggleHeaderCollapse() {
  const collapsed = !appEl.classList.contains("header-collapsed");
  appEl.classList.toggle("header-collapsed", collapsed);
  // a deliberate manual toggle overrides what theater was tracking, so leaving theater
  // later keeps the header as the user set it
  _headerAutoCollapsedByTheater = false;
}

export function toggleChatCollapse() {
  const collapsed = !appEl.classList.contains("chat-collapsed");
  appEl.classList.toggle("chat-collapsed", collapsed);
  saveLayout({ chat: collapsed });
}

// tracked with a local boolean since isFullscreen() is unreliable right after a
// transition. #video-element resizes via CSS, so nothing to resync
//
// the window side lives in one Rust command (set_app_fullscreen, app_extras.rs; the why is written up
// there). in short: a maximized window goes fullscreen in place and is put back in place on exit, without
// ever dropping to its restored size and without the OS maximize animation. entering resolves true only if
// Rust had to fall back to un-maximizing the window first; that answer is handed back on exit so the window
// is maximized again.
//
// the layout switches BEFORE the window does, and without the grid's collapse animation: otherwise the
// screen-sized window first shows the old layout, then the video grows into place over ~200ms
let _remaximizeOnExit = false;
let _fsBusy = false;       // a toggle's window call is in flight
let _fsGen = 0;            // bumped per toggle, so a state check that started earlier is discarded
let _fsSnapTimer = null;

// the same on <body>, for what sits outside #app (styles.css: the window's resize grips, MultiView's window buttons)
function syncFullscreenClass() {
  const c = appEl.classList, app = c.contains("app-fullscreen");
  document.body.classList.toggle("app-fs", app);
  document.body.classList.toggle("any-fs", app || c.contains("window-fullscreen"));
}

function applyFullscreenUi(on) {
  appEl.classList.add("fs-switching"); // styles.css: no grid transition while the window changes size
  appEl.classList.toggle("app-fullscreen", on);
  syncFullscreenClass();
  fullscreenBtn.classList.toggle("is-fullscreen", on);
  fullscreenBtn.title = on ? "Exit Fullscreen (F)" : "Fullscreen (F)";
  clearTimeout(_fsSnapTimer);
  _fsSnapTimer = setTimeout(() => appEl.classList.remove("fs-switching"), 300);
}

export async function toggleFullscreen() {
  if (_fsBusy) return;
  // under F11's window fullscreen the window is already full screen: the player's fullscreen is only a
  // layout change on top of it, and leaving it goes back to F11's layout, still full screen
  if (windowFs) {
    isFullscreen = !isFullscreen;
    applyFullscreenUi(isFullscreen);
    return;
  }
  _fsBusy = true;
  _fsGen++;
  const on = !isFullscreen;
  isFullscreen = on;
  applyFullscreenUi(on);
  try {
    if (on) {
      _remaximizeOnExit = (await invoke("set_app_fullscreen", { on: true, remaximize: false })) === true;
      // worth knowing when a report says the switch still looks rough
      if (_remaximizeOnExit) console.warn("[fullscreen] in-place switch not possible; used the un-maximize route");
    } else {
      await invoke("set_app_fullscreen", { on: false, remaximize: _remaximizeOnExit });
      _remaximizeOnExit = false;
    }
  } catch (err) {
    console.error("Failed to toggle fullscreen:", err);
    isFullscreen = !on; // the call didn't take: put the flag and the layout back
    applyFullscreenUi(!on);
    return;
  } finally {
    _fsBusy = false;
  }
  if (isFullscreen) setTimeout(() => { fixFullscreenSurface(); }, 350);
}

// F11: the whole window full screen, like a browser's F11. Unlike F (the player's fullscreen) the app keeps
// its layout: header, sidebar, stream and chat, only without the taskbar and window frame. With theater mode
// on that's the stream and chat filling the screen. F11 again leaves it; Esc doesn't, as in a browser
// (it still leaves the player's fullscreen), so a toast says how out.
// From the player's fullscreen, F11 swaps to this one in place: the window stays full screen
let windowFs = false;

export function isWindowFullscreen() {
  return windowFs;
}

export async function toggleWindowFullscreen() {
  if (_fsBusy) return;
  if (isFullscreen) {
    isFullscreen = false;
    applyFullscreenUi(false);
    windowFs = true;
    appEl.classList.add("window-fullscreen");
    syncFullscreenClass();
    saveLayout({ windowFs: true });
    showAppToast("Press F11 to exit full screen", { ms: 3000 });
    return;
  }
  const on = !windowFs;
  _fsBusy = true;
  _fsGen++;
  try {
    if (on) {
      _remaximizeOnExit = (await invoke("set_app_fullscreen", { on: true, remaximize: false })) === true;
    } else {
      await invoke("set_app_fullscreen", { on: false, remaximize: _remaximizeOnExit });
      _remaximizeOnExit = false;
    }
    windowFs = on;
    appEl.classList.toggle("window-fullscreen", on);
    syncFullscreenClass();
    saveLayout({ windowFs: on });
  } catch (err) {
    console.error("Failed to toggle window fullscreen:", err);
    return;
  } finally {
    _fsBusy = false;
  }
  if (on) {
    showAppToast("Press F11 to exit full screen", { ms: 3000 });
    setTimeout(() => { fixFullscreenSurface(); }, 350);
  }
}

// the web content must cover the whole fullscreen window. if WebView2 missed the resize (content shorter or
// narrower than the window), toggling fullscreen off and on forces it to recompute. a no-op when they match.
// the off/on pair goes through the same Rust command as a normal toggle: "off" can land on a maximized
// window, and going fullscreen from one needs that command's handling
export async function fixFullscreenSurface() {
  if ((!isFullscreen && !windowFs) || _fsBusy) return false;
  try {
    const dpr = window.devicePixelRatio || 1;
    const inner = await appWindow.innerSize();
    const offW = Math.abs(inner.width - Math.round(window.innerWidth * dpr));
    const offH = Math.abs(inner.height - Math.round(window.innerHeight * dpr));
    // or Windows put the window back at its maximized size while it's meant to be full screen (a screen or
    // taskbar change, a restore after Win+D): full screen covers the whole monitor, so a window smaller than
    // its monitor isn't full screen any more, whatever Tauri reports
    let short = false;
    try {
      const mon = await currentMonitor();
      if (mon) short = mon.size.width - inner.width > 4 || mon.size.height - inner.height > 4;
    } catch { /* no monitor info: the content check alone */ }
    if (offW <= 4 && offH <= 4 && !short) return false;
    console.log(`[fullscreen] content ${Math.round(window.innerWidth * dpr)}x${Math.round(window.innerHeight * dpr)} vs window ${inner.width}x${inner.height}; re-applying fullscreen`);
    // the off/on pair resizes the window: keep onResized from reading the "off" half as an exit
    _fsBusy = true;
    _fsGen++;
    try {
      await invoke("set_app_fullscreen", { on: false, remaximize: false });
      const fellBack = (await invoke("set_app_fullscreen", { on: true, remaximize: false })) === true;
      _remaximizeOnExit = _remaximizeOnExit || fellBack;
    } finally {
      _fsBusy = false;
    }
    return true;
  } catch (err) {
    console.warn("[fullscreen] surface check failed:", err);
    return false;
  }
}

// a maximized window (not full screen) has to fit its monitor's work area, the part the taskbar doesn't
// cover. Windows can leave it sized for another monitor: moved while maximized from a screen without a
// taskbar to one with, it kept the first screen's full height and its bottom (the player controls in
// theater mode) sat under the taskbar (issue #5). maximizing again sizes it for the monitor it's on now.
// only a window larger than the work area counts (an auto-hide taskbar leaves it 1px smaller, on purpose)
let _fitLastRepair = 0;
let _fitTimer = null;
export async function fixMaximizedFit() {
  if (_fsBusy || isFullscreen || windowFs) return false;
  if (Date.now() - _fitLastRepair < 4000) return false;
  try {
    if (!(await appWindow.isMaximized()) || (await appWindow.isFullscreen())) return false;
    const mon = await currentMonitor();
    if (!mon?.workArea) return false;
    // the client area: a maximized window's outer rect hangs past the screen by its invisible resize border on
    // Windows, so outerSize is always larger and would "repair" forever. tao fits the client to the work area
    const size = await appWindow.innerSize();
    const work = mon.workArea.size;
    if (size.width - work.width <= 4 && size.height - work.height <= 4) return false;
    _fitLastRepair = Date.now();
    console.log(`[maximize] window ${size.width}x${size.height} is larger than the work area ${work.width}x${work.height}; maximizing again`);
    await appWindow.unmaximize();
    await appWindow.maximize();
    return true;
  } catch (err) {
    console.warn("[maximize] fit check failed:", err);
    return false;
  }
}
const scheduleFitCheck = () => {
  clearTimeout(_fitTimer);
  _fitTimer = setTimeout(fixMaximizedFit, 700); // once a move or resize settles
};
appWindow.onMoved(scheduleFitCheck);
appWindow.onScaleChanged(scheduleFitCheck);

// keeps isFullscreen and the button icon honest when fullscreen changes bypass
// toggleFullscreen() (an OS shortcut). onResized reliably fires on those transitions.
// a toggle of our own also resizes the window: those are skipped, and so is a
// check that was already waiting on the window state when a toggle started, since its answer is stale
let _fsSettleTimer = null;
let _fsLastRepair = 0;
appWindow.onResized(async () => {
  if (_fsBusy) return;
  scheduleFitCheck();
  const gen = _fsGen;
  try {
    const actual = await appWindow.isFullscreen();
    if (_fsBusy || gen !== _fsGen) return;
    // still full screen as far as Tauri says, but maybe no longer covering the monitor (see fixFullscreenSurface):
    // checked once things settle, and at most every few seconds
    if (actual && (isFullscreen || windowFs)) {
      clearTimeout(_fsSettleTimer);
      _fsSettleTimer = setTimeout(() => {
        if (Date.now() - _fsLastRepair < 4000) return;
        fixFullscreenSurface().then((fixed) => { if (fixed) _fsLastRepair = Date.now(); });
      }, 600);
    }
    if (!actual && (isFullscreen || windowFs)) {
      // left full screen some other way (an OS shortcut): both fullscreens end with it
      _remaximizeOnExit = false;
      if (windowFs) { windowFs = false; appEl.classList.remove("window-fullscreen"); syncFullscreenClass(); saveLayout({ windowFs: false }); }
      if (isFullscreen) { isFullscreen = false; applyFullscreenUi(false); }
    } else if (actual && !isFullscreen && !windowFs) {
      isFullscreen = true;
      applyFullscreenUi(true);
    }
  } catch (err) {
    console.error("Failed to check fullscreen state:", err);
  }
});
