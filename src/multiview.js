import { parseChannelInput } from "./channel-input.js";
import { showAppToast } from "./app-toast.js";
import { smallAvatar } from "./format.js";
import { getSetting } from "./settings.js";
// MultiView: full-screen grid of several streams at once. built outside the single-stream
// relay stack, each tile is a bare <video> fed by attachHlsVod + get_live_m3u8_url (native-HLS,
// no relay). tiles get weaker ad-stripping than the main player, fine for a grid

import { attachHlsVod } from "./vod-player.js";
import { invoke } from "@tauri-apps/api/core";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { TwitchChat } from "./chat.js";

// tile control icons (SVG, themed via currentColor) replacing the emoji/text glyphs the tiles used to show
const MV_ICON = (d, extra = "") =>
  `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
const MV_ICONS = {
  sound: MV_ICON('<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>'),
  muted: MV_ICON('<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="m22 9-6 6"/><path d="m16 9 6 6"/>'),
  pip: MV_ICON('<rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor"/>'),
  fullscreen: MV_ICON('<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>'),
  close: MV_ICON('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
  chevron: MV_ICON('<path d="m6 9 6 6 6-6"/>', 'class="mv-q-chevron"'),
};
// quality choices, in menu order ("best" is shown as Source)
const MV_QUALITY_LABELS = { best: "Source", "720p60": "720p60", "720p": "720p", "480p": "480p", "360p": "360p", "160p": "160p" };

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
      <div class="multiview-bar">
        <span class="multiview-title">MultiView</span>
        <span class="multiview-count"></span>
        <span class="multiview-bar-divider"></span>
        <div class="multiview-add">
          <button class="multiview-followed-btn mv-tip" data-tooltip="Add from followed">
            <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
          </button>
          <input type="text" class="multiview-add-input"
                 placeholder="Add a channel..." spellcheck="false" />
          <button class="multiview-add-btn">Add</button>
        </div>
        <div class="multiview-followed-panel" style="display:none">
          <div class="multiview-followed-header">
            <span>Followed channels</span>
            <button class="multiview-followed-close" title="Close">&times;</button>
          </div>
          <div class="multiview-followed-list"></div>
        </div>
        <span class="multiview-bar-divider"></span>
        <button class="multiview-autopip multiview-icon-btn mv-tip" data-tooltip="Auto-PiP on tab-out">
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M3 5h18v14H3V5zm10 5h6v5h-6v-5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
        </button>
        <button class="multiview-multiaudio multiview-icon-btn mv-tip" data-tooltip="Multi-audio">
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4zm12.5 3a4 4 0 00-2-3.5M18.5 12a7 7 0 00-3.5-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <button class="multiview-theater multiview-icon-btn mv-tip" data-tooltip="Theater (T)">
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M3 5h18v14H3V5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
        </button>
        <button class="multiview-spotlight multiview-icon-btn mv-tip" data-tooltip="Spotlight layout">
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M3 4h18v10H3V4zm0 13h5v3H3v-3zm7 0h5v3h-5v-3zm7 0h4v3h-4v-3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
        </button>
        <span class="multiview-bar-divider"></span>
        <button class="multiview-close multiview-icon-btn mv-tip" data-tooltip="Close (Esc)">
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
        </button>
      </div>
      <div class="multiview-body">
        <div class="multiview-grid-wrap">
          <div class="multiview-grid"></div>
          <div class="multiview-empty">
            Add channels above to start watching several at once.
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
    this.countEl = root.querySelector(".multiview-count");
    this.chatChannelEl = root.querySelector(".multiview-chat-channel");

    // only mouse movement over the grid reveals the command bar (not the chat sidebar); any move
    // resets a 2.5s idle timer, and it stays while hovered or the followed panel is open
    this._barIdleTimer = null;
    const revealBar = () => {
      root.classList.remove("multiview-bar-hidden");
      if (this._barIdleTimer) clearTimeout(this._barIdleTimer);
      this._barIdleTimer = setTimeout(() => {
        const bar = root.querySelector(".multiview-bar");
        const panelOpen = this.followedPanel && this.followedPanel.style.display !== "none";
        if (bar && bar.matches(":hover")) return; // don't hide under the cursor
        if (panelOpen) return;
        root.classList.add("multiview-bar-hidden");
      }, 2500);
    };
    const gridWrap = root.querySelector(".multiview-grid-wrap");
    gridWrap?.addEventListener("mousemove", revealBar);
    // hovering the bar keeps it alive (it can extend past the grid-wrap's mousemove coverage)
    root.querySelector(".multiview-bar")?.addEventListener("mousemove", (e) => {
      e.stopPropagation();
      revealBar();
    });
    this._revealBar = revealBar;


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
    const spotBtn = root.querySelector(".multiview-spotlight");
    spotBtn.classList.toggle("active", this._spotlight);
    spotBtn.addEventListener("click", () => {
      this._spotlight = !this._spotlight;
      spotBtn.classList.toggle("active", this._spotlight);
      this._refreshLayout();
    });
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

    this.followedPanel = root.querySelector(".multiview-followed-panel");
    this.followedListEl = root.querySelector(".multiview-followed-list");
    root.querySelector(".multiview-followed-btn")
      .addEventListener("click", () => this._toggleFollowedPanel());
    root.querySelector(".multiview-followed-close")
      .addEventListener("click", () => this._toggleFollowedPanel(false));
  }

  // safe for text and for quoted attribute values
  _escape(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  _toggleFollowedPanel(force) {
    if (!this.followedPanel) return;
    const show = force ?? this.followedPanel.style.display === "none";
    this.followedPanel.style.display = show ? "" : "none";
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
        } else {
          this.close();
        }
      }
      else if ((e.key === "t" || e.key === "T") && !e.ctrlKey && !e.altKey && !e.metaKey) { e.stopPropagation(); this.toggleTheater(); }
    };
    document.addEventListener("keydown", this._escHandler);
    document.getElementById("multiview-tab")?.classList.add("nav-tab-active");
    for (const ch of initialChannels) this.addChannel(ch);
    this._refreshLayout();
    // recompute once laid out (clientWidth/Height are 0 until then)
    requestAnimationFrame(() => this._refreshLayout());
    this._revealBar?.();
  }

  close() {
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
    this.rootEl?.querySelector(".multiview-multiaudio")?.classList.remove("active");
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
        <div class="multiview-tile-overlay">
          <span class="multiview-tile-name">${this._escape(channel)}</span>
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
    `;
    this.gridEl.appendChild(tileEl);

    const videoEl = tileEl.querySelector("video");
    const loadingEl = tileEl.querySelector(".multiview-tile-loading");

    const record = { channel, tileEl, videoEl, hls: null, quality: "best", volumeLevel: 0 };
    this.tiles.set(channel, record);

    // clicking a tile sets chat focus; audio is per-tile via the controls below
    tileEl.querySelector(".multiview-tile-video")
      .addEventListener("click", (e) => {
        if (e.target.closest(".multiview-tile-actions")) return; // let buttons act
        if (this._justDragged) return; // ignore the click that ends a drag
        // already the focused tile: nothing to move. (focusing gives it sound, so a click on its picture
        // would otherwise undo the mute button)
        if (this.focusedChannel === channel) return;
        this.focus(channel);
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
    if (!this.focusedChannel) this.focus(channel, { keepAudio: getSetting("multiviewSound") === "muted" });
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
  }

  async _loadVideo(record, loadingEl) {
    try {
      const m3u8 = await invoke("get_live_m3u8_url", {
        channel: record.channel,
        quality: record.quality,
      });
      if (!this.tiles.has(record.channel)) return; // removed while resolving
      if (record.hls) { record.hls.destroy(); record.hls = null; }
      record.hls = attachHlsVod(record.videoEl, m3u8, {
        startPosition: -1,
        liveEdge: true,
        smallPlayer: true, // grid tiles are small, cap quality/buffers
        onFatalError: () => {
          if (loadingEl) loadingEl.textContent = `${record.channel} unavailable`;
        },
      });
      record.videoEl.play().catch(() => {});
      if (loadingEl) loadingEl.style.display = "none";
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
      item.className = "mv-quality-item" + ((record.quality || "best") === q ? " active" : "");
      item.textContent = MV_QUALITY_LABELS[q];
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
      if (e.type === "keydown" ? e.key === "Escape" : !menu.contains(e.target)) this._closeQualityMenu();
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
    this.rootEl?.querySelector(".multiview-spotlight")?.classList.toggle("active", this._spotlight);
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
    this.focusedChannel = channel;
    for (const [ch, rec] of this.tiles) {
      const focused = ch === channel;
      rec.tileEl.classList.toggle("multiview-tile-focused", focused);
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
    this.rootEl?.querySelector(".multiview-multiaudio")?.classList.toggle("active", this._multiAudio);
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
      // if the slider was at 0, bump to a sensible default on unmute
      if (!rec.volumeLevel || rec.volumeLevel === 0) rec.volumeLevel = 0.5;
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
  }

  // only one shared chat is ever connected
  _connectChat(channel) {
    if (!this._chat || this._chatChannel === channel) return;
    this._chatChannel = channel;
    if (this.chatChannelEl) this.chatChannelEl.textContent = channel ? `#${channel}` : "";
    if (channel) {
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
      mvquality: rec.quality || "best",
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
    const n = this.tiles.size;
    if (this.emptyEl) this.emptyEl.style.display = n === 0 ? "" : "none";
    if (this.countEl) this.countEl.textContent = n ? `${n} stream${n === 1 ? "" : "s"}` : "";
    if (!this.gridEl) return;

    // clear mode classes; the branch below re-adds the right one
    this.gridEl.classList.remove("multiview-grid-split", "multiview-grid-spotlight");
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

  // the focused tile fills the main area, the rest sit in a strip. a strip-tile click promotes it
  _applySpotlight() {
    this.gridEl.classList.add("multiview-grid-spotlight");
    // ensure something is focused (the big tile)
    if (!this.focusedChannel || !this.tiles.has(this.focusedChannel)) {
      const first = this.tiles.keys().next().value;
      if (first) this.focusedChannel = first;
    }
    const stripCount = Math.max(1, this.tiles.size - 1);
    // top row = main (flexible), bottom row = strip (~20%); one strip column per non-main tile
    this.gridEl.style.gridTemplateRows = "1fr 20%";
    this.gridEl.style.gridTemplateColumns = `repeat(${stripCount}, 1fr)`;
    for (const [ch, rec] of this.tiles) {
      rec.tileEl.classList.toggle("multiview-tile-spot-main", ch === this.focusedChannel);
    }
  }
}
