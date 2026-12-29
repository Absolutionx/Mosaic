// chat link handling: URL detection + the hover preview popup. mixed onto TwitchChat
// (see ../chat.js). hovering waits before fetching, since chat scrolls fast and firing on
// every mouseenter would be wasteful and flickery
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { normalizeUrl, LINK_PREVIEW_HOVER_DELAY_MS } from "./shared.js";
import { parseClipSlug, buildClipCard } from "./chat-clips.js";
import { getSetting } from "../settings.js";
import { isAndroid } from "../mobile.js";
import { pushEscape } from "../escape-stack.js";

// "off" | "known" | "all"; an older on/off value reads as on = well-known sites only
function previewMode() {
  const v = getSetting("linkPreviews");
  if (v === false || v === "off") return "off";
  return v === "all" ? "all" : "known";
}

export const chatLinkPreviewMixin = {
  // real href but intercept the click for openUrl(), target="_blank" does nothing in a Tauri webview
  _createChatLink(word) {
    const url = normalizeUrl(word);
    const a = document.createElement("a");
    a.href = url;
    a.textContent = word;
    a.className = "chat-link";
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.addEventListener("click", (e) => {
      e.preventDefault();
      // on a phone a tap shows the preview first (as a tap on an emote shows its card), with a button to open it
      if (isAndroid && previewMode() !== "off") { this._tapLinkPreview(a, url); return; }
      openUrl(url).catch((err) => {
        console.error("Failed to open chat link in browser:", err);
      });
    });
    // a phone has no hover (a tap fakes one just before the click): only the tap path above runs there
    if (!isAndroid) {
      a.addEventListener("mouseenter", () => this._scheduleLinkPreview(a, url));
      a.addEventListener("mouseleave", () => this._cancelLinkPreview());
    }
    // Twitch clip links become a clip card that plays in-app (chat-clips.js); `a` is its fallback
    const clipSlug = parseClipSlug(url);
    if (clipSlug && getSetting("clipCards")) return buildClipCard(clipSlug, a);
    return a;
  },

  // cancel any in-flight timer/request first, so moving across links only fetches the one settled on
  // the preview's data: cached, or fetched once (null when the page has nothing to show)
  async _loadLinkPreview(url) {
    const mode = previewMode();
    const cacheKey = `${mode}|${url}`;
    const cached = this._linkPreviewCache.get(cacheKey);
    if (cached !== undefined) return cached;
    let preview;
    try {
      // with "known", Rust refuses any other site: the card then just shows the address with its buttons
      preview = await invoke("fetch_link_preview", { url, anySite: mode === "all" });
    } catch (err) {
      console.error("Link preview fetch failed:", url, err);
      preview = null;
    }
    const hasContent = preview && (preview.title || preview.description || preview.image);
    this._linkPreviewCache.set(cacheKey, hasContent ? preview : null);
    if (this._linkPreviewCache.size > 300) this._linkPreviewCache.delete(this._linkPreviewCache.keys().next().value);
    return hasContent ? preview : null;
  },

  // ---- phone: tap a link for its preview ----
  // The card opens beside the link right away (the site and address while the preview loads), with Open link
  // and Copy. It follows the link as chat scrolls and closes on a tap elsewhere, on Android's back button, or
  // when the link scrolls out of chat
  _tapLinkPreview(linkEl, url) {
    this._closeTapPreview?.();
    const popup = this._linkPreviewPopup;
    const token = ++this._linkPreviewToken;
    let host = url;
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep the whole address */ }
    popup.classList.add("tap");

    const draw = (preview, loading) => {
      popup.innerHTML = "";
      if (preview?.image) {
        const img = document.createElement("img");
        img.className = "link-preview-image";
        img.src = preview.image;
        img.alt = "";
        img.addEventListener("error", () => img.remove());
        img.addEventListener("load", place);
        popup.appendChild(img);
      }
      const body = document.createElement("div");
      body.className = "link-preview-body";
      const add = (cls, text) => { const e = document.createElement("div"); e.className = cls; e.textContent = text; body.appendChild(e); };
      add("link-preview-site", preview?.site_name || host);
      if (preview?.title) add("link-preview-title", preview.title);
      if (preview?.description) add("link-preview-description", preview.description);
      add("link-preview-url", url);
      if (loading) add("link-preview-loading", "Loading preview…");
      popup.appendChild(body);
      const actions = document.createElement("div");
      actions.className = "link-preview-actions";
      const open = document.createElement("button");
      open.type = "button";
      open.className = "link-preview-btn primary";
      open.textContent = "Open link";
      open.addEventListener("click", () => {
        close();
        openUrl(url).catch((err) => console.error("Failed to open chat link in browser:", err));
      });
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "link-preview-btn";
      copy.textContent = "Copy";
      copy.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(url); copy.textContent = "Copied"; } catch { copy.textContent = "Couldn't copy"; }
      });
      actions.append(open, copy);
      popup.appendChild(actions);
      popup.style.display = "block";
      place();
    };

    // above the link, or below it when there's no room; inside the screen. closes once the link leaves chat
    function place() {
      if (!linkEl.isConnected) { close(); return; }
      const r = linkEl.getBoundingClientRect();
      const scroller = linkEl.closest(".chat-body, .multiview-chat-body, .thread-panel-body");
      if (scroller) {
        const b = scroller.getBoundingClientRect();
        if (r.bottom < b.top || r.top > b.bottom) { close(); return; }
      }
      const w = popup.offsetWidth, h = popup.offsetHeight;
      let top = r.top - h - 8;
      if (top < 8) top = r.bottom + 8;
      popup.style.top = `${Math.max(8, Math.min(window.innerHeight - h - 8, top))}px`;
      popup.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left))}px`;
    }
    const onScroll = () => place();
    // a tap anywhere but the card closes it (a tap on another link then opens that one's)
    const onDown = (e) => { if (!popup.contains(e.target)) close(); };
    let popEsc = null;
    const close = () => {
      if (this._closeTapPreview !== close) return;
      this._closeTapPreview = null;
      ++this._linkPreviewToken;
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", onScroll);
      popEsc?.();
      popEsc = null;
      popup.classList.remove("tap");
      this._hideLinkPreviewPopup();
    };
    this._closeTapPreview = close;
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", onScroll);
    // Escape and Android's back button close it (escape-stack.js)
    popEsc = pushEscape(close);

    const cached = this._linkPreviewCache.get(`${previewMode()}|${url}`);
    if (cached !== undefined) { draw(cached, false); return; }
    draw(null, true);
    this._loadLinkPreview(url).then((preview) => {
      if (token !== this._linkPreviewToken || this._closeTapPreview !== close) return; // closed or moved on
      draw(preview, false);
    });
  },

  _scheduleLinkPreview(linkEl, url) {
    const mode = previewMode(); // Settings > Chat > Link previews
    if (mode === "off") return;
    this._cancelLinkPreview();
    const myToken = ++this._linkPreviewToken;

    // per mode: a link refused under "known" may preview once "all" is chosen
    const cacheKey = `${mode}|${url}`;
    const cached = this._linkPreviewCache.get(cacheKey);
    if (cached !== undefined) {
      // respect the hover delay even on a cache hit, an instant popup reads as jumpy while skimming
      this._linkPreviewTimer = setTimeout(() => {
        if (myToken !== this._linkPreviewToken) return; // moved on already
        if (cached) this._showLinkPreviewPopup(linkEl, cached);
      }, LINK_PREVIEW_HOVER_DELAY_MS);
      return;
    }

    this._linkPreviewTimer = setTimeout(async () => {
      if (myToken !== this._linkPreviewToken) return; // moved on already
      let preview;
      try {
        // the site list lives in Rust (link_preview.rs), where the request is made: with "known", a link to any
        // other site is refused there and gets no popup
        preview = await invoke("fetch_link_preview", { url, anySite: mode === "all" });
      } catch (err) {
        console.error("Link preview fetch failed:", url, err);
        preview = null;
      }
      // nothing worth a popup, cache null so an empty/errored link isn't refetched on every hover
      const hasContent = preview && (preview.title || preview.description || preview.image);
      this._linkPreviewCache.set(cacheKey, hasContent ? preview : null);
      if (this._linkPreviewCache.size > 300) this._linkPreviewCache.delete(this._linkPreviewCache.keys().next().value);
      if (myToken !== this._linkPreviewToken) return; // moved on while fetching
      if (hasContent) this._showLinkPreviewPopup(linkEl, preview);
    }, LINK_PREVIEW_HOVER_DELAY_MS);
  },

  // called on mouseleave and at each new hover, so a stale timer can't pop it open after the cursor moved
  _cancelLinkPreview() {
    ++this._linkPreviewToken;
    if (this._linkPreviewTimer) {
      clearTimeout(this._linkPreviewTimer);
      this._linkPreviewTimer = null;
    }
    this._hideLinkPreviewPopup();
  },

  _showLinkPreviewPopup(linkEl, preview) {
    const popup = this._linkPreviewPopup;
    popup.innerHTML = "";

    if (preview.image) {
      const img = document.createElement("img");
      img.className = "link-preview-image";
      img.src = preview.image;
      img.alt = "";
      img.loading = "lazy";
      // if the image fails, drop just it rather than leaving a broken-image icon
      img.addEventListener("error", () => img.remove());
      popup.appendChild(img);
    }

    const body = document.createElement("div");
    body.className = "link-preview-body";

    if (preview.site_name) {
      const site = document.createElement("div");
      site.className = "link-preview-site";
      site.textContent = preview.site_name;
      body.appendChild(site);
    }
    if (preview.title) {
      const title = document.createElement("div");
      title.className = "link-preview-title";
      title.textContent = preview.title;
      body.appendChild(title);
    }
    if (preview.description) {
      const desc = document.createElement("div");
      desc.className = "link-preview-description";
      desc.textContent = preview.description;
      body.appendChild(desc);
    }
    popup.appendChild(body);

    popup.style.display = "block";
    this._positionLinkPreviewPopup(linkEl);
  },

  _hideLinkPreviewPopup() {
    this._linkPreviewPopup.style.display = "none";
  },

  // same fixed-from-a-rect approach as the emote popup, clamped so it can't run off the right edge
  _positionLinkPreviewPopup(linkEl) {
    const rect = linkEl.getBoundingClientRect();
    const popup = this._linkPreviewPopup;
    const popupWidth = popup.offsetWidth;
    const popupHeight = popup.offsetHeight;

    let left = rect.left;
    const maxLeft = window.innerWidth - popupWidth - 8;
    if (left > maxLeft) left = Math.max(8, maxLeft);

    popup.style.left = `${left}px`;
    // prefer above the link, fall back to below if there's no room (a link in the first lines)
    if (rect.top - popupHeight - 8 >= 0) {
      popup.style.top = `${rect.top - popupHeight - 8}px`;
    } else {
      popup.style.top = `${rect.bottom + 8}px`;
    }
  },

};
