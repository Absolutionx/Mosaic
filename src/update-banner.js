import { getSetting } from "./settings.js";
// "Update available" surfaced as a compact header button (#update-btn), matching the app's other
// buttons, plus one-click in-app update: the installer on Windows, the .deb on Linux (it asks for your password),
// the app itself on macOS. Checks latest.json at startup, then keeps checking while the app is
// open — on an interval and whenever the window regains focus — so an update you push shows up
// without the user needing to restart. Tauri can't hot-swap running code, so "live" here means the
// Update button appears live; installing still downloads + relaunches (one click, handled below).

import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { isAndroid } from "./mobile.js";
import { checkPhoneUpdateNow } from "./phone-update.js";
import { setAppUpdatePending, bundledStreamlinkUpdate, updateStreamlinkForBundle, bundledStreamlinkFinished } from "./streamlink-update.js";

let _updating = false;      // an install is in progress — stop re-checking
let _shown = false;         // the Update button is already visible — nothing to re-do
let _pollTimer = null;      // interval handle
let _started = false;       // guard so we only wire interval/focus listeners once
let _update = null;         // the update the button installs

// the button's label: with a one-click streamlink update waiting too (streamlink-update.js), it installs both
function renderButton() {
  const btn = document.getElementById("update-btn");
  if (!btn || !_update || _updating) return;
  const sl = bundledStreamlinkUpdate();
  btn.textContent = sl ? "Update both" : "Update";
  btn.title = sl
    ? `Mosaic ${_update.version} and streamlink ${String(sl.available).replace(/-\d+$/, "")} are ready — click to install both`
    : `Version ${_update.version} is ready — click to install`;
}
window.addEventListener("mosaic:streamlink-status", renderButton);

// How often to re-check while the app stays open. 15 minutes is frequent enough that a push reaches
// active users promptly without hammering the release endpoint.
const POLL_MS = 15 * 60 * 1000;
let _lastCheck = 0;

// fails open: any error just means no button, never a blocked startup
export async function checkForUpdate() {
  // Start the recurring checks once (interval + focus), on top of this first immediate check.
  if (!_started) {
    _started = true;
    _pollTimer = setInterval(() => { _runCheck(); }, POLL_MS);
    // A user flipping back to the app is a natural moment to re-check, and catches updates pushed
    // while the machine was asleep or the window was in the background between interval ticks.
    window.addEventListener("focus", () => { if (Date.now() - _lastCheck > 5 * 60 * 1000) _runCheck(); });
  }

  await _runCheck({ startup: true });
}

// Settings > App > "Check now": runs regardless of the automatic setting, reports what it found
export async function checkForUpdatesNow() {
  if (isAndroid) return checkPhoneUpdateNow(); // from the GitHub releases (phone-update.js)
  if (_shown) return "Update available: use the Update button";
  const failed = await _runCheck({ manual: true });
  if (_shown) return "Update available: use the Update button";
  // no download listed for this copy: built from source, or packaged by someone else
  if (/platform|target/i.test(failed || "")) return "This copy can't update itself. New versions are on the Releases page";
  return failed ? "Couldn't check for updates. Try again in a bit" : "You're up to date";
}

// The actual check. Safe to call repeatedly: it no-ops once the button is shown or an install is
// running, and swallows all errors (offline, no endpoint, not configured). `startup` marks the first
// boot check — a button appearing then is expected, so it skips the attention pulse that a
// mid-session (live-detected) update gets.
async function _runCheck({ startup = false, manual = false } = {}) {
  if (_updating || _shown) return;
  if (!manual && !getSetting("autoUpdateCheck")) return; // Settings > App > Check for updates automatically
  _lastCheck = Date.now();
  try {
    const update = await check();
    if (!update?.available) return;

    const btn = document.getElementById("update-btn");
    if (!btn) return;
    _update = update;
    btn.style.display = "";
    btn.onclick = () => runUpdate(update, btn);
    setAppUpdatePending(true); // hides the separate Streamlink update button when it can come along
    renderButton();
    // Draw the eye only when it pops in while the app is already in use.
    if (!startup) {
      btn.classList.add("just-appeared");
      // clear after the longest of the two animations (dot pulse: 1.6s × 3 ≈ 4.8s) so the class
      // doesn't linger; a timeout is more reliable here than animationend, which won't fire for the
      // ::before pseudo-element consistently across engines.
      setTimeout(() => btn.classList.remove("just-appeared"), 5000);
    }

    // Found it — stop polling; the button is now the user's path forward.
    _shown = true;
    if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
  } catch (err) {
    // no endpoint yet, offline, not configured, wrong platform — all fine, try again next tick
    console.log("[updater] no update / check skipped:", err?.message || err);
    return String(err?.message || err);
  }
}

async function runUpdate(update, btn) {
  if (_updating) return;
  const sl = bundledStreamlinkUpdate();
  _updating = true;
  btn.disabled = true;
  btn.classList.add("updating");

  // both download at once: streamlink's installer (deps_check.rs update_streamlink downloads, checks and installs
  // it) and Mosaic's. Mosaic's installs only after streamlink's is done, since installing it closes the app
  const slDone = sl ? updateStreamlinkForBundle() : null;
  let slFinished = !sl;
  slDone?.then(() => { slFinished = true; });

  let downloaded = 0;
  let contentLength = 0;
  try {
    await update.download((event) => {
      switch (event.event) {
        case "Started":
          contentLength = event.data.contentLength || 0;
          btn.textContent = "Downloading…";
          break;
        case "Progress":
          downloaded += event.data.chunkLength || 0;
          if (contentLength > 0) {
            const pct = Math.min(100, Math.round((downloaded / contentLength) * 100));
            btn.textContent = `Downloading… ${pct}%`;
          }
          break;
      }
    });
    if (slDone) {
      if (!slFinished) btn.textContent = "Installing streamlink…";
      await slDone; // its result is shown after the restart, success or not; Mosaic's update goes ahead either way
    }
    btn.textContent = "Installing…";
    // Windows: the installer runs (NSIS passive) and starts Mosaic again. Linux and macOS: it's replaced here, then
    // started again below
    await update.install();
    btn.textContent = "Restarting…";
    await relaunch();
  } catch (err) {
    console.error("[updater] install failed:", err);
    if (slDone) {
      await slDone;
      // Mosaic isn't restarting after all: bring the stream back and say how streamlink's update went
      window.dispatchEvent(new CustomEvent("mosaic:streamlink-update", { detail: { phase: "done" } }));
      bundledStreamlinkFinished();
    }
    _updating = false;
    btn.disabled = false;
    btn.classList.remove("updating");
    btn.textContent = "Retry update";
  }
}
