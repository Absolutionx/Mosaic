// Drops hub: everything about Twitch Drops in one place.
//   In progress: campaigns you're earning (inventory), each drop's progress, time left, Claim. The campaign
//   the stream you're watching is earning comes first; ended campaigns are left out unless a reward is
//   still waiting to be claimed.
//   Available: every drop campaign on Twitch right now, with "Find streams" (opens the game in Browse) and
//   "Link game account" when the game account isn't connected yet.
// Both need the linked account (pin-auth.js). If Twitch rejects the "all campaigns" query,
// the hub says so and still shows your in-progress drops.

import { invoke } from "@tauri-apps/api/core";
import { pushEscape } from "./escape-stack.js";
import { isAndroid } from "./mobile.js";
import { openPinAuthModal } from "./pin-auth.js";
import { signedIn, logIn } from "./auth.js";

let viewEl = null, popEscape = null, opts = {};
let scanObserver = null; // the paged Available list's "load more" watcher
// the last load, kept so the search box can re-filter without asking Twitch again
let data = null, query = "";
// the last In progress list Twitch gave this run: a Refresh that fails keeps showing it rather than emptying
let lastInventory = null;
let loading = false; // a load is running: Refresh waits (Twitch answered overlapping ones with "service error")
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export function fmtLeft(minutes) {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}
// "ends in 3 days", "ends today", "ended"
export function fmtEnds(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const ms = t - now;
  if (ms <= 0) return "Ended";
  const h = ms / 3600000;
  if (h < 1) return "Ends within the hour";
  if (h < 24) return `Ends in ${Math.round(h)}h`;
  const d = Math.round(h / 24);
  return `Ends in ${d} day${d === 1 ? "" : "s"}`;
}
export const boxArt = (url) => (url || "").replace("{width}", "104").replace("{height}", "139").replace(/-\d+x\d+\./, "-104x139.");

// main.js supplies these once; openDropsHub() from anywhere (palette, Points & Drops) then works the same
let configured = {};
export function configureDropsHub(o) { configured = { ...configured, ...o }; }

// o: { openCategory({ id, name }), openUrl(url) }
export function openDropsHub(o = {}) {
  opts = { ...configured, ...o };
  closeDropsHub();
  data = null; query = "";
  const backdrop = el("div", "hub-backdrop");
  const panel = el("div", "hub-panel drops-panel");
  backdrop.appendChild(panel);
  const head = el("div", "hub-head");
  head.appendChild(el("div", "hub-title", "Drops"));
  const search = el("label", "hub-search");
  search.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
  const input = el("input");
  input.type = "text"; input.placeholder = "Search games and rewards"; input.spellcheck = false;
  input.setAttribute("aria-label", "Search drops");
  input.value = query;
  search.appendChild(input);
  const refresh = el("button", "hub-refresh", "Refresh");
  refresh.type = "button";
  const close = el("button", "hub-close");
  close.type = "button"; close.title = "Close (Esc)";
  close.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  close.addEventListener("click", closeDropsHub);
  head.append(search, el("div", "hub-spacer"), refresh, close);
  const body = el("div", "hub-body");
  panel.append(head, body);
  input.addEventListener("input", () => { query = input.value; if (data) render(body); });
  refresh.addEventListener("click", () => { if (!loading) load(body); });
  backdrop.addEventListener("mousedown", (e) => { if (e.target === backdrop) closeDropsHub(); });
  document.body.appendChild(backdrop);
  viewEl = backdrop;
  popEscape = pushEscape(closeDropsHub);
  load(body);
}

export function closeDropsHub() {
  scanObserver?.disconnect();
  scanObserver = null;
  viewEl?.remove();
  viewEl = null;
  popEscape?.();
  popEscape = null;
}

async function load(body) {
  loading = true;
  const btn = viewEl?.querySelector(".hub-refresh");
  if (btn) btn.disabled = true;
  try { await loadNow(body); } finally {
    loading = false;
    if (btn) btn.disabled = false;
  }
}

// your inventory, asked once more after a moment if Twitch errors (it does now and then: "service error")
async function inventoryWithRetry() {
  try { return await invoke("get_drops_inventory"); } catch {
    await new Promise((r) => setTimeout(r, 1500));
    return invoke("get_drops_inventory");
  }
}

async function loadNow(body) {
  body.replaceChildren(el("div", "hub-empty", "Loading drops…"));
  const connected = await invoke("twitch_device_connected").catch(() => false);
  if (!connected) {
    const out = !signedIn();
    const note = el("div", "hub-empty", out ? "Log in to see and earn drops." : "Link your Twitch account to see and earn drops.");
    const link = el("button", "hub-btn hub-link", out ? "Log in with Twitch" : "Link account");
    link.type = "button";
    link.addEventListener("click", () => {
      if (out) { closeDropsHub(); logIn(); }
      else openPinAuthModal(() => { if (viewEl && body.isConnected) load(body); });
    });
    note.append(link);
    body.replaceChildren(note);
    return;
  }
  const allP = invoke("get_drop_campaigns");
  // answered later (allSettled below); without this its "unavailable" (the paged list) lands first and the
  // webview logs it as an uncaught rejection, as it would if the hub closes before then
  allP.catch(() => {});
  const [inv, watching] = await Promise.allSettled([inventoryWithRetry(), invoke("heartbeat_watching")]);
  if (!viewEl || !body.isConnected) return;
  const invOk = inv.status === "fulfilled" && Array.isArray(inv.value);
  if (invOk) lastInventory = inv.value;
  const d = data = {
    inProgress: invOk ? inv.value : (lastInventory || []),
    invError: inv.status === "rejected" ? inv.reason : null,
    invStale: !invOk && !!lastInventory,
    campaigns: null, allError: null, allPending: true,
    // paged: Twitch didn't share its list, so it's built a batch at a time as you scroll (drop_campaigns_more)
    paged: false, scanDone: false, scanLoading: false, scanError: null,
    watching: watching.status === "fulfilled" ? watching.value : null,
  };
  render(body);
  const [all] = await Promise.allSettled([allP]);
  // a newer load (Refresh) or a closed hub: drop this answer
  if (data !== d || !viewEl || !body.isConnected) return;
  d.allPending = false;
  if (all.status === "fulfilled") d.campaigns = Array.isArray(all.value) ? all.value : null;
  else if (String(all.reason) === "unavailable") { d.paged = true; d.campaigns = []; }
  else d.allError = all.reason;
  refreshAvailable(body);
  if (d.paged) loadMore(body, true);
}

// the next batch of the paged list (helix.rs drop_campaigns_more); reset on open resumes a recent scan
async function loadMore(body, reset = false) {
  const d = data;
  if (!d?.paged || d.scanLoading || d.scanDone || d.scanError) return;
  d.scanLoading = true;
  refreshAvailable(body);
  let r = null, err = null;
  try { r = await invoke("drop_campaigns_more", { reset }); } catch (e) { err = e; }
  if (data !== d || !viewEl || !body.isConnected) return;
  d.scanLoading = false;
  if (err) {
    // nothing found yet: the whole list failed; otherwise keep what's shown and say the rest didn't load
    if (!d.campaigns.length) { d.paged = false; d.allError = "unavailable"; } else d.scanError = err;
  } else if (r?.busy) {
    // another batch is still running (e.g. from before a Refresh): try again shortly, but not forever
    d.busyTries = (d.busyTries || 0) + 1;
    if (d.busyTries <= 30) { setTimeout(() => loadMore(body, reset), 1000); return; }
    if (!d.campaigns.length) { d.paged = false; d.allError = "unavailable"; } else d.scanError = "Twitch is taking too long";
  } else {
    const seen = new Set(d.campaigns.map((c) => c.id));
    d.campaigns.push(...(r?.campaigns || []).filter((c) => !seen.has(c.id)));
    d.scanDone = !!r?.done;
  }
  refreshAvailable(body);
}

// redraw only the Available part, so the page doesn't jump while you're reading your drops
function refreshAvailable(body) {
  const avail = body.querySelector(".drops-available");
  if (avail) fillAvailable(avail, words());
  else render(body);
}

// lower-cased words of the search box; a campaign matches when every word appears in its game, its name or
// one of its rewards
const words = () => query.toLowerCase().split(/\s+/).filter(Boolean);
const matches = (texts, ws) => {
  if (!ws.length) return true;
  const hay = texts.filter(Boolean).join(" ").toLowerCase();
  return ws.every((w) => hay.includes(w));
};
const ended = (c, now) => { const t = Date.parse(c.end || ""); return Number.isFinite(t) && t <= now; };

function render(body) {
  const { inProgress, invError, invStale, watching } = data;
  const ws = words(), now = Date.now();
  body.replaceChildren();
  renderInProgress(body, inProgress, invStale ? null : invError, watching, ws, now, invStale);
  const avail = el("div", "drops-available");
  body.appendChild(avail);
  fillAvailable(avail, ws);
}

function fillAvailable(avail, ws) {
  const { inProgress, campaigns, allError, allPending, paged, scanDone, scanLoading, scanError } = data;
  scanObserver?.disconnect();
  avail.replaceChildren();
  if (allPending) {
    avail.append(el("div", "hub-section", "Available on Twitch"), el("div", "hub-note", "Looking for drop campaigns on Twitch…"));
    return;
  }
  // one card per campaign: Twitch can run the same campaign under two ids (one per region), so game + name
  // count as the same campaign too, and one you're already earning isn't offered again
  const key = (game, name) => `${String(game || "").toLowerCase()}\u001f${String(name || "").trim().toLowerCase()}`;
  const seen = new Set(inProgress.flatMap((c) => [c.id, key(c.game, c.campaign)]));
  const shown = campaigns ? campaigns.filter((c) => {
    const k = key(c.game, c.name);
    if (seen.has(c.id) || seen.has(k)) return false;
    seen.add(c.id); seen.add(k);
    return true;
  }) : null;
  renderAvailable(avail, shown, allError, ws, paged && !scanDone);
  if (!paged || scanDone) return;
  if (scanError) { avail.appendChild(el("div", "hub-note error", `Couldn't load more campaigns (${String(scanError)}).`)); return; }
  // scrolling this into view loads the next batch, like Browse
  const more = el("div", "hub-note", scanLoading ? "Finding more campaigns…" : "Scroll for more");
  avail.appendChild(more);
  if (!scanLoading) {
    const body = avail.parentElement;
    scanObserver = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { scanObserver?.disconnect(); loadMore(body); }
    }, { root: body, rootMargin: "300px" });
    scanObserver.observe(more);
  }
}

// the campaign the stream on screen is earning: same game, still running, with a reward left to earn
function isEarning(c, watching, now) {
  if (!watching?.playing || ended(c, now)) return false;
  const sameGame = (watching.game_id && c.game_id && watching.game_id === c.game_id)
    || (watching.game_name && c.game && watching.game_name.toLowerCase() === c.game.toLowerCase());
  return !!sameGame && (c.drops || []).some((d) => !d.claimed && !d.claimable);
}

function renderInProgress(body, all, error, watching, ws, now, stale = false) {
  body.appendChild(el("div", "hub-section", "In progress"));
  // Twitch's own error text ("Inventory GQL errors: [...]") is for the log, not the page
  if (error) {
    console.warn("[drops] inventory failed:", error);
    body.appendChild(el("div", "hub-note error", "Couldn't load your drops from Twitch right now. Try Refresh in a minute."));
    return;
  }
  if (stale) body.appendChild(el("div", "hub-note", "Twitch didn't answer just now, so this is your progress from the last refresh."));
  // an ended campaign stays only while one of its rewards is still waiting to be claimed
  const live = all.filter((c) => !ended(c, now) || (c.drops || []).some((d) => d.claimable && !d.claimed));
  if (!live.length) { body.appendChild(el("div", "hub-note", "You aren't earning any drops right now. Watch a stream with drops enabled to start.")); return; }
  const campaigns = live
    .filter((c) => matches([c.game, c.campaign, ...(c.drops || []).map((d) => d.name)], ws))
    .map((c) => ({ c, earning: isEarning(c, watching, now) }))
    .sort((a, b) => (b.earning - a.earning) || ((Date.parse(a.c.end) || Infinity) - (Date.parse(b.c.end) || Infinity)))
    ;
  if (!campaigns.length) { body.appendChild(el("div", "hub-note", `None of your drops match "${query.trim()}".`)); return; }
  for (const { c, earning } of campaigns) {
    const card = el("div", "drops-campaign" + (earning ? " earning" : ""));
    const art = el("img", "drops-art"); art.alt = ""; art.loading = "lazy";
    if (c.box_art) art.src = boxArt(c.box_art);
    const main = el("div", "drops-main");
    const title = el("div", "drops-game", c.game || "Drops");
    const sub = el("div", "drops-campaign-name", [c.campaign, fmtEnds(c.end)].filter(Boolean).join(" · "));
    if (earning) title.appendChild(el("span", "drops-earning", watching.login ? `Earning now · ${watching.login}` : "Earning now"));
    main.append(title, sub);
    // most rewards only reach you with the game account linked; Twitch says when it isn't
    const unlinked = c.connected === false;
    if (unlinked) {
      const note = el("div", "drops-unlinked-note", `Your ${c.game || "game"} account isn't linked, so these rewards can't be claimed yet.`);
      if (c.link_url) {
        const link = el("button", "hub-btn drops-link-btn", "Link game account");
        link.type = "button";
        link.addEventListener("click", () => opts.openUrl?.(c.link_url));
        note.appendChild(link);
      }
      main.appendChild(note);
    }
    for (const d of c.drops || []) {
      const row = el("div", "drops-reward" + (d.claimed ? " claimed" : ""));
      const img = el("img", "drops-reward-img"); img.alt = ""; img.loading = "lazy";
      if (d.image) img.src = d.image;
      const info = el("div", "drops-reward-info");
      info.appendChild(el("div", "drops-reward-name", d.name || "Reward"));
      const pct = d.required ? Math.min(100, (d.current / d.required) * 100) : 0;
      const bar = el("div", "drops-bar");
      const fill = el("span"); fill.style.width = `${d.claimed || d.claimable ? 100 : pct}%`;
      bar.appendChild(fill);
      info.appendChild(bar);
      const status = d.claimed ? "Claimed"
        : d.claimable ? "Ready to claim"
        : `${fmtLeft(d.required - d.current)} left · ${fmtLeft(d.current)} of ${fmtLeft(d.required)}`;
      info.appendChild(el("div", "drops-reward-status", status));
      row.append(img, info);
      if (d.claimable && !d.claimed) {
        const claim = el("button", "hub-btn", "Claim");
        claim.type = "button";
        const statusEl = row.querySelector(".drops-reward-status");
        const fail = (text) => {
          claim.disabled = false; claim.textContent = "Claim";
          statusEl.textContent = text;
          statusEl.classList.add("error");
        };
        claim.addEventListener("click", async () => {
          const game = c.game || "game";
          // not linked: Twitch can't hand the reward over, so say so instead of pressing on
          if (unlinked) { fail(`Link your ${game} account first, then claim.`); return; }
          claim.disabled = true; claim.textContent = "Claiming…";
          statusEl.classList.remove("error");
          try {
            await invoke("claim_drop", { dropInstanceId: d.drop_instance_id });
            // Twitch's yes isn't proof: only "claimed" once your inventory says so (it answers yes and then
            // keeps the reward waiting when, for one, the game account isn't linked)
            let still = false;
            try {
              const inv = await invoke("get_drops_inventory");
              still = (inv || []).some((ic) => (ic.drops || []).some((x) => x.drop_instance_id === d.drop_instance_id && x.claimable && !x.claimed));
            } catch { /* couldn't check: go by Twitch's answer */ }
            if (still) { fail(`Twitch didn't hand this over. Linking your ${game} account usually fixes it.`); return; }
            d.claimed = true; d.claimable = false;
            row.classList.add("claimed");
            statusEl.textContent = "Claimed";
            claim.remove();
          } catch (e) {
            fail(`Couldn't claim: ${String(e).replace(/^Error:\s*/, "")}`);
          }
        });
        row.appendChild(claim);
      }
      main.appendChild(row);
    }
    card.append(art, main);
    body.appendChild(card);
  }
}

function renderAvailable(body, campaigns, error, ws, partial = false) {
  body.appendChild(el("div", "hub-section", "Available on Twitch"));
  if (String(error) === "unavailable") {
    // Twitch didn't share its list and the scan of live drops streams failed too (helix.rs drop_campaigns_more)
    body.appendChild(el("div", "hub-note", "Couldn't get the drop campaigns from Twitch right now. Campaigns you've started still show above. Try Refresh in a minute."));
    return;
  }
  if (error || !campaigns) { body.appendChild(el("div", "hub-note error", `Couldn't load the campaign list${error ? ` (${String(error)})` : ""}.`)); return; }
  const now = Date.now();
  const active = campaigns
    .filter((c) => (c.status || "ACTIVE") === "ACTIVE" && (!c.end || Date.parse(c.end) > now))
    // soonest-ending first; the paged list stays in Twitch's order (most watched first), so tiles don't
    // reshuffle as more batches arrive
    .sort((a, b) => data.paged ? 0 : (Date.parse(a.end) || Infinity) - (Date.parse(b.end) || Infinity));
  // partial: the paged list is still loading more, so "none" isn't known yet
  if (!active.length) { if (!partial) body.appendChild(el("div", "hub-note", "No drop campaigns are running right now.")); return; }
  const shown = active.filter((c) => matches([c.game, c.name, ...(c.rewards || [])], ws));
  if (!shown.length) { body.appendChild(el("div", "hub-note", partial ? `No campaigns match "${query.trim()}" yet.` : `No campaigns match "${query.trim()}".`)); return; }
  body.appendChild(tileGrid(shown));
  // the list built from live channels (helix.rs drop_campaigns_more) can't be complete: Twitch tells apps only
  // one campaign per channel
  if (data.paged && !partial) body.appendChild(el("div", "hub-note", "Twitch only shares some campaigns with apps, so this list may be missing a few. Find streams for a game to check it directly."));
}

function tileGrid(list) {
  const grid = el("div", "drops-grid");
  for (const c of list) {
    const card = el("div", "drops-tile");
    const art = el("img", "drops-art small"); art.alt = ""; art.loading = "lazy";
    if (c.box_art) art.src = boxArt(c.box_art);
    const main = el("div", "drops-main");
    main.append(el("div", "drops-game", c.game || "Unknown game"), el("div", "drops-campaign-name", c.name || ""));
    // reward names come with the paged list (helix.rs drop_campaigns_more)
    const rewards = (c.rewards || []).filter((r) => r && r !== c.name);
    if (rewards.length) main.appendChild(el("div", "drops-tile-meta", rewards.join(", ")));
    const meta = el("div", "drops-tile-meta", fmtEnds(c.end));
    if (!c.connected && c.link_url) meta.appendChild(el("span", "drops-unlinked", " · Account not linked"));
    main.appendChild(meta);
    const actions = el("div", "drops-tile-actions");
    const find = el("button", "hub-btn", "Find streams");
    find.type = "button";
    find.addEventListener("click", () => { closeDropsHub(); opts.openCategory?.({ id: c.game_id, name: c.game }); });
    actions.appendChild(find);
    if (!c.connected && c.link_url) {
      const link = el("button", "hub-btn", "Link game account");
      link.type = "button";
      link.addEventListener("click", () => opts.openUrl?.(c.link_url));
      actions.appendChild(link);
    }
    main.appendChild(actions);
    card.append(art, main);
    grid.appendChild(card);
  }
  return grid;
}
