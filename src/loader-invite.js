// after an update, once the What's new window is closed: says Mosaic loads streams by itself now
// (native_live.rs, Settings > Player > Built-in stream loader), with a way back to streamlink. shown once.
// nothing is sent anywhere: feedback is a page on GitHub that opens in your browser

import { openUrl } from "@tauri-apps/plugin-opener";
import { getSetting, setSetting } from "./settings.js";
import { pushEscape } from "./escape-stack.js";
import { holdKeys } from "./whats-new.js";

const TOLD_KEY = "mosaic.builtinLoaderTold";
const FEEDBACK = "https://github.com/Absolutionx/Mosaic/issues/new?title=" + encodeURIComponent("Built-in stream loader feedback")
  + "&body=" + encodeURIComponent("What worked well, or what went wrong (which channel, and what you saw or heard):\n\n");

export const sendLoaderFeedback = () => openUrl(FEEDBACK).catch(() => {});

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// a new install has only ever had this loader: not news after a later update either
export function skipLoaderInvite() { try { localStorage.setItem(TOLD_KEY, "1"); } catch { /* ignore */ } }

export function maybeInviteToLoader() {
  try {
    if (localStorage.getItem(TOLD_KEY)) return;
    localStorage.setItem(TOLD_KEY, "1");
  } catch { return; } // can't remember it: don't say it every time
  if (getSetting("builtinLoader")) openLoaderInvite();
}

let backdrop = null;

export function openLoaderInvite() {
  if (backdrop) return;
  backdrop = el("div", "dl-backdrop");
  const box = el("div", "dl-dialog loader-invite");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", "Faster streams");
  backdrop.append(box);
  const popEscape = pushEscape(() => close());
  const close = () => { backdrop?.remove(); backdrop = null; popEscape(); };

  const show = (title, paragraphs, buttons) => {
    const actions = el("div", "loader-invite-actions");
    for (const [label, run, main] of buttons) {
      const b = el("button", `sl-update-card-btn ${main ? "primary" : "quiet"}`, label);
      b.type = "button";
      b.addEventListener("click", run);
      actions.append(b);
    }
    box.replaceChildren(el("div", "dl-title", title), ...paragraphs.map((p) => el("p", "loader-invite-text", p)), actions);
    box.focus({ preventScroll: true });
  };

  document.body.append(backdrop);
  holdKeys(box);
  show("Streams start faster now", [
    "Mosaic loads Twitch by itself now, without Streamlink or FFmpeg. In testing, streams started in about half a second instead of two and a half.",
    "You can leave Streamlink and FFmpeg installed. Mosaic uses them as a backup if a stream won't play.",
    "If something doesn't play right, you can go back to Streamlink any time in Settings › Player. There's a button there to send feedback too, good or bad.",
  ], [
    ["Use Streamlink instead", () => {
      setSetting("builtinLoader", false);
      show("Back to Streamlink", [
        "The next stream you open will use Streamlink and FFmpeg, like before.",
        "If the new way gave you trouble, I'd love to hear what went wrong. Feedback opens a page on GitHub.",
      ], [["Send feedback", () => { close(); sendLoaderFeedback(); }], ["Done", close, true]]);
    }],
    ["Got it", close, true],
  ]);
}
