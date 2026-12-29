// Remembers where the main window was: its size and position, whether it was maximized, and on which
// monitor, and puts it back there on the next launch (Settings > App > Remember window position; issue #5:
// Mosaic always opened maximized on the primary monitor, so on a second screen it had to be dragged over
// every time).
//
// Rust maximizes the still-hidden window before its first paint (main.rs); restoreWindowPlace() runs while
// it's still hidden too, so nothing visibly jumps, and main.js reveals the window once it's done. a monitor
// that's no longer connected (or a saved place off every screen) leaves the window as Rust made it. full
// screen isn't saved here: F11's full screen comes back through Remember my layout (layout.js)

import { getCurrentWindow, availableMonitors, currentMonitor, PhysicalPosition, PhysicalSize } from "@tauri-apps/api/window";
import { getSetting } from "./settings.js";
import { isAndroid } from "./mobile.js";

const KEY = "mosaicWindowPlace";
const win = getCurrentWindow();

const load = () => {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) || "null");
    return p && typeof p === "object" ? p : null;
  } catch { return null; }
};
const save = (p) => { try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* storage full or off */ } };

const rectOf = (m) => ({ x: m.position.x, y: m.position.y, w: m.size.width, h: m.size.height });
const sameRect = (a, b) => a && b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
const contains = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

// the monitor a saved place belongs to: the same one (same bounds) if it's still there, else whichever
// screen now holds the saved window's middle
function findMonitor(monitors, place) {
  const exact = monitors.find((m) => sameRect(rectOf(m), place.monitor));
  if (exact) return exact;
  const r = place.bounds;
  if (!r) return null;
  return monitors.find((m) => contains(rectOf(m), r.x + r.w / 2, r.y + r.h / 2)) || null;
}

// put the window back where it was. resolves when done (or right away when there's nothing to do); never throws
export async function restoreWindowPlace() {
  if (isAndroid || !getSetting("rememberWindow")) return;
  const place = load();
  if (!place?.monitor) return;
  try {
    const monitors = await availableMonitors();
    const mon = findMonitor(monitors, place);
    if (!mon) return; // that screen is gone: stay maximized on the primary one
    const work = mon.workArea ? { x: mon.workArea.position.x, y: mon.workArea.position.y, w: mon.workArea.size.width, h: mon.workArea.size.height } : rectOf(mon);
    if (place.maximized) {
      // already maximized on the right screen (the usual single-monitor case): nothing to do
      const here = await currentMonitor();
      if (here && sameRect(rectOf(here), rectOf(mon))) return;
      await win.unmaximize();
      await win.setPosition(new PhysicalPosition(work.x + 40, work.y + 40));
      await win.maximize();
      return;
    }
    const b = place.bounds;
    if (!b || b.w < 400 || b.h < 300) return;
    // kept on its screen: no larger than the work area, and at least partly inside it
    const w = Math.min(b.w, work.w), h = Math.min(b.h, work.h);
    const x = Math.min(Math.max(b.x, work.x), work.x + work.w - w);
    const y = Math.min(Math.max(b.y, work.y), work.y + work.h - h);
    await win.unmaximize();
    await win.setSize(new PhysicalSize(w, h));
    await win.setPosition(new PhysicalPosition(x, y));
  } catch (err) {
    console.warn("[window-memory] restore failed:", err);
  }
}

// record the current place once a move or resize settles. the restored (not maximized) bounds are kept
// separately, so un-maximizing next time still goes back to the size you had
let timer = null;
async function record() {
  if (!getSetting("rememberWindow")) return;
  try {
    if (await win.isFullscreen() || await win.isMinimized() || !(await win.isVisible())) return;
    const mon = await currentMonitor();
    if (!mon) return;
    const maximized = await win.isMaximized();
    const prev = load() || {};
    const next = { maximized, monitor: rectOf(mon), bounds: prev.bounds || null };
    if (!maximized) {
      const pos = await win.outerPosition();
      const size = await win.innerSize(); // setSize() sets the inner size, so that's what gets saved
      next.bounds = { x: pos.x, y: pos.y, w: size.width, h: size.height };
    }
    save(next);
  } catch { /* a window mid-change: the next event records it */ }
}
const schedule = () => { clearTimeout(timer); timer = setTimeout(record, 800); };

export function initWindowMemory() {
  if (isAndroid) return; // no window to remember on a phone
  win.onMoved(schedule);
  win.onResized(schedule);
}
