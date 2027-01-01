import { formatViewerCount, smallAvatar, liveForShort } from "./format.js";
import { sizeThumb } from "./thumb-size.js";
import { themedSelect } from "./themed-select.js";
// browse/directory page (twitch.tv/directory-style): pills, a Categories/Live switcher,
// search, sort, grid. routed through Rust like home.js/sidebar.js

import { invoke } from "@tauri-apps/api/core";
import { feedInvoke, isKick } from "./platform.js";
import { getSetting, onSettingChange } from "./settings.js";
import { isAndroid } from "./mobile.js";
import { recommendedGames, followedGames } from "./personal.js";
import { onLinkChange } from "./pin-auth.js";
import { FollowingTab } from "./browse-following.js";
import { noteWithAction } from "./page-note.js";
import { streamHasDropsEnabled, tagsWithoutDrops } from "./drops.js";
import { filterHidden, onHiddenChange, showHideChannelMenu } from "./hidden-channels.js";
import { fitFullRows } from "./grid-rows.js";
import { attachMvAdd, mvMenuItems } from "./mv-add.js";
import { attachLivePreview } from "./live-preview.js";
import { browseLanguages, inBrowseLanguages, languageFilterButton } from "./language-filter.js";

// every category is shown now (see get_top_games pagination in main.rs)
const CATEGORIES_COLLAPSED_COUNT = 18;

const SEARCH_DEBOUNCE_MS = 300;

// distance from the bottom of #browse-page that triggers the next page load
const SCROLL_TRIGGER_PX = 600;

// sub-directory pills, each a real Twitch category. "Games" is omitted (it shows the grid),
// and no "Esports" (a tag aggregate with no Helix endpoint). names must match exactly
const PILL_CATEGORIES = {
  irl: "IRL",
  music: "Music",
  creative: "Talk Shows & Podcasts",
  // Kick-only: Kick's directory has Gambling as a first-class group with no Twitch equivalent, resolved via kick_streams_for_game_names
  gambling: "Gambling",
};

// inline SVGs, simpler than separate files and no asset dependency
const PILL_ICONS = {
  games: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M7 7h2v2h2v2H9v2H7v-2H5v-2h2V7zm9 1.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm-3 4a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM6 3h12a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4h-1.5l-2-3h-9l-2 3H2a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4h2z" opacity="0"/><path d="M6.5 4A4.5 4.5 0 0 0 2 8.5v7A4.5 4.5 0 0 0 6.5 20c.97 0 1.86-.33 2.57-.88L11 17h2l1.93 2.12c.71.55 1.6.88 2.57.88A4.5 4.5 0 0 0 22 15.5v-7A4.5 4.5 0 0 0 17.5 4h-11zM8 8v2h2v2H8v2H6v-2H4v-2h2V8h2zm9 .5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM14 12.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z"/></svg>',
  irl: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 2a5 5 0 0 1 5 5v3a5 5 0 0 1-10 0V7a5 5 0 0 1 5-5z"/><path d="M5 11a1 1 0 0 1 2 0 5 5 0 0 0 10 0 1 1 0 0 1 2 0 7 7 0 0 1-6 6.93V21h2a1 1 0 0 1 0 2H9a1 1 0 0 1 0-2h2v-3.07A7 7 0 0 1 5 11z"/></svg>',
  music: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M9 3v12.55A4 4 0 1 0 11 19V8h7V5h-7V3H9z"/></svg>',
  creative: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 1a3.5 3.5 0 0 0-3.5 3.5v6a3.5 3.5 0 0 0 7 0v-6A3.5 3.5 0 0 0 12 1z"/><path d="M5.5 10a1 1 0 0 1 1 1 5.5 5.5 0 0 0 11 0 1 1 0 1 1 2 0 7.5 7.5 0 0 1-6.5 7.43V21h3a1 1 0 0 1 0 2h-8a1 1 0 0 1 0-2h3v-2.57A7.5 7.5 0 0 1 4.5 11a1 1 0 0 1 1-1z"/></svg>',
};

// per-platform pill bars: the two directories differ (Kick has Gambling and labels groups
// differently), so sharing one bar gave Kick browse Twitch's shape
PILL_ICONS.gambling = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm3 3.5A1.5 1.5 0 1 0 8 9.5a1.5 1.5 0 0 0 0-3zm8 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm-4 4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm-4 4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm8 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z"/></svg>';

const PILL_DEFS_TWITCH = [
  { key: "games", label: "Games" },
  { key: "irl", label: "IRL" },
  { key: "music", label: "Music & DJs" },
  { key: "creative", label: "Talk Shows & Podcasts" },
];
const PILL_DEFS_KICK = [
  { key: "games", label: "Games" },
  { key: "irl", label: "IRL" },
  { key: "music", label: "Music" },
  { key: "gambling", label: "Slots & Casino" },
  { key: "creative", label: "Creative" },
];

// Genres on the Categories tab: Twitch's own tags for categories (its ids for them), most watched first. Twitch only.
// the first few are always out, the rest behind More
const GENRES = [
  ["Shooter", "523fe736-fa95-44c7-b22f-13008ca2172c"],
  ["RPG", "9d38085e-ee62-4203-877b-81797052a18b"],
  ["Strategy", "857fce92-df0c-4c8c-8c60-28e0c5f7d8ae"],
  ["MMO", "643fe658-c4fc-45f0-9aed-cbe54a7c1d10"],
  ["Racing", "f5ed5bd0-78cb-4467-8e13-9172a210b64d"],
  ["Fighting", "9751ee1d-0e5a-4fd3-8e9f-bc3c5d3230f0"],
  ["Sports", "0d4233af-7ac6-49da-937d-e0f42b7db187"],
  ["Horror", "cf0f97ad-efb8-4494-83ec-6a11ca30261b"],
  ["IRL", "2610cff9-10ae-4cb3-8500-778e6722fbb5"],
  ["Creative", "e36d0169-268a-4c62-a4f4-ddf61a0b3ae4"],
  ["MOBA", "12510423-d1f6-4992-8aea-1441a43d1df4"],
  ["Survival", "ae7d0652-8b2e-476b-8b51-a076550b234f"],
  ["Open world", "a682f560-5186-4871-b97a-8d8e3f4308e9"],
  ["Adventure", "80427d95-bb46-42d3-bf4d-408e9bdca49a"],
  ["Simulation", "22e434b6-ca88-46e8-91ef-c18ee1cb8a67"],
  ["Platformer", "5d289cf9-d75a-42b5-a635-0d117609e6a6"],
  ["Puzzle", "7616f6ea-7e3d-4501-a87c-c160d2bc1849"],
  ["Roguelike", "cad488fb-c95c-4be1-b197-5b851d3a12fa"],
  ["Cards & board games", "8d39b307-d3ad-4f4a-98a4-d1951f55ceb7"],
  ["Rhythm", "c8bb9d08-8202-42f8-b028-c59ac1aafe76"],
  ["Party", "b1e92364-cbda-4033-92fc-e01094c1753f"],
  ["Visual novel", "2ab93d0f-a3c1-4bb1-aeb0-bfee1bb81e3a"],
  ["Indie", "d72d9de6-1df8-4c4e-b6a2-74e6f4c80557"],
];
const GENRES_OUT = 9;
// your own categories at the top of the page: at most this many
const MAX_SHORTCUTS = 8;
// a genre's list, and the big top category's streams, are asked for again after this long
const GENRE_FRESH_MS = 3 * 60_000;

// with a Language filter on, a page can come back with few streams in your languages (or none, when the
// logged-out list can't filter on Twitch's side): load further pages on our own until there are this many
// to show, at most AUTO_FILL_PAGES pages in a row
const AUTO_FILL_MIN = 24;
const AUTO_FILL_PAGES = 6;
// scrolling loads this many more pages (100 each) by itself; after that there's a Show more button, which starts the
// count again. so the bottom can be reached, and a long scroll doesn't pile up cards without end
const SCROLL_PAGES = 2;
const LIVE_FRESH_MS = 2 * 60_000; // going back to the Live Channels tab within this shows the same list at once

// the Language filter for a request: Twitch only (Kick's lists don't carry a language), none = every language
function langArgs() {
  if (isKick()) return {};
  const languages = browseLanguages();
  return languages.length ? { languages } : {};
}
function langFiltered(streams) {
  return isKick() ? streams : inBrowseLanguages(streams);
}

// Sort's icon (Language has a globe): the two boxes read as a pair without a "Sort by" label beside them
const SORT_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>';
function withIcon(btn, svg, title) {
  const icon = document.createElement("span");
  icon.className = "browse-ctl-icon";
  icon.innerHTML = svg;
  btn.prepend(icon);
  btn.classList.add("browse-ctl");
  if (title) btn.title = title;
  return btn;
}

// how long Browse stays drawn after you leave it (hide): long enough for a quick look elsewhere and back
const RELEASE_AFTER_MS = 90_000;

// streams added to a list, skipping channels already in it: pages can repeat one when viewer counts shift
function dedupeStreams(have, more) {
  const seen = new Set(have.map((s) => s.user_id));
  const out = have.slice();
  for (const s of more) {
    if (!s || seen.has(s.user_id)) continue;
    seen.add(s.user_id);
    out.push(s);
  }
  return out;
}

const loadFailedNote = (run) => noteWithAction("Couldn't load streams. Check your internet connection.", { label: "Try again", run });

export class BrowsePage {
  constructor({ containerEl, onChannelSelect, following = null }) {
    this.containerEl = containerEl;
    this.onChannelSelect = onChannelSelect || (() => {});
    this.avatars = new Map();
    // the Following tab (browse-following.js): what you follow, from the sidebar
    this.followingTab = following && new FollowingTab({
      following,
      onChannelSelect: this.onChannelSelect,
      buildStreamCard: (s) => this.buildStreamCard(s),
      buildGameCard: (g) => this.buildGameCard(g),
      seedAvatar: (id, url) => { if (url) this.avatars.set(id, url); },
    });
    onSettingChange((id) => {
      if (id === "browseShortcuts") this._loadShortcuts();
      if (id !== "followingTab" && id !== "browseFeatured") return;
      if (id === "followingTab" && this.activeTab === "following") this.activeTab = "categories";
      if (this.loaded && !this._initialLoadInProgress && !this._released) this.render();
    });
    onLinkChange(() => this._loadShortcuts());
    this.games = [];
    this._shortcuts = null; // your categories for the top of the page (_loadShortcuts), null = the usual ones
    this.categoryCounts = new Map();
    // currently drilled-into category, or null at the top-level grid
    this.activeGame = null;
    // "games" (Categories/Live view) or a PILL_CATEGORIES key
    this.activePill = "games";
    this.activeTab = "categories";
    // "recommended" (get_top_games' own order) | "viewers" (re-sorted by count)
    this.sortMode = "recommended";
    // a category page: { game, pill, streams, cursor, loading } (see openGame) and its Sort by, kept between categories
    this.cat = null;
    this.categorySort = "recommended";
    this.genre = null;           // a GENRES id while one is picked, null = Everything
    this._genreLists = new Map(); // its id -> { games, cursor, loading, failed, at }
    this._genresOpen = false;    // More pressed
    this._featured = new Map();  // category id -> { at, streams } for the big top category
    this.searchQuery = "";
    this._searchDebounceTimer = null;
    this.searchResults = null;
    this.topLiveStreams = [];
    this.videoFrameEl = document.getElementById("video-frame");
    this.loaded = false;
    // null = not loaded yet OR no more categories; hasMoreGames distinguishes the two
    this.nextGamesCursor = null;
    this.hasMoreGames = true;
    // guards loadMoreGames() against a duplicate request while a page is loading
    this.loadingMoreGames = false;
    // consecutive all-duplicate pages after dedupe. Kick's walk overlaps by design, so a few are
    // normal; many means the endpoint ignores its page param, so stop paging
    this._allDupGamePages = 0;
    // same, for the Live Channels tab's own scroll (get_live_streams_page)
    this.nextLiveCursor = null;
    this.hasMoreLive = true;
    this.loadingMoreLive = false;
    // bound once so the listener is a stable reference; containerEl persists for the page's lifetime
    this._onScroll = () => this._handleScroll();
    this.containerEl.addEventListener("scroll", this._onScroll);
    // true while the FIRST page load is in flight. without it, scrollTop = 0 fires a synchronous
    // 'scroll' that could kick off a second redundant page-1 fetch
    this._initialLoadInProgress = false;
  }

  show() {
    this.containerEl.style.display = "block";
    if (this.videoFrameEl) this.videoFrameEl.style.display = "none";
    clearTimeout(this._releaseTimer);
    this._loadShortcuts();
    // emptied while away (hide): draw it again from the data kept. a category that was open is reloaded
    // (its streams have moved on anyway); the scroll position starts at the top
    if (this._released || (this.activeGame && this.cat?.failed)) {
      this._released = false;
      if (this.activeGame) {
        this._reopenCategory();
      } else {
        this.render();
      }
      return;
    }
    if (!this.loaded) {
      this.loaded = true;
      this.loadTopGames();
    } else {
      this.render();
    }
  }

  hide() {
    this.containerEl.style.display = "none";
    if (this.videoFrameEl) this.videoFrameEl.style.display = "";
    // a while after you leave, empty the page: its cards (often over a thousand category images once you've
    // scrolled) stayed in memory, decoded, the whole session. The lists themselves are kept (show redraws)
    clearTimeout(this._releaseTimer);
    this._releaseTimer = setTimeout(() => {
      if (this.containerEl.style.display !== "none" || !this.loaded || this._initialLoadInProgress) return;
      this.containerEl.replaceChildren();
      this._released = true;
    }, RELEASE_AFTER_MS);
  }

  // pull to refresh (the phone's Top page): load again whatever is showing, a category's streams, the Live list,
  // or the categories, keeping where you are
  refresh() {
    if (this.activeGame) { this._reopenCategory(); return; }
    if (this.activeTab === "live") {
      this._liveFetch = null; // not an answer kept from a moment ago
      this.loadTopLiveStreams();
      return;
    }
    if (this.genre) { this._genreLists.delete(this.genre); this.render(); return; }
    this.games = [];
    this.categoryCounts = new Map();
    this.nextGamesCursor = null;
    this.hasMoreGames = true;
    this._allDupGamePages = 0;
    this.loadTopGames();
  }

  // load the open category's streams again
  _reopenCategory() {
    const g = this.activeGame;
    if (!g) return;
    if (g.shortcut) this.openShortcut(g.shortcut); else if (g.isPill) this.openPillCategory(this.activePill); else this.openGame(g);
  }

  // the Browse tab clicked while Browse is showing, and a category's Back: from a category to the front page,
  // from there to the top
  toFront() {
    if (!this.activeGame) { this.containerEl.scrollTo({ top: 0, behavior: "smooth" }); return; }
    this.containerEl.scrollTop = 0;
    this.activeGame = null;
    this.activePill = "games";
    if (!this.games.length) { this.loaded = true; this.loadTopGames(); } else this.render();
  }

  // reload now if showing, else mark stale for the next show()
  reloadForPlatformChange() {
    this._released = false; // the next show() loads afresh anyway
    this.followingTab?.reset();
    this.games = [];
    this.topLiveStreams = [];
    this._liveSeq = (this._liveSeq || 0) + 1; // one on its way is the other platform's
    this._liveLoading = this._liveFailed = false;
    this.categoryCounts = new Map();
    this.activeGame = null;
    this.activePill = "games";
    this.activeTab = "categories";
    this.genre = null;
    this._featured.clear();
    this.searchQuery = "";
    this.searchResults = null;
    this.nextGamesCursor = null;
    this.hasMoreGames = true;
    this._allDupGamePages = 0;
    this.nextLiveCursor = null;
    this.hasMoreLive = true;
    if (this.containerEl.style.display !== "none" && this.loaded) {
      this.loadTopGames();
    } else {
      this.loaded = false;
    }
  }

  async loadTopGames() {
    this._initialLoadInProgress = true;
    this.containerEl.innerHTML = '<div class="home-section-title">Loading categories…</div>';
    // a category opened while this loads (Drops hub "Find streams", the command palette: they switch to
    // Browse, which starts this load, and open the game right after) must not be replaced by the default
    // grid when the load finishes. the data is still kept for Back
    const openAtStart = this.activeGame;
    const navigatedAway = () => this.activeGame !== openAtStart;
    try {
      const { games, cursor } = JSON.parse(await feedInvoke("get_top_games", { cursor: null }));
      this.games = dedupeGamesById(games);
      this.nextGamesCursor = cursor;
      this.hasMoreGames = Boolean(cursor);
      this._allDupGamePages = this._gamesScrolled = 0;
    } catch (err) {
      console.error("Failed to load top games:", err);
      this._initialLoadInProgress = false;
      this.loaded = false; // the next visit tries again
      if (!navigatedAway()) {
        this.containerEl.replaceChildren(this.buildPageTitle(),
          noteWithAction("Couldn't load categories. Check your internet connection.", { label: "Try again", run: () => { this.loaded = true; this.loadTopGames(); } }));
      }
      return;
    }
    this._initialLoadInProgress = false;
    if (!navigatedAway()) {
      this.activeGame = null;
      this.render();
    }
    // viewer counts load in the background and re-render, rather than blocking the grid paint on the much heavier get_category_viewer_counts
    this.loadCategoryCounts();
  }

  // a real Helix request each time, so scrolling walks every live category
  async loadMoreGames() {
    if (this.loadingMoreGames || !this.hasMoreGames) return;
    this.loadingMoreGames = true;
    let pageAddedNothing = false;
    const before0 = this.games.length;
    this._updateMore("categories", before0); // shows the loading indicator immediately
    try {
      const { games, cursor } = JSON.parse(
        await feedInvoke("get_top_games", { cursor: this.nextGamesCursor })
      );
      // dedupe by id across pages: Kick's walk overlaps by design and Twitch cursor pages can
      // overlap at boundaries, so a card could otherwise render twice
      const before = this.games.length;
      this.games = dedupeGamesById(this.games.concat(games));
      pageAddedNothing = this.games.length === before;
      this.nextGamesCursor = cursor;
      this.hasMoreGames = Boolean(cursor);
      if (pageAddedNothing) {
        // a few dup pages in a row are expected; many means the endpoint is ignoring its page param, so stop
        this._allDupGamePages += 1;
        if (this._allDupGamePages >= 5) this.hasMoreGames = false;
      } else {
        this._allDupGamePages = 0;
      }
    } catch (err) {
      console.error("Failed to load more categories:", err);
      // leave hasMoreGames as-is so a transient failure doesn't permanently stop future scroll attempts
    }
    this.loadingMoreGames = false;
    this._updateMore("categories", before0);
    // an all-dup page re-renders identical DOM, so no new 'scroll' fires, chain into the next page
    // to hop the expected overlap, bounded by the dup-stop and page cap
    if (pageAddedNothing && this.hasMoreGames) this.loadMoreGames();
  }

  // the Live tab's loadMoreGames(), backed by get_live_streams_page
  async loadMoreLiveStreams() {
    if (this.loadingMoreLive || !this.hasMoreLive) return;
    this.loadingMoreLive = true;
    const before0 = this.topLiveStreams.length;
    const seq = this._liveSeq;
    this._updateMore("live", before0);
    try {
      const { streams, cursor } = JSON.parse(
        await feedInvoke("get_live_streams_page", { cursor: this.nextLiveCursor, ...langArgs() })
      );
      await this.hydrateAvatars(streams);
      if (seq !== this._liveSeq) { this.loadingMoreLive = false; return; } // the list was loaded again meanwhile
      this.topLiveStreams = this.topLiveStreams.concat(streams);
      this.nextLiveCursor = cursor;
      this.hasMoreLive = Boolean(cursor);
    } catch (err) {
      console.error("Failed to load more live streams:", err);
    }
    this.loadingMoreLive = false;
    if (seq !== this._liveSeq) return;
    this._updateMore("live", before0);
    this._autoFillLive();
  }

  // a page of results loading or arriving: add just the new cards and swap the footer, instead of
  // rebuilding the whole page (every card and image already on screen, twice per page, growing with each
  // page you scroll through). anything else on screen (another tab, a search, sorted by viewers, a category
  // opened) gets the normal full render
  _updateMore(tab, prevCount) {
    const live = tab === "live";
    const grid = this.containerEl.querySelector(live ? ":scope > .home-grid" : ":scope > .browse-games-grid");
    const footer = this.containerEl.querySelector(":scope > .browse-pagination-footer");
    // something else is showing (another tab, a category, a genre): the list goes on loading behind it, nothing to draw
    if (this.activeGame || this.activeTab !== tab || this._released || (!live && this.genre)) return;
    const simple = !this.activeGame && this.activeTab === tab && this.sortMode !== "viewers"
      && (live || this.searchResults === null);
    if (!simple || !grid || !footer) {
      const y = this.containerEl.scrollTop;
      this.render();
      this.containerEl.scrollTop = y;
      return;
    }
    const all = live ? this.topLiveStreams : this.games;
    if (all.length > prevCount) {
      const added = live ? langFiltered(filterHidden(all.slice(prevCount))) : all.slice(prevCount);
      const frag = document.createDocumentFragment();
      for (const item of added) frag.appendChild(live ? this.buildStreamCard(item) : this.buildGameCard(item));
      grid.appendChild(frag);
    }
    footer.replaceWith(live ? this._liveFooter() : this._gamesFooter());
  }

  // loads the next page within SCROLL_TRIGGER_PX of the bottom for whichever grid is showing.
  // only the two server-paginated views (Categories, Live); search and a drilled-in category are complete one-shot lists
  _handleScroll() {
    if (this.activeGame) return; // drilled into one category, nothing more to page
    if (this._initialLoadInProgress) return; // first page still loading
    const el = this.containerEl;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > SCROLL_TRIGGER_PX) return;

    if (this.activeTab === "following") return; // all there already
    if (this.activeTab === "live") {
      if (this._liveLoading || this.loadingMoreLive || !this.hasMoreLive || this._paused(this._liveScrolled)) return;
      this._liveScrolled = (this._liveScrolled || 0) + 1;
      this.loadMoreLiveStreams();
    } else if (this.searchResults === null) {
      // search results aren't paginated here, searching doesn't scroll-load more
      if (this.genre) {
        const list = this._genreLists.get(this.genre);
        if (!list?.cursor || list.loading || (list.scrolled || 0) >= SCROLL_PAGES) return;
        list.scrolled = (list.scrolled || 0) + 1;
        this._loadGenre(this.genre);
      } else {
        if (this.loadingMoreGames || !this.hasMoreGames || this._paused(this._gamesScrolled)) return;
        this._gamesScrolled = (this._gamesScrolled || 0) + 1;
        this.loadMoreGames();
      }
    }
  }

  async loadCategoryCounts() {
    try {
      const raw = await feedInvoke("get_category_viewer_counts");
      const parsed = JSON.parse(raw);
      this.categoryCounts = new Map(Object.entries(parsed));
    } catch (err) {
      console.error("Failed to load category viewer counts:", err);
      return;
    }
    // a re-render while drilled in or on Live is wasted (counts aren't used there)
    if (!this.activeGame && this.activeTab === "categories" && this.activePill === "games" && !this.genre) {
      this.render();
    }
  }

  // the first page of Live Channels. everything above the list stays as it is while it loads
  async loadTopLiveStreams() {
    const seq = (this._liveSeq = (this._liveSeq || 0) + 1);
    this.topLiveStreams = [];
    this._liveFailed = false;
    this._liveLoading = true;
    this._drawLive();
    const page = await this._fetchLive();
    if (seq !== this._liveSeq) return; // another language, platform or Try again since
    this._liveLoading = false;
    this._liveFailed = !page;
    this.topLiveStreams = page?.streams || [];
    this.nextLiveCursor = page?.cursor || null;
    this.hasMoreLive = Boolean(page?.cursor);
    this._liveAutoPages = this._liveScrolled = 0;
    this._liveAt = page ? Date.now() : 0;
    this._liveFor = JSON.stringify(langArgs());
    this._drawLive();
    this._autoFillLive();
  }

  // one request at a time for the same languages: pointing at the tab starts it, and the click gets its answer. null: it failed
  _fetchLive() {
    const key = `${isKick()}${JSON.stringify(langArgs())}`;
    if (this._liveFetch?.key === key) return this._liveFetch.page;
    const fetched = { key };
    fetched.page = (async () => {
      try {
        const page = JSON.parse(await feedInvoke("get_live_streams_page", { cursor: null, ...langArgs() }));
        await this.hydrateAvatars(page.streams || []);
        return page;
      } catch (err) {
        console.error("Failed to load top live streams:", err);
        return null;
      }
    })();
    this._liveFetch = fetched;
    const done = () => { if (this._liveFetch === fetched) this._liveFetch = null; };
    fetched.page.then((page) => { if (page) setTimeout(done, 10_000); else done(); }); // kept a moment, for the click
    return fetched.page;
  }

  _liveFresh() {
    return this.topLiveStreams.length > 0 && Date.now() - (this._liveAt || 0) < LIVE_FRESH_MS && this._liveFor === JSON.stringify(langArgs());
  }

  // only what's under the Language and Sort row, when it's there
  _drawLive() {
    if (this.activeGame || this.activeTab !== "live" || this._released) return;
    const controls = this.containerEl.querySelector(":scope > .browse-controls-row.is-live");
    if (!controls) { this._drawBody(); return; }
    while (controls.nextSibling) controls.nextSibling.remove();
    this.renderLiveChannelsGrid();
  }

  async openGame(game, pill = false) {
    this.activeGame = game;
    this._showCategoryLoading(game.name, pill);
    let first = { streams: [], cursor: null };
    let failed = false;
    try {
      first = JSON.parse(await feedInvoke("get_streams_for_game_page", { gameId: game.id, cursor: null, ...langArgs() }));
    } catch (err) {
      console.error("Failed to load streams for game:", err);
      failed = true;
    }
    // went Back, or opened another category, while this one loaded: leave the page alone
    if (this.activeGame !== game) return;
    await this._startCategory(game, first.streams || [], first.cursor || null, pill, failed);
  }

  // one of your categories at the top: its page, with that row still over it
  openShortcut(game) {
    this.activePill = `game:${game.id}`;
    return this.openGame({ id: game.id, name: game.name, isPill: true, shortcut: game }, true);
  }

  // your categories for the top of the page (Settings > Home & MultiView > Categories at the top of Browse): Twitch's
  // picks for you or the ones you follow, live ones only. none (no linked account, or "usual"): the usual four
  async _loadShortcuts() {
    if (isAndroid) return;
    const source = getSetting("browseShortcuts");
    let rows = null;
    if (source !== "usual" && !isKick()) {
      try {
        rows = await (source === "followed" ? followedGames() : recommendedGames());
      } catch (err) {
        console.warn("[browse] couldn't load your categories:", err);
        return; // what was there stays
      }
      if (getSetting("browseShortcuts") !== source || isKick()) return; // changed meanwhile
    }
    const live = (rows || []).filter((g) => g.viewer_count > 0).slice(0, MAX_SHORTCUTS);
    const key = live.map((g) => g.id).join();
    if (key === (this._shortcuts || []).map((g) => g.id).join()) return;
    this._shortcuts = live.length ? live : null;
    // just that row changes, whatever else is on the page
    this.containerEl.querySelector(":scope > .browse-pills-row, :scope > .browse-tiles-row")?.replaceWith(this.buildPillsRow());
  }

  // like openGame() but resolves by exact NAME via get_streams_for_game_names, since pills aren't backed by a card.
  // on Twitch the streams carry the category's id, so its pages load like a card's after that
  async openPillCategory(pillKey) {
    const categoryName = PILL_CATEGORIES[pillKey];
    this.activePill = pillKey;
    const game = (this.activeGame = { id: null, name: categoryName, isPill: true });
    this._showCategoryLoading(categoryName, true);
    let streams = [];
    let cursor = null;
    let failed = false;
    try {
      streams = JSON.parse(await feedInvoke("get_streams_for_game_names", { gameNames: [categoryName] }));
      const id = !isKick() && streams[0] && /^\d+$/.test(String(streams[0].game_id || "")) ? String(streams[0].game_id) : null;
      if (id && this.activeGame === game) {
        game.id = id;
        const first = JSON.parse(await feedInvoke("get_streams_for_game_page", { gameId: id, cursor: null, ...langArgs() }));
        if ((first.streams || []).length) {
          streams = first.streams;
          cursor = first.cursor || null;
        }
      }
    } catch (err) {
      console.error(`Failed to load streams for ${categoryName}:`, err);
      failed = !streams.length;
    }
    if (this.activeGame !== game) return;
    await this._startCategory(game, streams, cursor, true, failed);
  }

  // Back, the category's name, then Language and Sort at the right: one row of controls of one size
  _buildCategoryHeader(name) {
    const back = this.buildBackRow(name);
    const controls = document.createElement("div");
    controls.className = "browse-sort-row browse-category-sort";
    if (!isKick()) controls.appendChild(languageFilterButton(() => this._languagesChanged()));
    controls.appendChild(withIcon(themedSelect({
      className: "browse-sort-select",
      label: "Sort by",
      options: [
        { value: "recommended", label: "Recommended" },
        { value: "viewers-desc", label: "Most viewers" },
        { value: "viewers-asc", label: "Fewest viewers" },
        { value: "recent", label: "Recently started" },
      ],
      value: this.categorySort,
      onChange: (val) => { this.categorySort = val; if (this.cat) this._renderCategory(false, true); },
    }), SORT_ICON, "Sort by"));
    back.appendChild(controls);
    return back;
  }

  _showCategoryLoading(name, pill) {
    this.containerEl.scrollTop = 0;
    this.containerEl.innerHTML = "";
    if (pill) this.containerEl.appendChild(this.buildPillsRow());
    this._catHeader = this._buildCategoryHeader(name);
    this.containerEl.appendChild(this._catHeader);
    const loading = document.createElement("div");
    loading.className = "home-section-title";
    loading.textContent = "Loading streams…";
    this.containerEl.appendChild(loading);
  }

  async _startCategory(game, streams, cursor, pill, failed = false) {
    await this.hydrateAvatars(streams);
    if (this.activeGame !== game) return;
    this.cat = { game, pill, streams: dedupeStreams([], streams), cursor, loading: false, autoPages: 0, failed };
    this._renderCategory();
    this._autoFillCategory();
  }

  // a Language filter left this category with few streams to show: fetch the next page by ourselves (bounded)
  _autoFillCategory() {
    const cat = this.cat;
    if (!cat || !cat.cursor || cat.loading || !langArgs().languages) return;
    if (this._sortedCategoryStreams().length >= AUTO_FILL_MIN || cat.autoPages >= AUTO_FILL_PAGES) return;
    cat.autoPages += 1;
    this.loadMoreCategoryStreams();
  }

  // the Language filter changed: load what's showing again with the new languages
  // only the streams are loaded and drawn again: the header with the Language list stays as it is (the list
  // may still be open, with more languages to tick). a newer change overtakes one still loading
  async _languagesChanged() {
    const gen = (this._langGen = (this._langGen || 0) + 1);
    const showLoading = (after) => {
      while (after.nextSibling) after.nextSibling.remove();
      const loading = document.createElement("div");
      loading.className = "home-section-title";
      loading.textContent = "Loading streams…";
      this.containerEl.appendChild(loading);
    };
    if (this.activeGame) {
      const game = this.activeGame;
      // a pill whose category id isn't known (its first load failed): load it the long way
      if (!game.id || !this.cat || !this._catHeader?.isConnected) {
        if (game.isPill) this.openPillCategory(this.activePill); else this.openGame(game);
        return;
      }
      showLoading(this._catHeader);
      let first = { streams: [], cursor: null };
      let failed = false;
      try {
        first = JSON.parse(await feedInvoke("get_streams_for_game_page", { gameId: game.id, cursor: null, ...langArgs() }));
      } catch (err) {
        console.error("Failed to load streams for game:", err);
        failed = true;
      }
      await this.hydrateAvatars(first.streams || []);
      if (gen !== this._langGen || this.activeGame !== game) return;
      this.cat = { game, pill: this.cat.pill, streams: dedupeStreams([], first.streams || []), cursor: first.cursor || null, loading: false, autoPages: 0, failed };
      this._renderCategory(false, true);
      this._autoFillCategory();
      return;
    }
    if (this.activeTab === "live") this.loadTopLiveStreams(); // keeps the Language list open, on its button
  }

  _autoFillLive() {
    if (!langArgs().languages || !this.hasMoreLive || this.loadingMoreLive || this.activeTab !== "live" || this.activeGame) return;
    if (langFiltered(filterHidden(this.topLiveStreams)).length >= AUTO_FILL_MIN || (this._liveAutoPages || 0) >= AUTO_FILL_PAGES) return;
    this._liveAutoPages = (this._liveAutoPages || 0) + 1;
    this.loadMoreLiveStreams();
  }

  async loadMoreCategoryStreams() {
    const cat = this.cat;
    if (!cat || cat.loading || !cat.cursor || this.activeGame !== cat.game) return;
    cat.loading = true;
    this._renderCategoryFooter();
    try {
      const page = JSON.parse(await feedInvoke("get_streams_for_game_page", { gameId: cat.game.id, cursor: cat.cursor, ...langArgs() }));
      await this.hydrateAvatars(page.streams || []);
      if (this.cat !== cat || this.activeGame !== cat.game) return;
      const before = cat.streams.length;
      cat.streams = dedupeStreams(cat.streams, page.streams || []);
      cat.cursor = page.cursor || null;
      cat.loading = false;
      if (this.categorySort === "recommended") {
        // same order as before plus the new ones at the end: just add their cards
        const grid = this.containerEl.querySelector(".browse-category-grid");
        for (const s of langFiltered(filterHidden(cat.streams.slice(before)))) grid?.appendChild(this.buildStreamCard(s));
        this._renderCategoryFooter();
      } else {
        this._renderCategory(true, true); // the sort places them among the others
      }
      this._autoFillCategory();
    } catch (err) {
      console.error("Failed to load more streams:", err);
      if (this.cat === cat) { cat.loading = false; this._renderCategoryFooter(true); }
    }
  }

  _sortedCategoryStreams() {
    const list = langFiltered(filterHidden(this.cat.streams));
    const v = (s) => s.viewer_count || 0;
    switch (this.categorySort) {
      case "viewers-desc": return [...list].sort((a, b) => v(b) - v(a));
      case "viewers-asc": return [...list].sort((a, b) => v(a) - v(b));
      case "recent": return [...list].sort((a, b) => (Date.parse(b.started_at) || 0) - (Date.parse(a.started_at) || 0));
      default: return list;
    }
  }

  // the header (pills, Back, the title, Language and Sort) is kept when keepHeader and it's on screen: only the
  // streams under it are drawn again, so a Language list left open while you tick stays open, on its button
  _renderCategory(keepScroll = false, keepHeader = false) {
    const cat = this.cat;
    const scroll = this.containerEl.scrollTop;
    if (keepHeader && this._catHeader?.isConnected) {
      while (this._catHeader.nextSibling) this._catHeader.nextSibling.remove();
    } else {
      this.containerEl.innerHTML = "";
      if (cat.pill) this.containerEl.appendChild(this.buildPillsRow());
      this._catHeader = this._buildCategoryHeader(cat.game.name);
      this.containerEl.appendChild(this._catHeader);
    }
    if (cat.failed) {
      this.containerEl.appendChild(loadFailedNote(() => this._reopenCategory()));
      return;
    }
    const visible = this._sortedCategoryStreams();
    if (visible.length === 0 && !cat.cursor && !cat.loading) {
      const empty = document.createElement("div");
      empty.className = "home-section-title";
      empty.textContent = cat.streams.length && langArgs().languages ? "No live channels in your languages right now." : "No live channels right now.";
      this.containerEl.appendChild(empty);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "home-grid browse-category-grid";
    for (const s of visible) grid.appendChild(this.buildStreamCard(s));
    this.containerEl.appendChild(grid);
    this.containerEl.appendChild(document.createElement("div")).className = "browse-category-footer-slot";
    this._renderCategoryFooter();
    if (keepScroll) this.containerEl.scrollTop = scroll;
  }

  // Load more while there's more; a spinner while it loads; a closing line at the end
  _renderCategoryFooter(failed = false) {
    const slot = this.containerEl.querySelector(".browse-category-footer-slot");
    const cat = this.cat;
    if (!slot || !cat) return;
    slot.replaceChildren();
    const footer = document.createElement("div");
    footer.className = "browse-pagination-footer browse-category-footer";
    if (cat.loading) {
      footer.innerHTML = '<span class="browse-pagination-spinner"></span> Loading more…';
    } else if (cat.cursor) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "browse-load-more-btn";
      btn.textContent = failed ? "Couldn't load more. Try again" : "Show more";
      btn.addEventListener("click", () => { cat.autoPages = 0; this.loadMoreCategoryStreams(); });
      footer.appendChild(btn);
      if (this.categorySort !== "recommended") {
        const note = document.createElement("div");
        note.className = "browse-category-note";
        note.textContent = `Sorted among the ${cat.streams.length} streams loaded so far`;
        footer.appendChild(note);
      }
    } else if (cat.streams.length > 24) {
      footer.textContent = `That's every live channel in ${cat.game.name} (${cat.streams.length}).`;
    }
    slot.appendChild(footer);
  }

  buildBackRow(gameName) {
    const row = document.createElement("div");
    row.className = "browse-back-row";

    const backBtn = document.createElement("button");
    backBtn.className = "browse-back-btn";
    backBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg> Categories';
    backBtn.addEventListener("click", () => this.toFront());
    row.appendChild(backBtn);

    const title = document.createElement("div");
    title.className = "browse-category-title";
    title.textContent = gameName;
    row.appendChild(title);

    return row;
  }

  async hydrateAvatars(streams) {
    // same seeding as home.js: Kick streams carry profile_image_url inline; kick:* ids are excluded from the Twitch batch (Helix would 400)
    for (const s of streams) {
      if (s.profile_image_url && !this.avatars.has(s.user_id)) {
        this.avatars.set(s.user_id, s.profile_image_url);
      }
    }
    const missingIds = [...new Set(streams.map((s) => s.user_id))].filter(
      (id) => !this.avatars.has(id) && !String(id).startsWith("kick:")
    );
    if (missingIds.length === 0) return;
    try {
      const users = JSON.parse(await invoke("get_users_info", { userIds: missingIds }));
      for (const u of users) this.avatars.set(u.id, u.profile_image_url);
    } catch (err) {
      console.error("Failed to load browse-page avatars:", err);
    }
  }


  buildPageTitle() {
    const title = document.createElement("div");
    title.className = "browse-page-title";
    title.textContent = "Browse";
    return title;
  }

  buildPillsRow() {
    const row = document.createElement("div");
    row.className = "browse-pills-row";
    if (isAndroid) return row; // a phone goes straight to its tabs
    const mine = isKick() ? null : this._shortcuts;
    const defs = isKick() ? PILL_DEFS_KICK : mine ? [{ key: "games", label: "All categories" }] : PILL_DEFS_TWITCH;
    for (const def of defs) {
      const pill = document.createElement("button");
      pill.className = "browse-pill" + (this.activePill === def.key ? " is-active" : "");

      const label = document.createElement("span");
      label.textContent = def.label;
      pill.appendChild(label);

      const icon = document.createElement("span");
      icon.innerHTML = PILL_ICONS[def.key];
      pill.appendChild(icon);

      pill.addEventListener("click", () => {
        this.containerEl.scrollTop = 0;
        if (def.key === "games") {
          // "Games" has no single category, return to this page's Categories grid
          this.activePill = "games";
          this.activeGame = null;
          this.render();
        } else {
          this.openPillCategory(def.key);
        }
      });
      row.appendChild(pill);
    }
    if (!mine) return row;
    // yours are tiles: the cover, its colors behind the name, and how many are watching. one row of them, as many as fit
    row.className = "browse-tiles-row";
    const all = row.firstElementChild;
    all.className = "browse-tile browse-tile-all" + (this.activePill === "games" ? " is-active" : "");
    // its picture: the four most watched covers, as a little mosaic
    const covers = (this.games.length >= 4 ? this.games : mine).slice(0, 4).map((g) => (g.box_art_url || "").replace("{width}", "72").replace("{height}", "96"));
    all.innerHTML = '<span class="browse-tile-four"></span><span class="browse-tile-text"><span class="browse-tile-name">All categories</span><span class="browse-tile-sub">Everything live</span></span>';
    for (const src of covers) {
      const img = document.createElement("img");
      img.alt = ""; img.decoding = "async"; img.src = src || blankAvatarDataUri();
      all.firstElementChild.appendChild(img);
    }
    for (const g of mine) {
      const tile = document.createElement("button");
      tile.className = "browse-tile" + (this.activePill === `game:${g.id}` ? " is-active" : "");
      tile.title = g.name;
      const src = (g.box_art_url || "").replace("{width}", "138").replace("{height}", "184") || blankAvatarDataUri();
      for (const cls of ["browse-tile-tint", "browse-tile-art"]) {
        const img = document.createElement("img");
        img.className = cls; img.alt = ""; img.decoding = "async"; img.src = src;
        tile.appendChild(img);
      }
      const text = document.createElement("span");
      text.className = "browse-tile-text";
      const name = document.createElement("span");
      name.className = "browse-tile-name";
      name.textContent = g.name;
      const viewers = document.createElement("span");
      viewers.className = "browse-tile-viewers";
      viewers.textContent = formatViewerCount(g.viewer_count);
      text.append(name, viewers);
      tile.appendChild(text);
      tile.addEventListener("click", () => { this.containerEl.scrollTop = 0; this.openShortcut(g); });
      row.appendChild(tile);
    }
    fitFullRows(row);
    return row;
  }

  buildTabsRow() {
    const row = document.createElement("div");
    row.className = "browse-tabs-row";

    const categoriesTab = document.createElement("button");
    categoriesTab.className = "browse-tab" + (this.activeTab === "categories" ? " is-active" : "");
    categoriesTab.textContent = "Categories";
    categoriesTab.addEventListener("click", () => {
      if (this.activeTab !== "categories") this._showTab("categories");
    });
    row.appendChild(categoriesTab);

    const liveTab = document.createElement("button");
    liveTab.className = "browse-tab" + (this.activeTab === "live" ? " is-active" : "");
    liveTab.textContent = "Live Channels";
    liveTab.addEventListener("click", () => {
      if (this.activeTab === "live") return;
      if (this._liveFresh()) this._showTab("live"); else { this.activeTab = "live"; this.containerEl.scrollTop = 0; this._clearBody(); this.loadTopLiveStreams(); }
    });
    // a head start while the pointer is on its way to the click
    liveTab.addEventListener("pointerenter", () => { if (this.activeTab !== "live" && !this._liveFresh()) this._fetchLive(); });
    row.appendChild(liveTab);

    if (this.followingTab && !isKick() && getSetting("followingTab")) {
      const followingTab = document.createElement("button");
      followingTab.className = "browse-tab" + (this.activeTab === "following" ? " is-active" : "");
      followingTab.textContent = isAndroid ? "Followed" : "Following";
      followingTab.addEventListener("click", () => {
        if (this.activeTab !== "following") this._showTab("following");
      });
      row.appendChild(followingTab);
    }

    return row;
  }

  buildControlsRow() {
    const row = document.createElement("div");
    row.className = "browse-controls-row" + (this.activeTab === "live" ? " is-live" : "");

    // only on the Categories tab, category search on a live-channels list maps to nothing, same as twitch.tv
    if (this.activeTab === "categories") {
      const searchWrap = document.createElement("div");
      searchWrap.className = "browse-search-wrap";

      const icon = document.createElement("span");
      icon.className = "browse-search-icon";
      icon.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
      searchWrap.appendChild(icon);

      const input = document.createElement("input");
      input.className = "browse-search-input";
      input.type = "text";
      input.placeholder = "Search categories";
      input.value = this.searchQuery;
      input.addEventListener("input", () => {
        this.searchQuery = input.value;
        clearTimeout(this._searchDebounceTimer);
        this._searchDebounceTimer = setTimeout(() => this.runSearch(), SEARCH_DEBOUNCE_MS);
      });
      searchWrap.appendChild(input);
      row.appendChild(searchWrap);
    } else {
      // keep the controls row's space-between layout on the Live tab, which has a sort but no search box
      row.appendChild(document.createElement("div"));
    }

    // "Recommended" has no personalization signal so it keeps the feed's own order; "Viewer Count"
    // re-sorts by real/approximated numbers
    const sortRow = document.createElement("div");
    sortRow.className = "browse-sort-row";
    // Language: the Live tab's streams only (categories themselves have no language)
    if (this.activeTab === "live" && !isKick()) sortRow.appendChild(languageFilterButton(() => this._languagesChanged()));

    // a themed dropdown, not a native <select>: its open list is drawn by Windows and can't match the theme
    const select = themedSelect({
      className: "browse-sort-select",
      label: "Sort by",
      options: [{ value: "recommended", label: "Recommended" }, { value: "viewers", label: "Viewer Count" }],
      value: this.sortMode,
      onChange: (v) => { this.sortMode = v; this.render(); },
    });
    // a genre is always most watched first
    if (this.activeTab === "live" || !this.genre || this.searchResults !== null) sortRow.appendChild(withIcon(select, SORT_ICON, "Sort by"));
    row.appendChild(sortRow);

    return row;
  }

  // ---- genres ----
  buildGenresRow() {
    const row = document.createElement("div");
    row.className = "browse-genres-row";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "Genre");
    const chip = (label, active, run) => {
      const b = document.createElement("button");
      b.className = "browse-genre" + (active ? " is-active" : "");
      b.setAttribute("aria-pressed", String(active));
      b.textContent = label;
      b.addEventListener("click", run);
      row.appendChild(b);
      return b;
    };
    chip("Everything", !this.genre, () => this.pickGenre(null));
    GENRES.forEach(([label, id], i) => {
      // the picked one stays in sight when the rest are folded away
      if (i < GENRES_OUT || this._genresOpen || this.genre === id) chip(label, this.genre === id, () => this.pickGenre(id));
    });
    const more = chip(this._genresOpen ? "Less" : "More", false, () => {
      this._genresOpen = !this._genresOpen;
      row.replaceWith(this.buildGenresRow());
    });
    more.classList.add("browse-genre-more");
    more.removeAttribute("aria-pressed");
    more.setAttribute("aria-expanded", String(this._genresOpen));
    return row;
  }

  pickGenre(id) {
    if (this.genre === id && this.searchResults === null && (!id || this._genreLists.has(id))) return;
    this.genre = id;
    this.searchQuery = "";
    this.searchResults = null;
    clearTimeout(this._searchDebounceTimer);
    this.render();
  }

  // the picked genre's list: its first page, or the next one (scrolling)
  async _loadGenre(id) {
    let list = this._genreLists.get(id);
    if (list?.loading || (list && !list.failed && !list.cursor)) return;
    if (!list || list.failed) this._genreLists.set(id, list = { games: [], cursor: null, at: Date.now() });
    list.loading = true;
    const before = list.games.length;
    this._updateGenre(id, before);
    try {
      const { games, cursor } = JSON.parse(await invoke("get_top_games", { cursor: list.cursor, genre: id }));
      list.games = dedupeGamesById(list.games.concat(games));
      list.cursor = cursor;
    } catch (err) {
      console.error("Failed to load a genre:", err);
      list.failed = !before; // a later page failing just tries again on the next scroll
    }
    list.loading = false;
    this._updateGenre(id, before);
  }

  // like _updateMore: the new cards only, unless this is the first page
  _updateGenre(id, prevCount) {
    if (this.genre !== id || this.activeGame || this.activeTab !== "categories" || this.searchResults !== null || this._released) return;
    if (this.containerEl.style.display === "none") return; // show() draws it
    const list = this._genreLists.get(id);
    const grid = this.containerEl.querySelector(":scope > .browse-games-grid");
    const footer = this.containerEl.querySelector(":scope > .browse-pagination-footer");
    if (!prevCount || !grid || !footer) { this.render(); return; }
    for (const g of list.games.slice(prevCount)) grid.appendChild(this.buildGameCard(g));
    footer.replaceWith(this._genreFooter(id));
  }

  // ---- the most watched category, large, with who's live in it beside it ----
  buildFeatured(game) {
    const box = document.createElement("div");
    box.className = "browse-featured";
    const art = this.buildGameCard(game);
    art.classList.add("browse-featured-game");
    const row = document.createElement("div");
    row.className = "browse-featured-streams";
    box.append(art, row);
    const fill = (streams) => {
      const show = langFiltered(filterHidden(streams)).slice(0, 5);
      for (const s of show) row.appendChild(this.buildStreamCard(s));
      if (show.length) { fitFullRows(row); return; }
      // none to show (or they didn't load): an ordinary card, first in the grid
      const grid = box.nextElementSibling;
      if (!grid) return;
      box.remove();
      grid.prepend(this.buildGameCard(game));
    };
    const hit = this._featured.get(game.id);
    if (hit && Date.now() - hit.at < GENRE_FRESH_MS) { queueMicrotask(() => fill(hit.streams)); return box; }
    if (!this._featuredLoading) this._featuredLoading = new Map();
    let ask = this._featuredLoading.get(game.id);
    if (!ask) {
      ask = (async () => {
        const { streams } = JSON.parse(await feedInvoke("get_streams_for_game_page", { gameId: game.id, cursor: null, ...langArgs() }));
        const top = (streams || []).slice(0, 12);
        await this.hydrateAvatars(top);
        this._featured.set(game.id, { at: Date.now(), streams: top });
        return top;
      })().catch((err) => { console.error("Top category's streams:", err); return []; })
        .finally(() => this._featuredLoading.delete(game.id));
      this._featuredLoading.set(game.id, ask);
    }
    ask.then((streams) => { if (box.isConnected) fill(streams); });
    return box;
  }

  async runSearch() {
    const query = this.searchQuery.trim();
    if (!query) {
      this.searchResults = null;
      this._renderKeepingSearch();
      return;
    }
    try {
      this.searchResults = JSON.parse(await feedInvoke("search_categories", { query }));
    } catch (err) {
      console.error("Category search failed:", err);
      this.searchResults = [];
    }
    // render() re-derives from current state, so a quick clear-then-retype can't show results for a query no longer in the box
    if (this.searchQuery.trim() === query) this._renderKeepingSearch();
  }

  // the page drawn again under your typing: the cursor stays in the search box
  _renderKeepingSearch() {
    const old = document.activeElement;
    const typing = old?.classList.contains("browse-search-input") && this.containerEl.contains(old);
    const at = typing ? [old.selectionStart, old.selectionEnd] : null;
    this._drawBody();
    if (!typing || this.activeGame) return;
    const input = this.containerEl.querySelector(".browse-search-input");
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(...at);
  }


  render() {
    if (this.activeGame) {
      // openGame()/openPillCategory() manage their own rendering, nothing to do on a plain re-render while drilled in
      return;
    }

    this.containerEl.innerHTML = "";
    this.containerEl.appendChild(this.buildPageTitle());
    this.containerEl.appendChild(this.buildPillsRow());
    this._drawBody();
  }

  // a tab: what's under the title and the tiles changes, those stay (drawn again, their pictures blinked)
  _showTab(tab) {
    this.activeTab = tab;
    this.containerEl.scrollTop = 0;
    this._drawBody();
  }

  // empties it down to the tiles. false when they aren't on the page
  _clearBody() {
    const tiles = this.containerEl.querySelector(":scope > .browse-pills-row, :scope > .browse-tiles-row");
    while (tiles?.nextSibling) tiles.nextSibling.remove();
    return !!tiles;
  }

  _drawBody() {
    if (!this._clearBody()) { this.render(); return; }
    this.containerEl.appendChild(this.buildTabsRow());
    if (this.activeTab === "following") {
      this.containerEl.appendChild(this.followingTab.render());
      return;
    }
    this.containerEl.appendChild(this.buildControlsRow());

    if (this.activeTab === "live") {
      this.renderLiveChannelsGrid();
    } else {
      this.renderCategoriesGrid();
    }
  }

  renderLiveChannelsGrid() {
    let streams = this.topLiveStreams;
    if (this.sortMode === "viewers") {
      streams = [...streams].sort((a, b) => (b.viewer_count || 0) - (a.viewer_count || 0));
    }
    if (this._liveLoading) {
      const grid = document.createElement("div");
      grid.className = "home-grid browse-loading-grid";
      grid.setAttribute("aria-label", "Loading live channels");
      grid.innerHTML = '<div class="browse-loading-card"><i></i><b></b><b></b></div>'.repeat(18);
      this.containerEl.appendChild(grid);
      return;
    }
    if (this._liveFailed && !streams.length) {
      this.containerEl.appendChild(loadFailedNote(() => this.loadTopLiveStreams()));
      return;
    }
    if (langFiltered(streams).length === 0 && !this.loadingMoreLive) {
      const empty = document.createElement("div");
      empty.className = "home-section-title";
      empty.textContent = langArgs().languages ? "No live channels in your languages right now." : "No live channels right now.";
      this.containerEl.appendChild(empty);
      return;
    }
    const grid = document.createElement("div");
    grid.className = "home-grid";
    for (const s of langFiltered(filterHidden(streams))) {
      grid.appendChild(this.buildStreamCard(s));
    }
    this.containerEl.appendChild(grid);

    this.containerEl.appendChild(this._liveFooter());
  }

  renderCategoriesGrid() {
    // a non-empty search box replaces the grid with live results (server-side across the full catalog, not a client filter), like twitch.tv
    const usingSearch = this.searchResults !== null;
    const heading = document.createElement("div");
    heading.className = "home-section-title";
    const genre = !usingSearch && !isKick() ? GENRES.find(([, id]) => id === this.genre) : null;
    heading.textContent = usingSearch ? `Results for "${this.searchQuery.trim()}"` : genre ? genre[0] : "Categories";
    if (!usingSearch && !isKick()) this.containerEl.appendChild(this.buildGenresRow());
    this.containerEl.appendChild(heading);
    let list = null;
    if (genre) {
      list = this._genreLists.get(this.genre);
      // old enough to be out of order by now: from the top again
      if (list && !list.loading && Date.now() - list.at > GENRE_FRESH_MS) { this._genreLists.delete(this.genre); list = null; }
      if (!list) { this._loadGenre(this.genre); return; } // draws the page again, now and when it's here
      if (!list.games.length) {
        const note = document.createElement("div");
        note.className = "browse-genre-note";
        note.textContent = list.loading ? "Loading…" : list.failed ? "Couldn't load this genre. Pick it again to retry." : "No categories found.";
        if (list.failed) this._genreLists.delete(this.genre);
        this.containerEl.appendChild(note);
        return;
      }
    }

    let visible;
    if (usingSearch) {
      visible = this.searchResults;
    } else if (genre) {
      visible = list.games;
    } else if (this.sortMode === "viewers") {
      visible = [...this.games].sort((a, b) => {
        const av = this.categoryCounts.get(a.id)?.viewer_count || 0;
        const bv = this.categoryCounts.get(b.id)?.viewer_count || 0;
        return bv - av;
      });
    } else {
      visible = this.games;
    }

    if (visible.length === 0) {
      const empty = document.createElement("div");
      empty.className = "home-section-title";
      empty.textContent = "No categories found.";
      this.containerEl.appendChild(empty);
      return;
    }

    const featured = !usingSearch && !isAndroid && getSetting("browseFeatured") && visible.length > 1 ? visible[0] : null;
    if (featured) this.containerEl.appendChild(this.buildFeatured(featured));

    const grid = document.createElement("div");
    grid.className = "browse-games-grid";
    for (const game of featured ? visible.slice(1) : visible) {
      grid.appendChild(this.buildGameCard(game));
    }
    this.containerEl.appendChild(grid);

    if (genre) this.containerEl.appendChild(this._genreFooter(this.genre));
    else if (!usingSearch) this.containerEl.appendChild(this._gamesFooter());
  }

  // sorted by viewers, new cards land among the others: they only come when asked for, so nothing moves while you scroll
  _paused(scrolled) { return (scrolled || 0) >= SCROLL_PAGES || this.sortMode === "viewers"; }
  _liveFooter() {
    return this._buildPaginationFooter(this.hasMoreLive, this.loadingMoreLive, this.topLiveStreams.length,
      this._paused(this._liveScrolled) && (() => { this._liveScrolled = 0; this.loadMoreLiveStreams(); }));
  }
  _gamesFooter() {
    return this._buildPaginationFooter(this.hasMoreGames, this.loadingMoreGames, this.games.length,
      this._paused(this._gamesScrolled) && (() => { this._gamesScrolled = 0; this.loadMoreGames(); }));
  }
  _genreFooter(id) { // always most watched first, whatever Sort by says
    const list = this._genreLists.get(id);
    return this._buildPaginationFooter(!!list.cursor, list.loading, list.games.length,
      (list.scrolled || 0) >= SCROLL_PAGES && (() => { list.scrolled = 0; this._loadGenre(id); }));
  }

  // a spinner while loading, nothing while scrolling loads the next page, Show more (onMore) once that has paused,
  // a closing line at the end of the list
  _buildPaginationFooter(hasMore, isLoading, currentCount, onMore = null) {
    const footer = document.createElement("div");
    footer.className = "browse-pagination-footer";
    if (isLoading) {
      footer.innerHTML = '<span class="browse-pagination-spinner"></span> Loading more…';
    } else if (hasMore && onMore) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "browse-load-more-btn";
      btn.textContent = "Show more";
      btn.addEventListener("click", onMore);
      footer.appendChild(btn);
    } else if (!hasMore && currentCount > CATEGORIES_COLLAPSED_COUNT) {
      // only worth saying after enough scrolling to be a real confirmation, not noise under a short first page
      footer.textContent = "You've reached the end of the list.";
    }
    return footer;
  }

  buildGameCard(game) {
    const card = document.createElement("button");
    card.className = "browse-game-card";
    card.addEventListener("click", () => this.openGame(game));

    const art = document.createElement("img");
    art.className = "browse-game-art";
    art.loading = "lazy"; art.decoding = "async";
    if (game.box_art_url) sizeThumb(art, game.box_art_url, { tall: true }); else art.src = blankAvatarDataUri();
    art.alt = "";
    card.appendChild(art);

    const name = document.createElement("div");
    name.className = "browse-game-name";
    name.textContent = game.name;
    card.appendChild(name);

    // approximated count (get_category_viewer_counts), omitted rather than "0 viewers" for an
    // unmeasured category, which would read as "nobody's watching"
    // (a followed one carries its own)
    const viewerCount = game.viewer_count ?? this.categoryCounts.get(game.id)?.viewer_count ?? 0;
    if (viewerCount > 0) {
      const viewers = document.createElement("div");
      viewers.className = "browse-game-viewers";
      viewers.textContent = `${formatViewerCount(viewerCount)} viewers`;
      card.appendChild(viewers);
    }

    return card;
  }

  // mirrors home.js's buildGridCard for visual consistency across the two grids
  buildStreamCard(s) {
    const card = document.createElement("button");
    card.className = "home-grid-card";
    card.dataset.hypeId = s.user_id || "";
    card.addEventListener("click", () => this.onChannelSelect(s.user_login, s));
    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showHideChannelMenu(e.clientX, e.clientY, s.user_login, s.user_name || s.user_login, mvMenuItems(s.user_login));
    });

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "home-grid-thumb-wrap";

    const thumb = document.createElement("img");
    thumb.className = "home-grid-thumb";
    thumb.loading = "lazy"; thumb.decoding = "async";
    if (s.thumbnail_url) sizeThumb(thumb, s.thumbnail_url); else thumb.src = blankAvatarDataUri();
    thumb.alt = "";
    thumbWrap.appendChild(thumb);
    attachLivePreview(card, { host: thumbWrap, login: s.user_login, after: thumb }); // live video on hover
    attachMvAdd(thumbWrap, s.user_login);

    // hype trains are shown as a glow on the card (see hype-badges.js), no badge

    const liveBadge = document.createElement("span");
    liveBadge.className = "home-live-badge";
    liveBadge.textContent = "LIVE";
    thumbWrap.appendChild(liveBadge);

    if (streamHasDropsEnabled(s)) {
      const dropsBadge = document.createElement("span");
      dropsBadge.className = "home-drops-badge";
      dropsBadge.textContent = "Drops Enabled";
      thumbWrap.appendChild(dropsBadge);
    }

    const viewers = document.createElement("span");
    viewers.className = "home-grid-viewers";
    // and how long it's been live
    const upFor = liveForShort(s.started_at);
    viewers.textContent = `${formatViewerCount(s.viewer_count)} viewers${upFor ? ` · ${upFor}` : ""}`;
    thumbWrap.appendChild(viewers);

    card.appendChild(thumbWrap);

    const meta = document.createElement("div");
    meta.className = "home-grid-meta";

    const avatar = document.createElement("img");
    avatar.className = "home-grid-avatar";
    avatar.loading = "lazy"; avatar.decoding = "async";
    avatar.src = smallAvatar(this.avatars.get(s.user_id)) || blankAvatarDataUri();
    avatar.alt = "";
    meta.appendChild(avatar);

    const text = document.createElement("div");
    text.className = "home-grid-text";

    const title = document.createElement("div");
    title.className = "home-grid-title";
    title.textContent = s.title || "";
    title.title = s.title || "";
    text.appendChild(title);

    const name = document.createElement("div");
    name.className = "home-grid-name";
    name.textContent = s.user_name;
    text.appendChild(name);

    const game = document.createElement("div");
    game.className = "home-grid-game";
    game.textContent = s.game_name || "";
    text.appendChild(game);

    const tags = document.createElement("div");
    tags.className = "home-card-tags";
    for (const t of tagsWithoutDrops(s).slice(0, 3)) {
      const tag = document.createElement("span");
      tag.className = "home-card-tag";
      tag.textContent = t;
      tags.appendChild(tag);
    }
    text.appendChild(tags);

    meta.appendChild(text);
    card.appendChild(meta);

    return card;
  }
}

// first occurrence wins, keyed on game id. entries with no id pass through, better a rare double card than dropping distinct categories
function dedupeGamesById(list) {
  const seen = new Set();
  return list.filter((g) => {
    const id = g && g.id != null ? String(g.id) : "";
    if (!id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function blankAvatarDataUri() {
  return "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
}
