// Mentions: an "@ 3" pill in the chat header (beside AutoMod) counting the messages that mention you since you
// last opened the list, so a mention that scrolled away isn't missed. Clicking it
// opens a short list of this channel's mentions (who, what, how long ago); each one jumps to the message while
// it's still in chat, and the list keeps the text even after chat has trimmed the line away. With the chat
// panel collapsed, the count shows on the strip that opens it. Settings > Chat > Mentions button: always there
// (the default), only once someone mentions you, or hidden.
//
// every mention counts, whether or not you were looking at chat; the count clears when you open the list (or
// jump to one). mixed onto TwitchChat (see ../chat.js); _trackMention is called for each new line that
// mentions you.

import { getSetting, onSettingChange } from "../settings.js";
import { pushEscape } from "../escape-stack.js";
import { isAndroid } from "../mobile.js";

const MAX_MENTIONS = 50;

function ago(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`;
}

export const chatMentionsMixin = {
  _mentionsInit() {
    if (this._mentionsReady) return;
    this._mentionsReady = true;
    this._mentions = []; // { line, user, text, emotesTag, time, seen }
    // the button belongs to the main chat. MultiView's chat is a second TwitchChat with no such header: wired to
    // the same button, its mentions would show in the wrong place and a click would open two lists
    if (this.container?.closest?.("#multiview")) return;
    this._mentionPill = document.getElementById("mention-pill");
    this._mentionCount = document.getElementById("mention-pill-count");
    this._mentionStripCount = document.getElementById("chat-expand-mentions");
    this._mentionPill?.addEventListener("click", (e) => { e.stopPropagation(); this._toggleMentionList(); });
    onSettingChange((id) => { if (id === "mentionsButton") this._renderMentionPill(); });
    this._renderMentionPill();
  },

  _trackMention(line, user, text, emotesTag = null) {
    this._mentionsInit();
    // VOD chat replay: old messages, nothing to alert about
    if (this._isVodMode || this._vodReplayStop) return;
    const m = { line, user, text: String(text || ""), emotesTag, time: Date.now(), seen: false };
    this._mentions.push(m);
    if (this._mentions.length > MAX_MENTIONS) this._mentions.shift();
    this._renderMentionPill();
  },

  // a new channel: its mentions start from nothing
  _resetMentions() {
    if (!this._mentionsReady) return;
    this._mentions = [];
    this._closeMentionList();
    this._renderMentionPill();
  },

  _renderMentionPill() {
    if (!this._mentionPill) return;
    const unseen = this._mentions.filter((m) => !m.seen).length;
    this._onMentions?.(unseen); // the phone's ⋮ button (mobile.js)
    const mode = getSetting("mentionsButton");
    const on = mode !== "hidden";
    // "mentioned": shown once there's a mention in this channel. dim when there's nothing new either way
    const show = on && (mode !== "mentioned" || this._mentions.length > 0);
    this._mentionPill.style.display = show ? "" : "none";
    if (!show) this._closeMentionList();
    this._mentionPill.classList.toggle("has-unseen", unseen > 0);
    if (this._mentionCount) {
      this._mentionCount.textContent = unseen > 0 ? String(unseen) : "";
      this._mentionCount.classList.toggle("visible", unseen > 0);
    }
    this._mentionPill.title = unseen > 0 ? `${unseen} new mention${unseen === 1 ? "" : "s"}` : "Your mentions";
    if (this._mentionStripCount) {
      this._mentionStripCount.textContent = unseen > 0 ? (unseen > 99 ? "99+" : String(unseen)) : "";
      this._mentionStripCount.style.display = on && unseen > 0 ? "" : "none";
    }
  },

  // jump to a mention still in chat: chat pauses there (as scrolling up does) and the line flashes
  _jumpToMention(m) {
    if (!m.line.isConnected) return false;
    this.userScrolledUp = true;
    this._suppressNextScrollEvent = true;
    m.line.scrollIntoView({ block: "center" });
    this.updateJumpToLatestVisibility?.();
    m.line.classList.remove("reply-jump-flash");
    void m.line.offsetWidth; // restart the animation
    m.line.classList.add("reply-jump-flash");
    m.seen = true;
    this._renderMentionPill();
    return true;
  },

  _toggleMentionList() {
    if (this._mentionList) { this._closeMentionList(); return; }
    const list = document.createElement("div");
    list.className = "mention-list";
    list.setAttribute("role", "dialog");
    list.setAttribute("aria-label", "Your mentions");
    document.body.appendChild(list);
    this._mentionList = list;
    this._drawMentionList();
    // on a phone it's a sheet at the bottom (styles.css), opened from the chat's ⋮ menu
    if (!isAndroid) {
      const r = this._mentionPill.getBoundingClientRect();
      list.style.top = `${r.bottom + 6}px`;
      list.style.left = `${Math.max(8, Math.min(window.innerWidth - list.offsetWidth - 8, r.left))}px`;
    }
    this._mentionPill.classList.add("open");
    // opening the list shows them all
    for (const m of this._mentions) m.seen = true;
    this._renderMentionPill();
    this._mentionListEsc = pushEscape(() => this._closeMentionList());
    this._mentionListAway = (e) => { if (!list.contains(e.target) && !this._mentionPill.contains(e.target)) this._closeMentionList(); };
    setTimeout(() => document.addEventListener("mousedown", this._mentionListAway, true), 0);
  },

  // the list's contents: a header with Clear all, then the mentions newest first, each with an x to take it off
  // the list (the message itself stays in chat)
  _drawMentionList() {
    const list = this._mentionList;
    if (!list) return;
    list.replaceChildren();
    const head = document.createElement("div");
    head.className = "mention-list-head";
    const title = document.createElement("span");
    title.textContent = "Mentions";
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "mention-list-clear";
    clear.textContent = "Clear all";
    clear.title = "Remove every mention from this list (the messages stay in chat)";
    clear.addEventListener("click", () => this._clearMentions());
    head.append(title);
    if (this._mentions.length) head.append(clear);
    list.appendChild(head);
    if (!this._mentions.length) {
      const none = document.createElement("div");
      none.className = "mention-list-empty";
      none.textContent = "No mentions in this channel yet.";
      list.appendChild(none);
    }
    for (const m of [...this._mentions].reverse()) {
      const item = document.createElement("div");
      item.className = "mention-item" + (m.seen ? "" : " unseen");
      const open = document.createElement("button");
      open.type = "button";
      open.className = "mention-item-open";
      const top = document.createElement("div");
      top.className = "mention-item-top";
      const who = document.createElement("span");
      who.className = "mention-item-user";
      who.textContent = m.user;
      const when = document.createElement("span");
      when.className = "mention-item-time";
      when.textContent = ago(m.time);
      top.append(who, when);
      const body = document.createElement("div");
      body.className = "mention-item-text";
      // with its emotes, as chat shows it (and through the same filter). links are plain text here: the whole item
      // is a button that jumps to the message
      const content = this._filteredBody(m.text, m.emotesTag, m.user);
      body.append(content);
      for (const a of body.querySelectorAll("a, button")) a.replaceWith(a.textContent);
      open.append(top, body);
      const inChat = m.line.isConnected;
      open.title = inChat ? "Show it in chat" : "No longer in chat";
      if (!inChat) item.classList.add("gone");
      open.addEventListener("click", () => { if (this._jumpToMention(m)) this._closeMentionList(); });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "mention-item-del";
      del.title = "Remove from this list";
      del.setAttribute("aria-label", `Remove the mention from ${m.user}`);
      del.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
      del.addEventListener("click", (e) => { e.stopPropagation(); this._removeMention(m); });
      item.append(open, del);
      list.appendChild(item);
    }
  },

  // one mention off the list; the last one going closes the list
  _removeMention(m) {
    const i = this._mentions.indexOf(m);
    if (i >= 0) this._mentions.splice(i, 1);
    if (!this._mentions.length) { this._closeMentionList(); this._renderMentionPill(); return; }
    this._drawMentionList();
    this._renderMentionPill();
  },

  _clearMentions() {
    this._mentions = [];
    this._closeMentionList();
    this._renderMentionPill();
  },

  _closeMentionList() {
    if (!this._mentionList) return;
    this._mentionList.remove();
    this._mentionList = null;
    this._mentionPill?.classList.remove("open");
    this._mentionListEsc?.(); this._mentionListEsc = null;
    document.removeEventListener("mousedown", this._mentionListAway, true);
  },
};
