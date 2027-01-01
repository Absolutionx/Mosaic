// The + on live stream cards (Home, Browse): adds that stream to MultiView, which keeps playing in a bar at the
// bottom while you browse. Twitch only (MultiView's tiles are), and only with Settings > Home & MultiView > Keep
// playing while you browse on. main.js does the adding (setMvAdd) and says what MultiView holds (setMvChannels).

import { isAndroid } from "./mobile.js";
import { isKick } from "./platform.js";
import { getSetting, onSettingChange } from "./settings.js";

const PLUS = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
// in MultiView already: its four tiles, and a cross in their place while you point at it (styles.css)
const TILES = '<svg class="mv-add-in" viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg>';
const CROSS = '<svg class="mv-add-out" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

let channels = new Set();
let toggle = () => {};

export function setMvAdd(fn) { toggle = fn; }

export function setMvChannels(list) {
  channels = new Set(list);
  for (const el of document.querySelectorAll(".mv-add")) paint(el);
}

function paint(el) {
  const added = channels.has(el.dataset.login);
  if (el._added === added) return;
  el._added = added;
  el.innerHTML = added ? TILES + CROSS : PLUS;
  el.classList.toggle("added", added);
  el.title = added ? "Remove from MultiView" : "Add to MultiView";
}

// a span, not a button: the card around it is a button already. the keyboard way is the card's right-click menu
export function attachMvAdd(host, login) {
  if (!login || isKick()) return;
  const el = document.createElement("span");
  el.className = "mv-add";
  el.dataset.login = String(login).toLowerCase();
  paint(el);
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  el.addEventListener("click", (e) => { stop(e); toggle(el.dataset.login); });
  for (const ev of ["pointerdown", "mousedown", "dblclick"]) el.addEventListener(ev, stop);
  host.appendChild(el);
}

// the same as a row in the card's right-click menu (hidden-channels.js)
export function mvMenuItems(login) {
  if (!login || isKick() || !(!isAndroid && getSetting("multiviewKeep"))) return [];
  const key = String(login).toLowerCase();
  const added = channels.has(key);
  return [{ label: added ? "Remove from MultiView" : "Add to MultiView", icon: added ? CROSS : PLUS, run: () => toggle(key) }];
}

const sync = () => document.body?.classList.toggle("no-mv-add", !(!isAndroid && getSetting("multiviewKeep")));
onSettingChange((id) => { if (id === "multiviewKeep") sync(); });
sync();
