// Browse > Following (issue #6): who and what you follow on Twitch, as Twitch's own Following page has it. Live
// (the channels live now, as stream cards), Categories (the ones you follow) and Channels (everyone, offline too).
// Live and Channels come from the sidebar, which already keeps them up to date each minute, so they cost no
// requests of their own. Categories need the linked account (get_followed_games). Twitch only: Kick's follows
// are a local list that the sidebar shows whole.

import { invoke } from "@tauri-apps/api/core";
import { formatViewerCount, smallAvatar } from "./format.js";
import { blankAvatarDataUri } from "./channel-info-bar.js";
import { isHidden, showHideChannelMenu } from "./hidden-channels.js";
import { livePreviewActive } from "./live-preview.js";
import { openPinAuthModal } from "./pin-auth.js";
import { isAndroid } from "./mobile.js";

// how long the categories are kept before asking again
const GAMES_FOR_MS = 5 * 60_000;
const VIEWS = [["live", "Live"], ["categories", "Categories"], ["channels", "Channels"]];

export class FollowingTab {
  // following: { loggedIn(), ready(), list(), menuItems(ch, el) } from the sidebar (main.js)
  constructor({ following, onChannelSelect, buildStreamCard, buildGameCard, seedAvatar }) {
    Object.assign(this, { following, onChannelSelect, buildStreamCard, buildGameCard, seedAvatar });
    this.view = isAndroid ? "categories" : "live"; // the phone's own Following tab has the channels
    this.query = "";
    this.games = null; // null: not loaded, or no linked account (gamesState says which)
    this.gamesState = "idle"; // "idle" | "loading" | "unlinked" | "error" | "ready"
    this.gamesAt = 0;
    this.root = null;
    // the sidebar's list changed (each minute, a follow, a login): draw it again if it's what you're looking at
    window.addEventListener("mosaic:live-favorites-changed", () => {
      if (!this.following.loggedIn()) this.reset(); // the next account's are its own
      if (!this._onScreen() || livePreviewActive()) return; // not under a playing preview: the next minute will do
      this._renderBar();
      if (this.view !== "categories") this._renderBody();
    });
  }

  _onScreen() { return !!this.root?.isConnected && this.root.getClientRects().length > 0; }

  // Browse was hidden or switched platform
  reset() { this.games = null; this.gamesState = "idle"; this.gamesAt = 0; this.query = ""; }

  _channels() { return this.following.list().filter((ch) => !isHidden(ch.login)); }

  // build the tab's content (Browse puts it under its tab row)
  render() {
    const root = document.createElement("div");
    root.className = "browse-following";
    this.root = root;
    this.bar = document.createElement("div");
    this.bar.className = "browse-controls-row";
    this.body = document.createElement("div");
    root.append(this.bar, this.body);
    this._renderBar();
    this._renderBody();
    this.loadGames(); // for its count, and so Categories is there at once
    return root;
  }

  _renderBar() {
    if (isAndroid) return;
    let group = this.bar.querySelector(".browse-following-views");
    if (!group) {
      group = document.createElement("div");
      group.className = "vods-clip-periods browse-following-views";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "Show what you follow");
      for (const [id] of VIEWS) {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.view = id;
        b.addEventListener("click", () => {
          if (this.view === id) return;
          this.view = id;
          this.query = "";
          this._renderBar();
          this._renderBody();
          if (id === "categories") this.loadGames();
        });
        group.appendChild(b);
      }
      this.bar.appendChild(group);
    }
    const all = this.following.loggedIn() ? this._channels() : [];
    const counts = { live: all.filter((c) => c.live).length, categories: this.games?.length ?? 0, channels: all.length };
    VIEWS.forEach(([id, label], i) => {
      const b = group.children[i];
      const on = id === this.view;
      b.className = "vods-clip-period" + (on ? " active" : "");
      b.setAttribute("aria-pressed", String(on));
      b.textContent = counts[id] ? `${label} (${counts[id]})` : label;
    });
    // a long follow list: find someone in it
    let find = this.bar.querySelector(".browse-search-wrap");
    if (this.view !== "channels") { find?.remove(); return; }
    if (find) return;
    find = document.createElement("div");
    find.className = "browse-search-wrap";
    const icon = document.createElement("span");
    icon.className = "browse-search-icon";
    icon.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
    const input = document.createElement("input");
    input.className = "browse-search-input";
    input.type = "text";
    input.placeholder = "Find a channel you follow";
    input.setAttribute("aria-label", input.placeholder);
    input.addEventListener("input", () => { this.query = input.value; this._renderBody(); });
    find.append(icon, input);
    this.bar.appendChild(find);
  }

  _note(text, action = null) {
    const wrap = document.createElement("div");
    wrap.className = "browse-following-note";
    const p = document.createElement("p");
    p.textContent = text;
    wrap.appendChild(p);
    if (action) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "hub-btn";
      b.textContent = action.label;
      b.addEventListener("click", action.run);
      wrap.appendChild(b);
    }
    return wrap;
  }

  _renderBody() {
    this.body.replaceChildren(this._content());
  }

  _content() {
    if (!this.following.loggedIn()) return this._note("Log in with Twitch to see the channels and categories you follow.");
    if (this.view === "categories") return this._categories();
    if (!this.following.ready()) return this._note("Loading the channels you follow…");
    return this.view === "live" ? this._live() : this._everyone();
  }

  _live() {
    const live = this._channels().filter((ch) => ch.live).sort((a, b) => (b.viewers || 0) - (a.viewers || 0));
    if (!live.length) return this._note("Nobody you follow is live right now.");
    const grid = document.createElement("div");
    grid.className = "home-grid";
    for (const ch of live) {
      this.seedAvatar(ch.id, ch.avatar);
      grid.appendChild(this.buildStreamCard({
        user_id: ch.id, user_login: ch.login, user_name: ch.name || ch.login, title: ch.title || "",
        thumbnail_url: ch.thumbnail || "", viewer_count: ch.viewers || 0, game_name: ch.game || "",
        started_at: ch.startedAt || "", tags: ch.tags || [], type: "live",
      }));
    }
    return grid;
  }

  _categories() {
    if (this.gamesState === "unlinked") {
      return this._note("To show the categories you follow, Mosaic needs your Twitch account linked, the same link drops and channel points use.",
        { label: "Link Twitch", run: () => openPinAuthModal(() => this.loadGames(true)) });
    }
    if (this.gamesState === "error" && !this.games) {
      return this._note("Couldn't load the categories you follow.", { label: "Try again", run: () => this.loadGames(true) });
    }
    if (!this.games) return this._note("Loading the categories you follow…");
    if (!this.games.length) return this._note("You don't follow any categories yet. Open one on twitch.tv and click Follow, and it shows up here.");
    const grid = document.createElement("div");
    grid.className = "browse-games-grid";
    for (const g of this.games) grid.appendChild(this.buildGameCard(g));
    return grid;
  }

  // everyone you follow: live first (the sidebar's order), then the rest by name
  _everyone() {
    const q = this.query.trim().toLowerCase();
    const all = this._channels();
    if (!all.length) return this._note("You don't follow any channels yet.");
    const shown = q ? all.filter((ch) => `${ch.name} ${ch.login}`.toLowerCase().includes(q)) : all;
    if (!shown.length) return this._note(`Nobody you follow matches "${this.query.trim()}".`);
    const grid = document.createElement("div");
    grid.className = "following-channels";
    for (const ch of shown) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "following-channel" + (ch.live ? " live" : "");
      if (ch.live && ch.id) b.dataset.hypeId = ch.id;
      b.addEventListener("click", () => this.onChannelSelect(ch.login, ch.live ? {
        user_id: ch.id, user_name: ch.name, title: ch.title || "", tags: ch.tags || [], viewer_count: ch.viewers, type: "live",
      } : null));
      b.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showHideChannelMenu(e.clientX, e.clientY, ch.login, ch.name || ch.login, this.following.menuItems(ch, b));
      });
      const img = document.createElement("img");
      img.loading = "lazy"; img.decoding = "async";
      img.alt = "";
      img.src = smallAvatar(ch.avatar) || blankAvatarDataUri();
      const text = document.createElement("div");
      text.className = "following-channel-text";
      const name = document.createElement("div");
      name.className = "following-channel-name";
      name.textContent = ch.name || ch.login;
      const sub = document.createElement("div");
      sub.className = "following-channel-sub";
      sub.textContent = ch.live ? ch.game || "Live" : "Offline";
      text.append(name, sub);
      b.append(img, text);
      if (ch.live) {
        const v = document.createElement("div");
        v.className = "following-channel-viewers";
        const dot = document.createElement("span");
        dot.className = "sidebar-live-dot";
        v.append(dot, formatViewerCount(ch.viewers || 0));
        b.appendChild(v);
      }
      grid.appendChild(b);
    }
    return grid;
  }

  async loadGames(force = false) {
    if (!this.following.loggedIn() || this.gamesState === "loading") return;
    if (!force && this.games && Date.now() - this.gamesAt < GAMES_FOR_MS) return;
    this.gamesState = "loading";
    if (force && this.view === "categories") this._renderBody();
    try {
      const got = await invoke("get_followed_games");
      this.games = got || null;
      this.gamesState = got ? "ready" : "unlinked";
      this.gamesAt = Date.now();
    } catch (err) {
      console.error("Failed to load followed categories:", err);
      this.gamesState = "error"; // what was there stays
    }
    if (!this.root?.isConnected) return;
    this._renderBar();
    if (this.view === "categories") this._renderBody();
  }
}
