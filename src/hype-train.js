// Hype train, the full version: a banner atop chat (level, animated fill, %, countdown) that expands into
// details (points to the next level, total, bits / subs / gift subs breakdown, conductors, emotes unlocked at
// this level, the channel's record, recent contributions from chat), a level-up celebration over the video,
// the "approaching" stage before a train starts and an end summary afterwards. Golden Kappa and the
// streamer's own train color theme it.
//
// Data: GetHypeTrainExecution (Rust get_hype_train) passes Twitch's whole execution / approaching objects
// through. Everything optional is read defensively: a section whose data Twitch doesn't send is left out.

import trainUrl from "./img/hype-train.webp";
import trainSmallUrl from "./img/hype-train-small.webp";
import goldUrl from "./img/hype-train-gold.webp";
import goldSmallUrl from "./img/hype-train-gold-small.webp";

const SUMMARY_MS = 20000, FEED_MAX = 5;

// ---- data ----
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const first = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== "");

// Twitch participations: [{ source: "BITS" | "SUBS", action: "CHEER" | "TIER_1_SUB" | "TIER_1_GIFTED_SUB" | ..., quantity }]
export function sumParticipations(list) {
  const out = { bits: 0, subs: 0, gifts: 0 };
  for (const p of Array.isArray(list) ? list : []) {
    const q = num(p?.quantity), src = String(p?.source || "").toUpperCase(), act = String(p?.action || "").toUpperCase();
    if (src === "BITS" || act.includes("BITS") || act === "CHEER") out.bits += q;
    else if (act.includes("GIFT")) out.gifts += q;
    else if (src === "SUBS" || act.includes("SUB")) out.subs += q;
  }
  return out;
}

export function parseHype(d) {
  if (!d) return null;
  const ex = d.execution && typeof d.execution === "object" ? d.execution : null;
  const prog = ex?.progress || {};
  const level = num(first(d.level, prog.level?.value));
  const conductors = (Array.isArray(ex?.conductors) ? ex.conductors : []).map((c) => {
    const parts = sumParticipations(c?.participations);
    return {
      source: String(c?.source || "").toUpperCase(),
      name: first(c?.user?.displayName, c?.user?.login, "Someone"),
      login: c?.user?.login || "",
      avatar: c?.user?.profileImageURL || "",
      ...parts,
    };
  });
  const rewards = (Array.isArray(prog.level?.rewards) ? prog.level.rewards : [])
    .map((r) => r?.emote || r)
    .filter((e) => e && e.id)
    .map((e) => ({ id: String(e.id), token: e.token || e.text || "" }));
  const record = num(first(ex?.allTimeHigh?.level?.value, ex?.allTimeHigh?.progress?.level?.value, ex?.allTimeHighLevel, ex?.allTimeHigh?.level));
  const hex = ex?.config?.willUseCreatorColor !== false ? first(ex?.config?.primaryHexColor, ex?.config?.creatorColor) : null;
  const a = d.approaching && typeof d.approaching === "object" ? d.approaching : null;
  const goals = Array.isArray(a?.goals) ? a.goals.map(num).filter((n) => n > 0) : [];
  return {
    active: !!d.active,
    ended: !!d.ended,
    level,
    progress: num(first(d.progress, prog.progression)),
    goal: num(first(d.goal, prog.goal)),
    total: num(first(d.total, prog.total)),
    golden: !!(d.is_golden || ex?.isGoldenKappaTrain),
    expiresAt: first(d.expires_at, ex?.expiresAt, ""),
    startedAt: ex?.startedAt || "",
    endedAt: ex?.endedAt || "",
    endingReason: String(ex?.endingReason || "").toUpperCase(),
    color: hex ? (String(hex).startsWith("#") ? hex : `#${hex}`) : "",
    contributions: sumParticipations(ex?.participations),
    conductors,
    rewards,
    record,
    approaching: a ? {
      expiresAt: a.expiresAt || "",
      needed: goals.length ? Math.max(...goals) : 0,
      have: Array.isArray(a.participants) ? a.participants.length : num(a.participantsCount),
      golden: !!a.isGoldenKappaTrain,
    } : null,
  };
}

// ---- view ----
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmt = (n) => Number(n || 0).toLocaleString();
export function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
// the engine: purple, gold on a Golden Kappa train, or in the streamer's own color like the rest of the card.
// decoded in step with the page so re-rendering never blinks
function trainArt(m, big = false) {
  const box = el("span", big ? "hype-art big" : "hype-art");
  const img = el("img", "hype-train-img");
  img.decoding = "sync";
  img.alt = "";
  img.draggable = false;
  const plain = m.golden ? (big ? goldUrl : goldSmallUrl) : (big ? trainUrl : trainSmallUrl);
  const own = !m.golden && /^#[0-9a-f]{6}$/i.test(m.color || "") ? m.color.toLowerCase() : "";
  const ready = own ? tinted.get(plain + own) : plain;
  if (ready) img.src = ready;
  else tintTrain(plain, own).then((u) => { img.src = u; }, () => { img.src = plain; });
  box.append(img, el("span", "hype-beam"));
  return box;
}

// the purple parts of the picture in another color; windows, lamp and brass stay. done once per color
const tinted = new Map(); // picture + color -> data URL
async function tintTrain(url, color) {
  const pic = new Image();
  pic.src = url;
  await pic.decode();
  const c = document.createElement("canvas");
  c.width = pic.naturalWidth;
  c.height = pic.naturalHeight;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(pic, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height);
  recolorPurple(d.data, color);
  g.putImageData(d, 0, 0);
  if (tinted.size >= 6) tinted.clear();
  const out = c.toDataURL("image/webp", 0.9);
  tinted.set(url + color, out);
  return out;
}

// each purple pixel takes the color's hue, and its strength (a gray color makes a gray train); light and dark stay
export function recolorPurple(px, color) {
  const [hue, strength] = hueSat(...[1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)));
  for (let i = 0; i < px.length; i += 4) {
    if (!px[i + 3]) continue;
    const [h, sat, v] = hueSat(px[i], px[i + 1], px[i + 2]);
    if (h < 235 || h > 335) continue;
    const s2 = sat * Math.min(1, strength * 1.15);
    const f = (n) => { const k = (n + hue / 60) % 6; return Math.round(v * (1 - s2 * Math.max(0, Math.min(k, 4 - k, 1)))); };
    px[i] = f(5); px[i + 1] = f(3); px[i + 2] = f(1);
  }
}
function hueSat(r, g, b) {
  const v = Math.max(r, g, b), c = v - Math.min(r, g, b);
  const h = !c ? 0 : v === r ? ((g - b) / c + 6) % 6 : v === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return [h * 60, v ? c / v : 0, v];
}
// the clock's ring empties as the time runs out (tick)
const CLOCK_SVG = '<svg class="hype-ring" viewBox="0 0 36 36" width="14" height="14" aria-hidden="true"><circle cx="18" cy="18" r="15.9" pathLength="100" class="hype-ring-bg"/><circle cx="18" cy="18" r="15.9" pathLength="100" class="hype-ring-fill"/><path class="hype-ring-hands" d="M18 9.5V18l5.5 3.5"/></svg>';
const ICONS = {
  bits: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="#a970ff" d="M8 .8 13 8 8 15.2 3 8z"/><path fill="#d3b5ff" d="M8 .8 3 8l5 1.6z"/><path fill="#7d3fe0" d="M8 15.2 13 8 8 9.6z"/></svg>',
  subs: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="#3fcdf5" stroke="#3fcdf5" stroke-width="1.2" stroke-linejoin="round" d="m8 1.6 1.9 4.1 4.5.5-3.4 3 1 4.4L8 11.4l-4 2.2 1-4.4-3.4-3 4.5-.5z"/></svg>',
  gifts: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="#ff6fb5" d="M1.5 4.8h13v3h-13zM2.5 8.6h11v5.9h-11z"/><path fill="#ffd0e6" d="M7 4.8h2v9.7H7z"/><path fill="none" stroke="#ff9fce" stroke-width="1.5" d="M8 4.6C6.800 1 3.400 1 4 3.200c.3 1.100 2.200 1.400 4 1.400s3.700-.3 4-1.400C12.600 1 9.200 1 8 4.600z"/></svg>',
};

export class HypeTrainView {
  // opts: { banner (chat slot), player (#video-region), getSetting, playChime }
  constructor(opts) {
    this.o = opts;
    this.model = null;
    this.mode = "none";      // none | active | approaching | ended
    this.expanded = false;
    this.feed = [];
    this.summaryTimer = null;
    this.tickTimer = null;
    this.o.banner?.addEventListener("click", (e) => {
      if (this.mode !== "active" || e.target.closest(".hype-details")) return;
      this.expanded = !this.expanded;
      this.render();
    });
  }

  msLeft(iso) {
    const t = Date.parse(iso || "");
    return Number.isFinite(t) ? t - Date.now() : 0;
  }

  // a running train
  update(model, { levelUp = false } = {}) {
    clearTimeout(this.summaryTimer);
    if (this.mode !== "active") { this.feed = []; this.lastPct = null; this.drawnKey = ""; }
    this.model = model;
    this.mode = "active";
    // the channel's record (all-time high) is beaten once this train climbs past it
    this.newRecord = !!(model.record && model.level > model.record);
    // Twitch is asked every second or three: only draw when something changed (or "LEVEL UP!" has to go again)
    const key = `${JSON.stringify(model)}|${Math.round((Date.now() - Date.parse(model.startedAt || 0)) / 60000)}`;
    if (levelUp || this.levelUpShown || key !== this.drawnKey || !this.o.banner?.firstChild) this.render({ levelUp });
    this.drawnKey = key;
    this.levelUpShown = levelUp;
    this.startTick();
    if (levelUp) this.celebrate(model);
  }

  // before a train starts: "approaching, N more contributions"
  showApproaching(model) {
    if (!model?.approaching) { this.clear(); return; }
    this.model = model;
    this.mode = "approaching";
    this.render();
    this.startTick();
  }

  // a train just ended: a summary for a while, then gone
  showEnded(model) {
    this.model = { ...(this.model || {}), ...model };
    this.mode = "ended";
    this.expanded = false;
    this.render();
    this.stopTick();
    clearTimeout(this.summaryTimer);
    this.summaryTimer = setTimeout(() => this.clear(), SUMMARY_MS);
  }

  // a contribution seen in chat while a train runs (subs, gifts, cheers)
  addContribution(who, what) {
    if (this.mode !== "active") return;
    this.feed.unshift({ who, what, at: Date.now() });
    this.feed.length = Math.min(this.feed.length, FEED_MAX);
    if (this.expanded) this.render();
  }

  clear() {
    clearTimeout(this.summaryTimer);
    this.stopTick();
    this.mode = "none";
    this.model = null;
    this.expanded = false;
    this.feed = [];
    if (this.o.banner) { this.o.banner.style.display = "none"; this.o.banner.replaceChildren(); }
  }

  startTick() {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => this.tick(), 1000);
  }
  stopTick() { clearInterval(this.tickTimer); this.tickTimer = null; }
  tick() {
    const m = this.model;
    if (!m) return;
    const iso = this.mode === "approaching" ? m.approaching?.expiresAt : m.expiresAt;
    const left = this.msLeft(iso);
    if (this.mode === "active" && iso && left <= 0) { this.showEnded({ ...m, ended: true }); return; }
    if (this.mode === "approaching" && iso && left <= 0) { this.clear(); return; }
    for (const c of document.querySelectorAll(".hype-clock")) c.textContent = fmtClock(left);
    const ring = this.o.banner?.querySelector(".hype-ring-fill");
    if (ring && m.startedAt && iso) {
      const totalMs = Date.parse(iso) - Date.parse(m.startedAt);
      if (totalMs > 0) ring.style.strokeDashoffset = String(100 - Math.max(0, Math.min(100, (left / totalMs) * 100)));
    }
  }

  theme(node, m) {
    node.classList.toggle("golden", !!m.golden);
    if (m.color && !m.golden) node.style.setProperty("--hype-color", m.color);
    else node.style.removeProperty("--hype-color");
  }

  render({ levelUp = false } = {}) {
    const b = this.o.banner, m = this.model;
    if (!b || !m) return;
    if (!this.o.getSetting("hypeGiftBanners")) { b.style.display = "none"; return; }
    const scrolled = b.querySelector(".hype-details")?.scrollTop || 0;
    b.replaceChildren();
    b.className = `hype-train-banner hype-${this.mode}` + (this.expanded ? " expanded" : "");
    this.theme(b, m);
    if (this.mode === "approaching") this.renderApproaching(b, m);
    else if (this.mode === "ended") this.renderEnded(b, m);
    else this.renderActive(b, m, levelUp);
    b.style.display = "block";
    if (scrolled) { const d = b.querySelector(".hype-details"); if (d) d.scrollTop = scrolled; }
  }

  renderActive(b, m, levelUp) {
    const pct = m.goal > 0 ? Math.min(100, Math.round((m.progress / m.goal) * 100)) : 0;
    const pctText = levelUp ? "LEVEL UP!" : `${pct}%`;
    const chevron = el("span", "hype-chevron");
    chevron.innerHTML = '<svg viewBox="0 0 12 8" width="11" height="8" aria-hidden="true"><path d="m1.500 1.500 4.500 4.500 4.500-4.500"/></svg>';
    const record = () => el("span", "hype-record", "New record!");
    if (this.expanded) {
      const head = el("div", "hype-head");
      const sub = el("div", "hype-head-sub");
      sub.append(el("span", "hype-level", `Level ${m.level}`), this.clock(m.expiresAt));
      head.append(trainArt(m, true), el("div", "hype-title", m.golden ? "Golden Kappa Train" : "Hype Train"), sub);
      if (this.newRecord) head.appendChild(record());
      head.appendChild(chevron);
      b.append(head, this.bar(pct));
      const next = el("div", "hype-next");
      const to = el("span", "hype-next-to");
      if (m.goal) to.append(el("b", null, `${fmt(Math.max(0, m.goal - m.progress))} pts`), ` to Level ${m.level + 1}`);
      next.append(to, el("span", "hype-pct", pctText));
      b.append(next, this.details(m));
    } else {
      const row = el("div", "hype-row");
      const left = el("span", "hype-left");
      left.append(trainArt(m), el("span", "hype-level", `LVL ${m.level}`));
      if (this.newRecord && !levelUp) left.appendChild(record()); // "LEVEL UP!" needs the room
      const right = el("span", "hype-right");
      right.append(el("span", "hype-pct", pctText), this.clock(m.expiresAt), chevron);
      row.append(left, right);
      b.append(row, this.bar(pct));
    }
    if (levelUp) { b.classList.add("level-up"); setTimeout(() => b.classList.remove("level-up"), 2500); }
  }

  clock(iso) {
    const c = el("span", "hype-clock-wrap");
    c.innerHTML = CLOCK_SVG;
    c.appendChild(el("span", "hype-clock", fmtClock(this.msLeft(iso))));
    return c;
  }

  // every update draws the banner anew: start from the last width so the bar slides instead of jumping
  bar(pct) {
    const track = el("div", "hype-bar");
    const fill = el("div", "hype-fill");
    const from = this.lastPct ?? pct;
    this.lastPct = pct;
    fill.style.width = `${pct >= from ? from : pct}%`;
    track.appendChild(fill);
    if (pct > from) requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = `${pct}%`; }));
    return track;
  }

  details(m) {
    const d = el("div", "hype-details");
    const stat = (label, value) => { const s = el("div", "hype-stat"); s.append(el("div", "hype-stat-value", value), el("div", "hype-stat-label", label)); return s; };
    const stats = el("div", "hype-stats");
    if (m.total) stats.appendChild(stat("Total points", fmt(m.total)));
    if (m.record) stats.appendChild(stat("Record", `Level ${m.record}`));
    if (m.startedAt) stats.appendChild(stat("Elapsed", `${Math.max(0, Math.round((Date.now() - Date.parse(m.startedAt)) / 60000))} min`));
    if (stats.children.length) d.appendChild(stats);
    const c = m.contributions;
    if (c && (c.bits || c.subs || c.gifts)) {
      const chips = el("div", "hype-chips");
      const chip = (kind, n, one, many) => {
        if (!n) return;
        const e = el("span", `hype-chip ${kind}`);
        e.innerHTML = ICONS[kind];
        e.append(el("b", null, fmt(n)), ` ${n === 1 ? one : many}`);
        chips.appendChild(e);
      };
      chip("bits", c.bits, "Bit", "Bits");
      chip("subs", c.subs, "Sub", "Subs");
      chip("gifts", c.gifts, "Gift Sub", "Gift Subs");
      d.appendChild(chips);
    }
    if (m.conductors.length) {
      d.appendChild(el("div", "hype-sub", "Conductors"));
      const list = el("div", "hype-conductors");
      for (const k of m.conductors) {
        const r = el("div", "hype-conductor");
        const av = el("span", "hype-av");
        if (k.avatar) { const img = el("img"); img.src = k.avatar; img.alt = ""; av.appendChild(img); } else av.textContent = (k.name[0] || "?").toUpperCase();
        const what = [k.bits ? `${fmt(k.bits)} bits` : "", k.subs ? `${fmt(k.subs)} subs` : "", k.gifts ? `${fmt(k.gifts)} gifted` : ""].filter(Boolean).join(", ");
        const txt = el("span", "hype-conductor-text");
        txt.append(el("span", "hype-conductor-name", k.name), el("span", "hype-conductor-what", `${k.source === "BITS" ? "Bits" : k.source === "SUBS" ? "Subs" : "Top"} conductor`));
        r.title = what ? `${k.name}: ${what}` : k.name;
        r.append(av, txt);
        list.appendChild(r);
      }
      d.appendChild(list);
    }
    if (m.rewards.length) {
      d.appendChild(el("div", "hype-sub", `Level ${m.level} rewards`));
      const row = el("div", "hype-rewards");
      for (const e of m.rewards) {
        const img = el("img", "hype-reward");
        img.src = `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(e.id)}/default/dark/2.0`;
        img.alt = e.token; img.title = e.token;
        row.appendChild(img);
      }
      d.appendChild(row);
    }
    if (this.feed.length) {
      d.appendChild(el("div", "hype-sub", "Recent"));
      const list = el("div", "hype-feed");
      for (const f of this.feed) {
        const r = el("div", "hype-feed-row");
        r.append(el("span", "hype-feed-who", f.who), el("span", "hype-feed-what", f.what));
        list.appendChild(r);
      }
      d.appendChild(list);
    }
    return d;
  }

  renderApproaching(b, m) {
    const a = m.approaching;
    b.classList.toggle("golden", a.golden || !!m.golden);
    const row = el("div", "hype-row");
    const left = el("span", "hype-left");
    const txt = el("span", "hype-lines");
    txt.appendChild(el("span", "hype-level", a.golden ? "Golden train coming" : "Hype train coming"));
    const more = Math.max(0, a.needed - a.have);
    txt.appendChild(el("span", "hype-line2", !a.needed ? "Starting soon" : more ? `${more} more to start` : "Starting!"));
    left.append(trainArt({ golden: a.golden, color: m.color }), txt);
    const right = el("span", "hype-right");
    if (a.needed) {
      const dots = el("span", "hype-dots");
      for (let i = 0; i < a.needed; i++) dots.appendChild(el("span", "hype-dot" + (i < a.have ? " on" : "")));
      right.appendChild(dots);
    }
    if (a.expiresAt) right.appendChild(this.clock(a.expiresAt));
    row.append(left, right);
    b.appendChild(row);
  }

  renderEnded(b, m) {
    const row = el("div", "hype-row");
    const left = el("span", "hype-left");
    const txt = el("span", "hype-lines");
    txt.appendChild(el("span", "hype-level", m.level ? `Train ended at Level ${m.level}` : "Hype train ended"));
    const top = (m.conductors || [])[0];
    const beat = m.record && m.level > m.record;
    const line = top ? `Top conductor: ${top.name}` : beat && m.total ? `${fmt(m.total)} points` : "";
    if (line) { const l = el("span", "hype-line2", line); l.title = line; txt.appendChild(l); }
    left.append(trainArt(m), txt);
    const right = el("span", "hype-right");
    if (beat) right.appendChild(el("span", "hype-record", "New record!"));
    else if (m.total) right.appendChild(el("span", "hype-pct", `${fmt(m.total)} pts`));
    row.append(left, right);
    b.appendChild(row);
  }

  // level up: big "LEVEL N" burst with confetti over the video (Settings > Chat; reduced with Reduce motion)
  celebrate(m) {
    if (this.o.getSetting("hypeTrainSound")) this.o.playChime?.({ preview: true });
    const host = this.o.player;
    if (!host || !this.o.getSetting("hypeTrainCelebrate")) return;
    const burst = el("div", "hype-burst" + (m.golden ? " golden" : ""));
    if (m.color && !m.golden) burst.style.setProperty("--hype-color", m.color);
    burst.appendChild(el("div", "hype-burst-text", `LEVEL ${m.level}!`));
    if (!this.o.getSetting("reduceMotion")) {
      for (let i = 0; i < 48; i++) {
        const p = el("span", "hype-confetti");
        p.style.setProperty("--x", `${Math.round(Math.random() * 100)}%`);
        p.style.setProperty("--dx", `${Math.round((Math.random() - 0.5) * 240)}px`);
        p.style.setProperty("--d", `${(0.9 + Math.random() * 0.9).toFixed(2)}s`);
        p.style.setProperty("--delay", `${(Math.random() * 0.25).toFixed(2)}s`);
        p.style.setProperty("--hue", String(Math.round(Math.random() * 360)));
        burst.appendChild(p);
      }
    }
    host.appendChild(burst);
    setTimeout(() => burst.remove(), 2400);
  }
}
