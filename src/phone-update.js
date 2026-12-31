// Updates on Android. The desktop's updater (update-banner.js) can't run there, so Mosaic looks at its own GitHub
// releases for a newer one that comes with an Android build. When there is one, a bar under the header says so (an
// icon in the header once it's closed), and its button downloads the APK through the phone's browser. Android then installs it over this version, but
// only when both are signed with the same key (build-android.yml), so nobody else's build can take its place.
//
// Windows releases usually come out first: a release counts here only once its APK is attached.
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getSetting } from "./settings.js";
import { compareVersions } from "./whats-new.js";

const REPO = "Absolutionx/Mosaic";
const LIST = `https://api.github.com/repos/${REPO}/releases?per_page=15`;
const EVERY_MS = 6 * 60 * 60 * 1000; // GitHub allows 60 of these an hour per address, and phones can share one

const apkName = (v) => `Mosaic-${v}-android-arm64.apk`;
// built here rather than taken from the answer, so the only thing the button can ever open is Mosaic's own release
const apkUrl = (v) => `https://github.com/${REPO}/releases/download/v${v}/${apkName(v)}`;

// the newest version among these releases that has an APK, or null
export function newestPhoneVersion(releases) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const v = /^v(\d+\.\d+\.\d+)$/.exec(r?.tag_name || "")?.[1];
    if (!v || r.draft || r.prerelease) continue;
    if (!(r.assets || []).some((a) => a?.name === apkName(v) && a.state !== "starter")) continue;
    if (!best || compareVersions(v, best) > 0) best = v;
  }
  return best;
}

let available = null; // the newer version found
let current = "";
let checking = null;
let lastCheck = 0;
let openSheet = null;
let closedFor = ""; // the version whose bar was closed; it's back the next time Mosaic starts

// asks GitHub; true when a newer version was found. throws when GitHub can't be reached
function check() {
  checking ||= (async () => {
    try {
      const res = await fetch(LIST, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store" });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      const newest = newestPhoneVersion(await res.json());
      current ||= await getVersion();
      lastCheck = Date.now();
      available = newest && compareVersions(newest, current) > 0 ? newest : null;
      showButton();
      return !!available;
    } finally { checking = null; }
  })();
  return checking;
}

function showButton() {
  const btn = document.getElementById("update-btn");
  if (!btn) return;
  btn.style.display = available ? "" : "none";
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 10.5 5 5 5-5"/><path d="M5 20h14"/></svg>';
  btn.setAttribute("aria-label", available ? `Update Mosaic to ${available}` : "Update");
  btn.onclick = openUpdateSheet;
  showBar();
}

// the bar under the header, on every page but not over a stream (it's part of the header, which watching hides)
function showBar() {
  const header = document.querySelector("#app > header");
  document.getElementById("m-update-bar")?.remove();
  const on = !!available && closedFor !== available && !!header;
  document.body.classList.toggle("m-has-update", on);
  if (!on) return;
  const bar = document.createElement("div");
  bar.id = "m-update-bar";
  bar.setAttribute("role", "status");
  const text = document.createElement("span");
  text.textContent = `Mosaic ${available} is out`;
  const go = document.createElement("button");
  go.type = "button";
  go.className = "m-update-go";
  go.textContent = "Update";
  go.addEventListener("click", openUpdateSheet);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "m-update-close";
  close.setAttribute("aria-label", "Close");
  close.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  close.addEventListener("click", () => { closedFor = available; showBar(); });
  bar.append(text, go, close);
  header.append(bar);
}

function openUpdateSheet() {
  if (!available) return;
  const v = available;
  openSheet?.(`Mosaic ${v} is available`, [
    { icon: "download", label: "Download the update", run: () => openUrl(apkUrl(v)).catch((err) => console.error("[update] couldn't open the download:", err)) },
    { icon: "clock", label: "Not now", run: () => {} },
  ], `You have ${current}. The download opens in your browser. When it's done, open the file and choose Update. Your login and settings stay. The first time, Android asks you to allow installs from your browser.`);
}

async function autoCheck() {
  if (!getSetting("autoUpdateCheck")) return; // Settings > Other > Check for updates automatically
  if (Date.now() - lastCheck < EVERY_MS) return;
  await check().catch((err) => console.log("[update] check skipped:", err?.message || err));
}

// sheet: mobile.js's bottom sheet
export function initPhoneUpdate({ sheet }) {
  openSheet = sheet;
  setTimeout(autoCheck, 4000); // after the first screen has loaded
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") autoCheck(); });
  setInterval(autoCheck, 60 * 60 * 1000);
}

// Settings > Other > Check for updates
export async function checkPhoneUpdateNow() {
  try {
    if (await check()) { openUpdateSheet(); return undefined; }
    return "You're up to date";
  } catch { return "Couldn't reach GitHub. Try again in a bit."; }
}
