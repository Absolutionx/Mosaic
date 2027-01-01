// the Videos tab: new past broadcasts from every channel you follow (issue #5). two views, kept in Settings as
// videosView: "list", one list newest first with the channel named on each card, or "channels", a section per
// channel (newest first) with its latest few and a link to all of them. Twitch only: Helix has no "followed
// videos", so the backend asks each followed channel for its newest (get_videos_for_users in helix.rs) and the
// answer is kept for 10 minutes, or until Refresh. after that, and in the next session, the last answer shows at once
// and the new one takes its place when it's here

import { invoke } from "@tauri-apps/api/core";
import { VodsPage } from "./vods.js";
import { getSetting, setSetting, onSettingChange } from "./settings.js";
import { isKick, onPlatformChange } from "./platform.js";
import { fitFullRows } from "./grid-rows.js";
import { isHidden } from "./hidden-channels.js";
import { smallAvatar } from "./format.js";
import { signedIn, logIn } from "./auth.js";
import { noteWithAction } from "./page-note.js";

const PER_CHANNEL = 12;     // asked for per channel; By channel shows the one full row of them that fits

// "1h2m3s" (Helix's duration) in seconds
const parseDuration = (d) => {
  const m = String(d || "").match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m ? (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0)) : 0;
};
const STALE_MS = 10 * 60_000;
const CACHE_KEY = "mosaicVideosCache";
const CACHE_MAX = 1500;
const CACHE_FIELDS = ["id", "user_login", "user_name", "title", "created_at", "duration", "thumbnail_url", "type", "view_count"];
const LIST_PAGE = 48;       // cards shown at a time in the single list
const CHANNELS_PAGE = 16;   // channel sections shown at a time

export class VideosPage {
  // getFollowed: the sidebar's followed channels ({ id, login, name, avatar }); onOpenChannel(login): a channel's
  // own past broadcasts page
  // followedReady: whether the sidebar has its follow list yet (at startup it's still on its way)
  // getFavorites: the sidebar's favorites in its order ({ login }), whose videos come first
  // getContinue(rerender): Home's "Continue where you left off" row: { section (null when there's nothing to resume),
  // key (what's in it) }
  constructor({ containerEl, videoFrameEl, getFollowed, getFavorites, followedReady, onVodSelect, onOpenChannel, getContinue }) {
    this.getContinue = getContinue || null;
    // turned on or off while the tab is up: redraw
    onSettingChange((id) => {
      if (id === "videosContinue" && this.isShowing() && this.vods) this._loadContinueRow().then(() => this._renderBody());
    });
    this.continueEl = null;  // the Continue row, kept so a redraw has it from the start (see _loadContinueRow)
    this._continueKey = "";
    this.getFavorites = getFavorites || (() => []);
    this.query = ""; // the streamer search box
    this.followedReady = followedReady || (() => true);
    this.containerEl = containerEl;
    this.videoFrameEl = videoFrameEl;
    this.getFollowed = getFollowed || (() => []);
    this.onOpenChannel = onOpenChannel || (() => {});
    // the cards themselves are the past-broadcasts page's (resume bars, hover video, download)
    this.cards = new VodsPage({ containerEl: null, onVodSelect });
    this.vods = null;        // last answer, newest first
    this.loadedAt = 0;
    this.loading = null;
    this.progress = {};
    this._pendingChapters = [];
    // the sidebar re-renders whenever its list changes (and every minute): the first time the follow list
    // arrives, load what was waiting for it
    window.addEventListener("mosaic:live-favorites-changed", () => {
      if (this.isShowing() && !this.vods && !this.loading && this.getFollowed().length) this.show();
    });
    // back on Twitch, the sidebar's list is Kick's until Twitch's arrives: the event above loads once it does
    onPlatformChange(() => { if (this.isShowing()) this.render(); });
    containerEl.addEventListener("scroll", () => { if (this._newerWaiting && containerEl.scrollTop < 40) this._renderBody(); }, { passive: true });
  }

  show() {
    this.containerEl.style.display = "block";
    if (this.videoFrameEl) this.videoFrameEl.style.display = "none";
    const fromLastTime = !this.vods && this._readCache();
    const stale = !this.vods || Date.now() - this.loadedAt > STALE_MS;
    if (!this.vods) { this.render(); this.load(); return; } // render: the load may have begun already (warm)
    if (stale) this.load(); // what's here is shown meanwhile
    if (!fromLastTime) {
      this.render();
      // you may have watched more of something since: the row is put in place once it's known to be different
      this._loadContinueRow().then((changed) => { if (changed && this.isShowing()) this._renderBody(); });
      return;
    }
    // the first time: how far you got, and the Continue row, come from this PC in a moment. not waited for long
    const local = Promise.all([invoke("get_all_vod_progress").catch(() => ({})), this._loadContinueRow()]).then(([progress]) => { this.progress = progress || {}; });
    let drawn = false;
    const draw = () => { if (this.isShowing()) { if (drawn) this._renderBody(); else this.render(); } drawn = true; };
    const wait = setTimeout(draw, 300);
    local.then(() => { clearTimeout(wait); draw(); });
  }

  // the pointer is on the tab: a head start on the click
  warm() {
    if (isKick() || this.loading || this.isShowing()) return;
    if (!this.vods) this._readCache();
    if (!this.vods || Date.now() - this.loadedAt > STALE_MS) this.load();
  }

  // the last answer, kept between sessions: shown at once while a new one is fetched
  _readCache() {
    if (isKick()) return false;
    try {
      const { at, vods } = JSON.parse(localStorage.getItem(CACHE_KEY)) || {};
      const followed = new Set(this.getFollowed().map((c) => String(c.login).toLowerCase())); // another account's don't show
      const list = (vods || []).filter((v) => followed.has(String(v.user_login).toLowerCase()) && !isHidden(v.user_login));
      if (!list.length) return false;
      this.vods = list;
      this.loadedAt = Number(at) || 0;
      return true;
    } catch { return false; }
  }

  _writeCache() {
    const slim = this.vods.slice(0, CACHE_MAX).map((v) => Object.fromEntries(CACHE_FIELDS.map((f) => [f, v[f]])));
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: this.loadedAt, vods: slim })); } catch { /* full: it just isn't kept */ }
  }

  hide() {
    this.containerEl.style.display = "none";
    if (this.videoFrameEl) this.videoFrameEl.style.display = "";
  }

  isShowing() { return this.containerEl.style.display === "block"; }

  async load() {
    if (this.loading) return this.loading;
    const run = (async () => {
      if (isKick() || !this.getFollowed().some((c) => /^\d+$/.test(String(c.id || "")))) { if (this.isShowing()) this.render(); return; }
      // Twitch ids only (a Kick follow's is "kick:<slug>")
      const followed = this.getFollowed().filter((c) => /^\d+$/.test(String(c.id || "")) && !isHidden(c.login));
      try {
        const [res, progress] = await Promise.all([
          invoke("get_videos_for_users", { userIds: followed.map((c) => c.id), perChannel: PER_CHANNEL }),
          invoke("get_all_vod_progress").catch(() => ({})),
          this._loadContinueRow(),
        ]);
        this.progress = progress || {};
        const list = JSON.parse(res);
        const before = this.vods && this._signature();
        this.vods = (Array.isArray(list) ? list : [])
          .filter((v) => v && v.id && !isHidden(v.user_login))
          .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
        this.loadedAt = Date.now();
        this._writeCache();
        if (before === this._signature()) return; // nothing new: the page stays as it is
      } catch (err) {
        console.warn("[videos] load failed:", err);
        if (this.vods) return; // what was there stays
        if (this.isShowing()) this._renderShell("Couldn't load videos. Check your internet connection.", { label: "Try again", run: () => { this.render(); this.load(); } });
        return;
      }
      if (!this.isShowing()) return;
      if (!this.bodyEl?.isConnected) this.render();
      else if (this.containerEl.scrollTop < 200 || this._asked) this._renderBody(); // the header stays, and what you're typing in it
      else this._newerWaiting = true; // you're further down: not moved under you, it's drawn when you're back at the top
    })();
    this.loading = run.finally(() => { this.loading = null; this._asked = false; this._syncRefresh(); });
    this._syncRefresh();
    return this.loading;
  }

  _signature() { return this.vods.map((v) => `${v.id}${v.thumbnail_url ? "" : "-"}`).join(); }

  _syncRefresh() {
    if (!this.refreshBtn) return;
    this.refreshBtn.disabled = Boolean(this.loading);
    this.refreshBtn.textContent = this.loading ? "Refreshing…" : "Refresh";
  }

  // header: title, the two views, Refresh. note: a line in place of the content
  _renderShell(note, action = null) {
    const c = this.containerEl;
    c.replaceChildren();
    const head = document.createElement("div");
    head.className = "videos-head";
    const title = document.createElement("div");
    title.className = "home-section-title videos-title";
    title.textContent = "Videos from channels you follow";
    const views = document.createElement("div");
    views.className = "vods-clip-periods videos-views";
    views.setAttribute("role", "group");
    views.setAttribute("aria-label", "Show videos as");
    const current = getSetting("videosView") === "channels" ? "channels" : "list";
    for (const [id, label] of [["list", "Single list"], ["channels", "By channel"]]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "vods-clip-period" + (id === current ? " active" : "");
      b.textContent = label;
      b.setAttribute("aria-pressed", String(id === current));
      b.addEventListener("click", () => {
        if (getSetting("videosView") === id) return;
        setSetting("videosView", id);
        // only what's under the header: the Continue row and the header stay as they are
        for (const x of views.children) {
          x.classList.toggle("active", x === b);
          x.setAttribute("aria-pressed", String(x === b));
        }
        this._renderBody();
      });
      views.appendChild(b);
    }
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "vods-clip-period videos-refresh";
    refresh.addEventListener("click", () => { this._asked = true; this.load(); });
    this.refreshBtn = refresh;
    this._syncRefresh();
    // find a streamer: narrows the videos to channels whose name has what's typed
    const search = document.createElement("input");
    search.type = "search";
    search.className = "vods-filter videos-search";
    search.placeholder = "Search streamers";
    search.setAttribute("aria-label", "Search streamers");
    search.spellcheck = false;
    search.value = this.query;
    search.addEventListener("keydown", (e) => {
      e.stopPropagation(); // keep player shortcuts out of the box
      if (e.key === "Escape" && search.value) { search.value = ""; search.dispatchEvent(new Event("input")); }
    });
    search.addEventListener("input", () => {
      this.query = search.value;
      this._renderBody();
    });
    head.append(title, search, views, refresh);
    c.appendChild(head);
    if (note) {
      if (action) { c.appendChild(noteWithAction(note, action)); return; }
      const n = document.createElement("div");
      n.className = "videos-note";
      n.textContent = note;
      c.appendChild(n);
    }
    return c;
  }

  render() {
    if (isKick()) { this._renderShell("The Videos tab is Twitch only for now. Switch the sidebar to Twitch to see videos from channels you follow."); return; }
    if (!this.getFollowed().length) {
      if (!this.followedReady()) this._renderShell("Loading videos from channels you follow…");
      else if (!signedIn()) this._renderShell("Log in to see videos from the channels you follow.", { label: "Log in with Twitch", run: logIn });
      else this._renderShell("You don't follow any channels yet. Videos from the ones you follow show up here.");
      return;
    }
    if (!this.vods) {
      const soon = document.createElement("div");
      soon.className = "home-grid vods-grid browse-loading-grid"; // the shape of the cards to come, as on Browse
      soon.setAttribute("aria-label", "Loading videos");
      soon.innerHTML = '<div class="browse-loading-card"><i></i><b></b><b></b></div>'.repeat(18);
      this._renderShell(null).appendChild(soon);
      return;
    }
    if (!this._visible().length) { this._renderShell("No past broadcasts from the channels you follow."); return; }
    this._renderShell(null);
    this._renderBody();
  }

  // gets the Continue row ready ahead of drawing: arriving after the videos, it pushed them all down the page.
  // true when it's a different row from the one before. again: draw it afresh even with the same videos in it
  async _loadContinueRow(again = false) {
    let section = null;
    let key = "";
    if (this.getContinue && getSetting("videosContinue") !== false) {
      try {
        const redraw = () => this._loadContinueRow(true).then(() => this._renderBody()); // Show more, or one removed
        ({ section, key } = await this.getContinue(redraw));
      } catch { return false; }
    }
    if (!again && key === this._continueKey) return false;
    this._continueKey = key;
    this.continueEl = section;
    return true;
  }

  // the cards under the header (redrawn as the search box changes, the header and its focus left alone)
  _renderBody() {
    if (!this.vods) return;
    this._newerWaiting = false;
    this.bodyEl?.remove();
    const body = document.createElement("div");
    body.className = "videos-body";
    this.containerEl.appendChild(body);
    this.bodyEl = body;
    const words = this.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    // Settings > App > Continue watching on Videos (issue #5): Home's row of videos you're partway through, on
    // top (not while searching for a streamer)
    if (!words.length && this.continueEl) {
      const slot = document.createElement("div");
      slot.className = "videos-continue";
      slot.appendChild(this.continueEl);
      body.appendChild(slot);
    }
    const names = new Map(this.getFollowed().map((f) => [String(f.login).toLowerCase(), String(f.name || "").toLowerCase()]));
    const vods = this._visible().filter((v) => {
      if (!words.length) return true;
      const login = String(v.user_login || "").toLowerCase();
      const hay = `${login} ${String(v.user_name || "").toLowerCase()} ${names.get(login) || ""}`;
      return words.every((w) => hay.includes(w));
    });
    if (!vods.length) {
      const n = document.createElement("div");
      n.className = "videos-note";
      n.textContent = words.length ? "No videos from a streamer by that name. Only channels you follow are searched." : "No past broadcasts from the channels you follow.";
      body.appendChild(n);
      return;
    }
    if (getSetting("videosView") === "channels") this._renderChannels(body, vods);
    else this._renderList(body, vods);
  }

  // what's shown: not the recording of a stream that's still going (it had no preview yet and opened the stream as
  // a VOD; the channel is live in the sidebar to watch instead). a recording counts as that stream's when it began
  // within a quarter hour of the stream's start
  _visible() {
    const liveSince = new Map();
    for (const c of this.getFollowed()) {
      if (c.live && c.startedAt) liveSince.set(String(c.login).toLowerCase(), new Date(c.startedAt).getTime());
    }
    return this.vods.filter((v) => {
      const since = liveSince.get(String(v.user_login || "").toLowerCase());
      if (!since) return true;
      const at = new Date(v.created_at).getTime();
      return !(Number.isFinite(at) && at >= since - 15 * 60_000);
    });
  }

  _card(vod, opts = { showChannel: true }) {
    const card = this.cards._buildVodCard(vod, this.progress[vod.id], opts);
    this._pendingChapters.push({ vodId: vod.id, card, totalSeconds: parseDuration(vod.duration), meta: this.cards._vodMeta(vod), login: vod.user_login });
    return card;
  }

  // the Chapters buttons, as on a channel's own page: for the cards just drawn, landing as Twitch answers
  _flushChapters() {
    const refs = this._pendingChapters.splice(0);
    if (refs.length) this.cards._injectChapterBadges(refs, null).catch(() => {});
  }

  // single list: your favorites' videos first (newest first), under their own heading, then everyone else's
  _renderList(c, vods) {
    const favs = new Set(this.getFavorites().map((f) => String(f.login).toLowerCase()));
    const isFav = (v) => favs.has(String(v.user_login || "").toLowerCase());
    const favVods = vods.filter(isFav);
    if (favVods.length) {
      const h = document.createElement("div");
      h.className = "videos-group-title";
      h.textContent = "Favorites";
      c.appendChild(h);
      this._renderGrid(c, favVods);
      const rest = vods.filter((v) => !isFav(v));
      if (!rest.length) return;
      const h2 = document.createElement("div");
      h2.className = "videos-group-title";
      h2.textContent = "Everyone else";
      c.appendChild(h2);
      this._renderGrid(c, rest);
      return;
    }
    this._renderGrid(c, vods);
  }

  _renderGrid(c, vods) {
    const grid = document.createElement("div");
    grid.className = "home-grid vods-grid";
    const more = document.createElement("button");
    more.type = "button";
    more.className = "vods-load-more";
    more.textContent = "Show more";
    let shown = 0;
    const next = () => {
      const page = vods.slice(shown, shown + LIST_PAGE);
      for (const v of page) grid.appendChild(this._card(v));
      this._flushChapters();
      shown += page.length;
      more.hidden = shown >= vods.length;
    };
    more.addEventListener("click", next);
    c.append(grid, more);
    next();
  }

  _renderChannels(c, vods) {
    // channels in the order of their newest video (this.vods is newest first, so first sight wins)
    const byLogin = new Map();
    for (const v of vods) {
      const key = String(v.user_login || "").toLowerCase();
      if (!byLogin.has(key)) byLogin.set(key, []);
      byLogin.get(key).push(v);
    }
    const followed = new Map(this.getFollowed().map((f) => [String(f.login).toLowerCase(), f]));
    // favorites first, in the sidebar's order; then everyone else by newest video
    const favOrder = new Map(this.getFavorites().map((f, i) => [String(f.login).toLowerCase(), i]));
    const groups = [...byLogin.entries()].sort((a, b) => {
      const fa = favOrder.has(a[0]) ? favOrder.get(a[0]) : Infinity;
      const fb = favOrder.has(b[0]) ? favOrder.get(b[0]) : Infinity;
      return fa === fb ? 0 : fa - fb;
    });
    const list = document.createElement("div");
    list.className = "videos-channels";
    const more = document.createElement("button");
    more.type = "button";
    more.className = "vods-load-more";
    more.textContent = "Show more channels";
    let shown = 0;
    const next = () => {
      for (const [login, vods] of groups.slice(shown, shown + CHANNELS_PAGE)) {
        const ch = followed.get(login);
        const sec = document.createElement("section");
        sec.className = "videos-channel";
        const head = document.createElement("div");
        head.className = "videos-channel-head";
        const av = document.createElement("img");
        av.className = "videos-channel-avatar";
        av.alt = "";
        av.loading = "lazy";
        if (ch?.avatar) av.src = smallAvatar(ch.avatar); else av.hidden = true;
        const name = document.createElement("span");
        name.className = "videos-channel-name";
        name.textContent = ch?.name || vods[0].user_name || login;
        const all = document.createElement("button");
        all.type = "button";
        all.className = "videos-channel-all";
        all.textContent = "All videos";
        all.addEventListener("click", () => this.onOpenChannel(vods[0].user_login || login));
        head.append(av, name, all);
        const grid = document.createElement("div");
        grid.className = "home-grid vods-grid";
        for (const v of vods) {
          const card = this._card(v, {});
          grid.appendChild(card);
        }
        fitFullRows(grid, { minRows: 1 }); // one full row, whatever the card size and width
        sec.append(head, grid);
        list.appendChild(sec);
      }
      shown = Math.min(groups.length, shown + CHANNELS_PAGE);
      more.hidden = shown >= groups.length;
      this._flushChapters();
    };
    more.addEventListener("click", next);
    c.append(list, more);
    next();
  }
}
