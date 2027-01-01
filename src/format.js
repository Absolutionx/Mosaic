// 1234 -> 1.2K, 1234567 -> 1.2M
export function formatViewerCount(n) {
  if (n >= 999500) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K`;
  return String(n);
}

// ISO date -> "5m ago" / "3h ago" / "2 days ago" / "3 weeks ago" / "4 months ago" / "2 years ago".
// shared by the VODs page and Home's "Continue where you left off"
export function relativeDate(isoString) {
  const t = new Date(isoString).getTime();
  if (!Number.isFinite(t)) return "";
  const diff = Math.max(0, Date.now() - t);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} day${days !== 1 ? "s" : ""} ago`;
  if (days < 60) {
    const weeks = Math.floor(days / 7);
    return `${weeks} week${weeks !== 1 ? "s" : ""} ago`;
  }
  if (days < 365) {
    const months = Math.floor(days / 30);
    return `${months} month${months !== 1 ? "s" : ""} ago`;
  }
  const years = Math.floor(days / 365);
  return `${years} year${years !== 1 ? "s" : ""} ago`;
}

// Twitch profile images come as 300x300 (tens of KB each) but are shown at ~30-40px. Twitch's CDN serves the
// same image at 70x70 (a few KB) by changing the size in the URL; that's still 2x for high-DPI screens.
// Any other URL (Kick, placeholders, data URIs) is returned untouched
export function smallAvatar(url, size = 70) {
  if (typeof url !== "string") return url;
  return url.replace(/^(https:\/\/static-cdn\.jtvnw\.net\/.+-profile_image-)300x300(\.[a-z]+)$/i, `$1${size}x${size}$2`);
}

// dates shown in the app as MM-DD-YY. takes a "YYYY-MM-DD" day key (kept as that calendar day) or a timestamp
// / ISO string / Date (shown as YOUR local date: a stream that started Tuesday evening shows Tuesday, even
// though Twitch's UTC timestamp may already say Wednesday)
export function fmtDateMDY(value) {
  if (!value) return "";
  const day = typeof value === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (day) return `${day[2]}-${day[3]}-${day[1].slice(2)}`;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}-${String(d.getFullYear()).slice(2)}`;
}

// a Twitch image URL at a given display size, sharp on scaled (high-DPI) screens. handles both URL styles
// Twitch uses: size templates ("{width}x{height}" / "%{width}x%{height}") and URLs with a fixed size already
// baked in ("...-52x72.jpg", which category SEARCH returns: tiny art stretched over a big card). the request
// is multiplied by the display scaling (capped) so a 188x250 card on a 150% screen asks for 282x375
export function sizedImage(url, width, height, maxScale = 2.5) {
  if (!url) return "";
  const dpr = Math.min(maxScale, Math.max(1, (typeof window !== "undefined" && window.devicePixelRatio) || 1));
  const w = Math.round(width * dpr), h = Math.round(height * dpr);
  return String(url)
    .replace("%{width}", String(w)).replace("%{height}", String(h))
    .replace("{width}", String(w)).replace("{height}", String(h))
    .replace(/-\d+x\d+\.(jpe?g|png|webp)(\?|$)/i, `-${w}x${h}.$1$2`);
}

// Locale formatting is surprisingly slow when done the convenient way: Date#toLocaleTimeString(...) and
// Number#toLocaleString() build a fresh Intl formatter on every call (~0.1 ms each, a fifth of the cost of
// rendering a chat message). These keep one formatter per style and give identical output.
const _dateFormats = new Map();
function dateFormat(opts) {
  const key = JSON.stringify(opts);
  let f = _dateFormats.get(key);
  if (!f) { f = new Intl.DateTimeFormat([], opts); _dateFormats.set(key, f); }
  return f;
}
// same text as d.toLocaleTimeString([], opts) / toLocaleDateString([], opts) / toLocaleString()
export function fmtTimeOf(value, opts = { hour: "numeric", minute: "2-digit" }) {
  return dateFormat(opts).format(value instanceof Date ? value : new Date(value));
}
export function fmtDateOf(value, opts) {
  return dateFormat(opts).format(value instanceof Date ? value : new Date(value));
}

// the clock time shown on chat lines ("9:41 PM"), worked out once per minute instead of per message
let _clockMinute = -1;
let _clockText = "";
export function chatClock(now = Date.now()) {
  const minute = Math.floor(now / 60_000);
  if (minute !== _clockMinute) {
    _clockMinute = minute;
    _clockText = fmtTimeOf(now);
  }
  return _clockText;
}

// same text as Number(n).toLocaleString()
let _numFormat = null;
export function fmtNum(n) {
  _numFormat ??= new Intl.NumberFormat();
  return _numFormat.format(Number(n));
}

// how long a stream has been live, short: "4h 13m", "38m". empty when the start time is unknown
export function liveForShort(startedAt) {
  const t = Date.parse(startedAt);
  if (!t) return "";
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
  const h = Math.floor(mins / 60), m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}
