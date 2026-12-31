// the emote picker: a composer button (#chat-emote-btn) opening a searchable grid of every
// available emote (Twitch/Kick global + 7TV/BTTV/FFZ) with a provider tab bar. mixed onto
// TwitchChat (see ../chat.js). reads this.sevenTvEmotes / this.twitchNativeEmotes fresh each
// render rather than snapshotting, since those maps change live and the picker is open briefly

import { isAndroid, haptic } from "../mobile.js";
// the Unicode emoji list (~50 KB) loads the first time the picker opens rather than with the app: most
// sessions never open it. it's a local file, so it's there within a frame; the open grid redraws when it is
let EMOJI_GROUPS = [];
let emojiLoad = null;
const loadEmoji = () => (emojiLoad ||= import("../emoji-data.js").then((m) => { EMOJI_GROUPS = m.EMOJI_GROUPS; }));

// one collator for sorting emote names: String#localeCompare made a fresh one for each of the thousands of
// comparisons a picker render does. same order
const nameCollator = new Intl.Collator();
// the grid is built in slices: the first fills the visible picker at once, the rest follow over the next few
// frames, so opening and typing a search never wait on thousands of buttons being built and laid out
const FIRST_SLICE = 200;
const NEXT_SLICE = 300;

// "All" plus one tab per source, per platform: the last tab is the platform's native global
// set (Twitch chat gets "Twitch", Kick "Kick"). order mirrors reach: channel emotes first,
// then the three providers, then native globals last
const EMOTE_PICKER_TABS_TWITCH = [
  { id: "all", label: "All" },
  { id: "channel", label: "Channel" },
  { id: "seventv", label: "7TV" },
  { id: "bttv", label: "BTTV" },
  { id: "ffz", label: "FFZ" },
  { id: "twitch", label: "Twitch" },
  { id: "emoji", label: "\uD83D\uDE00" },
];
const EMOTE_PICKER_TABS_KICK = [
  { id: "all", label: "All" },
  { id: "channel", label: "Channel" },
  { id: "seventv", label: "7TV" },
  { id: "bttv", label: "BTTV" },
  { id: "ffz", label: "FFZ" },
  { id: "kick", label: "Kick" },
  { id: "emoji", label: "\uD83D\uDE00" },
];

// section headers read better with more context than the tab labels ("7TV Global" vs "7TV")
const EMOTE_PICKER_SECTIONS = {
  channel: "Channel Emotes",
  seventv: "7TV Global",
  bttv: "BTTV Global",
  ffz: "FFZ Global",
  twitch: "Twitch Global",
  kick: "Kick Global",
  emoji: "Emoji",
};

// the emotes and emoji last picked here, newest first (Frosty's recent emotes), kept between sessions
const RECENT_KEY = "recentEmotes";
const RECENT_MAX = 24;
function readRecent() {
  try { const a = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(a) ? a.filter((x) => typeof x === "string") : []; } catch { return []; }
}
function rememberRecent(name) {
  if (!name) return;
  const list = [name, ...readRecent().filter((x) => x !== name)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* full or blocked: just not remembered */ }
}

function bucketForProvider(provider) {
  if (provider === "seventv-channel" || provider === "bttv-channel" ||
      provider === "ffz-channel" || provider === "kick-channel") return "channel";
  if (provider === "seventv-global") return "seventv";
  if (provider === "bttv-global") return "bttv";
  if (provider === "ffz-global") return "ffz";
  // Kick's Global + Emoji sets get their own shelf, like Twitch's native globals. folding them
  // into "channel" (the old way) bloated that bucket and stole the Kick tab slot
  if (provider === "kick-global") return "kick";
  return null;
}

export const chatEmotePickerMixin = {
  _initEmotePicker() {
    this.emoteBtn = this._emoteBtnEl;
    this._emotePickerMenu = this._emotePickerMenuEl;
    this._emotePickerTab = "all";
    this._emotePickerSearch = "";
    if (!this.emoteBtn || !this._emotePickerMenu) return; // absent in older markup, call sites guard on this.emoteBtn

    this.emoteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this._toggleEmotePicker();
    });

    // on mousedown so it fires before a composer click would re-focus
    document.addEventListener("mousedown", (e) => {
      if (!this._emotePickerMenu.classList.contains("open")) return;
      if (this._emotePickerMenu.contains(e.target)) return;
      if (this.emoteBtn.contains(e.target)) return;
      this._closeEmotePicker();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this._emotePickerMenu.classList.contains("open")) {
        this._closeEmotePicker();
      }
    });

    // keep it pinned above the composer on resize, like the other flyouts
    window.addEventListener("resize", () => this._repositionEmotePicker());
  },

  _toggleEmotePicker() {
    if (this._emotePickerMenu.classList.contains("open")) this._closeEmotePicker();
    else this._openEmotePicker();
  },

  _openEmotePicker() {
    if (!this.emoteBtn || this.emoteBtn.disabled) return;
    // only one flyout above the composer at a time, close any open autocomplete first
    this._hideEmotePopup();
    this._emotePickerMenu.classList.add("open");
    this.emoteBtn.classList.add("open");
    this._renderEmotePicker();
    this._repositionEmotePicker();
  },

  _closeEmotePicker() {
    this._emotePickerMenu?.classList.remove("open");
    this.emoteBtn?.classList.remove("open");
    // opening builds it anew anyway: don't hold thousands of emotes meanwhile
    this._emotePickerTabsRO?.disconnect();
    this._emotePickerMenu?.replaceChildren();
  },

  _repositionEmotePicker() {
    const menu = this._emotePickerMenu;
    if (!menu || !this.inputEl || !menu.classList.contains("open")) return;
    // anchor to the whole input row, not just the textarea, so it matches the composer width and Send's right edge
    const rect = (this.inputEl.closest(".chat-input-row, .multiview-chat-input-row") || this.inputEl).getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) { this._closeEmotePicker(); return; }
    const menuHeight = menu.offsetHeight || 360;
    menu.style.left = rect.left + "px";
    menu.style.width = rect.width + "px";
    // prefer above the composer; if the window's too short, pin near the top instead of drifting off-screen
    const top = rect.top - menuHeight - 6;
    menu.style.top = (top >= 6 ? top : 6) + "px";
  },

  _collectEmotePickerBuckets() {
    const term = this._emotePickerSearch.trim().toLowerCase();
    const buckets = { channel: [], seventv: [], bttv: [], ffz: [], twitch: [], kick: [] };
    for (const [name, entry] of this.sevenTvEmotes) {
      if (term && !name.toLowerCase().includes(term)) continue;
      const bucket = bucketForProvider(entry.provider);
      if (bucket) buckets[bucket].push({ name, url: entry.url });
    }
    // Twitch native globals belong only in a Twitch chat's picker, but the map persists across a
    // platform swap (loaded once at startup), so gate on the session
    if (!this._isKickChat) {
      for (const [name, entry] of this.twitchNativeEmotes) {
        if (term && !name.toLowerCase().includes(term)) continue;
        buckets.twitch.push({ name, url: entry.url });
      }
    }
    for (const key of Object.keys(buckets)) {
      buckets[key].sort((a, b) => nameCollator.compare(a.name, b.name));
    }
    return buckets;
  },

  // cheap enough on open + every tab switch that a targeted diff isn't worth it
  _renderEmotePicker() {
    const menu = this._emotePickerMenu;
    menu.innerHTML = "";

    const gridWrap = document.createElement("div");
    gridWrap.className = "emote-picker-grid-wrap";
    // one click listener for every emote and emoji button (each carries what it inserts)
    gridWrap.addEventListener("click", (e) => {
      const item = e.target instanceof Element ? e.target.closest(".emote-picker-item") : null;
      if (item && gridWrap.contains(item) && item.dataset.insert != null) {
        this._insertEmoteAtCursor(item.dataset.insert);
        // you can see it land in the chat box; the button pops and (on a phone) a light buzz says it took
        item.classList.remove("emote-picked");
        void item.offsetWidth;
        item.classList.add("emote-picked");
        haptic("tick");
      }
    });

    const tabs = document.createElement("div");
    tabs.className = "emote-picker-tabs";
    const tabList = this._isKickChat ? EMOTE_PICKER_TABS_KICK : EMOTE_PICKER_TABS_TWITCH;
    // the remembered tab can belong to the other platform's bar (used on Twitch, flipped, reopened
    // on Kick), so snap back to All if its button is gone
    if (!tabList.some((t) => t.id === this._emotePickerTab)) {
      this._emotePickerTab = "all";
    }
    for (const tab of tabList) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "emote-picker-tab" + (this._emotePickerTab === tab.id ? " active" : "");
      btn.textContent = tab.label;
      btn.title = tab.id === "all" ? "All emotes" : EMOTE_PICKER_SECTIONS[tab.id];
      btn.addEventListener("click", () => {
        this._emotePickerTab = tab.id;
        tabs.querySelectorAll(".emote-picker-tab").forEach(el => el.classList.remove("active"));
        btn.classList.add("active");
        this._renderEmoteGrid(gridWrap);
      });
      tabs.appendChild(btn);
    }

    // when the chat is too narrow for every tab (small MultiView tiles), the row scrolls sideways: a normal
    // mouse wheel scrolls it too (its scrollbar is hidden), and the chosen tab is kept in view
    tabs.addEventListener("wheel", (e) => {
      if (tabs.scrollWidth <= tabs.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      tabs.scrollLeft += e.deltaY;
    }, { passive: false });
    const markEdges = () => {
      const max = tabs.scrollWidth - tabs.clientWidth;
      tabs.classList.toggle("more-left", max > 1 && tabs.scrollLeft > 1);
      tabs.classList.toggle("more-right", max > 1 && tabs.scrollLeft < max - 1);
    };
    tabs.addEventListener("scroll", markEdges, { passive: true });
    this._emotePickerTabsRO?.disconnect();
    if (typeof ResizeObserver === "function") {
      this._emotePickerTabsRO = new ResizeObserver(markEdges);
      this._emotePickerTabsRO.observe(tabs);
    }
    requestAnimationFrame(() => {
      tabs.querySelector(".emote-picker-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
      markEdges();
    });

    const searchWrap = document.createElement("div");
    searchWrap.className = "emote-picker-search-wrap";
    const search = document.createElement("input");
    search.type = "text";
    search.className = "emote-picker-search-input";
    search.placeholder = "Search emotes…";
    search.value = this._emotePickerSearch;
    search.autocomplete = "off";
    search.spellcheck = false;
    search.addEventListener("input", () => {
      this._emotePickerSearch = search.value;
      this._renderEmoteGrid(gridWrap);
    });
    // a sibling input, not the composer: Enter mustn't send the message, and other keys stay local
    // instead of hitting the composer's history/autocomplete
    search.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { this._closeEmotePicker(); return; }
      e.stopPropagation();
    });
    searchWrap.appendChild(search);

    menu.appendChild(gridWrap);
    menu.appendChild(tabs);
    menu.appendChild(searchWrap);

    this._renderEmoteGrid(gridWrap);
    // a phone's keyboard would cover the picker, the chat box and the stream: it comes up only when you tap Search
    if (!isAndroid) search.focus();
  },

  _renderEmoteGrid(scroller) {
    const token = (this._emoteGridToken = (this._emoteGridToken || 0) + 1); // a newer render cancels pending slices
    // everything goes in a fresh inner box that replaces the old one in a single step: removing thousands of
    // buttons one by one (the old innerHTML = "") was most of the cost of each search keystroke
    const gridWrap = document.createElement("div");
    const old = scroller.firstElementChild;
    if (old) scroller.replaceChild(gridWrap, old); else scroller.appendChild(gridWrap);
    const q = this._emotePickerSearch.trim().toLowerCase();
    if (!EMOJI_GROUPS.length) {
      loadEmoji().then(() => {
        if (gridWrap.isConnected && this._emotePickerMenu?.classList.contains("open")) this._renderEmoteGrid(scroller);
      }).catch(() => {});
    }

    // dedicated emoji tab: standard Unicode emoji grouped by category
    if (this._emotePickerTab === "emoji") {
      this._renderEmojiSections(gridWrap, q);
      return;
    }

    // "Recently used" first on All (not while searching): the ones this channel still has, emoji always
    if (this._emotePickerTab === "all" && !q) {
      const recent = [];
      for (const name of readRecent()) {
        const e = this.sevenTvEmotes.get(name) || (!this._isKickChat ? this.twitchNativeEmotes.get(name) : null);
        if (e?.url) recent.push({ name, url: e.url });
        else if (!/[A-Za-z0-9]/.test(name)) recent.push({ name, emoji: true });
      }
      if (recent.length) {
        const section = document.createElement("div");
        section.className = "emote-picker-section emote-picker-recent";
        const title = document.createElement("div");
        title.className = "emote-picker-section-title";
        title.textContent = "Recently used";
        const grid = document.createElement("div");
        grid.className = "emote-picker-grid";
        for (const r of recent) {
          const item = document.createElement("button");
          item.type = "button";
          item.className = "emote-picker-item" + (r.emoji ? " emote-picker-emoji-item" : "");
          item.title = r.name;
          item.dataset.insert = r.name;
          if (r.emoji) item.textContent = r.name;
          else {
            const img = document.createElement("img");
            img.decoding = "async";
            img.src = r.url;
            img.alt = r.name;
            item.appendChild(img);
          }
          grid.appendChild(item);
        }
        section.append(title, grid);
        gridWrap.appendChild(section);
      }
    }

    const buckets = this._collectEmotePickerBuckets();
    const order = this._emotePickerTab === "all"
      ? (this._isKickChat
          ? ["channel", "seventv", "bttv", "ffz", "kick"]
          : ["channel", "seventv", "bttv", "ffz", "twitch"])
      : [this._emotePickerTab];
    const sections = order
      .map(id => [id, buckets[id]])
      .filter(([, rows]) => rows.length > 0);

    // when searching from "All", also surface matching Unicode emoji so search finds everything
    const emojiMatches = (this._emotePickerTab === "all" && q) ? this._emojiMatches(q) : [];

    if (sections.length === 0 && emojiMatches.length === 0) {
      const empty = document.createElement("div");
      empty.className = "emote-picker-empty";
      empty.textContent = this._emotePickerSearch.trim()
        ? "No emotes match your search."
        : "No emotes loaded for this channel yet.";
      gridWrap.appendChild(empty);
      return;
    }

    // sections and their headers (with full counts) go in right away; the buttons fill in slice by slice
    const pending = [];
    for (const [id, rows] of sections) {
      const section = document.createElement("div");
      section.className = "emote-picker-section";

      const title = document.createElement("div");
      title.className = "emote-picker-section-title";
      title.textContent = `${EMOTE_PICKER_SECTIONS[id]} · ${rows.length}`;
      section.appendChild(title);

      const grid = document.createElement("div");
      grid.className = "emote-picker-grid";
      section.appendChild(grid);
      gridWrap.appendChild(section);
      pending.push({ grid, rows, i: 0 });
    }
    const emojiSection = emojiMatches.length ? this._makeEmojiSection("Emoji", emojiMatches) : null;
    if (emojiSection) gridWrap.appendChild(emojiSection);

    const fill = (budget) => {
      while (budget > 0 && pending.length) {
        const p = pending[0];
        const frag = document.createDocumentFragment();
        const end = Math.min(p.rows.length, p.i + budget);
        for (; p.i < end; p.i++) {
          const { name, url } = p.rows[p.i];
          const item = document.createElement("button");
          item.type = "button";
          item.className = "emote-picker-item";
          item.title = name;
          item.dataset.insert = name;
          const img = document.createElement("img");
          img.loading = "lazy";
          img.decoding = "async";
          img.src = url;
          img.alt = name;
          item.appendChild(img);
          frag.appendChild(item);
          budget--;
        }
        p.grid.appendChild(frag);
        if (p.i >= p.rows.length) pending.shift();
      }
    };
    fill(FIRST_SLICE);
    const more = () => {
      if (token !== this._emoteGridToken || !gridWrap.isConnected || !pending.length) return;
      fill(NEXT_SLICE);
      if (pending.length) requestAnimationFrame(more);
    };
    if (pending.length) requestAnimationFrame(more);
  },

  _renderEmojiSections(gridWrap, q) {
    let any = false;
    for (const g of EMOJI_GROUPS) {
      const list = q ? g.emojis.filter(([, name]) => name.toLowerCase().includes(q)) : g.emojis;
      if (!list.length) continue;
      any = true;
      gridWrap.appendChild(this._makeEmojiSection(g.name, list));
    }
    if (!any && EMOJI_GROUPS.length) { // still loading: the grid redraws in a moment
      const empty = document.createElement("div");
      empty.className = "emote-picker-empty";
      empty.textContent = "No emoji match your search.";
      gridWrap.appendChild(empty);
    }
  },

  _makeEmojiSection(title, list) {
    const section = document.createElement("div");
    section.className = "emote-picker-section";
    const t = document.createElement("div");
    t.className = "emote-picker-section-title";
    t.textContent = `${title} · ${list.length}`;
    section.appendChild(t);
    const grid = document.createElement("div");
    grid.className = "emote-picker-grid emote-picker-grid-emoji";
    for (const [emoji, name] of list) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "emote-picker-item emote-picker-emoji-item";
      item.title = name;
      item.textContent = emoji;
      item.dataset.insert = emoji;
      grid.appendChild(item);
    }
    section.appendChild(grid);
    return section;
  },

  _emojiMatches(q) {
    const out = [];
    for (const g of EMOJI_GROUPS) {
      for (const e of g.emojis) {
        if (e[1].toLowerCase().includes(q)) {
          out.push(e);
          if (out.length >= 60) return out;
        }
      }
    }
    return out;
  },

  // pad with spaces only where needed. distinct from _commitEmoteByName (chat-emotes.js), which
  // REPLACES the partial word being autocompleted
  _insertEmoteAtCursor(name) {
    const input = this.inputEl;
    if (!input) return;
    rememberRecent(name);
    const val = input.value;
    const pos = input.selectionStart ?? val.length;
    const needsLeadingSpace = pos > 0 && val[pos - 1] !== " ";
    const needsTrailingSpace = pos >= val.length || val[pos] !== " ";
    const insertText = (needsLeadingSpace ? " " : "") + name + (needsTrailingSpace ? " " : "");
    input.value = val.slice(0, pos) + insertText + val.slice(pos);
    const newPos = pos + insertText.length;
    input.setSelectionRange(newPos, newPos);
    // fires the input listener (chat.js) that toggles .has-text and drives Send, a plain assignment doesn't dispatch it
    input.dispatchEvent(new Event("input", { bubbles: true }));
    this._autosizeChatInput();
    // on a phone the picker stands in for the keyboard: focusing the box would bring the keyboard back over it
    if (!isAndroid) input.focus();
  },
};
