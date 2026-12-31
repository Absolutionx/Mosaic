// after an update, once the What's new window is closed: says Mosaic can load streams by itself now
// (native_live.rs, Settings > Player > Built-in stream loader), and asks whether to turn it on. asked once.
// nothing is sent anywhere: feedback is a page on GitHub that opens in your browser

import { openUrl } from "@tauri-apps/plugin-opener";
import { getSetting, setSetting } from "./settings.js";
import { pushEscape } from "./escape-stack.js";

const ASKED_KEY = "mosaic.builtinLoaderAsked";
const FEEDBACK = "https://github.com/Absolutionx/Mosaic/issues/new?title=" + encodeURIComponent("Built-in stream loader feedback")
  + "&body=" + encodeURIComponent("What worked well, or what went wrong (which channel, and what you saw or heard):\n\n");

export const sendLoaderFeedback = () => openUrl(FEEDBACK).catch(() => {});

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export function maybeInviteToLoader() {
  try {
    if (localStorage.getItem(ASKED_KEY)) return;
    localStorage.setItem(ASKED_KEY, "1");
  } catch { return; } // can't remember the answer: don't ask every time
  if (!getSetting("builtinLoader")) openLoaderInvite();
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
    actions.lastChild.focus({ preventScroll: true });
  };

  document.body.append(backdrop);
  show("Want to try faster streams?", [
    "Mosaic can now load Twitch by itself, without Streamlink or FFmpeg. In testing, streams started in about half a second instead of two and a half.",
    "It's new, so it's up to you. If something can't play the new way, Mosaic uses Streamlink like before. You can change this any time in Settings › Player.",
  ], [
    ["Not now", close],
    ["Turn it on", () => {
      setSetting("builtinLoader", true);
      show("It's on", [
        "The next stream you open will use it.",
        "Once you've tried it, I'd love to hear how it went, good or bad. Feedback opens a page on GitHub, and there's a button for it in Settings › Player too.",
      ], [["Send feedback", () => { close(); sendLoaderFeedback(); }], ["Done", close, true]]);
    }, true],
  ]);
}
