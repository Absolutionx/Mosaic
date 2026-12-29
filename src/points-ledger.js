// Points ledger (Points & Drops > Ledger): a record of how your channel points came and went, kept on this
// computer. Twitch doesn't give apps a points history, so Mosaic writes its own from the day this shipped:
//   - chat.js's once-a-minute balance check (channel_points_tick) calls recordTick(). The change since the last
//     check is split into what watching plausibly earned and anything above that ("extra": raids, streaks, ...)
//   - a bonus chest Mosaic claimed is exact: the tick reports the balance just before the claim
//   - things Mosaic itself spends (redeeming, prediction bets) are recorded right away by name with noteKnown(),
//     which also moves the remembered balance so the next check doesn't count them twice
//   - what Twitch pays out a little later (a prediction win or refund) waits in expectLater() until a balance
//     check sees it arrive
//   - a watch streak's bonus (300-450, paid by Twitch on its own early in a stream, shared or not) first books as
//     "extra"; chat.js then checks the channel's streak and relabels it with relabel()
//   - a change Mosaic can't explain is still recorded, labeled for what it is (spent outside Mosaic, or while
//     Mosaic was closed), so the totals always match your real balance
// localStorage "pointsLedger" (part of Settings > App > Back up). events older than KEEP_DAYS are dropped.

const KEY = "pointsLedger";
const KEEP_DAYS = 120;
const MAX_EVENTS = 6000;
const JOIN_MS = { watch: 10 * 60_000, chest: 25 * 60_000 }; // a session / run of chests (~15 min apart) continues if the last piece is this recent
const GAP_MIN = 5;           // checks further apart than this mean Mosaic wasn't watching in between
const PENDING_MS = 15 * 60_000;

// kind -> chart category: earned by watching, from bonus chests, other earnings, or spent
export const CATEGORY = {
  watch: "watch", chest: "chest",
  extra: "other", streak: "other", predwin: "other", refund: "other", away: "other",
  spend: "spent", bet: "spent", spendx: "spent", awayx: "spent",
};

let data = null;
const listeners = new Set();

function load() {
  if (data) return data;
  try { data = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { data = null; }
  if (!data || typeof data !== "object" || !Array.isArray(data.ev)) data = { v: 2, ch: {}, ev: [], goals: {}, pending: {} };
  data = cleanData(data);
  if ((data.v || 1) < 2) repairStreakPairs(data);
  return data;
}

// the ledger can come back from a backup file someone else made (Settings > App > Back up), and the ledger view
// builds HTML from it, so only the shapes Mosaic itself writes are kept: a known kind, numbers where numbers go,
// short strings where text goes. anything else is dropped rather than shown
const isObj = (o) => o && typeof o === "object" && !Array.isArray(o);
const finite = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : undefined);
export function cleanEvent(e) {
  if (!isObj(e) || !Object.hasOwn(CATEGORY, e.k) || finite(e.t) === undefined) return null;
  const out = { t: e.t, k: e.k, a: finite(e.a) ?? 0, c: text(e.c, 60) ?? "" };
  for (const f of ["e", "m", "n", "f"]) if (finite(e[f]) !== undefined) out[f] = e[f];
  if (text(e.n2, 120) !== undefined) out.n2 = text(e.n2, 120);
  return out;
}
export function cleanData(d) {
  const out = { v: finite(d.v) ?? 1, ch: {}, ev: [], goals: {}, pending: {} };
  const key = (k) => k !== "__proto__";
  for (const e of d.ev) { const c = cleanEvent(e); if (c) out.ev.push(c); }
  if (isObj(d.ch)) for (const [k, c] of Object.entries(d.ch)) {
    if (key(k) && isObj(c) && finite(c.bal) !== undefined) out.ch[k] = { bal: c.bal, at: finite(c.at) ?? 0 };
  }
  if (isObj(d.goals)) for (const [k, g] of Object.entries(d.goals)) {
    if (key(k) && isObj(g) && finite(g.cost) !== undefined) out.goals[k] = { id: String(g.id ?? ""), title: text(g.title, 80) ?? "", cost: g.cost, image: text(g.image, 500) ?? null };
  }
  if (isObj(d.pending)) for (const [k, list] of Object.entries(d.pending)) {
    if (!key(k) || !Array.isArray(list)) continue;
    const ok = list.filter((p) => isObj(p) && finite(p.a) !== undefined && finite(p.at) !== undefined && Object.hasOwn(CATEGORY, p.k))
      .map((p) => ({ a: p.a, k: p.k, note: text(p.note, 120) ?? "", at: p.at }));
    if (ok.length) out.pending[k] = ok;
  }
  return out;
}

// 1.7.0 recorded a shared watch streak's bonus the moment you shared, before Twitch had added it, so the next
// balance check booked the same amount as "Spent outside Mosaic". the pair cancels out; take both lines away
function repairStreakPairs(d) {
  const drop = new Set();
  for (let i = 0; i < d.ev.length; i++) {
    const s = d.ev[i];
    if (s.k !== "streak" || drop.has(i)) continue;
    for (let j = i + 1; j < d.ev.length && d.ev[j].t - s.t <= 10 * 60_000; j++) {
      const x = d.ev[j];
      if (x.c === s.c && x.k === "spendx" && x.a === -s.a && !drop.has(j)) { drop.add(i); drop.add(j); break; }
    }
  }
  if (drop.size) d.ev = d.ev.filter((_, i) => !drop.has(i));
  d.v = 2;
  try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* ignore */ }
}

function save() {
  const d = load();
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  if (d.ev.length && (d.ev[0].t < cutoff || d.ev.length > MAX_EVENTS)) {
    d.ev = d.ev.filter((e) => (e.e || e.t) >= cutoff).slice(-MAX_EVENTS);
  }
  // a backup is being restored (backup.js): this ledger in memory would overwrite the restored one
  if (!window.__mosaicRestoring) {
    try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* storage full: keep going in memory */ }
  }
  for (const fn of listeners) { try { fn(); } catch { /* ignore */ } }
}

export function onLedgerChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// another window (or a restored backup) changed it
window.addEventListener("storage", (e) => { if (e.key === KEY) { data = null; for (const fn of listeners) { try { fn(); } catch {} } } });

// every entry as it's recorded: (login, kind, amount). lurk-recap.js tallies what came in while you lurked this way,
// since a watch session that started before you left keeps growing as one entry
const addListeners = new Set();
export function onLedgerAdd(fn) { addListeners.add(fn); return () => addListeners.delete(fn); }

function push(login, kind, amount, extra = {}) {
  for (const fn of addListeners) { try { fn(login, kind, amount); } catch { /* ignore */ } }
  const d = load();
  const now = extra.t || Date.now();
  // a watch session or a run of chests keeps growing while you watch, instead of one line per minute
  if (kind === "watch" || kind === "chest") {
    for (let i = d.ev.length - 1; i >= 0 && i >= d.ev.length - 40; i--) {
      const e = d.ev[i];
      if (e.c !== login || e.k !== kind) continue;
      // ...and only on the same calendar day: a session that runs past midnight carries on as a new entry, so
      // what you earn after midnight counts for today rather than the day it started
      if (now - (e.e || e.t) <= JOIN_MS[kind] && new Date(e.t).toDateString() === new Date(now).toDateString()) {
        e.a += amount; e.e = now;
        if (kind === "watch") e.m = (e.m || 0) + (extra.m || 0);
        if (kind === "chest") e.n = (e.n || 1) + 1;
        return e;
      }
      break;
    }
  }
  const ev = { t: now, c: login, k: kind, a: Math.round(amount) };
  if (kind === "watch") { ev.e = now; ev.m = extra.m || 0; }
  if (kind === "chest") { ev.e = now; ev.n = 1; }
  if (extra.note) ev.n2 = String(extra.note).slice(0, 120);
  if (extra.from) ev.f = extra.from; // for "away": when Mosaic last saw this channel
  d.ev.push(ev);
  return ev;
}

// called by chat.js after every balance check. r = channel_points_tick's answer ({ balance, before?, claimed });
// playing = this channel is what's playing (minutes count towards the watch session). returns the "extra"
// entry it booked, if any, so the caller can find out what it was (relabel)
export function recordTick(login, r, playing) {
  if (!login || !r || r.balance == null) return null;
  let extraEv = null;
  login = String(login).toLowerCase();
  const d = load();
  const now = Date.now();
  const c = d.ch[login];
  if (!c || c.bal == null) {
    d.ch[login] = { bal: r.balance, at: now };
    save();
    return null;
  }
  const minutes = Math.max(0, (now - c.at) / 60_000);
  const pre = r.claimed && r.before != null ? r.before : r.balance;
  let delta = pre - c.bal;

  // a prediction payout or refund Mosaic is expecting
  const pend = d.pending[login] || [];
  for (let i = 0; i < pend.length && delta > 0; i++) {
    const p = pend[i];
    if (delta >= p.a * 0.98) {
      push(login, p.k, p.a, { note: p.note });
      delta -= p.a;
      pend.splice(i--, 1);
    }
  }
  d.pending[login] = pend.filter((p) => now - p.at < PENDING_MS);
  if (!d.pending[login].length) delete d.pending[login];

  if (delta !== 0) {
    if (minutes > GAP_MIN) {
      push(login, delta > 0 ? "away" : "awayx", delta, { from: c.at });
    } else if (delta > 0) {
      // watching earns ~10 points per 5 minutes, up to about twice that with multipliers; anything past a
      // generous cap for the time since the last check came from somewhere else (a raid, a streak, a gift)
      // watching pays in lumps (10 points, up to ~20 with multipliers) every 5 minutes, so a lump fits only
      // when the last one was a while ago
      const sinceLump = c.lump ? (now - c.lump) / 60_000 : Infinity;
      const cap = !playing ? 0 : sinceLump >= 4 ? 24 + Math.ceil(minutes * 2) : Math.ceil(minutes * 4);
      const watch = Math.min(delta, cap);
      if (watch > 0) { push(login, "watch", watch, { m: 0 }); if (watch >= 8) c.lump = now; }
      if (delta - watch > 0) extraEv = push(login, "extra", delta - watch);
    } else {
      push(login, "spendx", delta);
    }
  }
  // the time counts even when no points arrived this minute
  if (playing && minutes > 0 && minutes <= GAP_MIN) {
    push(login, "watch", 0, { m: minutes });
  }
  if (r.claimed && r.before != null && r.balance > r.before) push(login, "chest", r.balance - r.before);

  c.bal = r.balance; c.at = now;
  save();
  return extraEv;
}

// say what an entry turned out to be (an "extra" that was the channel's watch streak bonus)
export function relabel(ev, kind, note) {
  if (!ev) return;
  const d = load();
  const e = d.ev.find((x) => x.t === ev.t && x.c === ev.c && x.k === ev.k && x.a === ev.a);
  if (!e) return;
  e.k = kind;
  if (note) e.n2 = String(note).slice(0, 120);
  save();
}

// something Mosaic just did with a known amount: negative for spending (a redemption, a prediction bet),
// positive for earning (sharing a watch streak). kind: spend | bet | streak
export function noteKnown(login, amount, kind, note) {
  if (!login || !amount) return;
  login = String(login).toLowerCase();
  const d = load();
  push(login, kind, amount, { note });
  const c = d.ch[login];
  if (c && c.bal != null) c.bal += amount;
  save();
}

// a payout Twitch will add shortly (a won or refunded prediction): recorded when a balance check sees it
export function expectLater(login, amount, kind, note) {
  if (!login || !(amount > 0)) return;
  login = String(login).toLowerCase();
  const d = load();
  (d.pending[login] ||= []).push({ a: Math.round(amount), k: kind, note: note ? String(note).slice(0, 120) : "", at: Date.now() });
  save();
}

// ---- reading ----

export function ledgerEvents(sinceMs, login) {
  const d = load();
  return d.ev.filter((e) => (e.e || e.t) >= sinceMs && (!login || e.c === login));
}
export function ledgerChannels() { return load().ch; }
export function ledgerBalance(login) { return load().ch[String(login || "").toLowerCase()]?.bal ?? null; }
export function getGoal(login) { return load().goals[String(login || "").toLowerCase()] || null; }
export function setGoal(login, goal) {
  const d = load();
  const k = String(login || "").toLowerCase();
  if (goal) d.goals[k] = { id: goal.id, title: String(goal.title || "").slice(0, 80), cost: Number(goal.cost) || 0, image: goal.image || null };
  else delete d.goals[k];
  save();
}

// totals for a set of events: earned, spent, minutes watched, and what watching + chests earned per hour
export function summarize(events) {
  let earned = 0, spent = 0, minutes = 0, fromWatching = 0;
  for (const e of events) {
    if (e.a > 0) earned += e.a; else spent += e.a;
    if (e.k === "watch") { minutes += e.m || 0; fromWatching += e.a; }
    if (e.k === "chest") fromWatching += e.a;
  }
  const perHour = minutes >= 15 ? Math.round(fromWatching / (minutes / 60)) : null;
  return { earned, spent, minutes, perHour };
}
