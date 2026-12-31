// The keyboard shortcuts sheet: every key Mosaic answers to, in one list. Opens with ? (Shift+/), from the
// command palette (Ctrl+K › Keyboard shortcuts) and from Settings › App. Esc or a click outside closes it.
//
// The list is written out here, not read from the handlers: keep it in step with main.js's keydown handler,
// clips.js (Alt+X), multiview.js and the README's "Keyboard shortcuts" table when a shortcut changes.

import { pushEscape } from "./escape-stack.js";

const GROUPS = [
  ["Playback", [
    [["Space", "K"], "Play or pause"],
    [["←", "→"], "Seek back or forward"],
    [["J", "L"], "Back or forward 10 seconds"],
    [["<", ">"], "VOD speed down or up"],
    [["M"], "Mute or unmute"],
    [["B"], "Bookmark this moment (VODs)"],
    [["Alt", "X"], "Clip the stream", true],
    [["Alt", "S"], "Save the last 2 minutes to your PC", true],
  ]],
  ["View", [
    [["F"], "Player fullscreen"],
    [["F11"], "Full screen window, keeping chat and the sidebar"],
    [["T"], "Theater mode"],
    [["Esc"], "Close a panel, or leave theater mode or fullscreen"],
  ]],
  ["App", [
    [["Ctrl", "K"], "Command palette: channels, pages, settings", true],
    [["Ctrl", ","], "Settings", true],
    [["?"], "This list"],
  ]],
  ["MultiView", [
    [["T"], "Show only the stream you've selected"],
    [["Esc"], "Step back, then close MultiView"],
  ]],
];

const X_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

let backdrop = null;

export function openShortcuts() {
  if (backdrop) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  backdrop = el("div", "settings-backdrop");
  const panel = el("div", "shortcuts-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-labelledby", "shortcuts-title");
  const head = el("div", "shortcuts-head");
  const title = el("h2", "shortcuts-title", "Keyboard shortcuts");
  title.id = "shortcuts-title";
  const close = el("button", "settings-close");
  close.type = "button";
  close.title = "Close (Esc)";
  close.setAttribute("aria-label", "Close");
  close.innerHTML = X_ICON;
  head.append(title, close);

  const grid = el("div", "shortcuts-grid");
  for (const [name, rows] of GROUPS) {
    const group = el("section", "shortcuts-group");
    group.append(el("h3", "shortcuts-group-title", name));
    const list = el("dl", "shortcuts-list");
    for (const [keys, what, combo] of rows) {
      const row = el("div", "shortcuts-row");
      const dd = el("dd", "shortcuts-what", what);
      const dt = el("dt", "shortcuts-keys");
      keys.forEach((k, i) => {
        // a combination (Alt+X) is joined with +; two keys that each do it (← / →) with /
        if (i) dt.append(el("span", "shortcuts-sep", combo ? "+" : "/"));
        dt.append(el("kbd", "shortcuts-key", k));
      });
      row.append(dd, dt);
      list.append(row);
    }
    group.append(list);
    grid.append(group);
  }
  const foot = el("p", "shortcuts-foot", "Single-key shortcuts are ignored while you're typing, so chat and search are safe.");
  panel.append(head, grid, foot);
  backdrop.append(panel);
  document.body.append(backdrop);

  let popEscape = null;
  const done = () => {
    if (!backdrop) return;
    popEscape?.();
    backdrop.remove();
    backdrop = null;
  };
  popEscape = pushEscape(done);
  close.addEventListener("click", done);
  backdrop.addEventListener("mousedown", (e) => { if (e.target === backdrop) done(); });
  // focus goes to the panel itself, so Esc and Tab work from the start without the close button opening lit up
  // with its tooltip (it took the focus before, and ? is a key press, so it showed the keyboard focus ring)
  panel.tabIndex = -1;
  panel.focus({ preventScroll: true });
}

// ? anywhere outside a text field (Shift+/ on most layouts; e.key is "?" whatever the layout)
export function initShortcuts() {
  window.addEventListener("keydown", (e) => {
    if (e.key !== "?" || e.ctrlKey || e.altKey || e.metaKey) return;
    const a = document.activeElement;
    if (a?.tagName === "INPUT" || a?.tagName === "TEXTAREA" || a?.tagName === "SELECT" || a?.isContentEditable) return;
    e.preventDefault();
    if (backdrop) return;
    openShortcuts();
  });
}
