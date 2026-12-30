import { parseChannelInput } from "./channel-input.js";
import { showAppToast } from "./app-toast.js";
import { smallAvatar, formatViewerCount } from "./format.js";
import { getSetting } from "./settings.js";
// MultiView: full-screen grid of several streams at once. built outside the single-stream
// relay stack, each tile is a bare <video> fed by attachHlsVod. the playlist comes straight from Twitch
// (get_live_preview_url) and lists every quality, so a tile plays the one that fits its size and changes it
// without reloading; streamlink (get_live_m3u8_url, one quality) is the fallback. tiles get weaker ad-stripping
// than the main player, fine for a grid

import { attachHlsVod, Hls } from "./vod-player.js";
import { isAway } from "./lurk-mode.js";
import { invoke } from "@tauri-apps/api/core";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { TwitchChat } from "./chat.js";

// tile control icons (SVG, themed via currentColor) replacing the emoji/text glyphs the tiles used to show
const MV_ICON = (d, extra = "") =>
  `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
const MV_ICONS = {
  sound: MV_ICON('<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>'),
  muted: MV_ICON('<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="m22 9-6 6"/><path d="m16 9 6 6"/>'),
  play: MV_ICON('<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>'),
  pause: MV_ICON('<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none"/>'),
  pip: MV_ICON('<rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor"/>'),
  fullscreen: MV_ICON('<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>'),
  close: MV_ICON('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
  chevron: MV_ICON('<path d="m6 9 6 6 6-6"/>', 'class="mv-q-chevron"'),
};
// quality choices, in menu order ("best" is shown as Source). auto: what fits the tile
const MV_QUALITY_LABELS = { auto: "Auto", best: "Source", "720p60": "720p60", "720p": "720p", "480p": "480p", "360p": "360p", "160p": "160p" };

// minimized this long: tiles you can't hear stop, the rest drop to their lowest quality (_syncAway)
const AWAY_AFTER_MS = 30_000;
// a tile Twitch's own playlist failed for uses streamlink this long before trying it again
const FAST_RETRY_MS = 2 * 60_000;

// hls.js's index for a picked quality ("720p60", "480p", "best"), lowest first. not offered: the closest below it
export function levelFor(levels, quality) {
  if (!levels.length) return -1;
  if (quality === "best") return levels.length - 1;
  const [, h, fps] = /^(\d+)p(\d+)?$/.exec(quality) || [];
  const height = Number(h) || 0;
  const wantHigh = Number(fps) > 30;
  let pick = 0;
  levels.forEach((l, i) => {
    if (!(l.height <= height)) return;
    const cur = levels[pick];
    const high = (Number(l.frameRate) || 30) > 31;
    if (l.height > cur.height || cur.height > height || (l.height === cur.height && high === wantHigh)) pick = i;
  });
  return pick;
}

// Focus layout sizes: the focused stream big, the rest in a row underneath (or a column beside it, when that
// fits the window better), every box exactly 16:9 so there are no black bars. Tries each row height / column
// width and keeps the one that shows the most picture, counting the small streams double so they don't shrink
// to thumbnails, with the big one always at least twice their size. The small ones never get smaller than a
// fifth of the height (less only when that many can't fit in one row). Returns boxes relative to the area,
// or null when the area is too small to lay out.
export function spotlightBoxes(W, H, k, gap = 6, userSize = null) {
  const R = 16 / 9;
  if (W <= 0 || H <= 0 || k < 1) return null;
  // the main stream fits what the row (or column) leaves; small = a small stream's height (row) or width (column)
  const fitRow = (sh) => {
    const sw = sh * R;
    const mh = Math.min(H - sh - gap, W / R);
    return { side: false, mw: mh * R, mh, sw, sh };
  };
  const fitCol = (sw) => {
    const sh = sw / R;
    const mw = Math.min(W - sw - gap, H * R);
    return { side: true, mw, mh: mw / R, sw, sh };
  };
  let best = null;
  const consider = (c) => {
    c.score = c.mw * c.mh + 2 * k * c.sw * c.sh;
    if (!best || c.score > best.score) best = c;
  };
  const floorRow = Math.min(H * 0.2, (W - (k - 1) * gap) / k / R);
  for (let sh = Math.floor(floorRow); sh <= H / 2; sh += 2) {
    const c = fitRow(sh);
    if (k * c.sw + (k - 1) * gap > W || sh > c.mh * 0.5) break;
    consider(c);
  }
  const floorCol = Math.min(H * 0.2, (H - (k - 1) * gap) / k);
  for (let sw = 70; sw <= W / 2; sw += 2) {
    const c = fitCol(sw);
    if (c.sh < floorCol) continue;
    if (k * c.sh + (k - 1) * gap > H || sw > c.mw * 0.5) break;
    consider(c);
  }
  if (!best) return null;
  // a size you dragged to (a fraction of the height for a row, of the width for a column), kept within what fits:
  // the small ones no bigger than the main one, and all of them on screen
  const frac = best.side ? userSize?.side : userSize?.row;
  if (frac) {
    if (best.side) {
      const max = Math.min((W - gap) / 2, ((H - (k - 1) * gap) / k) * R);
      best = fitCol(Math.max(Math.min(100, max), Math.min(max, frac * W)));
    } else {
      const max = Math.min((H - gap) / 2, (W - (k - 1) * gap) / k / R);
      best = fitRow(Math.max(Math.min(56, max), Math.min(max, frac * H)));
    }
  }
  const { side, mw, mh, sw, sh } = best;
  const stripLen = side ? k * sh + (k - 1) * gap : k * sw + (k - 1) * gap;
  const groupW = side ? mw + gap + sw : Math.max(mw, stripLen);
  const groupH = side ? Math.max(mh, stripLen) : mh + gap + sh;
  const x0 = (W - groupW) / 2, y0 = (H - groupH) / 2;
  const main = side
    ? { x: x0, y: y0 + (groupH - mh) / 2, w: mw, h: mh }
    : { x: x0 + (groupW - mw) / 2, y: y0, w: mw, h: mh };
  const strip = [];
  for (let i = 0; i < k; i++) {
    strip.push(side
      ? { x: x0 + mw + gap, y: y0 + (groupH - stripLen) / 2 + i * (sh + gap), w: sw, h: sh }
      : { x: x0 + (groupW - stripLen) / 2 + i * (sw + gap), y: y0 + mh + gap, w: sw, h: sh });
  }
  // where the drag handle goes: the gap between the main stream and the others
  const handle = side
    ? { x: x0 + mw, y: y0, w: gap, h: groupH }
    : { x: x0, y: y0 + mh, w: groupW, h: gap };
  return { side, main, strip, handle, small: side ? sw : sh };
}

export class MultiView {
  constructor() {
    this.tiles = new Map(); // channel(lowercase) -> tile record
    this.focusedChannel = null;
    this.rootEl = null;
    this._open = false;
    this._chat = null;         // single shared TwitchChat, follows focus
    this._chatChannel = null;
    this._theater = false;     // theater mode: only the focused tile shows
    this._spotlight = true;    // 3+ tiles: one big + strip (vs even grid)
    this._multiAudio = false;   // multi-audio mode: independent per-tile audio
                                // default OFF = single-focus (a tile click moves audio to it, mutes the rest)
  }

  get isOpen() { return this._open; }

  // re-applied when the shared chat reconnects on focus change
  setLoggedIn(login, userId, displayName) {
    this._login = { login, userId, displayName };
    this._chat?.setLoggedIn(login, userId, displayName);
  }

  setLoggedOut() {
    this._login = null;
    this._chat?.setLoggedOut();
  }

  _ensureRoot() {
    if (this.rootEl) return;
    const root = document.createElement("div");
    root.id = "multiview";
    root.className = "multiview-overlay";
    root.innerHTML = `
      <div class="multiview-body">
        <div class="multiview-grid-wrap">
          <div class="multiview-grid"></div>
          <div class="multiview-empty">
            <div class="mv-empty-title">Watch several streams at once</div>
            <div class="mv-empty-sub">Pick a few below and press Watch, or use + above to add any channel.</div>
            <div class="mv-empty-actions"></div>
            <div class="mv-empty-live"></div>
          </div>
          <div class="multiview-bar multiview-dock" role="toolbar" aria-label="MultiView controls">
            <div class="mv-dock-layouts">
              <button class="mv-dock-layout multiview-icon-btn mv-tip" type="button" data-layout="spotlight" data-tooltip="Focus layout">
                <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M3 4h18v10H3V4zm0 13h5v3H3v-3zm7 0h5v3h-5v-3zm7 0h4v3h-4v-3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
              </button>
              <button class="mv-dock-layout multiview-icon-btn mv-tip" type="button" data-layout="grid" data-tooltip="Grid layout">
                <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
              </button>
              <span class="multiview-bar-divider"></span>
            </div>
            <div class="mv-dock-chips"></div>
            <button class="multiview-followed-btn mv-dock-add mv-tip" type="button" data-tooltip="Add a stream" aria-haspopup="dialog">
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
            </button>
            <span class="multiview-bar-divider"></span>
            <button class="multiview-multiaudio mv-dock-audio mv-tip" type="button" data-tooltip="Solo: you hear the stream you pick">
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4zm12.5 3a4 4 0 00-2-3.5M18.5 12a7 7 0 00-3.5-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span class="mv-dock-audio-label">Solo</span>
            </button>
            <button class="mv-dock-chat multiview-icon-btn mv-tip" type="button" data-tooltip="Hide chat">
              <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M4 5h16v11H9l-5 4V5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
            </button>
            <button class="multiview-autopip multiview-icon-btn mv-tip" type="button" data-tooltip="Auto-PiP on tab-out">
              <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M3 5h18v14H3V5zm10 5h6v5h-6v-5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
            </button>
            <button class="multiview-theater multiview-icon-btn mv-tip" type="button" data-tooltip="Theater (T)">
              <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M3 5h18v14H3V5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
            </button>
            <span class="multiview-bar-divider"></span>
            <button class="multiview-close multiview-icon-btn mv-tip" type="button" data-tooltip="Close (Esc twice)">
              <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
            </button>
            <div class="multiview-followed-panel" role="dialog" aria-label="Add a stream" style="display:none">
              <div class="multiview-followed-header">
                <span>Add a stream</span>
                <button class="multiview-followed-close" type="button" title="Close">&times;</button>
              </div>
              <div class="multiview-add">
                <input type="text" class="multiview-add-input" placeholder="Channel name or link" spellcheck="false" />
                <button class="multiview-add-btn" type="button">Add</button>
              </div>
              <div class="multiview-followed-list"></div>
            </div>
          </div>
        </div>
        <div class="multiview-chat">
          <div class="multiview-chat-header">
            <span class="multiview-chat-title">Chat</span>
            <span class="multiview-chat-channel"></span>
          </div>
          <div class="multiview-chat-body-wrap">
            <div class="multiview-chat-body" id="multiview-chat-body"></div>
            <button id="multiview-jump-to-latest" class="jump-to-latest-btn">
              Chat paused <span id="multiview-jump-to-latest-count"></span>
            </button>
          </div>
          <div class="multiview-chat-status" id="multiview-chat-status"></div>
          <div class="multiview-chat-input-row">
            <div class="multiview-chat-input-wrapper">
              <div id="multiview-chat-input-badge" class="chat-input-badge"></div>
              <textarea id="multiview-chat-input" class="multiview-chat-input"
                        rows="1" placeholder="Send a message" disabled></textarea>
              <button id="multiview-chat-emote-btn" class="chat-emote-btn" type="button" title="Emotes" disabled>
                <svg viewBox="0 0 24 24" width="18" height="18">
                  <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/>
                  <circle cx="8.7" cy="9.8" r="1.15" fill="currentColor"/>
                  <circle cx="15.3" cy="9.8" r="1.15" fill="currentColor"/>
                  <path d="M8 14.2c1 1.3 2.4 2 4 2s3-.7 4-2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
                </svg>
              </button>
            </div>
            <button id="multiview-chat-send" class="multiview-chat-send" disabled>Chat</button>
          </div>
          <div id="multiview-emote-picker-menu" class="emote-picker-menu"></div>
        </div>
      </div>
    `;
    document.body.appendChild(root);
    this.rootEl = root;
    this.gridEl = root.querySelector(".multiview-grid");
    this.emptyEl = root.querySelector(".multiview-empty");
    this.chatChannelEl = root.querySelector(".multiview-chat-channel");

    // the dock floats over the top of the streams and only shows while the mouse moves over them, so the
    // streams get the whole area. it stays while hovered, while it has keyboard focus, while the add panel is
    // open, and while there's nothing to watch yet
    this._barIdleTimer = null;
    const dock = root.querySelector(".multiview-dock");
    this.dockEl = dock;
    const canHide = () => {
      const panelOpen = this.followedPanel && this.followedPanel.style.display !== "none";
      // keyboard focus holds it (a clicked button keeps focus too, but that shouldn't pin it open)
      const keyboardFocus = !!dock.querySelector(":focus-visible");
      return !(dock.matches(":hover") || keyboardFocus || panelOpen || this.tiles.size === 0);
    };
    const hideLater = (ms) => {
      if (this._barIdleTimer) clearTimeout(this._barIdleTimer);
      this._barIdleTimer = setTimeout(() => {
        if (canHide()) root.classList.add("multiview-bar-hidden");
      }, ms);
    };
    const revealBar = () => {
      root.classList.remove("multiview-bar-hidden");
      hideLater(2500);
    };
    const gridWrap = root.querySelector(".multiview-grid-wrap");
    gridWrap?.addEventListener("mousemove", revealBar);
    // leaving the streams (to the chat, or out of the window) hides it sooner
    gridWrap?.addEventListener("mouseleave", () => hideLater(400));
    dock.addEventListener("focusout", () => hideLater(2500));
    this._revealBar = revealBar;
    this.chipsEl = dock.querySelector(".mv-dock-chips");


    // only one shared chat is ever connected, so the global chat-message event stays unambiguous
    this._chat = new TwitchChat({
      container: root.querySelector("#multiview-chat-body"),
      statusEl: root.querySelector("#multiview-chat-status"),
      inputEl: root.querySelector("#multiview-chat-input"),
      sendBtn: root.querySelector("#multiview-chat-send"),
      emoteBtn: root.querySelector("#multiview-chat-emote-btn"),
      emotePickerMenu: root.querySelector("#multiview-emote-picker-menu"),
      inputBadge: root.querySelector("#multiview-chat-input-badge"),
      jumpToLatestBtn: root.querySelector("#multiview-jump-to-latest"),
      jumpToLatestCount: root.querySelector("#multiview-jump-to-latest-count"),
    });

    const input = root.querySelector(".multiview-add-input");
    // a name or a twitch.tv link (channel-input.js). MultiView plays Twitch channels, so a Kick or VOD link, or
    // text that can't be a channel, stays in the box with a note instead of becoming a dead tile
    const add = () => {
      if (!input.value.trim()) return;
      const parsed = parseChannelInput(input.value, "twitch");
      if (!parsed || !parsed.channel || parsed.platform !== "twitch") {
        showAppToast(parsed ? "MultiView plays live Twitch channels" : "That isn't a Twitch channel name or link", { error: true });
        return;
      }
      this.addChannel(parsed.channel);
      input.value = "";
    };
    root.querySelector(".multiview-add-btn").addEventListener("click", add);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
    root.querySelector(".multiview-close").addEventListener("click", () => this.close());
    root.querySelector(".multiview-theater").addEventListener("click", () => this.toggleTheater());
    for (const btn of root.querySelectorAll(".mv-dock-layout")) {
      btn.addEventListener("click", () => {
        this._spotlight = btn.dataset.layout === "spotlight";
        this._syncDockButtons();
        this._refreshLayout();
      });
    }
    // shares the single-view setting's localStorage key, so toggling either stays in sync (one global preference)
    const autoPipBtn = root.querySelector(".multiview-autopip");
    const syncAutoPipBtn = () => {
      autoPipBtn.classList.toggle("active", localStorage.getItem("autoPipOnBlur") === "1");
    };
    syncAutoPipBtn();
    autoPipBtn.addEventListener("click", () => {
      const next = localStorage.getItem("autoPipOnBlur") !== "1";
      localStorage.setItem("autoPipOnBlur", next ? "1" : "0");
      syncAutoPipBtn();
    });
    root.querySelector(".multiview-multiaudio").addEventListener("click", () => this.toggleMultiAudio());
    // hide the chat sidebar so the streams get its width; remembered. chat stays connected meanwhile
    root.querySelector(".mv-dock-chat").addEventListener("click", () => {
      this._setChatHidden(!root.classList.contains("multiview-chat-hidden"));
    });
    this._setChatHidden(localStorage.getItem("multiviewChatHidden") === "1", { save: false });

    this.followedPanel = root.querySelector(".multiview-followed-panel");
    this.followedListEl = root.querySelector(".multiview-followed-list");
    root.querySelector(".multiview-followed-btn")
      .addEventListener("click", () => this._toggleFollowedPanel());
    root.querySelector(".multiview-followed-close")
      .addEventListener("click", () => this._toggleFollowedPanel(false));
    // the add box is a text field, so the window's Escape handler skips it: close the panel from here
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.stopPropagation(); this._toggleFollowedPanel(false); }
    });
    // a click outside the dock closes the add panel
    document.addEventListener("mousedown", (e) => {
      if (!this._open || !this.followedPanel || this.followedPanel.style.display === "none") return;
      if (!dock.contains(e.target)) this._toggleFollowedPanel(false);
    });
    this._syncDockButtons();
  }

  _setChatHidden(hidden, { save = true } = {}) {
    if (!this.rootEl) return;
    this.rootEl.classList.toggle("multiview-chat-hidden", hidden);
    const btn = this.rootEl.querySelector(".mv-dock-chat");
    btn.classList.toggle("active", hidden);
    btn.dataset.tooltip = hidden ? "Show chat" : "Hide chat";
    if (save) { try { localStorage.setItem("multiviewChatHidden", hidden ? "1" : "0"); } catch { /* ignore */ } }
    if (this._open) this._refreshLayout();
  }

  // layout buttons and the Solo/Mix label follow the current state
  _syncDockButtons() {
    if (!this.rootEl) return;
    for (const btn of this.rootEl.querySelectorAll(".mv-dock-layout")) {
      btn.classList.toggle("active", (btn.dataset.layout === "spotlight") === this._spotlight);
    }
    const audioBtn = this.rootEl.querySelector(".mv-dock-audio");
    if (audioBtn) {
      audioBtn.classList.toggle("active", this._multiAudio);
      audioBtn.querySelector(".mv-dock-audio-label").textContent = this._multiAudio ? "Mix" : "Solo";
      audioBtn.dataset.tooltip = this._multiAudio
        ? "Mix: every stream keeps its own volume"
        : "Solo: you hear the stream you pick";
    }
  }

  // one chip per stream in the dock, in the grid's order: picture + name (click to watch its chat, and in Solo
  // to hear it), a volume slider while it has sound, and a speaker button that works like the tile's
  _renderDockChips() {
    if (!this.chipsEl) return;
    this._hideChipCard();
    this.chipsEl.innerHTML = "";
    const order = this.gridEl ? [...this.gridEl.children].map((el) => el.dataset.channel) : [...this.tiles.keys()];
    for (const channel of order) {
      const rec = this.tiles.get(channel);
      if (!rec) continue;
      const chip = document.createElement("div");
      chip.className = "mv-chip" + (channel === this.focusedChannel ? " focused" : "");
      chip.dataset.channel = channel;
      chip.innerHTML = `
        <button class="mv-chip-main" type="button">
          <span class="mv-chip-avatar">${this._escape(channel.charAt(0).toUpperCase())}</span>
          <span class="mv-chip-name">${this._escape(rec.displayName || channel)}</span>
        </button>
        <input class="mv-chip-volume" type="range" min="0" max="1" step="0.05" value="0" aria-label="Volume for ${this._escape(channel)}" />
        <button class="mv-chip-mute" type="button"></button>
      `;
      chip.querySelector(".mv-chip-main").addEventListener("click", () => {
        if (this._chipJustDragged) return; // the click that ends a drag
        if (this.focusedChannel !== channel) this.focus(channel);
      });
      // drag a chip onto another to swap where those two streams sit
      chip.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest(".mv-chip-volume, .mv-chip-mute")) return;
        this._maybeBeginChipDrag(channel, chip, e);
      });
      // hover card: title, game, viewers, time live
      chip.addEventListener("mouseenter", () => this._scheduleChipCard(channel, chip));
      chip.addEventListener("mouseleave", () => this._hideChipCard());
      chip.querySelector(".mv-chip-mute").addEventListener("click", () => {
        if (this._multiAudio || this.focusedChannel === channel) this.toggleTileMute(channel);
        else this.focus(channel);
      });
      chip.querySelector(".mv-chip-volume")
        .addEventListener("input", (e) => this.setTileVolume(channel, parseFloat(e.target.value)));
      rec.chipEl = chip;
      this.chipsEl.appendChild(chip);
      this._setChipAvatar(rec);
      this._updateTileAudioUi(rec);
    }
  }

  _maybeBeginChipDrag(channel, chip, down) {
    const sx = down.clientX, sy = down.clientY;
    let dragging = false, over = null;
    const clearOver = () => { over?.classList.remove("mv-chip-dropover"); over = null; };
    const onMove = (e) => {
      if (!dragging) {
        if (Math.abs(e.clientX - sx) < 6 && Math.abs(e.clientY - sy) < 6) return;
        dragging = true;
        this._hideChipCard();
        chip.classList.add("mv-chip-dragging");
      }
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".mv-chip");
      if (target && target !== chip) {
        if (target !== over) { clearOver(); over = target; over.classList.add("mv-chip-dropover"); }
      } else clearOver();
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (!dragging) return;
      chip.classList.remove("mv-chip-dragging");
      const targetCh = over?.dataset.channel;
      clearOver();
      this._chipJustDragged = true;
      setTimeout(() => { this._chipJustDragged = false; }, 0);
      if (targetCh && targetCh !== channel) this._swapTiles(channel, targetCh);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // stream info for a tile's hover overlay, looked up at most once a minute per stream. the overlay fills in
  // when the answer arrives, so the first hover can take a moment
  async _refreshTileInfo(rec) {
    this._streamInfoCache ||= new Map();
    const hit = this._streamInfoCache.get(rec.channel);
    if (hit) this._fillTileInfo(rec, hit.info);
    if (hit && Date.now() - hit.at < 60000) return;
    if (rec._infoLoading) return;
    rec._infoLoading = true;
    try {
      const info = JSON.parse(await invoke("get_stream_for_login", { login: rec.channel }));
      this._streamInfoCache.set(rec.channel, { at: Date.now(), info });
      if (this.tiles.get(rec.channel) === rec) this._fillTileInfo(rec, info);
    } catch { /* logged out or offline network: the name alone stays */ }
    rec._infoLoading = false;
  }

  // the same lines as single view's stream info overlay (channel-info-bar.js updateStreamInfoOverlay)
  _fillTileInfo(rec, info) {
    const el = rec.tileEl;
    const prof = this._profileCache?.get(rec.channel);
    const live = info && info.type;
    el.querySelector(".mv-tile-dname").textContent = (live && info.user_name) || prof?.name || rec.channel;
    el.querySelector(".mv-tile-badge").style.display = prof?.partner ? "inline-block" : "none";
    const av = el.querySelector(".mv-tile-avatar");
    if (prof?.avatar && av.hidden) { av.src = smallAvatar(prof.avatar); av.hidden = false; }
    let meta = info === undefined ? "" : "Offline"; // undefined: not looked up yet
    if (live) {
      const game = info.game_name ? `Playing ${info.game_name}` : "";
      const viewers = typeof info.viewer_count === "number" ? `${info.viewer_count.toLocaleString()} viewers` : "";
      meta = game && viewers ? `${game} for ${viewers}` : (game || viewers);
    }
    el.querySelector(".mv-tile-meta").textContent = meta;
    el.querySelector(".mv-tile-title").textContent = live ? (info.title || "") : "";
  }

  // tiles whose top edge sits under the top bar get their info lowered below it, so the bar doesn't cover it
  _placeTileInfo() {
    if (!this.dockEl || !this._open) return;
    const d = this.dockEl.getBoundingClientRect();
    for (const rec of this.tiles.values()) {
      const t = rec.tileEl.getBoundingClientRect();
      const overlaps = t.top < d.bottom && t.bottom > d.top && t.left < d.right && t.right > d.left;
      rec.tileEl.style.setProperty("--mv-info-top", overlaps ? `${Math.round(d.bottom - t.top + 8)}px` : "12px");
    }
  }

  // the chip hover card shares the tiles' stream-info cache; a short delay so sweeping across the dock doesn't
  // flash cards
  _scheduleChipCard(channel, chip) {
    this._hideChipCard();
    this._chipCardTimer = setTimeout(async () => {
      const rec = this.tiles.get(channel);
      if (!rec) return;
      await this._refreshTileInfo(rec);
      const hit = this._streamInfoCache?.get(channel);
      if (!hit || !chip.isConnected || !chip.matches(":hover") || chip.classList.contains("mv-chip-dragging")) return;
      this._showChipCard(chip, hit.info);
    }, 350);
  }

  _showChipCard(chip, info) {
    this._chipCard?.remove();
    const card = document.createElement("div");
    card.className = "mv-chip-card";
    if (!info || !info.type) {
      card.innerHTML = `<div class="mv-chip-card-meta">Offline</div>`;
    } else {
      const meta = [info.game_name, `${formatViewerCount(info.viewer_count || 0)} watching`, this._liveFor(info.started_at)]
        .filter(Boolean).map((t) => this._escape(t)).join(" · ");
      card.innerHTML = `<div class="mv-chip-card-title">${this._escape(info.title || "")}</div><div class="mv-chip-card-meta">${meta}</div>`;
    }
    this.dockEl.appendChild(card);
    // under the chip, kept inside the dock's width
    const d = this.dockEl.getBoundingClientRect(), c = chip.getBoundingClientRect();
    card.style.left = `${Math.max(0, Math.min(d.width - card.offsetWidth, c.left - d.left + c.width / 2 - card.offsetWidth / 2))}px`;
    this._chipCard = card;
  }

  _hideChipCard() {
    if (this._chipCardTimer) { clearTimeout(this._chipCardTimer); this._chipCardTimer = null; }
    this._chipCard?.remove();
    this._chipCard = null;
  }

  // ---- each tile's player bar: play/pause, a seek bar over the whole broadcast, time behind live, Live ----
  // a tile plays the live playlist (its buffer is Settings > Player > Live rewind long). rewinding further switches
  // it to the stream's in-progress recording at that point, like the main player's live DVR, and Live switches back

  _wireTilePlayer(rec) {
    const el = rec.tileEl;
    const v = rec.videoEl;
    el.querySelector(".mv-tile-play").addEventListener("click", (e) => { e.stopPropagation(); this._togglePlay(rec); });
    el.querySelector(".mv-tile-live").addEventListener("click", (e) => { e.stopPropagation(); this._goLive(rec); });
    for (const ev of ["play", "pause", "playing", "waiting"]) v.addEventListener(ev, () => this._updateTileBar(rec));
    const seek = el.querySelector(".mv-seek");
    const ratioAt = (x) => {
      const r = seek.getBoundingClientRect();
      return Math.max(0, Math.min(1, (x - r.left) / r.width));
    };
    // the recording's playlist is resolved the first time you reach for the bar, not for every tile up front
    seek.addEventListener("mouseenter", () => this._prefetchDvr(rec));
    seek.addEventListener("mousemove", (e) => this._showSeekTip(rec, ratioAt(e.clientX)));
    seek.addEventListener("mouseleave", () => seek.classList.remove("show-tip"));
    seek.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      seek.setPointerCapture(e.pointerId);
      rec._scrub = ratioAt(e.clientX);
      this._updateTileBar(rec);
      const move = (m) => { rec._scrub = ratioAt(m.clientX); this._showSeekTip(rec, rec._scrub); this._updateTileBar(rec); };
      const up = () => {
        seek.removeEventListener("pointermove", move);
        seek.removeEventListener("pointerup", up);
        seek.removeEventListener("pointercancel", up);
        const ratio = rec._scrub;
        rec._scrub = null;
        const t = this._tileTimeline(rec);
        if (t.total > 0) this._seekTile(rec, t.total * (1 - ratio));
      };
      seek.addEventListener("pointermove", move);
      seek.addEventListener("pointerup", up);
      seek.addEventListener("pointercancel", up);
    });
  }

  // the stream's in-progress recording (Twitch makes one when the channel saves VODs). without it, rewinding
  // reaches only as far back as the tile's buffer
  async _loadDvrInfo(rec) {
    if (rec._dvrInfoLoading) return;
    rec._dvrInfoLoading = true;
    try {
      const info = JSON.parse(await invoke("get_live_vod_info", { login: rec.channel }));
      if (info?.video_id && info?.created_at && this.tiles.get(rec.channel) === rec) {
        rec.dvrInfo = { videoId: info.video_id, startedAt: new Date(info.created_at).getTime() };
        this._updateTileBar(rec);
      }
    } catch { /* no recording: rewinding stays within the buffer */ }
    rec._dvrInfoLoading = false;
  }

  _prefetchDvr(rec) {
    if (!rec.dvrInfo || rec._dvrPrefetching) return;
    if (this._dvrReady(rec)) return;
    rec._dvrPrefetching = true;
    this._dvrSource(rec)
      .then((src) => { if (src.multi || src.quality === rec.quality) rec.dvrM3u8 = src; })
      .catch(() => {})
      .finally(() => { rec._dvrPrefetching = false; });
  }

  // the recording's playlist looked up already, and usable at the tile's quality
  _dvrReady(rec) { return !!rec.dvrM3u8 && (rec.dvrM3u8.multi || rec.dvrM3u8.quality === rec.quality); }

  // straight from Twitch with every quality in it (multi), else streamlink's for one quality (sub-only recordings)
  async _dvrSource(rec, { fast = true } = {}) {
    const { quality } = rec;
    const videoId = rec.dvrInfo.videoId;
    if (fast && Hls.isSupported()) {
      try {
        return { quality, multi: true, url: await invoke("get_vod_preview_url", { videoId }) };
      } catch (err) { console.warn(`[multiview] ${rec.channel}: recording via streamlink:`, err); }
    }
    return { quality, multi: false, url: await invoke("get_vod_m3u8_url", { videoId, quality: this._streamlinkQuality(rec) }) };
  }

  async _liveSource(rec) {
    const { quality } = rec;
    const failed = rec.fastFailedAt && Date.now() - rec.fastFailedAt < FAST_RETRY_MS;
    if (!failed && Hls.isSupported()) {
      try {
        return { quality, multi: true, url: await invoke("get_live_preview_url", { channel: rec.channel, tile: true }) };
      } catch (err) {
        rec.fastFailedAt = Date.now();
        console.warn(`[multiview] ${rec.channel}: using streamlink:`, err);
      }
    }
    return { quality, multi: false, url: await invoke("get_live_m3u8_url", { channel: rec.channel, quality: this._streamlinkQuality(rec) }) };
  }

  // streamlink's playlist holds one quality: for Auto, the one that fits the tile as it is now (streamlink takes the
  // first in the list that the channel has)
  _streamlinkQuality(rec) {
    if (rec.quality !== "auto") return rec.quality;
    const h = rec.videoEl.clientHeight * (window.devicePixelRatio || 1);
    if (h > 0 && h <= 500) return "480p,480p30,720p,720p60,best";
    if (h > 0 && h <= 760) return "720p60,720p,best";
    return "best";
  }

  // play the picked quality, or for Auto the best one that fits the tile (hls.js follows its size from then on)
  _applyQuality(rec) {
    const hls = rec.hls;
    if (!hls || !rec.multi || !hls.levels?.length) return;
    if (rec._awayLow) {
      hls.loadLevel = 0; // before the cap goes, or it'd jump to Source first
      hls.capLevelToPlayerSize = false;
    } else if (rec.quality === "auto") {
      hls.capLevelToPlayerSize = true;
      if (!hls.autoLevelEnabled) hls.nextLevel = -1;
    } else {
      const i = levelFor(hls.levels, rec.quality);
      if (hls.autoLevelEnabled || hls.loadLevel !== i) hls.nextLevel = i;
      hls.capLevelToPlayerSize = false;
    }
  }

  // hls.js for a tile. with every quality in the playlist, the tile's own choice goes on top
  _attachTile(rec, src, opts) {
    if (rec.hls) { rec.hls.destroy(); rec.hls = null; }
    rec.multi = src.multi;
    const hls = attachHlsVod(rec.videoEl, src.url, { smallPlayer: true, startHigh: true, ...opts });
    rec.hls = hls;
    if (hls && src.multi) {
      const apply = () => { if (rec.hls === hls) this._applyQuality(rec); };
      if (hls.levels?.length) apply(); else hls.once(Hls.Events.MANIFEST_PARSED, apply);
      // the playlist itself won't load (an offline channel, say): on to streamlink at once. attachHlsVod's own
      // retries are for a stream that was already playing
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal && !hls.levels?.length && rec.hls === hls) { rec.hls = null; hls.destroy(); opts.onFatalError?.(data); }
      });
    }
  }

  // minimized or in the tray for a while: nobody sees the tiles. the ones you can't hear stop downloading and
  // decoding, the ones you can play on at their lowest quality. back: each picks up at the live edge
  _syncAway() {
    clearTimeout(this._awayTimer);
    this._awayTimer = null;
    if (this._open && isAway()) {
      this._awayTimer = setTimeout(() => {
        if (!this._open || !isAway()) return;
        for (const rec of this.tiles.values()) {
          const v = rec.videoEl;
          if (rec._awayStopped || v.paused) continue; // paused by you: stays as it is
          const live = !rec.dvr && this._tileTimeline(rec).behind < 15;
          if ((v.muted || !v.volume) && live && rec.hls) {
            rec._awayStopped = true;
            v.pause();
            rec.hls.stopLoad();
          } else if (rec.multi) {
            rec._awayLow = true;
            this._applyQuality(rec);
          }
        }
      }, AWAY_AFTER_MS);
      return;
    }
    for (const rec of this.tiles.values()) {
      if (rec._awayLow) { rec._awayLow = false; this._applyQuality(rec); }
      if (rec._awayStopped) {
        // what it had is long out of date: load it again rather than catch up
        this._loadVideo(rec, rec.tileEl.querySelector(".multiview-tile-loading"))
          .finally(() => { rec._awayStopped = false; this._restoreTileAudio(rec); });
      }
    }
  }

  // where a tile is, in seconds: total = the bar's length (the whole broadcast when there's a recording, else the
  // buffer), pos = where playback is on it, behind = how far behind live
  _tileTimeline(rec) {
    const v = rec.videoEl;
    const now = Date.now();
    // the recording trails the live edge by about this much (same allowance as the main player)
    const VOD_LAG = 45;
    if (rec.dvr && rec.dvrInfo) {
      const total = Math.max(1, (now - rec.dvrInfo.startedAt) / 1000);
      const pos = Math.min(total, (v.currentTime || 0) + VOD_LAG);
      return { total, pos, behind: Math.max(0, total - pos), bufStartBehind: total };
    }
    const liveEdge = Number.isFinite(rec.hls?.liveSyncPosition) && rec.hls.liveSyncPosition
      ? rec.hls.liveSyncPosition
      : (v.seekable.length ? v.seekable.end(v.seekable.length - 1) : v.currentTime || 0);
    const behind = Math.max(0, liveEdge - (v.currentTime || 0));
    // as far back as the live playlist's window or the kept buffer reach, whichever is further
    let bufStart = v.currentTime || 0;
    if (v.buffered.length) bufStart = Math.min(bufStart, v.buffered.start(0));
    if (v.seekable.length) bufStart = Math.min(bufStart, v.seekable.start(0));
    const bufStartBehind = Math.max(behind, liveEdge - bufStart);
    if (rec.dvrInfo) {
      const total = Math.max(1, (now - rec.dvrInfo.startedAt) / 1000);
      return { total, pos: Math.max(0, total - behind), behind, bufStartBehind };
    }
    const total = Math.max(1, bufStartBehind);
    return { total, pos: total - behind, behind, bufStartBehind };
  }

  // where the focused stream is in its recording's timeline, for chat replay: the recording's own time when
  // playing it, else the same mapping _enterDvr uses from "seconds behind live"
  _replayPosition(rec) {
    if (rec.dvr) return rec.videoEl.currentTime || 0;
    if (!rec.dvrInfo) return 0;
    const elapsed = (Date.now() - rec.dvrInfo.startedAt) / 1000;
    return Math.max(0, elapsed - this._tileTimeline(rec).behind - 45);
  }

  _seekBy(rec, secs) {
    const t = this._tileTimeline(rec);
    this._seekTile(rec, Math.max(0, t.behind - secs));
  }

  // go to `behind` seconds behind live: within the buffer it's a plain seek; further back needs the recording
  async _seekTile(rec, behind) {
    const v = rec.videoEl;
    if (behind < 4) return this._goLive(rec);
    if (rec.dvr) {
      const t = this._tileTimeline(rec);
      const target = t.total - behind - 45;
      // past the end of the recording (it trails live): back to live instead of stalling at its end
      if (Number.isFinite(v.duration) && target > v.duration - 3) return this._goLive(rec);
      v.currentTime = Math.max(0, target);
      v.play().catch(() => {});
      this._updateTileBar(rec);
      return;
    }
    const t = this._tileTimeline(rec);
    if (behind <= t.bufStartBehind || !rec.dvrInfo) {
      const liveEdge = (v.currentTime || 0) + t.behind;
      v.currentTime = liveEdge - Math.min(behind, t.bufStartBehind);
      v.play().catch(() => {});
      this._updateTileBar(rec);
      return;
    }
    await this._enterDvr(rec, behind);
  }

  async _enterDvr(rec, behind, { fast = true } = {}) {
    if (!rec.dvrInfo) return;
    const loadingEl = rec.tileEl.querySelector(".multiview-tile-loading");
    try {
      if (loadingEl) { loadingEl.style.display = ""; loadingEl.textContent = "Rewinding..."; }
      const src = this._dvrReady(rec) ? rec.dvrM3u8 : await this._dvrSource(rec, { fast });
      rec.dvrM3u8 = src;
      if (this.tiles.get(rec.channel) !== rec) return; // removed meanwhile
      const elapsed = (Date.now() - rec.dvrInfo.startedAt) / 1000;
      const offset = Math.max(0, elapsed - behind - 45);
      this._attachTile(rec, src, {
        startPosition: offset,
        onFatalError: () => {
          if (!src.multi || rec.dvrM3u8 !== src || !rec.dvr) return;
          rec.dvrM3u8 = null;
          this._enterDvr(rec, this._tileTimeline(rec).behind, { fast: false });
        },
      });
      rec.dvr = { videoId: rec.dvrInfo.videoId };
      this._restoreTileAudio(rec);
      if (loadingEl) loadingEl.style.display = "none";
      if (this.focusedChannel === rec.channel) this._connectChat(rec.channel); // chat switches to the replay
    } catch (err) {
      if (loadingEl) loadingEl.style.display = "none";
      showAppToast("Couldn't rewind that stream", { error: true });
    }
    this._updateTileBar(rec);
  }

  async _goLive(rec) {
    const v = rec.videoEl;
    if (rec.dvr) {
      rec.dvr = null;
      const loadingEl = rec.tileEl.querySelector(".multiview-tile-loading");
      if (loadingEl) { loadingEl.style.display = ""; loadingEl.textContent = "Back to live..."; }
      await this._loadVideo(rec, loadingEl);
      this._restoreTileAudio(rec);
      if (this.focusedChannel === rec.channel) this._connectChat(rec.channel); // chat back to live
    } else {
      const t = this._tileTimeline(rec);
      v.currentTime = (v.currentTime || 0) + t.behind;
    }
    v.play().catch(() => {});
    this._updateTileBar(rec);
  }

  _togglePlay(rec) {
    const v = rec.videoEl;
    if (v.paused) v.play().catch(() => {}); else v.pause();
    this._updateTileBar(rec);
  }

  // a reattached player starts muted at full volume: give it back the tile's own sound
  _restoreTileAudio(rec) {
    const vol = rec.volumeLevel ?? 0;
    rec.videoEl.volume = vol;
    rec.videoEl.muted = vol === 0 || !!rec.userMuted || (!this._multiAudio && this.focusedChannel !== rec.channel);
    if (!rec.videoEl.muted) rec.videoEl.play().catch(() => {});
    this._updateTileAudioUi(rec);
  }

  _fmtBehind(secs) {
    const s = Math.round(secs);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return `-${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(r).padStart(2, "0")}`;
  }

  _showSeekTip(rec, ratio) {
    const seek = rec.tileEl.querySelector(".mv-seek");
    const tip = seek.querySelector(".mv-seek-tip");
    const t = this._tileTimeline(rec);
    const behind = t.total * (1 - ratio);
    tip.textContent = behind < 4 ? "Live" : this._fmtBehind(behind);
    tip.style.left = `${ratio * 100}%`;
    seek.classList.add("show-tip");
  }

  _updateTileBar(rec) {
    const el = rec.tileEl;
    if (!el.isConnected || rec._awayStopped) return; // stopped while minimized isn't "rewound"
    const v = rec.videoEl;
    const play = el.querySelector(".mv-tile-play");
    const paused = v.paused;
    if (play._paused !== paused) {
      play._paused = paused;
      play.innerHTML = paused ? MV_ICONS.play : MV_ICONS.pause;
      play.title = paused ? "Play (Space)" : "Pause (Space)";
    }
    const t = this._tileTimeline(rec);
    const ratio = rec._scrub ?? (t.total ? t.pos / t.total : 1);
    el.querySelector(".mv-seek-fill").style.width = `${(ratio * 100).toFixed(2)}%`;
    // the part you can rewind to without the recording: the buffer, at the bar's right end
    const bufFrac = rec.dvr ? 0 : Math.min(1, t.bufStartBehind / t.total);
    const buf = el.querySelector(".mv-seek-buffer");
    buf.style.left = `${((1 - bufFrac) * 100).toFixed(2)}%`;
    buf.style.width = `${(bufFrac * 100).toFixed(2)}%`;
    const atLive = !rec.dvr && t.behind < 4 && !paused;
    const live = el.querySelector(".mv-tile-live");
    live.classList.toggle("is-live", atLive);
    // at the live edge it says Live, paused or not (the dot only lights while it plays)
    const label = !rec.dvr && t.behind < 4 ? "Live" : this._fmtBehind(t.behind);
    const labelEl = live.querySelector(".mv-live-label");
    if (labelEl.textContent !== label) labelEl.textContent = label;
    live.title = atLive ? "Live" : "Jump to live";
    el.classList.toggle("mv-tile-rewound", !atLive);
    // behind live past a few seconds counts as rewound (a little slack either way so it doesn't flip back and
    // forth at the edge); the focused stream's chat follows
    const rewound = !!rec.dvr || (rec._rewound ? t.behind > 4 : t.behind > 10);
    if (rewound !== !!rec._rewound) {
      rec._rewound = rewound;
      if (this.focusedChannel === rec.channel) this._connectChat(rec.channel);
    }
    el.classList.toggle("mv-tile-paused", paused); // like the main player, the controls stay up while paused
  }

  // "live 2h 14m"
  _liveFor(startedAt) {
    const t = Date.parse(startedAt);
    if (!t) return "";
    const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
    const h = Math.floor(mins / 60), m = mins % 60;
    return `live ${h ? `${h}h ` : ""}${m}m`;
  }

  // picture and display name for a chip: from the followed list when it has them, else one lookup per channel
  async _setChipAvatar(rec) {
    this._profileCache ||= new Map();
    let prof = this._profileCache.get(rec.channel);
    if (!prof) {
      const followed = this._followedCache?.find((r) => r.login === rec.channel);
      if (followed?.avatar) prof = { avatar: followed.avatar, name: followed.name };
    }
    // one lookup per channel even when the followed list had the picture: it also says whether they're a partner
    if (!prof || prof.partner === undefined) {
      try {
        const u = JSON.parse(await invoke("get_user_by_login", { login: rec.channel }));
        const user = Array.isArray(u) ? u[0] : u;
        if (user?.login || user?.display_name) {
          prof = { avatar: user.profile_image_url || prof?.avatar || "", name: user.display_name || prof?.name || rec.channel, partner: user.broadcaster_type === "partner" };
        }
      } catch { /* the letter stays */ }
    }
    if (!prof) return;
    this._profileCache.set(rec.channel, prof);
    rec.displayName = prof.name;
    this._fillTileInfo(rec, this._streamInfoCache?.get(rec.channel)?.info);
    const chip = rec.chipEl;
    if (!chip || !chip.isConnected) return;
    const nameEl = chip.querySelector(".mv-chip-name");
    if (nameEl && prof.name) nameEl.textContent = prof.name;
    const av = chip.querySelector(".mv-chip-avatar");
    if (av && prof.avatar) {
      const img = document.createElement("img");
      img.className = "mv-chip-avatar";
      img.alt = "";
      img.src = smallAvatar(prof.avatar);
      av.replaceWith(img);
    }
  }

  // safe for text and for quoted attribute values
  _escape(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  _toggleFollowedPanel(force) {
    if (!this.followedPanel) return;
    const show = force ?? this.followedPanel.style.display === "none";
    this.followedPanel.style.display = show ? "" : "none";
    this.rootEl?.querySelector(".mv-dock-add")?.setAttribute("aria-expanded", String(show));
    if (show) setTimeout(() => this.rootEl?.querySelector(".multiview-add-input")?.focus(), 0);
    if (show) {
      // show cached rows instantly if we have them, then refresh in the background
      if (this._followedCache) {
        this._renderFollowedRows(this._followedCache);
      }
      this._loadFollowed();
    }
  }

  // render names first, then enrich with live status + avatars, so the panel isn't blocked on all three calls
  async _loadFollowed() {
    if (!this.followedListEl) return;
    if (!this._followedCache) {
      this.followedListEl.innerHTML = '<div class="multiview-followed-loading">Loading...</div>';
    }
    let followedRows;
    try {
      followedRows = JSON.parse(await invoke("get_followed_channels"));
    } catch (err) {
      if (!this._followedCache) {
        this.followedListEl.innerHTML =
          '<div class="multiview-followed-empty">Couldn\'t load followed channels. '
          + 'Are you logged in to Twitch?</div>';
      }
      return;
    }
    if (!followedRows.length) {
      this.followedListEl.innerHTML =
        '<div class="multiview-followed-empty">You don\'t follow any channels yet.</div>';
      return;
    }

    const baseRows = followedRows.map((r) => ({
      login: (r.broadcaster_login || r.broadcaster_name || "").toLowerCase(),
      name: r.broadcaster_name || r.broadcaster_login || "",
      broadcaster_id: r.broadcaster_id,
      avatar: "", live: false, viewers: 0, game: "",
    })).filter((r) => r.login);
    baseRows.sort((a, b) => a.name.localeCompare(b.name));
    if (!this._followedCache) this._renderFollowedRows(baseRows);

    const ids = followedRows.map((r) => r.broadcaster_id);
    let liveRows = [];
    const avatarById = new Map();
    try {
      const [liveRes, usersRes] = await Promise.allSettled([
        invoke("get_streams_for_users", { broadcasterIds: ids }),
        invoke("get_users_info", { userIds: ids }),
      ]);
      if (liveRes.status === "fulfilled") liveRows = JSON.parse(liveRes.value);
      if (usersRes.status === "fulfilled" && usersRes.value) {
        for (const u of JSON.parse(usersRes.value)) avatarById.set(u.id, u.profile_image_url);
      }
    } catch { /* non-fatal */ }
    const liveById = new Map(liveRows.map((s) => [s.user_id, s]));

    const rows = baseRows.map((r) => {
      const live = liveById.get(r.broadcaster_id);
      return {
        ...r,
        avatar: avatarById.get(r.broadcaster_id) || "",
        live: Boolean(live),
        viewers: live ? (live.viewer_count || 0) : 0,
        game: live ? (live.game_name || "") : "",
      };
    });
    rows.sort((a, b) => {
      if (a.live !== b.live) return a.live ? -1 : 1;
      if (a.live) return b.viewers - a.viewers;
      return a.name.localeCompare(b.name);
    });

    this._followedCache = rows; // instant on next open
    this._renderFollowedRows(rows);
    this._renderEmptyState();
  }

  _renderFollowedRows(rows) {
    if (!this.followedListEl) return;
    this.followedListEl.innerHTML = "";
    for (const r of rows) {
      const item = document.createElement("button");
      item.className = "multiview-followed-item" + (r.live ? " is-live" : "");
      const already = this.tiles.has(r.login);
      const avatar = r.avatar
        ? `<img class="multiview-followed-avatar" src="${this._escape(smallAvatar(r.avatar))}" alt="" />`
        : `<span class="multiview-followed-avatar multiview-followed-avatar-fallback">${this._escape(r.name.charAt(0).toUpperCase())}</span>`;
      const sub = r.live
        ? `<span class="multiview-followed-sub">${r.game ? this._escape(r.game) : "Live"}</span>`
        : `<span class="multiview-followed-sub offline">Offline</span>`;
      item.innerHTML = `
        <span class="multiview-followed-avatar-wrap">
          ${avatar}
          ${r.live ? '<span class="multiview-followed-live-dot"></span>' : ''}
        </span>
        <span class="multiview-followed-text">
          <span class="multiview-followed-name">${this._escape(r.name)}</span>
          ${sub}
        </span>
        ${r.live ? `<span class="multiview-followed-viewers">${this._formatViewers(r.viewers)}</span>` : ''}
        <span class="multiview-followed-add">${already ? "✓" : "+"}</span>
      `;
      if (already) item.classList.add("added");
      item.addEventListener("click", () => {
        if (this.tiles.has(r.login)) return;
        this.addChannel(r.login);
        item.classList.add("added");
        item.querySelector(".multiview-followed-add").textContent = "✓";
      });
      this.followedListEl.appendChild(item);
    }
  }

  // nothing added yet: the last session to reopen, and your live follows as one-click cards (from the same
  // followed list the + panel shows)
  _renderEmptyState() {
    if (!this.emptyEl || this.tiles.size) return;
    const actions = this.emptyEl.querySelector(".mv-empty-actions");
    const liveEl = this.emptyEl.querySelector(".mv-empty-live");
    actions.innerHTML = "";
    let last = null;
    try { last = JSON.parse(localStorage.getItem("multiviewLastSession") || "null"); } catch { last = null; }
    if (last?.channels?.length >= 2) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mv-empty-reopen";
      const names = last.channels.slice(0, 4).join(", ") + (last.channels.length > 4 ? ` +${last.channels.length - 4}` : "");
      btn.innerHTML = `<span class="mv-empty-reopen-label">Reopen last session</span><span class="mv-empty-reopen-names">${this._escape(names)}</span>`;
      btn.addEventListener("click", () => {
        const chans = last.channels.slice(0, 9);
        this._preferFocus = chans[0];
        for (const ch of chans) this.addChannel(ch);
      });
      actions.appendChild(btn);
    }
    liveEl.innerHTML = "";
    const live = (this._followedCache || []).filter((r) => r.live).slice(0, 12);
    if (!this._followedCache) {
      liveEl.innerHTML = this._followedTried
        ? '<div class="mv-empty-note">No live channels to suggest right now.</div>'
        : '<div class="mv-empty-note">Loading your live channels…</div>';
      return;
    }
    if (!live.length) {
      liveEl.innerHTML = '<div class="mv-empty-note">None of the channels you follow are live right now.</div>';
      return;
    }
    const head = document.createElement("div");
    head.className = "mv-empty-head";
    head.textContent = "Live now from your follows";
    liveEl.appendChild(head);
    // picking, not adding: tick a few, then start them together (adding on click started one at a time, and the
    // list went away as soon as the first loaded)
    this._emptyPicks ||= new Set();
    for (const login of [...this._emptyPicks]) if (!live.some((r) => r.login === login)) this._emptyPicks.delete(login);
    const grid = document.createElement("div");
    grid.className = "mv-empty-grid";
    const watch = document.createElement("button");
    watch.type = "button";
    watch.className = "mv-empty-watch";
    const syncWatch = () => {
      const n = this._emptyPicks.size;
      watch.disabled = n === 0;
      watch.textContent = n ? `Watch ${n} stream${n === 1 ? "" : "s"}` : "Pick streams to watch";
    };
    watch.addEventListener("click", () => {
      const picks = [...this._emptyPicks]; // in the order you picked them
      this._emptyPicks.clear();
      this._preferFocus = picks[0];
      for (const login of picks) this.addChannel(login);
    });
    for (const r of live) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mv-empty-card" + (this._emptyPicks.has(r.login) ? " picked" : "");
      b.setAttribute("aria-pressed", String(this._emptyPicks.has(r.login)));
      const avatar = r.avatar
        ? `<img class="mv-empty-avatar" src="${this._escape(smallAvatar(r.avatar))}" alt="" />`
        : `<span class="mv-empty-avatar">${this._escape(r.name.charAt(0).toUpperCase())}</span>`;
      b.innerHTML = `${avatar}<span class="mv-empty-text"><span class="mv-empty-name">${this._escape(r.name)}</span><span class="mv-empty-game">${this._escape(r.game || "Live")}</span></span><span class="mv-empty-viewers">${this._formatViewers(r.viewers)}</span><span class="mv-empty-plus" aria-hidden="true"><svg class="mv-pick-plus" viewBox="0 0 20 20" width="12" height="12"><path d="M10 4v12M4 10h12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><svg class="mv-pick-check" viewBox="0 0 20 20" width="12" height="12"><path d="m4.5 10.5 3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
      b.addEventListener("click", () => {
        if (this._emptyPicks.has(r.login)) this._emptyPicks.delete(r.login);
        else if (this._emptyPicks.size < 9) this._emptyPicks.add(r.login); // MultiView's tile cap
        const on = this._emptyPicks.has(r.login);
        b.classList.toggle("picked", on);
        b.setAttribute("aria-pressed", String(on));
        syncWatch();
      });
      grid.appendChild(b);
    }
    liveEl.appendChild(grid);
    syncWatch();
    liveEl.appendChild(watch);
  }

  _formatViewers(n) {
    if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "") + "K";
    return String(n);
  }

  open(initialChannels = [], hooks = {}) {
    if (this._open) return; // already open, don't leak a second esc handler
    // Settings > Home & MultiView > Default layout, unless the caller (Home's launcher) just chose one
    if (!this._layoutChosen) {
      const pref = getSetting("multiviewLayout");
      this.setLayout(pref === "grid" ? "grid" : "spotlight"); // focus layout applies once there are 3+ streams
    }
    this._layoutChosen = false;
    this._ensureRoot();
    // the window-resize relayout, attached on every open: close() removes it, and _ensureRoot only builds once,
    // so attaching it there left every MultiView after the first ignoring window resizes and maximizing
    if (!this._onResize) {
      this._onResize = () => { if (this._open) this._refreshLayout(); };
      window.addEventListener("resize", this._onResize);
    }
    this._open = true;
    this._hooks = hooks;
    this.rootEl.classList.add("multiview-open");
    document.body.classList.add("multiview-active");
    // stop the main player so it doesn't play under the grid
    this._hooks.onOpen?.();
    // Escape closes; T toggles theater. ignored while typing in a text field
    this._escHandler = (e) => {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) {

        return;
      }
      if (e.key === "Escape") {
        // MultiView's own: the app's Escape (main.js: leave fullscreen / theater) shouldn't also run
        e.stopPropagation();
        // back out one level at a time: followed panel, then theater, then close
        if (this.followedPanel && this.followedPanel.style.display !== "none") {
          this._toggleFollowedPanel(false);
        } else if (this._theater) {
          this.toggleTheater();
        } else if (this._escArmedAt && Date.now() - this._escArmedAt < 2000) {
          // closing takes a second press, so a stray Escape doesn't tear down every stream
          this._escArmedAt = 0;
          this.close();
        } else {
          this._escArmedAt = Date.now();
          showAppToast("Press Esc again to close MultiView", { ms: 2000 });
        }
      }
      else if ((e.key === "t" || e.key === "T") && !e.ctrlKey && !e.altKey && !e.metaKey) { e.stopPropagation(); this.toggleTheater(); }
      // the focused stream's player keys, as in single view: Space / K play-pause, J / L and arrows rewind and
      // forward. MultiView's own, so the hidden main player under it doesn't also act on them
      else if (!e.ctrlKey && !e.altKey && !e.metaKey && this.focusedChannel && this.tiles.has(this.focusedChannel)) {
        const rec = this.tiles.get(this.focusedChannel);
        const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
        const step = (Number(getSetting("seekStep")) || 5) * (e.shiftKey ? 2 : 1);
        let handled = true;
        if (k === " " || k === "k") this._togglePlay(rec);
        else if (k === "j") this._seekBy(rec, -10);
        else if (k === "l") this._seekBy(rec, 10);
        else if (k === "ArrowLeft") this._seekBy(rec, -step);
        else if (k === "ArrowRight") this._seekBy(rec, step);
        // M mutes / unmutes it, as in single view
        else if (k === "m") this.toggleTileMute(this.focusedChannel);
        else handled = false;
        if (handled) { e.preventDefault(); e.stopPropagation(); }
      }
    };
    document.addEventListener("keydown", this._escHandler);
    document.getElementById("multiview-tab")?.classList.add("nav-tab-active");
    for (const ch of initialChannels) this.addChannel(ch);
    this._refreshLayout();
    // opened empty: suggest something to watch
    if (!initialChannels.length) {
      this._renderEmptyState();
      this._loadFollowed().catch(() => {}).finally(() => { this._followedTried = true; this._renderEmptyState(); });
    }
    // recompute once laid out (clientWidth/Height are 0 until then)
    requestAnimationFrame(() => this._refreshLayout());
    this._revealBar?.();
    // the tiles' seek bars and behind-live times move on their own
    if (!this._onAway) {
      this._onAway = () => this._syncAway();
      document.addEventListener("mosaic:away", this._onAway);
      document.addEventListener("visibilitychange", this._onAway);
    }
    if (!this._barTick) this._barTick = setInterval(() => { for (const r of this.tiles.values()) this._updateTileBar(r); }, 500);
  }

  close() {
    this._escArmedAt = 0;
    this._preferFocus = null;
    if (this._barTick) { clearInterval(this._barTick); this._barTick = null; }
    if (this._onAway) {
      document.removeEventListener("mosaic:away", this._onAway);
      document.removeEventListener("visibilitychange", this._onAway);
      this._onAway = null;
    }
    clearTimeout(this._awayTimer);
    this._open = false;
    // removes window listeners + ghost
    if (this._activeDragCleanup) this._activeDragCleanup();
    this._removeSplitHandle();
    if (this._barIdleTimer) { clearTimeout(this._barIdleTimer); this._barIdleTimer = null; }
    if (this._onResize) { window.removeEventListener("resize", this._onResize); this._onResize = null; }
    this.rootEl?.classList.remove("multiview-bar-hidden");
    if (this.rootEl) this.rootEl.classList.remove("multiview-open");
    document.body.classList.remove("multiview-active");
    if (this._escHandler) {
      document.removeEventListener("keydown", this._escHandler);
      this._escHandler = null;
    }
    document.getElementById("multiview-tab")?.classList.remove("nav-tab-active");
    // reset theater so a fresh open starts in grid view
    this._theater = false;
    this.rootEl?.classList.remove("multiview-theater-on");
    this.rootEl?.querySelector(".multiview-theater")?.classList.remove("active");
    this._multiAudio = false;
    this.rootEl?.classList.remove("multiview-multiaudio-on");
    this._syncDockButtons();
    // remember this set of streams for Home's launcher ("Last time: ... Reopen")
    const lastChannels = [...this.tiles.keys()];
    if (lastChannels.length >= 2) {
      try {
        localStorage.setItem("multiviewLastSession", JSON.stringify({ channels: lastChannels, at: Date.now() }));
      } catch { /* ignore quota */ }
    }
    // free the HLS instances
    for (const ch of [...this.tiles.keys()]) this.removeChannel(ch);
    // so its IRC connection doesn't linger
    if (this._chat) { this._chat.disconnect?.().catch?.(() => {}); this._chatChannel = null; }
    // restore the main player's audio we silenced on open
    this._hooks?.onClose?.();
  }

  async addChannel(channel) {
    channel = channel.toLowerCase().replace(/^#/, "");
    if (this.tiles.has(channel)) return; // already present
    if (this.tiles.size >= 9) return;    // sane cap for a 3x3 grid

    const tileEl = document.createElement("div");
    tileEl.className = "multiview-tile";
    tileEl.dataset.channel = channel;
    tileEl.innerHTML = `
      <div class="multiview-tile-video">
        <video playsinline muted></video>
        <div class="multiview-tile-loading">Loading ${this._escape(channel)}...</div>
        <div class="mv-tile-top">
          <img class="stream-info-avatar mv-tile-avatar" alt="" hidden />
          <div class="stream-info-text">
            <div class="stream-info-name-row">
              <span class="mv-tile-dname">${this._escape(channel)}</span>
              <svg class="stream-info-badge mv-tile-badge" viewBox="0 0 16 16" width="16" height="16" style="display:none" aria-label="Partner">
                <path d="M8 0.5C5.6 1.7 3.2 2.2 0.5 2.2v6.3c0 4.2 3.4 6.7 7.5 7.7 4.1-1 7.5-3.5 7.5-7.7V2.2C12.8 2.2 10.4 1.7 8 0.5z" fill="currentColor"/>
                <path d="M11 6.5L7 10.5L5 8.5" stroke="white" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
              </svg>
            </div>
            <div class="stream-info-title mv-tile-title"></div>
            <div class="stream-info-meta mv-tile-meta"></div>
          </div>
        </div>
        <div class="multiview-tile-overlay">
          <div class="mv-seek" title="">
            <div class="mv-seek-track"><div class="mv-seek-buffer"></div><div class="mv-seek-fill"></div></div>
            <div class="mv-seek-tip"></div>
          </div>
          <div class="mv-tile-row">
          <button class="mv-tile-play" type="button" title="Pause">${MV_ICONS.pause}</button>
          <button class="mv-tile-live is-live" type="button" title="Jump to live"><span class="mv-live-dot"></span><span class="mv-live-label">Live</span></button>
          <div class="multiview-tile-actions">
            <button class="multiview-tile-quality" type="button" title="Quality"><span class="mv-q-label">Source</span>${MV_ICONS.chevron}</button>
            <button class="multiview-tile-mute" type="button" title="Mute/unmute">${MV_ICONS.muted}</button>
            <input class="multiview-tile-volume" type="range" min="0" max="1" step="0.05" value="0" title="Volume" />
            <button class="multiview-tile-pip" type="button" title="Picture in Picture">${MV_ICONS.pip}</button>
            <button class="multiview-tile-fs" type="button" title="Fullscreen">${MV_ICONS.fullscreen}</button>
            <button class="multiview-tile-remove" type="button" title="Remove">${MV_ICONS.close}</button>
          </div>
          </div>
        </div>
      </div>
    `;
    this.gridEl.appendChild(tileEl);

    const videoEl = tileEl.querySelector("video");
    const loadingEl = tileEl.querySelector(".multiview-tile-loading");

    const record = { channel, tileEl, videoEl, hls: null, quality: getSetting("multiviewQuality") === "best" ? "best" : "auto", volumeLevel: 0 };
    tileEl.querySelector(".mv-q-label").textContent = MV_QUALITY_LABELS[record.quality];
    this.tiles.set(channel, record);
    this._renderDockChips(); // its chip shows while the stream loads
    this._refreshLayout();   // and the tile takes its place right away (the empty state goes now, not once it loads)

    // like the main player: hovering a stream shows who it is, its title, game, viewers and time live
    tileEl.querySelector(".multiview-tile-video")
      .addEventListener("mouseenter", () => { this._refreshTileInfo(record); this._updateTileBar(record); });
    this._wireTilePlayer(record);

    // clicking a tile sets chat focus; audio is per-tile via the controls below
    tileEl.querySelector(".multiview-tile-video")
      .addEventListener("click", (e) => {
        if (e.target.closest(".multiview-tile-actions, .mv-seek, .mv-tile-play, .mv-tile-live")) return; // let controls act
        if (this._justDragged) return; // ignore the click that ends a drag
        // already the focused tile: nothing to move. (focusing gives it sound, so a click on its picture
        // would otherwise undo the mute button)
        if (this.focusedChannel === channel) return;
        this.focus(channel);
      });
    // double-click: this stream fullscreen, and back
    tileEl.querySelector(".multiview-tile-video").addEventListener("dblclick", (e) => {
      if (!getSetting("dblclickFullscreen") || this._justDragged) return;
      if (e.target.closest(".multiview-tile-actions, .mv-seek, .mv-tile-play, .mv-tile-live")) return;
      tileEl.querySelector(".multiview-tile-fs").click();
    });
    tileEl.querySelector(".multiview-tile-remove")
      .addEventListener("click", () => this.removeChannel(channel));
    tileEl.querySelector(".multiview-tile-mute")
      .addEventListener("click", (e) => {
        e.stopPropagation();
        // multi-audio, or the stream that has the sound (single-focus): mute/unmute it. another tile in
        // single-focus: move the sound there. (it used to always do the latter, and focusing makes a tile
        // audible, so on the playing stream the button did nothing: GitHub issue #4)
        if (this._multiAudio || this.focusedChannel === channel) this.toggleTileMute(channel);
        else this.focus(channel);
      });
    tileEl.querySelector(".multiview-tile-volume")
      .addEventListener("input", (e) => { e.stopPropagation(); this.setTileVolume(channel, parseFloat(e.target.value)); });
    tileEl.querySelector(".multiview-tile-quality")
      .addEventListener("click", (e) => {
        e.stopPropagation();
        this._toggleQualityMenu(channel, e.currentTarget);
      });
    tileEl.querySelector(".multiview-tile-pip")
      .addEventListener("click", (e) => {
        e.stopPropagation();
        this.popOutToNativePip(channel);
      });
    tileEl.querySelector(".multiview-tile-fs")
      .addEventListener("click", (e) => {
        e.stopPropagation();
        const target = tileEl.querySelector(".multiview-tile-video");
        try {
          if (document.fullscreenElement) document.exitFullscreen();
          else target.requestFullscreen();
        } catch { /* ignore */ }
      });

    // a movement threshold keeps a plain click as focus, and pointerdowns on the controls/overlay are ignored so buttons still work
    tileEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return; // left button only
      if (e.target.closest(".multiview-tile-actions, .multiview-tile-overlay, .multiview-tile-quality, input, button, select")) return;
      this._maybeBeginTileDrag(channel, tileEl, e);
    });

    await this._loadVideo(record, loadingEl);
    // closed, or this tile removed, while it loaded: focusing it now would connect chat for a stream that's gone
    // (with MultiView closed, a second chat running next to the main one)
    if (!this._open || this.tiles.get(channel) !== record) return;
    // first tile added becomes the focus automatically. with Settings > MultiView starting muted it still gets
    // the chat and the highlight, just not the sound (a stream Home's launcher picks for sound is focused
    // explicitly, so it still gets it)
    // several started together (the empty state's picks, Reopen last session): the first one gets the focus and
    // the sound, not whichever happens to load first. the others wait for it, unless it's gone
    const preferred = this._preferFocus;
    const waitForPreferred = preferred && preferred !== channel && this.tiles.has(preferred);
    if (!this.focusedChannel && !waitForPreferred) {
      this._preferFocus = null;
      this.focus(channel, { keepAudio: getSetting("multiviewSound") === "muted" });
    }
    this._refreshLayout();
  }

  // wait for the pointer to move past a small threshold before committing, so a plain click still focuses. a ghost chip follows; releasing swaps tiles
  _maybeBeginTileDrag(channel, tileEl, downEvent) {
    const startX = downEvent.clientX, startY = downEvent.clientY;
    const THRESHOLD = 6; // px of movement before it counts as a drag
    let armed = true;
    const onMove = (e) => {
      if (!armed) return;
      if (Math.abs(e.clientX - startX) > THRESHOLD || Math.abs(e.clientY - startY) > THRESHOLD) {
        armed = false;
        cleanup();
        this._beginTileDrag(channel, tileEl, e);
      }
    };
    const onUp = () => { armed = false; cleanup(); };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  _beginTileDrag(channel, tileEl, downEvent) {
    tileEl.classList.add("multiview-tile-dragging");
    let overEl = null;

    // a floating chip under the cursor so the drag is obvious (the tile stays in the grid, dimmed)
    const ghost = document.createElement("div");
    ghost.className = "multiview-drag-ghost";
    ghost.textContent = `⠿  ${channel}`;
    document.body.appendChild(ghost);
    const moveGhost = (x, y) => {
      ghost.style.left = `${x + 12}px`;
      ghost.style.top = `${y + 12}px`;
    };
    moveGhost(downEvent.clientX, downEvent.clientY);

    const clearOver = () => {
      if (overEl) { overEl.classList.remove("multiview-tile-dragover"); overEl = null; }
    };
    const onMove = (e) => {
      moveGhost(e.clientX, e.clientY);
      // the dragged tile has pointer-events suppressed (CSS) so elementFromPoint returns the tile underneath
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const targetTile = el?.closest?.(".multiview-tile");
      if (targetTile && targetTile !== tileEl) {
        if (overEl !== targetTile) { clearOver(); overEl = targetTile; overEl.classList.add("multiview-tile-dragover"); }
      } else {
        clearOver();
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      this._activeDragCleanup = null;
      tileEl.classList.remove("multiview-tile-dragging");
      ghost.remove();
      const targetCh = overEl?.dataset?.channel;
      clearOver();
      if (targetCh && targetCh !== channel) this._swapTiles(channel, targetCh);
      // swallow the click that fires right after this pointerup
      this._justDragged = true;
      setTimeout(() => { this._justDragged = false; }, 0);
    };
    // exposed so close() can tear down a drag left in progress
    this._activeDragCleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      tileEl.classList.remove("multiview-tile-dragging");
      ghost.remove();
      clearOver();
      this._activeDragCleanup = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  _swapTiles(chA, chB) {
    const a = this.tiles.get(chA)?.tileEl;
    const b = this.tiles.get(chB)?.tileEl;
    if (!a || !b || a === b) return;
    // swap via placeholder nodes so it works whether or not they're adjacent
    const marker = document.createElement("div");
    a.parentNode.insertBefore(marker, a);
    b.parentNode.insertBefore(a, b);
    marker.parentNode.insertBefore(b, marker);
    marker.remove();
    // in Focus layout's row too, when both are in it
    const st = this._spotStrip || [];
    const ia = st.indexOf(chA), ib = st.indexOf(chB);
    if (ia >= 0 && ib >= 0) [st[ia], st[ib]] = [st[ib], st[ia]];
    this._refreshLayout(); // chips, and Focus layout's positions, follow the new order
  }

  async _loadVideo(record, loadingEl) {
    try {
      const src = await this._liveSource(record);
      if (this.tiles.get(record.channel) !== record) return; // removed while resolving
      // picked another quality meanwhile: with one quality per playlist, that pick's own load plays
      if (!src.multi && src.quality !== record.quality) return;
      this._attachTile(record, src, {
        startPosition: -1,
        liveEdge: true,
        onFatalError: () => {
          if (this.tiles.get(record.channel) !== record || record.dvr) return;
          // Twitch's own playlist gave up: streamlink's, before calling it unavailable
          if (src.multi) {
            record.fastFailedAt = Date.now();
            this._loadVideo(record, loadingEl).then(() => this._restoreTileAudio(record));
            return;
          }
          if (loadingEl) { loadingEl.style.display = ""; loadingEl.textContent = `${record.channel} unavailable`; }
        },
      });
      record.videoEl.play().catch(() => {});
      if (loadingEl) loadingEl.style.display = "none";
      if (!record.dvrInfo) this._loadDvrInfo(record);
    } catch (err) {
      if (loadingEl) loadingEl.textContent = `${record.channel} offline or unavailable`;
    }
  }

  // Themed quality menu for a tile (replaces the native <select>, whose popup can't be themed). Attached to the
  // fullscreen element when a tile is fullscreen (a body-level menu would be invisible there), else to <body>.
  _toggleQualityMenu(channel, btn) {
    const existing = document.querySelector(".mv-quality-menu");
    const wasForThis = existing && existing.dataset.channel === channel;
    this._closeQualityMenu();
    if (wasForThis) return;
    const record = this.tiles.get(channel);
    if (!record) return;
    const menu = document.createElement("div");
    menu.className = "mv-quality-menu";
    menu.dataset.channel = channel;
    for (const q of Object.keys(MV_QUALITY_LABELS)) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "mv-quality-item" + (record.quality === q ? " active" : "");
      // Auto says what it's playing now
      const now = q === "auto" && record.quality === "auto" && record.multi ? record.hls?.levels?.[record.hls.currentLevel]?.height : 0;
      item.textContent = MV_QUALITY_LABELS[q] + (now ? ` (${now}p)` : "");
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        this._closeQualityMenu();
        this._setQuality(channel, q);
      });
      menu.appendChild(item);
    }
    (document.fullscreenElement || document.body).appendChild(menu);
    const r = btn.getBoundingClientRect();
    const w = menu.offsetWidth, h = menu.offsetHeight;
    // above the button (the controls sit at the bottom of the tile), flipped below if there's no room
    let top = r.top - h - 6;
    if (top < 8) top = Math.min(window.innerHeight - h - 8, r.bottom + 6);
    menu.style.top = `${top}px`;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
    this._qualityMenuClose = (e) => {
      if (e.type === "keydown" ? e.key === "Escape" : !menu.contains(e.target)) {
        // Esc closes just the menu, not MultiView too (this listener runs first, in the capture phase)
        if (e.type === "keydown") e.stopPropagation();
        this._closeQualityMenu();
      }
    };
    setTimeout(() => {
      document.addEventListener("mousedown", this._qualityMenuClose, true);
      document.addEventListener("keydown", this._qualityMenuClose, true);
    }, 0);
  }

  _closeQualityMenu() {
    document.querySelectorAll(".mv-quality-menu").forEach((m) => m.remove());
    if (this._qualityMenuClose) {
      document.removeEventListener("mousedown", this._qualityMenuClose, true);
      document.removeEventListener("keydown", this._qualityMenuClose, true);
      this._qualityMenuClose = null;
    }
  }

  async _setQuality(channel, quality) {
    const record = this.tiles.get(channel);
    if (!record || record.quality === quality) return;
    record.quality = quality;
    const label = record.tileEl.querySelector(".mv-q-label");
    if (label) label.textContent = MV_QUALITY_LABELS[quality] || quality;
    // every quality is in the playlist already: just change over, live or rewound
    if (record.multi && record.hls) { this._applyQuality(record); return; }
    // rewound: stay at the same point in the recording, at the new quality
    if (record.dvr) {
      const behind = this._tileTimeline(record).behind;
      record.dvrM3u8 = null;
      await this._enterDvr(record, behind);
      return;
    }
    const loadingEl = record.tileEl.querySelector(".multiview-tile-loading");
    if (loadingEl) { loadingEl.style.display = ""; loadingEl.textContent = `Loading ${channel}...`; }
    await this._loadVideo(record, loadingEl);
    // preserve this tile's own audio state across the reattach
    const vol = record.volumeLevel ?? 0;
    record.videoEl.volume = vol;
    record.videoEl.muted = vol === 0;
    if (vol > 0) record.videoEl.play().catch(() => {});
    this._updateTileAudioUi(record);
  }

  // "grid" (even grid) or "spotlight" (focused stream big, the rest in a strip). used by Home's MultiView
  // launcher; the toolbar's spotlight button stays in sync
  setLayout(mode) {
    this._layoutChosen = true; // an explicit choice for the next open() (see open)
    this._spotlight = mode === "spotlight";
    this._syncDockButtons();
    if (this._open) this._refreshLayout();
  }

  toggleTheater() {
    this._theater = !this._theater;
    this.rootEl?.classList.toggle("multiview-theater-on", this._theater);
    const btn = this.rootEl?.querySelector(".multiview-theater");
    if (btn) btn.classList.toggle("active", this._theater);
    this._applyTheater();
    this._refreshLayout();
  }

  _applyTheater() {
    for (const [ch, rec] of this.tiles) {
      const hidden = this._theater && ch !== this.focusedChannel;
      rec.tileEl.style.display = hidden ? "none" : "";
    }
  }

  focus(channel, { keepAudio = false } = {}) {
    // Focus layout: the stream that was big takes the promoted one's place in the row, so the others stay put
    const prev = this.focusedChannel;
    if (this._spotStrip && prev && prev !== channel && this.tiles.has(prev)) {
      const i = this._spotStrip.indexOf(channel);
      if (i >= 0) this._spotStrip[i] = prev;
    }
    this.focusedChannel = channel;
    for (const [ch, rec] of this.tiles) {
      const focused = ch === channel;
      rec.tileEl.classList.toggle("multiview-tile-focused", focused);
      rec.chipEl?.classList.toggle("focused", focused);
      if (!this._multiAudio && !keepAudio) {
        // single-focus: only the focused tile is audible, at its saved level
        if (focused && rec.userMuted) {
          // you muted this one with its button: it stays muted when it's selected again (issue #4), until
          // its button or slider gives it sound
          rec.videoEl.muted = true;
        } else if (focused) {
          if (rec.volumeLevel == null || rec.volumeLevel === 0) rec.volumeLevel = 1;
          rec.videoEl.muted = false;
          rec.videoEl.volume = rec.volumeLevel;
          rec.videoEl.play().catch(() => {});
        } else {
          rec.videoEl.muted = true;
          rec.videoEl.volume = 0;
          // keep rec.volumeLevel as the user's saved preference, don't zero it
        }
        this._updateTileAudioUi(rec);
      }
      // multi-audio: leave audio as-is, focus only moves the highlight + chat
    }
    this._connectChat(channel);
    this._applyTheater();
    // in spotlight the focused tile is the big one, refresh so a strip-tile click promotes it
    if (this._spotlight && this.tiles.size >= 3 && !this._theater) {
      this._applySpotlight();
    }
  }

  toggleMultiAudio() {
    this._multiAudio = !this._multiAudio;
    this.rootEl?.classList.toggle("multiview-multiaudio-on", this._multiAudio);
    this._syncDockButtons();
    if (this._multiAudio) {
      for (const [ch, rec] of this.tiles) {
        rec.volumeLevel = rec.videoEl.muted ? 0 : (rec.videoEl.volume || 0);
        this._updateTileAudioUi(rec);
      }
    } else {
      // back to single-focus: only the focused tile stays audible
      if (this.focusedChannel) {
        this.focus(this.focusedChannel);
      } else {
        for (const [, rec] of this.tiles) {
          rec.videoEl.muted = true;
          rec.videoEl.volume = 0;
          this._updateTileAudioUi(rec);
        }
      }
    }
  }

  setTileVolume(channel, vol) {
    const rec = this.tiles.get(channel);
    if (!rec) return;

    // single-focus: dragging a tile's slider focuses it, then sets the level
    if (!this._multiAudio && this.focusedChannel !== channel) {
      this.focus(channel);
    }

    rec.volumeLevel = vol;
    rec.videoEl.volume = vol;
    if (vol > 0) rec.lastVolume = vol; // what unmuting goes back to
    if (vol > 0) rec.userMuted = false; // turning it up is unmuting it
    if (vol > 0 && rec.videoEl.muted) {
      rec.videoEl.muted = false;
    }
    // play() inside the gesture unlocks audio past the autoplay gate
    if (vol > 0) rec.videoEl.play().catch(() => {});
    this._updateTileAudioUi(rec);
  }

  toggleTileMute(channel) {
    const rec = this.tiles.get(channel);
    if (!rec) return;
    const nowMuted = !rec.videoEl.muted;
    rec.videoEl.muted = nowMuted;
    rec.userMuted = nowMuted; // remembered, so selecting this stream again doesn't bring the sound back
    if (!nowMuted) {
      // back to the level it had before (or full, the first time), not a fixed 50%
      if (!rec.volumeLevel || rec.volumeLevel === 0) rec.volumeLevel = rec.lastVolume || 1;
      rec.videoEl.volume = rec.volumeLevel;
      rec.videoEl.play().catch(() => {});
    }
    this._updateTileAudioUi(rec);
  }

  _updateTileAudioUi(rec) {
    const audible = !rec.videoEl.muted && (rec.volumeLevel ?? 0) > 0;
    const btn = rec.tileEl.querySelector(".multiview-tile-mute");
    if (btn) {
      btn.innerHTML = audible ? MV_ICONS.sound : MV_ICONS.muted;
      btn.classList.toggle("audible", audible);
    }
    const slider = rec.tileEl.querySelector(".multiview-tile-volume");
    // show the saved level even when muted, so it can be pre-set. --vol drives the themed fill; the
    // "muted" class grays it out
    if (slider) {
      slider.value = String(rec.volumeLevel ?? 0);
      slider.style.setProperty("--vol", `${Math.round((rec.volumeLevel ?? 0) * 100)}%`);
      slider.classList.toggle("muted", !audible);
    }
    const chip = rec.chipEl;
    if (chip) {
      chip.classList.toggle("audible", audible);
      const mute = chip.querySelector(".mv-chip-mute");
      mute.innerHTML = audible ? MV_ICONS.sound : MV_ICONS.muted;
      const label = audible ? "Mute" : (this._multiAudio || this.focusedChannel === rec.channel ? "Unmute" : "Listen to this one");
      mute.title = label;
      mute.setAttribute("aria-label", `${label}: ${rec.channel}`);
      const vol = chip.querySelector(".mv-chip-volume");
      vol.value = String(rec.volumeLevel ?? 0);
      vol.style.setProperty("--vol", `${Math.round((rec.volumeLevel ?? 0) * 100)}%`);
    }
  }

  // only one shared chat is ever connected
  // a rewound (DVR) stream's chat is the recording's replay, kept in step with that tile's position
  // behind live (rewound, or paused a while), the focused stream's chat is the recording's replay at that moment,
  // read-only like single view's, until it's back at live. needs the recording; without one chat stays live
  _connectChat(channel) {
    const rec = channel ? this.tiles.get(channel) : null;
    const videoId = rec && (rec.dvr?.videoId || (rec._rewound && rec.dvrInfo?.videoId));
    const key = channel ? (videoId ? `${channel}|vod:${videoId}` : channel) : null;
    if (!this._chat || this._chatChannel === key) return;
    this._chatChannel = key;
    if (this.chatChannelEl) this.chatChannelEl.textContent = channel ? `#${channel}${videoId ? " · replay" : ""}` : "";
    if (channel && videoId) {
      const pos = () => this._replayPosition(rec);
      this._chat.setVodMode(videoId, pos, channel, pos()).catch(() => {});
    } else if (channel) {
      this._chat.connect(channel).catch(() => {});
    } else {
      this._chat.disconnect?.().catch?.(() => {});
    }
  }

  // pops a tile into its own native always-on-top PiP window and removes it from the grid (so a
  // bad connection doesn't carry both). each window gets a unique label so several coexist
  // (browser PiP allows one; native Tauri windows don't)
  async popOutToNativePip(channel) {
    const rec = this.tiles.get(channel);
    if (!rec) return;
    // suppresses tab-out auto-PiP: creating a Tauri window steals focus, which would otherwise trigger auto-PiP for the rest
    this.isOpeningPip = true;
    try {
      await this._doPopOutToNativePip(channel, rec);
    } finally {
      // hold the flag briefly past creation so the slightly-later focus-loss event is still suppressed
      setTimeout(() => { this.isOpeningPip = false; }, 800);
    }
  }

  async _doPopOutToNativePip(channel, rec) {
    const label = `pip-${channel.replace(/[^a-z0-9_-]/gi, "")}`;
    // adopt-and-close any stale window with this label before creating fresh
    const stale = await WebviewWindow.getByLabel(label).catch(() => null);
    if (stale) await stale.close().catch(() => {});

    // pass channel + quality, NOT the resolved m3u8 (a tokened usher URL is too big for the query
    // string; pip.js resolves it). popping out is intent to watch, so PiP plays audible by default
    const pipVolume = (rec.volumeLevel ?? 0) > 0 ? rec.volumeLevel : 1;
    const params = new URLSearchParams({
      mode: "mv",
      mvchannel: channel,
      mvquality: rec.quality,
      volume: String(pipVolume),
      muted: "0",
      channel,
      kick: "0",
    });
    const win = new WebviewWindow(label, {
      url: `pip.html?${params}`,
      width: 480, height: 270,
      minWidth: 192, minHeight: 108,
      alwaysOnTop: true, decorations: false, resizable: true,
      maximizable: false, skipTaskbar: false,
      title: `PiP - ${channel}`,
      visible: false,
    });

    // if creation errors, leave the tile in the grid
    let created = false;
    try {
      await new Promise((resolve, reject) => {
        let timer = null;
        const done = (fn, arg) => { if (timer) clearTimeout(timer); fn(arg); };
        win.once("tauri://created", () => { created = true; done(resolve); });
        win.once("tauri://error", (e) => done(reject, e?.payload || "window error"));
        timer = setTimeout(() => (created ? resolve() : reject("timeout")), 4000);
      });
    } catch (err) {
      console.error("[multiview] PiP window failed to create:", err);
      try { await win.close(); } catch {}
      return; // tile stays in the grid
    }

    // bring the stream back into the grid when the PiP window closes. guarded so a stray early
    // 'destroyed' can't re-add. also sets isOpeningPip briefly: closing can transiently blur the
    // main window, which would otherwise auto-PiP a different tile
    let popped = true;
    win.once("tauri://destroyed", async () => {
      this.isOpeningPip = true;
      setTimeout(() => { this.isOpeningPip = false; }, 800);
      if (popped && this._open && !this.tiles.has(channel)) {
        await this.addChannel(channel);
        // you were hearing this in PiP, so keep it audible: focus it on return (unless multi-audio, where sliders own audio)
        if (!this._multiAudio) this.focus(channel);
      }
    });

    // now that the window exists, remove the tile so we're not decoding twice
    this.removeChannel(channel);
  }

  removeChannel(channel) {
    if (document.querySelector(`.mv-quality-menu[data-channel="${CSS.escape(channel)}"]`)) this._closeQualityMenu();
    const record = this.tiles.get(channel);
    if (!record) return;
    if (record.hls) { record.hls.destroy(); record.hls = null; }
    try { record.videoEl.pause(); record.videoEl.removeAttribute("src"); record.videoEl.load(); } catch {}
    record.tileEl.remove();
    this.tiles.delete(channel);
    // the stream the others were waiting on to take the focus first is gone: the next one takes it
    if (this._preferFocus === channel) {
      this._preferFocus = null;
      const next = this.tiles.keys().next().value;
      if (next && !this.focusedChannel) this.focus(next, { keepAudio: getSetting("multiviewSound") === "muted" });
    }
    if (this.focusedChannel === channel) {
      this.focusedChannel = null;
      // do NOT auto-unmute it, a silent background tile shouldn't start blasting. keepAudio moves only the highlight/chat
      const next = this.tiles.keys().next().value;
      if (next) this.focus(next, { keepAudio: true });
      else this._connectChat(null);
    }
    this._refreshLayout();
  }

  // pick the layout that makes tiles as large as possible for the window shape. exactly 2 tiles
  // get a draggable divider; 3+ with spotlight get one big + a strip
  _refreshLayout() {
    this._layoutTiles();
    requestAnimationFrame(() => this._placeTileInfo());
  }

  _layoutTiles() {
    const n = this.tiles.size;
    if (this.emptyEl) this.emptyEl.style.display = n === 0 ? "" : "none";
    if (!this.gridEl) return;
    this._renderDockChips();
    // the layout choice only matters with 3 or more streams (one or two always fill the space)
    this.rootEl?.classList.toggle("multiview-few", n < 3);
    // no streams yet: no chat to show beside them
    this.rootEl?.classList.toggle("multiview-no-streams", n === 0);
    if (n === 0) this._renderEmptyState();
    if (n === 0) this.rootEl?.classList.remove("multiview-bar-hidden");

    // clear mode classes; the branch below re-adds the right one
    this.gridEl.classList.remove("multiview-grid-split", "multiview-grid-spotlight");
    this._clearSpotlightPlacement();
    this._removeSplitHandle();

    if (this._theater || n <= 1) {
      this.gridEl.style.gridTemplateColumns = "1fr";
      this.gridEl.style.gridTemplateRows = "";
      return;
    }

    if (n === 2) {
      this._applySplitLayout();
      return;
    }

    if (n >= 3 && this._spotlight) {
      this._applySpotlight();
      return;
    }

    // pick the column count that yields the largest 16:9 tiles
    this._applyAutoGrid(n);
  }

  _applyAutoGrid(n) {
    const gap = 6, pad = 6;
    const boxW = this.gridEl.clientWidth - pad * 2;
    const boxH = this.gridEl.clientHeight - pad * 2;
    let cols;
    if (boxW <= 0 || boxH <= 0) {
      cols = n <= 4 ? 2 : 3;
    } else {
      let best = { cols: 1, tileW: 0 };
      for (let c = 1; c <= n; c++) {
        const r = Math.ceil(n / c);
        const availW = boxW - gap * (c - 1);
        const availH = boxH - gap * (r - 1);
        if (availW <= 0 || availH <= 0) continue;
        const tileW = Math.min(availW / c, (availH / r) * (16 / 9));
        if (tileW > best.tileW) best = { cols: c, tileW };
      }
      cols = best.cols;
    }
    const rows = Math.max(1, Math.ceil(n / cols));
    this.gridEl.style.gridTemplateRows = "";
    const availW = boxW - gap * (cols - 1);
    const availH = boxH - gap * (rows - 1);
    if (availW > 0 && availH > 0) {
      const tileW = Math.floor(Math.min(availW / cols, (availH / rows) * (16 / 9)));
      this.gridEl.style.gridTemplateColumns = `repeat(${cols}, ${tileW}px)`;
    } else {
      this.gridEl.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    }
  }

  // columns sized by _splitRatio (0..1) with a draggable handle. tiles fill their cell (not forced 16:9) so dragging gives an exact split
  _applySplitLayout() {
    if (this._splitRatio == null) this._splitRatio = 0.5;
    this.gridEl.classList.add("multiview-grid-split");
    this.gridEl.style.gridTemplateRows = "";
    const left = Math.round(this._splitRatio * 100);
    this.gridEl.style.gridTemplateColumns = `${left}fr ${100 - left}fr`;
    this._addSplitHandle();
    this._positionSplitHandle();
  }

  _addSplitHandle() {
    if (this._splitHandle) return;
    const handle = document.createElement("div");
    handle.className = "multiview-split-handle";
    handle.addEventListener("pointerdown", (e) => this._beginSplitDrag(e));
    this.gridEl.parentElement.appendChild(handle);
    this._splitHandle = handle;
    this._positionSplitHandle();
  }

  _removeSplitHandle() {
    if (this._splitHandle) { this._splitHandle.remove(); this._splitHandle = null; }
  }

  _positionSplitHandle() {
    if (!this._splitHandle) return;
    const wrap = this.gridEl.parentElement;
    const pad = 6;
    const usableW = this.gridEl.clientWidth - pad * 2;
    const x = pad + usableW * (this._splitRatio ?? 0.5);
    this._splitHandle.style.left = `${x}px`;
  }

  _beginSplitDrag(downEvent) {
    downEvent.preventDefault();
    const wrap = this.gridEl.parentElement;
    const pad = 6;
    const onMove = (e) => {
      const rect = this.gridEl.getBoundingClientRect();
      const usableW = rect.width - pad * 2;
      let ratio = (e.clientX - rect.left - pad) / usableW;
      ratio = Math.max(0.2, Math.min(0.8, ratio)); // clamp so neither tile vanishes
      this._splitRatio = ratio;
      const left = Math.round(ratio * 100);
      this.gridEl.style.gridTemplateColumns = `${left}fr ${100 - left}fr`;
      this._positionSplitHandle();
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // the focused tile big, the rest in a row under it or a column beside it (spotlightBoxes). tiles are placed
  // by position, in the grid's order. a small tile's click promotes it
  _applySpotlight() {
    // the big tile: the focused stream, or the first one until something is focused. only borrowed for the
    // layout, never assigned: setting focusedChannel here (before the first stream had loaded) made addChannel
    // think a stream was already focused, so the first one never got its sound or its chat
    const mainCh = this.focusedChannel && this.tiles.has(this.focusedChannel)
      ? this.focusedChannel : this.tiles.keys().next().value;
    const pad = 6;
    const W = this.gridEl.clientWidth - pad * 2, H = this.gridEl.clientHeight - pad * 2;
    const boxes = spotlightBoxes(W, H, this.tiles.size - 1, 6, this._spotUserSize());
    if (!boxes) { this._applyAutoGrid(this.tiles.size); return; } // not laid out yet, or far too small
    this._placeSpotHandle(boxes, pad, W, H);
    this.gridEl.classList.add("multiview-grid-spotlight");
    this.gridEl.classList.toggle("multiview-spot-side", boxes.side);
    const place = (el, r) => {
      el.style.left = `${Math.round(r.x + pad)}px`;
      el.style.top = `${Math.round(r.y + pad)}px`;
      el.style.width = `${Math.round(r.w)}px`;
      el.style.height = `${Math.round(r.h)}px`;
    };
    // the row's order is remembered apart from the grid's (focus() trades places in it); new streams go last
    const others = [...this.gridEl.children].map((el) => el.dataset.channel)
      .filter((ch) => this.tiles.has(ch) && ch !== mainCh);
    const strip = (this._spotStrip || []).filter((ch) => others.includes(ch));
    for (const ch of others) if (!strip.includes(ch)) strip.push(ch);
    this._spotStrip = strip;
    for (const [ch, rec] of this.tiles) {
      const main = ch === mainCh;
      rec.tileEl.classList.toggle("multiview-tile-spot-main", main);
      place(rec.tileEl, main ? boxes.main : boxes.strip[strip.indexOf(ch)]);
    }
    requestAnimationFrame(() => this._placeTileInfo());
  }

  // the size you dragged the small streams to, per direction ({ row, side } fractions), remembered across opens
  _spotUserSize() {
    if (this._spotSize === undefined) {
      try { this._spotSize = JSON.parse(localStorage.getItem("multiviewSpotSize") || "null"); } catch { this._spotSize = null; }
    }
    return this._spotSize;
  }

  // a thin bar over the gap between the big stream and the small ones: drag it to trade size between them,
  // double-click to go back to the automatic size
  _placeSpotHandle(boxes, pad, W, H) {
    let h = this._spotHandle;
    if (!h) {
      h = document.createElement("div");
      h.className = "mv-spot-handle";
      h.title = "Drag to resize (double-click to reset)";
      h.addEventListener("pointerdown", (e) => this._beginSpotDrag(e));
      h.addEventListener("dblclick", () => {
        const side = h.classList.contains("side");
        const cur = { ...(this._spotUserSize() || {}) };
        delete cur[side ? "side" : "row"];
        this._spotSize = Object.keys(cur).length ? cur : null;
        try { localStorage.setItem("multiviewSpotSize", JSON.stringify(this._spotSize)); } catch { /* ignore */ }
        this._refreshLayout();
      });
      this.gridEl.parentElement.appendChild(h);
      this._spotHandle = h;
    }
    h.classList.toggle("side", boxes.side);
    // a much wider grab area than the 6px gap itself, centered on it (it reaches a little into the streams'
    // edges, where nothing else is clickable), so you don't have to hit the gap exactly
    const grab = 28;
    const r = boxes.handle;
    if (boxes.side) {
      h.style.left = `${Math.round(r.x + pad + r.w / 2 - grab / 2)}px`;
      h.style.top = `${Math.round(r.y + pad)}px`;
      h.style.width = `${grab}px`;
      h.style.height = `${Math.round(r.h)}px`;
    } else {
      h.style.left = `${Math.round(r.x + pad)}px`;
      h.style.top = `${Math.round(r.y + pad + r.h / 2 - grab / 2)}px`;
      h.style.width = `${Math.round(r.w)}px`;
      h.style.height = `${grab}px`;
    }
    h._layout = { side: boxes.side, small: boxes.small, W, H };
  }

  _removeSpotHandle() {
    this._spotHandle?.remove();
    this._spotHandle = null;
  }

  _beginSpotDrag(down) {
    if (down.button !== 0) return;
    down.preventDefault();
    const h = this._spotHandle;
    const { side, small, W, H } = h._layout;
    const start = side ? down.clientX : down.clientY;
    h.classList.add("dragging");
    h.setPointerCapture(down.pointerId);
    const move = (e) => {
      // dragging toward the small streams shrinks them
      const d = (side ? e.clientX : e.clientY) - start;
      const size = Math.max(40, small - d);
      this._spotSize = { ...(this._spotUserSize() || {}), [side ? "side" : "row"]: size / (side ? W : H) };
      this._applySpotlight();
    };
    const up = () => {
      h.removeEventListener("pointermove", move);
      h.removeEventListener("pointerup", up);
      h.removeEventListener("pointercancel", up);
      h.classList.remove("dragging");
      try { localStorage.setItem("multiviewSpotSize", JSON.stringify(this._spotSize)); } catch { /* ignore */ }
      this._placeTileInfo();
    };
    h.addEventListener("pointermove", move);
    h.addEventListener("pointerup", up);
    h.addEventListener("pointercancel", up);
  }

  // undo _applySpotlight's positions, for the other layouts
  _clearSpotlightPlacement() {
    this._removeSpotHandle();
    this.gridEl.classList.remove("multiview-spot-side");
    for (const rec of this.tiles.values()) {
      const st = rec.tileEl.style;
      st.left = st.top = st.width = st.height = "";
      rec.tileEl.classList.remove("multiview-tile-spot-main");
    }
  }
}
