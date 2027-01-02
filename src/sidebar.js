import { pushEscape } from "./escape-stack.js";
import { formatViewerCount, smallAvatar, sizedImage, relativeDate } from "./format.js";
import { getSetting, setSetting, notificationAllowed, notificationOptions } from "./settings.js";
// channels sidebar: followed channels (live + offline) and a Live Channels list. data via
// Rust-proxied Helix (followed, streams-for-users, users-info, top-live), since api.twitch.tv
// isn't reachable from WebView2

import { invoke } from "@tauri-apps/api/core";
import { feedInvoke, isKick } from "./platform.js";
import { accountLinked } from "./pin-auth.js";
import { followedGames, forgetPersonal, recommendedGames, recommendedStreams } from "./personal.js";
import { getKickFollows, onKickFollowsChange } from "./kick-follows.js";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { streamHasDropsEnabled } from "./drops.js";
import { isHidden, hideChannel, onHiddenChange, showHideChannelMenu } from "./hidden-channels.js";
import { startLivePreview, stopLivePreview } from "./live-preview.js";

const REFRESH_INTERVAL_MS = 60_000;
const COLLAPSED_LIVE_COUNT = 8;
// Settings > Sidebar > Followed channels shown (issue #5): how many before Show More, 0 = all of them
const followedShown = () => {
  const n = Number(getSetting("followedShown"));
  return Number.isFinite(n) && n > 0 ? n : n === 0 ? Infinity : COLLAPSED_LIVE_COUNT;
};
// max rows in the "Live Channels" (top live) sidebar section
// Live Channels count: Settings > Sidebar (liveChannelsCount; 0 = all, -1 = none)

// "2h 13m" / "45m" since an ISO start time, for the hover preview. "" if unknown
function previewUptime(startedAt) {
  const t = Date.parse(startedAt || "");
  if (!Number.isFinite(t)) return "";
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
  const h = Math.floor(mins / 60), m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export class ChannelsSidebar {
  constructor({ followedListEl, showMoreBtn, loginPromptEl, topLiveListEl, onChannelSelect, onOpenVideos, onOpenCategory, onLinkAccount }) {
    this.onOpenVideos = onOpenVideos || null;
    this.onOpenCategory = onOpenCategory || (() => {});
    // an offline channel's newest past broadcast for its hover card: login -> { at, vod (null = none) }
    this._latestVod = new Map();
    this.followedListEl = followedListEl;
    this.showMoreBtn = showMoreBtn;
    this.loginPromptEl = loginPromptEl;
    this.topLiveListEl = topLiveListEl;
    this.onChannelSelect = onChannelSelect || (() => {});

    this.loggedIn = false;
    this.expanded = false;
    // {id, login, name, live, viewers, game}
    this.followed = [];
    this.avatars = new Map();

    // logins opted into go-live notifications, loaded in init() from notify_prefs.rs
    this.notifyChannels = new Set();
    // login -> array of category (game) names to notify on when the channel switches to one of them
    this.categoryTargets = new Map();
    // channels the user explicitly favorited (bell menu → "Add to Favorites"); shown in their own
    // section above Followed Channels. independent of notifications
    this.favorites = this._loadFavorites();
    // last-seen game per channel, to detect the transition into the target category
    this._lastGame = new Map();
    // login -> live state as of the last refresh, compared next tick to catch offline->live.
    // without it, every refresh would re-notify all already-live channels every 60s
    this._lastLiveState = new Map();

    this.refreshTimer = null;

    this.showMoreBtn.addEventListener("click", () => {
      this.expanded = !this.expanded;
      this.renderFollowed();
    });

    document.getElementById("link-card-btn")?.addEventListener("click", () => onLinkAccount?.());
    document.getElementById("link-card-close")?.addEventListener("click", () => {
      try { localStorage.setItem("linkCardClosed", "1"); } catch { /* back next time */ }
      this._linkCardClosed = true;
      this.updateLinkCard();
    });

    this.topLiveMoreBtn = document.getElementById("top-live-more-btn");
    this.topLiveMoreBtn?.addEventListener("click", () => {
      this._allTopLive = !this._allTopLive;
      if (this._lastTopLiveRows) this.renderTopLive(this._lastTopLiveRows);
    });

    this._initCollapse();

    // when a channel is hidden/unhidden, re-render both sidebar lists so it disappears/reappears live
    onHiddenChange(() => {
      this.renderFollowed();
      if (this._lastTopLiveRows) this.renderTopLive(this._lastTopLiveRows);
    });

    // follow toggled from the info bar (kick-follows.js), reflect it without waiting for the 60s refresh
    onKickFollowsChange(() => {
      if (isKick()) this.refreshKickFollowing();
    });
  }

  onLogin() {
    this.loggedIn = true;
    this.updateLinkCard();
    this.loginPromptEl.style.display = "none";
    this.refresh();
    if (!this.refreshTimer) {
      this.refreshTimer = setInterval(() => this.refresh(), REFRESH_INTERVAL_MS);
    }
  }

  // signing out of Twitch: the followed list was that account's
  onLogout() {
    this.loggedIn = false;
    this.updateLinkCard();
    if (isKick()) return; // Kick's Following list is local and needs no login
    this.followed = [];
    forgetPersonal();
    this.renderFollowed();
    this.loginPromptEl.style.display = "";
    // Live Channels comes from Twitch's public listing logged out (anon_feed.rs): reload it now, so what the
    // signed-in session last fetched doesn't stay up
    this.refreshTopLive();
    this.refreshCategories(true);
  }

  // call unconditionally at startup. also restores the notification opt-in set (a local file, independent of login).
  // loginSettled (main.js): settles once the saved login has been checked; the first Live Channels load and the
  // "Log in" prompt wait for it, so a signed-in launch doesn't flash the logged-out sidebar or fetch twice
  async init(loginSettled = Promise.resolve()) {
    this.loginPromptEl.style.display = "none";
    try {
      const channels = await invoke("get_notify_channels");
      this.notifyChannels = new Set(channels);
      try {
        const targets = await invoke("get_notify_category_targets");
        // Backend now returns login -> array. Older backends/files returned a bare string per login;
        // normalize either shape to an array so the rest of the code only deals with arrays.
        this.categoryTargets = new Map(
          Object.entries(targets || {}).map(([login, v]) => [
            login,
            Array.isArray(v) ? v.filter(Boolean) : (v ? [v] : []),
          ]).filter(([, arr]) => arr.length)
        );
      } catch { /* older backend without category targets */ }
    } catch (err) {
      console.error("Failed to load notification preferences:", err);
    }
    await loginSettled;
    if (!this.loggedIn) {
      this.loginPromptEl.style.display = ""; // as before (Kick mode styles it away itself, if at all)
      this.refreshCategories();
      await this.refreshTopLive(); // signed in: onLogin's refresh() already loaded it
    }
    // Live Channels refreshes every minute logged out too (it used to start only on login, so a logged-out
    // sidebar never changed); the followed-channel parts of refresh() skip themselves without a login
    if (!this.refreshTimer) {
      this.refreshTimer = setInterval(() => this.refresh(), REFRESH_INTERVAL_MS);
    }
  }

  async refresh() {
    // go-live detection runs independently of which platform the sidebar is showing (see
    // _pollTwitchGoLive): notifications must keep firing for Twitch follows even while viewing Kick.
    // the lists are only for looking at, so they aren't fetched while the window is hidden (tray, minimized);
    // they catch up the moment the window is back. two settings do need the followed one: hype train
    // notifications read its rows, and preloading needs to know which favorites are live
    const jobs = [this._pollTwitchGoLive()];
    if (document.hidden) {
      if (!this._staleHook) {
        this._staleHook = true;
        document.addEventListener("visibilitychange", () => {
          if (document.hidden || !this._stale) return;
          this._stale = false;
          this.refreshFollowed();
          this.refreshTopLive();
          this.refreshCategories();
          this.refreshSimilar();
        });
      }
      this._stale = true;
      if (getSetting("hypeTrainNotify") || getSetting("preloadFavorites")) jobs.push(this.refreshFollowed());
    } else {
      this._stale = false;
      jobs.push(this.refreshFollowed(), this.refreshTopLive(), this.refreshCategories(), this.refreshSimilar());
    }
    await Promise.all(jobs);
  }

  // the followed list and who of them is live. the sidebar and the go-live poll both need it on the same
  // minute tick; they share one fetch instead of each asking Twitch for it (2 requests a minute, not 4).
  // only a fetch still in flight is shared, so anything asking afterwards (a follow, a login) gets fresh data
  _twitchFollowLive() {
    if (this._followLiveFetch) return this._followLiveFetch;
    const p = (async () => {
      const followedRows = JSON.parse(await invoke("get_followed_channels"));
      const ids = followedRows.map((r) => r.broadcaster_id);
      // the live lookup is handed back still running, so the sidebar can fetch avatars alongside it
      const live = ids.length ? invoke("get_streams_for_users", { broadcasterIds: ids }) : Promise.resolve("[]");
      live.catch(() => {}); // each caller reports its own failure
      return { followedRows, ids, live };
    })();
    this._followLiveFetch = p;
    const done = () => { if (this._followLiveFetch === p) this._followLiveFetch = null; };
    p.then(done, done);
    return p;
  }

  async refreshFollowed() {
    // Kick mode: the Following section is the LOCAL follow list (kick-follows.js), which needs no login
    if (isKick()) {
      await this.refreshKickFollowing();
      return;
    }
    if (!this.loggedIn) return;

    let fetched;
    try {
      fetched = await this._twitchFollowLive();
    } catch (err) {
      console.error("Failed to load followed channels:", err);
      return;
    }
    // switched the sidebar to Kick, or logged out, while Twitch answered: that answer is no longer wanted (it
    // used to draw the Twitch follows over the Kick list, or bring the last account's list back after logging out)
    const stillWanted = () => this.loggedIn && !isKick();
    if (!stillWanted()) return;
    const { followedRows, ids } = fetched;
    if (ids.length === 0) {
      this.followed = [];
      this.followedReady = true; // the Videos tab can tell "none" from "not loaded yet"
      this.renderFollowed();
      return;
    }

    // avatars depend only on `ids`. allSettled keeps each failure independent, one erroring shouldn't wipe
    // the other's data
    const missingAvatarIds = ids.filter((id) => !this.avatars.has(id));
    const [liveResult, usersResult] = await Promise.allSettled([
      fetched.live,
      missingAvatarIds.length > 0
        ? invoke("get_users_info", { userIds: missingAvatarIds })
        : Promise.resolve(null),
    ]);

    if (!stillWanted()) return;
    let liveRows = [];
    if (liveResult.status === "fulfilled") {
      liveRows = JSON.parse(liveResult.value);
    } else {
      console.error("Failed to load stream status:", liveResult.reason);
    }
    const liveById = new Map(liveRows.map((s) => [s.user_id, s]));

    if (usersResult.status === "fulfilled" && usersResult.value !== null) {
      const users = JSON.parse(usersResult.value);
      for (const u of users) {
        this.avatars.set(u.id, u.profile_image_url);
      }
    } else if (usersResult.status === "rejected") {
      console.error("Failed to load channel avatars:", usersResult.reason);
    }

    this.followedReady = true;
    this.followed = followedRows
      .map((r) => {
        const live = liveById.get(r.broadcaster_id);
        return {
          id: r.broadcaster_id,
          login: r.broadcaster_login,
          title: live ? live.title : "",
          tags: live?.tags || [],
          name: r.broadcaster_name,
          avatar: this.avatars.get(r.broadcaster_id) || "",
          live: Boolean(live),
          viewers: live ? live.viewer_count : 0,
          game: live ? live.game_name : "",
          dropsEnabled: live ? streamHasDropsEnabled(live) : false,
          // for the hover preview card
          thumbnail: live ? live.thumbnail_url || "" : "",
          startedAt: live ? live.started_at || "" : "",
        };
      })
      // live first (highest viewers), then offline alphabetically, the official sidebar's default sort
      .sort((a, b) => {
        if (a.live !== b.live) return a.live ? -1 : 1;
        if (a.live) return b.viewers - a.viewers;
        return a.name.localeCompare(b.name);
      });

    // note: go-live detection is NOT driven from here anymore; _pollTwitchGoLive owns it so it keeps
    // working in Kick mode too (this branch doesn't run when viewing Kick). this path only renders
    this.renderFollowed();
  }

  // polls Twitch followed-channel live state for go-live notifications, INDEPENDENTLY of the sidebar's
  // current platform view. the visible Following list swaps to Kick's local follows in Kick mode
  // (refreshFollowed early-returns there), so detection used to go dark the moment you switched to
  // Kick. this fetches its own copy of the Twitch data and never touches this.followed / this.avatars
  // / rendering, so the two concerns can't re-entangle. costs one extra batched Helix call per refresh
  // while in Twitch mode (the view fetches the same rows separately), negligible next to the correctness
  async _pollTwitchGoLive() {
    // needs the Twitch follow list, which requires a Twitch login; and skip the round-trip when
    // nothing is opted in (a later opt-in seeds its own baseline on the first tick after it's added)
    if (!this.loggedIn || (this.notifyChannels.size === 0 && this.categoryTargets.size === 0)) return;

    let fetched;
    try {
      fetched = await this._twitchFollowLive();
    } catch (err) {
      console.error("Go-live poll: failed to load followed channels:", err);
      return;
    }
    const { followedRows, ids } = fetched;
    if (ids.length === 0) return;

    let liveRows = [];
    try {
      liveRows = JSON.parse(await fetched.live);
    } catch (err) {
      console.error("Go-live poll: failed to load stream status:", err);
      return;
    }
    const liveById = new Map(liveRows.map((s) => [s.user_id, s]));

    // minimal shape the detector needs, deliberately built fresh rather than from this.followed
    const channels = followedRows.map((r) => {
      const live = liveById.get(r.broadcaster_id);
      return {
        login: r.broadcaster_login,
        name: r.broadcaster_name,
        live: Boolean(live),
        title: live ? live.title : "",
        game: live ? live.game_name : "",
      };
    });

    this._checkForNewlyLiveChannels(channels);
  }

  // owns updating _lastLiveState, so it's safe to call every tick. takes the channel list explicitly
  // (rather than reading this.followed) so the caller controls WHICH set is checked - the go-live
  // poller passes its own platform-independent Twitch fetch, not whatever the sidebar is displaying
  async _checkForNewlyLiveChannels(channels) {
    if (this.notifyChannels.size === 0 && this.categoryTargets.size === 0) {
      // nothing opted in, but still update the tracked state so a later opt-in has a correct
      // baseline instead of misreading first-seen as a transition
      for (const ch of channels) {
        this._lastLiveState.set(ch.login, ch.live);
        if (ch.live) this._lastGame.set(ch.login, ch.game);
      }
      return;
    }

    const newlyLive = [];
    const categoryHits = [];
    for (const ch of channels) {
      const wasLive = this._lastLiveState.get(ch.login);
      if (ch.live && wasLive === false && this.notifyChannels.has(ch.login)) {
        newlyLive.push(ch);
      }
      // target-category notification: fire when the channel switches INTO any of the categories the
      // user asked for. requires a known previous game (so we don't fire on first sighting) that
      // wasn't already the matched target.
      const targets = this.categoryTargets.get(ch.login);
      if (ch.live && targets && targets.length) {
        const prevGame = (this._lastGame.get(ch.login) || "").toLowerCase();
        const now = (ch.game || "").toLowerCase();
        const wants = targets.map((t) => t.toLowerCase());
        const prevSeen = this._lastGame.get(ch.login) !== undefined;
        // fire only when the current game matches a target AND we didn't already count it last tick
        if (wants.includes(now) && prevSeen && prevGame !== now) {
          categoryHits.push({ ...ch, target: ch.game });
        }
      }
      this._lastLiveState.set(ch.login, ch.live);
      if (ch.live) this._lastGame.set(ch.login, ch.game);
      else this._lastGame.delete(ch.login); // reset when offline so the next go-live isn't a transition
    }
    if (newlyLive.length === 0 && categoryHits.length === 0) return;

    // request permission lazily, only when there's something to notify, so a user opted into nothing never gets a prompt
    try {
      let granted = await isPermissionGranted();
      if (!granted) {
        granted = (await requestPermission()) === "granted";
      }
      if (!granted) return;
    } catch (err) {
      console.error("Notification permission check failed:", err);
      return;
    }

    // Settings > Notifications: per-kind switches + quiet hours (notificationAllowed), sound (notificationOptions)
    for (const ch of notificationAllowed("golive") ? newlyLive : []) {
      try {
        sendNotification(notificationOptions({
          title: `${ch.name} is live!`,
          body: ch.title || ch.game || "Started streaming on Twitch",
        }));
      } catch (err) {
        console.error(`Failed to send go-live notification for ${ch.login}:`, err);
      }
    }
    for (const ch of notificationAllowed("category") ? categoryHits : []) {
      try {
        sendNotification(notificationOptions({
          title: `${ch.name} is now playing ${ch.game}`,
          body: ch.title || `Switched to ${ch.game}`,
        }));
      } catch (err) {
        console.error(`Failed to send category notification for ${ch.login}:`, err);
      }
    }
  }

  // local follow list + one batched kick_followed_status lookup. live first, offline grayed
  // after, same rows buildChannelRow draws for Twitch. a failed lookup falls back to the stored
  // name/avatar and renders offline
  async refreshKickFollowing() {
    const follows = getKickFollows();
    if (follows.length === 0) {
      this.followed = [];
      this.renderFollowed();
      return;
    }
    let statuses = [];
    try {
      statuses = JSON.parse(
        await invoke("kick_followed_status", { slugs: follows.map((f) => f.slug) })
      );
    } catch (err) {
      console.error("Failed to load Kick following statuses:", err);
    }
    // back on Twitch while Kick answered: leave the Twitch list alone
    if (!isKick()) return;
    const bySlug = new Map(statuses.map((st) => [st.slug, st]));
    this.followed = follows
      .map((f) => {
        const st = bySlug.get(f.slug);
        return {
          id: `kick:${f.slug}`,
          login: f.slug,
          name: st?.name || f.name || f.slug,
          avatar: st?.avatar || f.avatar || "",
          live: Boolean(st?.is_live),
          viewers: st?.viewer_count ?? 0,
          game: st?.game || "",
          title: "",
        };
      })
      .sort((a, b) => {
        if (a.live !== b.live) return a.live ? -1 : 1;
        return (b.viewers || 0) - (a.viewers || 0);
      });
    this.renderFollowed();
    // the 60s refresh normally starts on Twitch login, but a Kick Following section wants live-state updates too
    if (!this.refreshTimer) {
      this.refreshTimer = setInterval(() => this.refresh(), REFRESH_INTERVAL_MS);
    }
  }

  async refreshTopLive() {
    // "None" (-1): the section goes and nothing is fetched, for people who only want who they follow (issue #5)
    const none = Number(getSetting("liveChannelsCount")) === -1;
    document.getElementById("top-live-section-title")?.toggleAttribute("hidden", none);
    if (none) {
      this._hidePreview();
      this._lastTopLiveRows = null;
      this.topLiveListEl.innerHTML = "";
      if (this.topLiveMoreBtn) this.topLiveMoreBtn.style.display = "none";
      return;
    }
    const turn = this._topLiveTurn = (this._topLiveTurn || 0) + 1;
    const source = isKick() ? "top" : getSetting("liveChannelsSource");
    let rows = null;
    try {
      if (source === "recommended" || source === "categories") rows = await this._personalLive(source);
    } catch (err) {
      console.warn("[sidebar] couldn't load what Live Channels should show, listing top channels:", err);
    }
    if (turn !== this._topLiveTurn) return; // the setting or the platform changed meanwhile
    if (!rows?.length) {
      try {
        rows = JSON.parse(await feedInvoke("get_top_live_streams"));
      } catch (err) {
        console.error("Failed to load top live channels:", err);
        // a dropped connection keeps the list that was there, unless it's the other platform's
        if (this._topLiveKick !== isKick()) this.topLiveListEl.innerHTML = "";
        return;
      }
      if (turn !== this._topLiveTurn) return;
    }
    this._topLiveKick = isKick();
    await this.renderTopLive(rows);
  }

  // Settings > Sidebar > Live Channels shows: Twitch's recommendations, or who's live in the categories you follow
  // (without the channels you follow, which are right above). null: no linked account, so top channels
  async _personalLive(source) {
    if (source === "recommended") return recommendedStreams();
    const games = await followedGames();
    if (!games) return null;
    const live = games.filter((g) => g.viewer_count > 0);
    if (!live.length) return null;
    const rows = JSON.parse(await invoke("get_streams_for_game_ids", { gameIds: live.map((g) => g.id) }));
    if (!this.followed.length && this.loggedIn) await this._followLiveFetch?.catch(() => {}); // starting up: both load at once
    const mine = new Set(this.followed.map((ch) => ch.login));
    return rows.filter((s) => !mine.has(s.user_login));
  }

  // the categories under Live Channels (Settings > Sidebar > Categories): Twitch's recommendations or the ones you
  // follow. asked for every 5 minutes: which ones they are hardly changes. force: the setting or the account changed
  async refreshCategories(force = false) {
    const box = document.getElementById("sidebar-games");
    if (!box) return;
    const source = isKick() ? "off" : getSetting("sidebarCategories");
    if (source === "off") { this._games = null; box.hidden = true; return; }
    if (!force && this._games?.source === source && Date.now() - this._games.at < 5 * 60_000) { box.hidden = !this._games.rows.length; return; }
    const turn = this._gamesTurn = (this._gamesTurn || 0) + 1;
    let rows;
    try {
      rows = (await (source === "followed" ? followedGames() : recommendedGames())) || []; // null: no linked account
    } catch (err) {
      console.warn("[sidebar] couldn't load the categories:", err);
      if (turn === this._gamesTurn && this._games?.source !== source) box.hidden = true; // not the other setting's list
      return; // what was there stays, and the next refresh tries again
    }
    if (turn !== this._gamesTurn || isKick() || getSetting("sidebarCategories") !== source) return;
    this._games = { source, at: rows.length ? Date.now() : 0, rows: rows.filter((g) => g.viewer_count > 0) };
    this.renderCategories();
  }

  renderCategories() {
    const box = document.getElementById("sidebar-games");
    const { source, rows } = this._games;
    box.hidden = !rows.length;
    box.querySelector(".sidebar-section-title").textContent = source === "followed" ? "Followed Categories" : "Recommended Categories";
    const more = box.querySelector(".sidebar-show-more");
    more.style.display = rows.length > 5 ? "" : "none";
    more.textContent = this._allGames ? "Show Less" : "Show More";
    more.onclick = () => { this._allGames = !this._allGames; this.renderCategories(); };
    box.querySelector(".sidebar-games-list").replaceChildren(...rows.slice(0, this._allGames ? Infinity : 5).map((g) => {
      const btn = document.createElement("button");
      btn.className = "sidebar-channel sidebar-game";
      btn.title = g.name;
      btn.addEventListener("click", () => this.onOpenCategory(g));
      const wrap = document.createElement("div");
      wrap.className = "sidebar-channel-avatar-wrap";
      const art = document.createElement("img");
      art.className = "sidebar-channel-avatar";
      art.loading = "lazy"; art.decoding = "async"; art.alt = "";
      art.src = (g.box_art_url || "").replace("{width}", "60").replace("{height}", "80") || blankAvatarDataUri();
      wrap.appendChild(art);
      const info = document.createElement("div");
      info.className = "sidebar-channel-info";
      const name = document.createElement("div");
      name.className = "sidebar-channel-name";
      name.textContent = g.name;
      info.appendChild(name);
      const status = document.createElement("div");
      status.className = "sidebar-channel-status live";
      const row = document.createElement("div");
      row.className = "sidebar-channel-viewer-row";
      const dot = document.createElement("span");
      dot.className = "sidebar-live-dot";
      row.append(dot, formatViewerCount(g.viewer_count));
      status.appendChild(row);
      btn.append(wrap, info, status);
      return btn;
    }));
  }

  renderFollowed() {
    this._hidePreview(); // the hovered row is about to be replaced
    // Home's MultiView launcher shows live favorites: let it refresh (after this render finishes)
    queueMicrotask(() => window.dispatchEvent(new CustomEvent("mosaic:live-favorites-changed")));
    this.followedListEl.innerHTML = "";
    const kick = isKick();

    // drop hidden channels from the followed list entirely
    let followedVisible = this.followed.filter((ch) => !isHidden(ch.login));
    // Settings > Sidebar: hide offline channels; sort by name (live channels always stay on top). "By
    // viewers" is the list's natural order (live-first, most viewers first)
    if (!getSetting("showOfflineFollowed")) followedVisible = followedVisible.filter((ch) => ch.live);
    if (getSetting("followedSort") === "name") {
      followedVisible = [...followedVisible].sort((a, b) =>
        (Number(!!b.live) - Number(!!a.live)) || String(a.name || a.login).localeCompare(String(b.name || b.login), undefined, { sensitivity: "base" }));
    }

    // Favorites = followed channels the user explicitly favorited (bell menu → "Add to Favorites").
    // They get their own section above Followed Channels (Twitch only — Kick rows have no bell menu)
    // and are removed from the regular list so a channel never appears twice. Order is preserved
    // (followed list is already live-first).
    const favorites = kick ? [] : this._orderFavorites(followedVisible.filter((ch) => this._isFavorite(ch.login)));
    const regular = kick ? followedVisible : followedVisible.filter((ch) => !this._isFavorite(ch.login));
    this._renderFavorites(favorites);

    if (regular.length === 0) {
      if (kick) {
        const empty = document.createElement("div");
        empty.className = "sidebar-empty";
        empty.textContent = "Follow a Kick channel to pin it here.";
        this.followedListEl.appendChild(empty);
      } else if (this.loggedIn && favorites.length === 0) {
        const empty = document.createElement("div");
        empty.className = "sidebar-empty";
        empty.textContent = "No followed channels yet.";
        this.followedListEl.appendChild(empty);
      }
      this.showMoreBtn.style.display = "none";
      return;
    }

    // the collapsed strip lists every live channel (it has no room for Show More), offline rows are hidden there
    const visible = this.expanded || this.isCollapsed()
      ? regular
      : regular.slice(0, followedShown());

    for (const ch of visible) {
      // the bell is wired to the Twitch poll, Kick rows don't get one (no offline->live pipeline behind their refresh)
      this.followedListEl.appendChild(
        this.buildChannelRow(ch, { showNotifyToggle: !kick })
      );
    }

    if (regular.length > followedShown() && !this.isCollapsed()) {
      this.showMoreBtn.style.display = "block";
      this.showMoreBtn.textContent = this.expanded
        ? "Show Less"
        : `Show More (${regular.length - followedShown()})`;
    } else {
      this.showMoreBtn.style.display = "none";
    }
  }

  // Renders the Favorites section (all favorites, never collapsed). Hidden entirely when empty.
  _renderFavorites(favorites) {
    const section = document.getElementById("favorites-section");
    const list = document.getElementById("favorites-list");
    if (!section || !list) return;
    list.innerHTML = "";
    if (!favorites.length) { section.style.display = "none"; return; }
    for (const ch of favorites) {
      const row = this.buildChannelRow(ch, { showNotifyToggle: true });
      this._makeReorderable(row, ch.login, list);
      list.appendChild(row);
    }
    section.style.display = "";
  }

  // Settings > Sidebar > Favorites order: "custom" keeps the order you dragged them into (the order of the
  // saved favorites list); "live" (the default) keeps the followed list's own order: live first, most viewers first
  _orderFavorites(list) {
    if (getSetting("favoritesOrder") !== "custom") return list;
    const rank = new Map([...this.favorites].map((login, i) => [login, i]));
    return [...list].sort((a, b) => (rank.get(a.login) ?? 1e9) - (rank.get(b.login) ?? 1e9));
  }

  // move a favorite to just before / after another one in your order, switch to "My order", and redraw
  _moveFavorite(login, targetLogin, after) {
    if (login === targetLogin) return;
    const order = [...this.favorites].filter((l) => l !== login);
    const at = order.indexOf(targetLogin);
    if (at < 0) return;
    order.splice(after ? at + 1 : at, 0, login);
    this.favorites = new Set(order);
    this._saveFavorites();
    if (getSetting("favoritesOrder") !== "custom") setSetting("favoritesOrder", "custom"); // its listener redraws
    else this.renderFollowed();
  }

  // drag a favorite to reorder, like any reorderable list: the row lifts out and follows the pointer, the others
  // slide aside to open a gap, and a dashed outline shows where it will land. Alt+Up / Alt+Down does the same
  // from the keyboard. Pointer events, not HTML5 drag and drop: in the Windows app the webview hands HTML5 drags
  // to Tauri's file drop handling, so dragover/drop never reach the page (MultiView's tiles move the same way).
  // Past a few pixels of movement it's a drag, and the click it ends with doesn't open the channel.
  _makeReorderable(row, login, list) {
    row.dataset.favLogin = login;
    row.addEventListener("dragstart", (e) => e.preventDefault()); // no native image/link drag
    row.addEventListener("pointerdown", (down) => {
      // the bell and the Videos button are buttons of their own: a press on them never starts a drag (a slightly
      // shaky click on Videos turned into a tiny drag, which ate the click)
      if (down.button !== 0 || down.target.closest(".sidebar-notify-toggle, .sidebar-videos-btn")) return;
      const THRESHOLD = 6;
      let d = null; // the drag, once it starts
      const start = () => {
        this._hidePreview();
        // only the rows on screen: the collapsed sidebar hides offline favorites, and their empty boxes threw the
        // drop position off, so a drag there landed nowhere (or in the wrong place)
        const rows = [...list.querySelectorAll("[data-fav-login]")].filter((r) => r.getClientRects().length > 0);
        const from = rows.indexOf(row);
        if (from < 0 || rows.length < 2) return false;
        const rects = rows.map((r) => r.getBoundingClientRect());
        const r = rects[from];
        // how far a row moves to make room: its height plus the space between rows
        const gap = rects.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 0;
        const ghost = row.cloneNode(true);
        ghost.removeAttribute("data-fav-login");
        ghost.classList.add("fav-ghost");
        ghost.setAttribute("aria-hidden", "true");
        Object.assign(ghost.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
        document.body.appendChild(ghost);
        row.classList.add("fav-slot");
        list.classList.add("fav-reordering");
        document.body.classList.add("fav-reordering");
        d = { rows, from, to: from, rects, ghost, grab: down.clientY - r.top, shift: r.height + gap, h: r.height };
        return true;
      };
      const layout = (y) => {
        const { rows, from, rects, ghost, grab, shift, h } = d;
        // the lifted row follows the pointer, kept to the list (a little past its ends)
        const top = Math.max(rects[0].top - h / 2, Math.min(rects[rects.length - 1].bottom - h / 2, y - grab));
        ghost.style.top = `${top}px`;
        // where it lands: once its leading edge passes the middle of a row, it takes that row's place (half a row of
        // movement swaps neighbours, as in other lists)
        let to = from;
        rects.forEach((rc, i) => {
          const m = rc.top + rc.height / 2;
          if (i < from && top < m) to--;
          else if (i > from && top + h > m) to++;
        });
        d.to = to;
        rows.forEach((el, i) => {
          let dy = 0;
          if (i === from) dy = (to - from) * shift; // the outline moves to the landing spot
          else if (from < to && i > from && i <= to) dy = -shift;
          else if (to < from && i >= to && i < from) dy = shift;
          el.style.transform = dy ? `translateY(${dy}px)` : "";
        });
      };
      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };
      const reset = () => {
        list.classList.remove("fav-reordering");
        document.body.classList.remove("fav-reordering");
        for (const el of d.rows) { el.style.transform = ""; el.classList.remove("fav-slot"); }
        d.ghost.remove();
      };
      const onMove = (e) => {
        if (!d) {
          if (Math.abs(e.clientX - down.clientX) <= THRESHOLD && Math.abs(e.clientY - down.clientY) <= THRESHOLD) return;
          if (!start()) { cleanup(); return; }
        }
        e.preventDefault();
        layout(e.clientY);
      };
      const finish = (drop) => {
        cleanup();
        if (!d) return;
        // the release still fires a click on the row: swallow it so the drag doesn't also open the channel
        const eat = (c) => { c.stopPropagation(); c.preventDefault(); };
        window.addEventListener("click", eat, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 0);
        const { rows, from, to, rects, ghost } = d;
        if (!drop || to === from) {
          // back where it came from
          ghost.classList.add("settling");
          ghost.style.top = `${rects[from].top}px`;
          setTimeout(reset, 140);
          return;
        }
        // settle into the landing spot, then save the new order (which redraws the list)
        ghost.classList.add("settling");
        ghost.style.top = `${rects[from].top + (to - from) * d.shift}px`;
        const target = rows[to].dataset.favLogin;
        setTimeout(() => { reset(); this._moveFavorite(login, target, to > from); }, 140);
      };
      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    });
    row.addEventListener("keydown", (e) => {
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      e.preventDefault();
      const rows = [...list.querySelectorAll("[data-fav-login]")];
      const i = rows.indexOf(row);
      const target = rows[e.key === "ArrowUp" ? i - 1 : i + 1];
      if (!target) return;
      this._moveFavorite(login, target.dataset.favLogin, e.key === "ArrowDown");
      // keep the moved row's button focused after the redraw (the row may be a wrapper around it)
      requestAnimationFrame(() => {
        const moved = list.querySelector(`[data-fav-login="${CSS.escape(login)}"]`);
        (moved?.matches("button") ? moved : moved?.querySelector("button.sidebar-channel, button"))?.focus();
      });
    });
  }

  async renderTopLive(rows) {
    this._lastTopLiveRows = rows; // cached so a hide/unhide can re-render without a refetch
    // /helix/streams has no profile images, so batch-lookup avatars for uncached ids. Kick rows
    // skip it: kick.rs embeds the avatar inline, and kick:* ids must never reach get_users_info (Helix would 400)
    for (const s of rows) {
      if (s.profile_image_url && !this.avatars.has(s.user_id)) {
        this.avatars.set(s.user_id, s.profile_image_url);
      }
    }
    const missingAvatarIds = rows
      .map((s) => s.user_id)
      .filter((id) => !this.avatars.has(id) && !String(id).startsWith("kick:"));
    if (missingAvatarIds.length > 0 && this.loggedIn) {
      try {
        const users = JSON.parse(
          await invoke("get_users_info", { userIds: missingAvatarIds })
        );
        for (const u of users) {
          this.avatars.set(u.id, u.profile_image_url);
        }
      } catch (err) {
        console.error("Failed to load top-live avatars:", err);
      }
    }

    this._hidePreview();
    this.topLiveListEl.innerHTML = "";
    const visible = rows.filter((s) => !isHidden(s.user_login)); // without the channels the user hid
    this.renderSimilar(); // hidden channels may have changed
    const count = Number(getSetting("liveChannelsCount")) || Infinity; // Settings > Sidebar (0 = all)
    const most = Math.min(visible.length, Math.max(count, 20)); // Show More goes up to 20: Browse has the rest
    if (this.topLiveMoreBtn) {
      this.topLiveMoreBtn.style.display = most > count ? "" : "none";
      this.topLiveMoreBtn.textContent = this._allTopLive ? "Show Less" : "Show More";
    }
    for (const s of visible.slice(0, this._allTopLive ? most : count)) this.topLiveListEl.appendChild(this._streamRow(s));
  }

  // a Helix /streams row as a sidebar row
  _streamRow(s) {
    return this.buildChannelRow({
      id: s.user_id,
      login: s.user_login,
      name: s.user_name,
      avatar: this.avatars.get(s.user_id) || s.profile_image_url || "",
      live: true,
      viewers: s.viewer_count,
      title: s.title,
      game: s.game_name,
      dropsEnabled: streamHasDropsEnabled(s),
      thumbnail: s.thumbnail_url || "",
      startedAt: s.started_at || "",
    });
  }

  // the Twitch channel you're watching live ("" for none), from main.js
  setWatching(login, now = false) {
    login = String(login || "").toLowerCase();
    clearTimeout(this._watchingTimer);
    if (login === (this._watching || "")) return;
    // switching streams stops the old one first: the list waits for the new one rather than going and coming back
    if (!login && !now) { this._watchingTimer = setTimeout(() => this.setWatching("", true), 2500); return; }
    this._watching = login;
    this._allSimilar = false;
    this.refreshSimilar();
  }

  // "X Viewers Also Watch" in place of the categories while you watch X, as on twitch.tv (Settings > Sidebar > Viewers
  // also watch). asked for again every 5 minutes. until the answer is in, and when there's nothing in it, the
  // categories stay
  async refreshSimilar(force = false) {
    const login = getSetting("sidebarSimilar") && !isKick() ? this._watching : "";
    if (!login) { this._similarTurn = (this._similarTurn || 0) + 1; this._similar = null; this.renderSimilar(); return; }
    if (!force && this._similar?.login === login && Date.now() - this._similar.at < 5 * 60_000) return;
    const turn = this._similarTurn = (this._similarTurn || 0) + 1;
    let answer;
    try {
      answer = await invoke("get_similar_streams", { channel: login });
    } catch (err) {
      console.warn("[sidebar] couldn't load what its viewers also watch:", err);
      if (turn === this._similarTurn && this._similar?.login !== login) { this._similar = null; this.renderSimilar(); }
      return;
    }
    if (turn !== this._similarTurn) return; // another stream, or none, meanwhile
    this._similar = { login, at: Date.now(), name: answer?.name || login, rows: answer?.streams || [] };
    this.renderSimilar();
  }

  renderSimilar() {
    const box = document.getElementById("sidebar-similar");
    if (!box) return;
    const { login, name, rows } = this._similar || { rows: [] };
    const mine = new Set(this.followed.map((ch) => ch.login)); // the ones you follow are right above
    const visible = rows.filter((s) => s.user_login !== login && !mine.has(s.user_login) && !isHidden(s.user_login));
    this._hidePreview();
    box.hidden = !visible.length;
    document.getElementById("sidebar-games")?.classList.toggle("replaced", !box.hidden);
    const list = box.querySelector(".sidebar-similar-list");
    if (!visible.length) { list.replaceChildren(); return; }
    box.querySelector(".sidebar-section-title").textContent = `${name} Viewers Also Watch`;
    const more = box.querySelector(".sidebar-show-more");
    more.style.display = visible.length > 5 ? "" : "none";
    more.textContent = this._allSimilar ? "Show Less" : "Show More";
    more.onclick = () => { this._allSimilar = !this._allSimilar; this.renderSimilar(); };
    list.replaceChildren(...visible.slice(0, this._allSimilar ? Infinity : 5).map((s) => this._streamRow(s)));
  }

  // ---- collapsed sidebar: a strip of live channels' avatars (GitHub issue #1, like Twitch's) ----
  // remembered between launches. not on the phone, whose sidebar is a different layout
  isCollapsed() {
    return document.getElementById("app")?.classList.contains("sidebar-collapsed") || false;
  }

  // "See channels picked for you": while you're signed in without a linked account, until it's closed
  updateLinkCard() {
    const card = document.getElementById("link-card");
    if (!card) return;
    let closed = this._linkCardClosed;
    try { closed ||= localStorage.getItem("linkCardClosed") === "1"; } catch { /* storage off */ }
    card.hidden = isKick() || !this.loggedIn || accountLinked() !== false || !!closed;
  }

  _initCollapse() {
    const btn = document.getElementById("sidebar-collapse-btn");
    if (!btn) return;
    let saved = false;
    try { saved = localStorage.getItem("sidebarCollapsed") === "1"; } catch { /* storage off */ }
    this._applyCollapse(saved && !document.body.classList.contains("mobile"), false);
    btn.addEventListener("click", () => {
      const on = !this.isCollapsed();
      this._applyCollapse(on, true);
      try { localStorage.setItem("sidebarCollapsed", on ? "1" : "0"); } catch { /* storage off */ }
    });
  }

  _applyCollapse(on, rerender) {
    document.getElementById("app")?.classList.toggle("sidebar-collapsed", on);
    const btn = document.getElementById("sidebar-collapse-btn");
    if (btn) {
      const label = on ? "Expand sidebar" : "Collapse sidebar";
      btn.title = label;
      btn.setAttribute("aria-label", label);
      btn.setAttribute("aria-expanded", on ? "false" : "true");
    }
    this._hidePreview?.();
    if (rerender) this.renderFollowed(); // all live channels in the strip, Show More back when expanded
  }

  // showNotifyToggle only for Followed rows; Top Live rows are channels the user may not follow, so a bell doesn't apply
  buildChannelRow(ch, opts = {}) {
    const btn = document.createElement("button");
    btn.className = "sidebar-channel";
    btn.addEventListener("click", () =>
      this.onChannelSelect(
        ch.login,
        ch.live
          ? {
              user_id: ch.id,
              user_name: ch.name,
              title: ch.title || "",
              tags: ch.dropsEnabled ? ["DropsEnabled"] : [],
              viewer_count: ch.viewers,
              // watchChannel() checks stream.type === "live" to decide whether to attempt playback.
              // home/browse pass Helix's raw object; this row is hand-built and was missing the field, so
              // every sidebar click read as offline. this branch only runs for a known-live row, so hardcoding "live" is correct
              type: "live",
            }
          : null
      )
    );
    // right-click: the bell menu's options and Past broadcasts (issue #5: people right-click before they find the
    // bell), then hide this channel everywhere
    btn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this._hidePreview();
      showHideChannelMenu(e.clientX, e.clientY, ch.login, ch.name || ch.login, this._contextItems(ch, opts, btn));
    });
    // collapsed strip: only the avatar shows, so with hover previews off a plain tooltip names the channel
    btn.addEventListener("mouseenter", () => {
      btn.title = this.isCollapsed() && !(ch.live && getSetting("hoverPreviews"))
        ? [ch.name || ch.login, ch.live ? ch.game : "Offline"].filter(Boolean).join(" · ")
        : "";
    });
    // hover preview card, see _showPreview: live channels, and an offline followed Twitch channel's latest
    // past broadcast (Settings > Sidebar > Latest video when offline; issue #5)
    if (ch.live || (opts.showNotifyToggle && ch.platform !== "kick")) {
      btn.addEventListener("mouseenter", () => this._schedulePreview(btn, ch));
      btn.addEventListener("mouseleave", () => this._hidePreview());
      btn.addEventListener("mousedown", () => this._hidePreview());
    }

    const avatarWrap = document.createElement("div");
    avatarWrap.className = "sidebar-channel-avatar-wrap";

    const avatar = document.createElement("img");
    avatar.className = `sidebar-channel-avatar${ch.live ? "" : " offline"}`;
    avatar.loading = "lazy"; avatar.decoding = "async"; // long follow lists: only rows near the view load
    avatar.src = smallAvatar(ch.avatar) || blankAvatarDataUri();
    avatar.alt = "";
    avatarWrap.appendChild(avatar);

    // tag live rows for the hype-train poller; the icon itself sits next to the viewer count below
    if (ch.live && ch.id) btn.dataset.hypeId = ch.id;

    btn.appendChild(avatarWrap);

    const info = document.createElement("div");
    info.className = "sidebar-channel-info";

    const name = document.createElement("div");
    name.className = `sidebar-channel-name${ch.live ? "" : " offline"}`;
    name.textContent = ch.name || ch.login;
    info.appendChild(name);

    const sub = document.createElement("div");
    sub.className = "sidebar-channel-sub";
    sub.textContent = ch.live ? ch.game || "" : "Offline";
    info.appendChild(sub);

    btn.appendChild(info);

    const status = document.createElement("div");
    status.className = `sidebar-channel-status ${ch.live ? "live" : "offline"}`;
    if (ch.live) {
      const viewerRow = document.createElement("div");
      viewerRow.className = "sidebar-channel-viewer-row";
      const dot = document.createElement("span");
      dot.className = "sidebar-live-dot";
      viewerRow.appendChild(dot);
      viewerRow.appendChild(document.createTextNode(formatViewerCount(ch.viewers)));
      // hype trains are shown as a glow on the whole row (see hype-badges.js), no inline badge
      status.appendChild(viewerRow);

      if (ch.dropsEnabled) {
        const dropsLabel = document.createElement("div");
        dropsLabel.className = "sidebar-drops-label";
        dropsLabel.textContent = "Drops";
        dropsLabel.title = "Drops Enabled";
        status.appendChild(dropsLabel);
      }
    }
    btn.appendChild(status);

    if (!opts.showNotifyToggle) {
      return btn;
    }

    // the bell must NOT nest inside `btn`: a <button> inside a <button> is invalid HTML and clicks
    // unreliably. wrap both as siblings in a plain container
    const row = document.createElement("div");
    row.className = "sidebar-channel-row";
    row.appendChild(btn);

    const notifyBtn = document.createElement("button");
    const isOn = this.notifyChannels.has(ch.login) || this.categoryTargets.has(ch.login);
    notifyBtn.className = `sidebar-notify-toggle${isOn ? " active" : ""}`;
    // lets an open bell menu re-find this row's bell after a re-render moves the row (favorites)
    notifyBtn.dataset.login = ch.login;
    this._refreshBellState(notifyBtn, ch); // title/active state, same wording as after edits
    notifyBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/></svg>';
    notifyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.openNotifyMenu(notifyBtn, ch);
    });
    row.appendChild(notifyBtn);

    // Videos: straight to the channel's past broadcasts, shown over the viewer count while the row is hovered
    // (Settings > Sidebar > Videos button; issue #5). a sibling of the row's button for the same reason as the bell
    if (this.onOpenVideos && getSetting("sidebarVideosBtn")) {
      const videosBtn = document.createElement("button");
      videosBtn.type = "button";
      videosBtn.className = "sidebar-videos-btn";
      videosBtn.title = `Past broadcasts of ${ch.name || ch.login}`;
      videosBtn.setAttribute("aria-label", videosBtn.title);
      videosBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z" fill="currentColor"/></svg>';
      videosBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._hidePreview();
        this.onOpenVideos(ch.login);
      });
      row.insertBefore(videosBtn, notifyBtn);
    }

    return row;
  }

  // the right-click menu's own items for a row (above "Hide"): Twitch only, the bell's options only on followed rows
  _contextItems(ch, opts, btn) {
    if (ch.platform === "kick") return [];
    const ICON = (d) => `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    const items = [];
    if (this.onOpenVideos) {
      items.push({
        label: "View past broadcasts",
        icon: ICON('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>'),
        run: () => this.onOpenVideos(ch.login),
      });
    }
    if (!opts.showNotifyToggle) return items;
    const bell = () => this.followedListEl?.parentElement?.querySelector?.(`.sidebar-notify-toggle[data-login="${CSS.escape(ch.login)}"]`)
      || document.querySelector(`.sidebar-notify-toggle[data-login="${CSS.escape(ch.login)}"]`);
    const fav = this._isFavorite(ch.login);
    items.push({
      label: fav ? "Remove from Favorites" : "Add to Favorites",
      icon: ICON('<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>'),
      run: () => {
        if (fav) this.favorites.delete(ch.login);
        else this.favorites.add(ch.login);
        this._saveFavorites();
        this.renderFollowed();
      },
    });
    const live = this.notifyChannels.has(ch.login);
    items.push({
      label: "Notify when live",
      checked: live,
      icon: ICON('<path d="M18 16v-5a6 6 0 0 0-12 0v5l-2 2h16zM10 21h4"/>'),
      run: async () => {
        if (live) this.notifyChannels.delete(ch.login);
        else this.notifyChannels.add(ch.login);
        await this._saveNotifyPrefs();
        const b = bell();
        if (b) this._refreshBellState(b, ch);
        if (!live) await this._ensureNotifyPermission();
      },
    });
    items.push({
      label: "Notify for categories…",
      icon: ICON('<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.2"/>'),
      // the bell's own menu, where categories are picked. in the collapsed strip the bell is hidden: anchored
      // to the row then
      run: () => {
        const b = bell();
        this.openNotifyMenu(b && b.getClientRects().length ? b : btn, ch);
      },
    });
    return items;
  }

  // Fleshed-out popup on the bell, in two sections: "Notify when live" (a toggle) and "Notify for
  // categories" (multiple categories as removable chips, added via a searchable input).
  openNotifyMenu(anchor, ch) {
    // the bell toggles: clicking it again while its menu is open just closes the menu
    const open = document.querySelector(".sidebar-notify-menu");
    if (open && open.dataset.login === ch.login) {
      open._close?.();
      return;
    }
    open?._close ? open._close() : open?.remove();
    const menu = document.createElement("div");
    menu.className = "sidebar-notify-menu";
    menu.dataset.login = ch.login;
    // places the menu next to `anchor` (the bell). reused after a favorite toggle moves the row
    const positionMenu = () => {
      const r = anchor.getBoundingClientRect();
      const mw = menu.offsetWidth || 260;
      const mh = menu.offsetHeight || 240;
      // prefer below the bell; flip above if it would overflow the viewport bottom
      let top = r.bottom + 4;
      if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
      menu.style.top = `${top}px`;
      menu.style.left = `${Math.max(8, Math.min(window.innerWidth - mw - 8, r.left - mw + 20))}px`;
    };

    // ---- header ----
    const header = document.createElement("div");
    header.className = "sidebar-notify-header";
    header.textContent = ch.name || ch.login;
    menu.appendChild(header);

    // ---- Section 1: Notify when live ----
    const liveSection = document.createElement("div");
    liveSection.className = "sidebar-notify-section";
    const liveRow = document.createElement("label");
    liveRow.className = "sidebar-notify-liverow";
    const liveCb = document.createElement("input");
    liveCb.type = "checkbox";
    liveCb.checked = this.notifyChannels.has(ch.login);
    const liveText = document.createElement("div");
    liveText.className = "sidebar-notify-liverow-text";
    liveText.innerHTML =
      '<div class="sidebar-notify-liverow-title">Notify when live</div>' +
      '<div class="sidebar-notify-liverow-sub">Get a notification when they start streaming</div>';
    liveCb.addEventListener("change", async () => {
      if (liveCb.checked) this.notifyChannels.add(ch.login);
      else this.notifyChannels.delete(ch.login);
      await this._saveNotifyPrefs();
      this._refreshBellState(anchor, ch);
      if (liveCb.checked) await this._ensureNotifyPermission();
    });
    liveRow.appendChild(liveCb);
    liveRow.appendChild(liveText);
    liveSection.appendChild(liveRow);
    menu.appendChild(liveSection);

    // ---- Section 2: Favorite (independent of notifications) ----
    const favSection = document.createElement("div");
    favSection.className = "sidebar-notify-section";
    const favRow = document.createElement("label");
    favRow.className = "sidebar-notify-liverow";
    const favCb = document.createElement("input");
    favCb.type = "checkbox";
    favCb.checked = this._isFavorite(ch.login);
    const favText = document.createElement("div");
    favText.className = "sidebar-notify-liverow-text";
    favText.innerHTML =
      '<div class="sidebar-notify-liverow-title">Add to Favorites</div>' +
      '<div class="sidebar-notify-liverow-sub">Pin this channel above Followed Channels</div>';
    favCb.addEventListener("change", () => {
      if (favCb.checked) this.favorites.add(ch.login);
      else this.favorites.delete(ch.login);
      this._saveFavorites();
      // apply instantly: move the row into/out of Favorites now. that re-render replaces the row (and
      // its bell), so re-attach this open menu to the row's new bell and move the menu along with it
      this.renderFollowed();
      const moved = document.querySelector(
        `.sidebar-notify-toggle[data-login="${CSS.escape(ch.login)}"]`
      );
      if (moved) {
        anchor = moved;
        positionMenu();
      }
    });
    favRow.appendChild(favCb);
    favRow.appendChild(favText);
    favSection.appendChild(favRow);
    menu.appendChild(favSection);

    // ---- Section 3: Notify for categories ----
    const catSection = document.createElement("div");
    catSection.className = "sidebar-notify-section";
    const catTitle = document.createElement("div");
    catTitle.className = "sidebar-notify-section-title";
    catTitle.textContent = "Notify for categories";
    const catSub = document.createElement("div");
    catSub.className = "sidebar-notify-section-sub";
    catSub.textContent = "Get pinged when they switch to any of these";
    catSection.appendChild(catTitle);
    catSection.appendChild(catSub);

    // current categories, as an array we mutate then persist
    const current = [...(this.categoryTargets.get(ch.login) || [])];

    // chips container
    const chips = document.createElement("div");
    chips.className = "sidebar-notify-chips";
    catSection.appendChild(chips);

    const persist = async () => {
      if (current.length) this.categoryTargets.set(ch.login, [...current]);
      else this.categoryTargets.delete(ch.login);
      await this._saveNotifyPrefs();
      this._refreshBellState(anchor, ch);
      if (current.length) await this._ensureNotifyPermission();
    };

    const renderChips = () => {
      chips.innerHTML = "";
      if (!current.length) {
        const empty = document.createElement("div");
        empty.className = "sidebar-notify-chips-empty";
        empty.textContent = "No categories yet";
        chips.appendChild(empty);
        return;
      }
      current.forEach((name, idx) => {
        const chip = document.createElement("span");
        chip.className = "sidebar-notify-chip";
        const label = document.createElement("span");
        label.textContent = name;
        const x = document.createElement("button");
        x.type = "button";
        x.className = "sidebar-notify-chip-x";
        x.setAttribute("aria-label", `Remove ${name}`);
        x.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        x.addEventListener("click", async () => {
          current.splice(idx, 1);
          renderChips();
          await persist();
        });
        chip.appendChild(label);
        chip.appendChild(x);
        chips.appendChild(chip);
      });
    };
    renderChips();

    // search input + suggestions
    const inputWrap = document.createElement("div");
    inputWrap.className = "sidebar-notify-cat-inputwrap";
    const catInput = document.createElement("input");
    catInput.type = "text";
    catInput.className = "sidebar-notify-cat-input";
    catInput.placeholder = "Add a category…";
    const suggestBox = document.createElement("div");
    suggestBox.className = "sidebar-notify-suggest";
    suggestBox.style.display = "none";
    inputWrap.appendChild(catInput);
    inputWrap.appendChild(suggestBox);
    catSection.appendChild(inputWrap);
    menu.appendChild(catSection);

    const addCategory = async (name) => {
      const clean = (name || "").trim();
      if (!clean) return;
      // case-insensitive dedupe
      if (current.some((c) => c.toLowerCase() === clean.toLowerCase())) {
        catInput.value = "";
        suggestBox.style.display = "none";
        return;
      }
      current.push(clean);
      renderChips();
      catInput.value = "";
      suggestBox.style.display = "none";
      await persist();
      catInput.focus();
    };

    let debounce;
    const runSearch = async () => {
      const q = catInput.value.trim();
      if (q.length < 2) { suggestBox.style.display = "none"; return; }
      let results = [];
      try { results = JSON.parse(await invoke("search_categories", { query: q })); } catch { return; }
      if (!Array.isArray(results) || !results.length) { suggestBox.style.display = "none"; return; }
      suggestBox.innerHTML = "";
      // hide ones already added
      const added = new Set(current.map((c) => c.toLowerCase()));
      const ql = q.toLowerCase();
      // Twitch's search/categories returns up to 40 matches in no useful order (roughly alphabetical,
      // NOT by popularity), so a plain slice could drop the obvious pick — e.g. "grand theft auto"
      // buries "Grand Theft Auto V" behind spin-offs. Rank by match quality first: exact name, then
      // prefix, then word-boundary, then plain substring; ties broken by shorter name (the canonical
      // title tends to be shortest). Then show a longer list so nothing prominent is lost.
      const score = (name) => {
        const n = (name || "").toLowerCase();
        if (n === ql) return 0;
        if (n.startsWith(ql)) return 1;
        if (n.includes(` ${ql}`) || n.includes(`${ql} `)) return 2;
        if (n.includes(ql)) return 3;
        return 4;
      };
      const filtered = results
        .filter((c) => !added.has((c.name || "").toLowerCase()))
        .sort((a, b) => {
          const s = score(a.name) - score(b.name);
          if (s !== 0) return s;
          return (a.name || "").length - (b.name || "").length;
        })
        .slice(0, 15);
      if (!filtered.length) { suggestBox.style.display = "none"; return; }
      for (const cat of filtered) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "sidebar-notify-suggest-item";
        const img = document.createElement("img");
        img.loading = "lazy"; img.decoding = "async";
        img.src = sizedImage(cat.box_art_url || "", 36, 48);
        img.alt = "";
        img.addEventListener("error", () => { img.style.visibility = "hidden"; });
        const nm = document.createElement("span");
        nm.textContent = cat.name;
        item.appendChild(img);
        item.appendChild(nm);
        item.addEventListener("click", () => addCategory(cat.name));
        suggestBox.appendChild(item);
      }
      suggestBox.style.display = "";
    };
    catInput.addEventListener("input", () => { clearTimeout(debounce); debounce = setTimeout(runSearch, 250); });
    catInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        // add the first suggestion if present, else the raw typed text
        const first = suggestBox.querySelector(".sidebar-notify-suggest-item span");
        addCategory(first ? first.textContent : catInput.value);
      } else if (e.key === "Escape") {
        suggestBox.style.display = "none";
      }
    });

    document.body.appendChild(menu);
    positionMenu();
    const popEscape = pushEscape(() => menu._close()); // Escape closes it, like the other menus
    menu._close = () => {
      popEscape();
      menu.remove();
      document.removeEventListener("mousedown", close);
    };
    // pressing anywhere else closes it. this channel's bell (including the icon inside it, and the bell
    // a re-render puts in its place) is left to its click handler, which toggles
    const close = (ev) => {
      if (menu.contains(ev.target)) return;
      const bell = ev.target.closest?.(".sidebar-notify-toggle");
      if (bell && bell.dataset.login === ch.login) return;
      menu._close();
    };
    setTimeout(() => document.addEventListener("mousedown", close), 0);
  }

  // everyone you follow on Twitch, live first, for Browse's Following tab
  getFollowed() { return isKick() ? [] : this.followed; }
  // the right-click items a followed row has here (favorite, notify, past broadcasts), for a card elsewhere
  followedMenuItems(ch, el) { return this._contextItems(ch, { showNotifyToggle: true }, el); }

  // Channels for Home's MultiView launcher: followed Twitch channels that are live right now and that you
  // either favorited or turned "Notify when live" on for (the bell). Favorites first, then by viewers, so
  // when more are live than MultiView holds, favorites fill it first. Empty in Kick mode (both are Twitch-only)
  // every live channel you follow (Home's "Only channels you follow"), most viewers first
  getLiveFollowed() {
    if (isKick()) return [];
    return this.followed.filter((ch) => ch.live).sort((a, b) => (b.viewers || 0) - (a.viewers || 0));
  }

  getLiveFavorites() {
    if (isKick()) return [];
    return this.followed
      .filter((ch) => ch.live && !isHidden(ch.login) &&
        (this._isFavorite(ch.login) || this.notifyChannels.has(ch.login)))
      .map((ch) => ({
        login: ch.login, name: ch.name || ch.login, viewers: ch.viewers || 0, game: ch.game || "",
        title: ch.title || "", thumbnail: ch.thumbnail || "", startedAt: ch.startedAt || "", avatar: ch.avatar || "",
        favorite: this._isFavorite(ch.login),
      }))
      .sort((a, b) => (b.favorite - a.favorite) || this._favRankDiff(a, b) || (b.viewers - a.viewers));
  }

  // in "My order", favorites keep your order when something picks among them (MultiView, preloading)
  _favRankDiff(a, b) {
    if (getSetting("favoritesOrder") !== "custom" || !a.favorite || !b.favorite) return 0;
    const order = [...this.favorites];
    return order.indexOf(a.login) - order.indexOf(b.login);
  }

  // every favorite (live or not) in sidebar order, for the preload picker (preload.js)
  getFavorites() {
    if (isKick()) return [];
    return this._orderFavorites(this.followed.filter((ch) => this._isFavorite(ch.login)))
      .map((ch) => ({ login: ch.login, name: ch.name || ch.login, avatar: ch.avatar || "", live: !!ch.live }));
  }

  // logins of followed channels live right now (lowercase), e.g. to check a past MultiView set is still live
  getLiveLogins() {
    return new Set(this.followed.filter((ch) => ch.live).map((ch) => String(ch.login).toLowerCase()));
  }

  // ---- hover preview card ----
  // A short pause before showing, so sweeping the mouse down the list doesn't flash a card per row.
  _schedulePreview(row, ch) {
    clearTimeout(this._previewTimer);
    if (!getSetting("hoverPreviews")) return; // Settings > Sidebar > Hover previews
    this._previewTimer = setTimeout(() => this._showPreview(row, ch), Number(getSetting("hoverPreviewDelay")) || 350);
  }

  _hidePreview() {
    clearTimeout(this._previewTimer);
    this._previewFor = null;
    stopLivePreview();
    if (this._previewEl) this._previewEl.style.display = "none";
  }

  // newest past broadcast of an offline channel, cached for 10 minutes (one Helix lookup per channel). null = none
  async _fetchLatestVod(login) {
    const hit = this._latestVod.get(login);
    if (hit && Date.now() - hit.at < 600_000) return hit.vod;
    let vod = null;
    try {
      const res = JSON.parse(await invoke("get_videos_for_login", { login, after: null }));
      vod = (Array.isArray(res) ? res : res?.data || [])[0] || null;
    } catch { return null; } // not cached: try again on the next hover
    this._latestVod.set(login, { at: Date.now(), vod });
    return vod;
  }

  async _showOfflinePreview(row, ch) {
    if (!getSetting("offlineHoverVod")) return;
    const login = ch.login;
    this._previewFor = login;
    const vod = await this._fetchLatestVod(login);
    // still hovering this row? (moving away hides the card and clears _previewFor)
    if (this._previewFor !== login || !row.isConnected || !row.matches(":hover")) return;
    this._showPreview(row, ch, vod || { none: true });
  }

  _showPreview(row, ch, offlineVod = null) {
    if (!row.isConnected) return;
    if (!ch.live && !offlineVod) { this._showOfflinePreview(row, ch); return; }
    if (!this._previewEl) {
      this._previewEl = document.createElement("div");
      this._previewEl.className = "sidebar-preview";
      this._previewEl.style.display = "none";
      document.body.appendChild(this._previewEl);
      // the card follows its row, so scrolling the list would leave it pointing at the wrong one
      this.followedListEl?.closest("#channels-sidebar")?.addEventListener("scroll", () => this._hidePreview(), true);
    }
    const el = this._previewEl;
    el.innerHTML = "";
    if (offlineVod) {
      this._fillOfflinePreview(el, ch, offlineVod);
      this._placePreview(el, row);
      return;
    }

    // live thumbnail. Helix's URL is a {width}x{height} template; add a per-minute cache-buster so the
    // image is current instead of whatever the webview cached the first time
    if (ch.thumbnail) {
      const media = document.createElement("div");
      media.className = "sidebar-preview-media";
      const img = document.createElement("img");
      img.alt = "";
      img.src = ch.thumbnail.replace("{width}", "440").replace("{height}", "248") +
        `?t=${Math.floor(Date.now() / 60000)}`;
      img.onerror = () => media.remove();
      media.appendChild(img);
      // the card already waited out the hover delay, so the live video starts right away
      startLivePreview(media, ch.login, { after: img, delay: 0 });
      const badge = document.createElement("span");
      badge.className = "sidebar-preview-live";
      const up = previewUptime(ch.startedAt);
      badge.textContent = up ? `LIVE · ${up}` : "LIVE";
      media.appendChild(badge);
      el.appendChild(media);
    }

    const body = document.createElement("div");
    body.className = "sidebar-preview-body";
    const top = document.createElement("div");
    top.className = "sidebar-preview-top";
    const name = document.createElement("span");
    name.className = "sidebar-preview-name";
    name.textContent = ch.name || ch.login;
    const viewers = document.createElement("span");
    viewers.className = "sidebar-preview-viewers";
    viewers.textContent = `${formatViewerCount(ch.viewers || 0)} viewers`;
    top.append(name, viewers);
    body.appendChild(top);
    if (ch.title) {
      const title = document.createElement("div");
      title.className = "sidebar-preview-title";
      title.textContent = ch.title;
      body.appendChild(title);
    }
    const meta = [ch.game, !ch.thumbnail ? previewUptime(ch.startedAt) && `live for ${previewUptime(ch.startedAt)}` : ""]
      .filter(Boolean).join(" · ");
    if (meta) {
      const game = document.createElement("div");
      game.className = "sidebar-preview-game";
      game.textContent = meta;
      body.appendChild(game);
    }
    el.appendChild(body);
    this._placePreview(el, row);
  }

  // an offline channel's card: its newest past broadcast (thumbnail, length, when), or a note that there are none
  _fillOfflinePreview(el, ch, vod) {
    if (!vod.none) {
      const thumb = String(vod.thumbnail_url || "");
      if (thumb && !thumb.includes("404_processing")) {
        const media = document.createElement("div");
        media.className = "sidebar-preview-media";
        const img = document.createElement("img");
        img.alt = "";
        img.src = thumb.replace("%{width}", "440").replace("%{height}", "248");
        img.onerror = () => media.remove();
        media.appendChild(img);
        const len = String(vod.duration || "").match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
        if (len && vod.duration) {
          const h = +(len[1] || 0), m = +(len[2] || 0), s = +(len[3] || 0);
          const badge = document.createElement("span");
          badge.className = "sidebar-preview-vod-len";
          badge.textContent = h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
          media.appendChild(badge);
        }
        el.appendChild(media);
      }
    }
    const body = document.createElement("div");
    body.className = "sidebar-preview-body";
    const top = document.createElement("div");
    top.className = "sidebar-preview-top";
    const name = document.createElement("span");
    name.className = "sidebar-preview-name";
    name.textContent = ch.name || ch.login;
    const state = document.createElement("span");
    state.className = "sidebar-preview-viewers sidebar-preview-offline";
    state.textContent = "Offline";
    top.append(name, state);
    body.appendChild(top);
    if (vod.none) {
      const none = document.createElement("div");
      none.className = "sidebar-preview-game";
      none.textContent = "No past broadcasts";
      body.appendChild(none);
    } else {
      if (vod.title) {
        const title = document.createElement("div");
        title.className = "sidebar-preview-title";
        title.textContent = vod.title;
        body.appendChild(title);
      }
      const when = vod.created_at ? relativeDate(vod.created_at) : "";
      const at = vod.created_at ? new Date(vod.created_at) : null;
      const meta = document.createElement("div");
      meta.className = "sidebar-preview-game";
      const date = at && !Number.isNaN(at.getTime())
        ? at.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
        : "";
      meta.textContent = ["Latest video", when && `streamed ${when}`, date].filter(Boolean).join(" · ");
      body.appendChild(meta);
    }
    el.appendChild(body);
  }

  // place to the right of the row, vertically centered on it, kept inside the window
  _placePreview(el, row) {
    el.style.display = "block";
    const r = row.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    // Rows end before the scroll gutter. Keep the card clear of the whole sidebar.
    const sidebar = row.closest("#channels-sidebar")?.getBoundingClientRect() ?? r;
    const maxLeft = window.innerWidth - w - 8;
    const right = sidebar.right + 10;
    const left = Math.max(8, right <= maxLeft ? right :
      sidebar.left >= w + 18 ? sidebar.left - w - 10 : maxLeft);
    const top2 = Math.max(8, Math.min(window.innerHeight - h - 8, r.top + (r.height - h) / 2));
    el.style.left = `${left}px`;
    el.style.top = `${top2}px`;
  }

  // A channel is a favorite when the user explicitly added it via "Add to Favorites" in the bell menu.
  // Independent of notifications: the bell being on no longer makes a channel a favorite. Twitch only.
  _isFavorite(login) {
    return this.favorites.has(login);
  }

  // favorites persist in localStorage (a plain list of lowercased-as-given logins)
  _loadFavorites() {
    try {
      const arr = JSON.parse(localStorage.getItem("favoriteChannels") || "[]");
      return new Set(Array.isArray(arr) ? arr.filter(Boolean) : []);
    } catch { return new Set(); }
  }

  _saveFavorites() {
    try { localStorage.setItem("favoriteChannels", JSON.stringify([...this.favorites])); } catch { /* ignore quota */ }
  }

  _refreshBellState(btn, ch) {
    const on = this.notifyChannels.has(ch.login) || this.categoryTargets.has(ch.login);
    btn.classList.toggle("active", on);
    btn.title = on
      ? `Notifications on for ${ch.name || ch.login} - click for favorites & notifications`
      : `Favorites & notifications for ${ch.name || ch.login}`;
  }

  async _saveNotifyPrefs() {
    // Home's MultiView launcher includes channels with "Notify when live" on: let it refresh
    window.dispatchEvent(new CustomEvent("mosaic:live-favorites-changed"));
    try {
      await invoke("set_notify_channels", { channels: [...this.notifyChannels] });
      await invoke("set_notify_category_targets", { targets: Object.fromEntries(this.categoryTargets) });
    } catch (err) {
      console.error("Failed to save notification preferences:", err);
    }
  }

  async _ensureNotifyPermission() {
    try {
      let granted = await isPermissionGranted();
      if (!granted) await requestPermission();
    } catch (err) {
      console.error("Notification permission request failed:", err);
    }
  }
}

// 1x1 transparent pixel so <img> never shows a broken-image icon for a channel with no avatar (e.g. top-live entries)
function blankAvatarDataUri() {
  return "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
}
