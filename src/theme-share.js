// Theme codes (Settings > Appearance > Share): everything about how Mosaic looks (theme, accent, colors,
// customized parts, custom CSS) as one text code to send to someone, and the reverse. A code is
// "MOSAIC-THEME:" + base64 of a small JSON object. Codes come from other people, so reading one checks
// every value and keeps only what it recognizes: known themes and parts, #rrggbb colors, sane numbers,
// custom CSS up to a size limit. Nothing in a code can do more than the Appearance page itself can.

import { getSetting, setSetting } from "./settings.js";
import { THEME_PRESETS, THEME_PARTS, CUSTOM_PARTS, isHex, isHexA } from "./themes.js";

const PREFIX = "MOSAIC-THEME:";
const MAX_CSS = 20000;
const MAX_CODE = 60000;

const toB64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const fromB64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

// the whole current look as a plain object (what a theme code and a saved look hold)
export function currentLook() {
  return {
    v: 1,
    theme: getSetting("theme"),
    accent: getSetting("themeAccent"),
    colors: getSetting("themeColors"),
    parts: getSetting("customParts"),
    css: getSetting("customCss") || "",
    cssOn: !!getSetting("customCssOn"),
  };
}

export function exportThemeCode() {
  return PREFIX + toB64(JSON.stringify(currentLook()));
}

// validate a code and apply it; returns a one-line summary, throws an Error with a friendly message
export function importThemeCode(text) {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("Paste a theme code first.");
  if (raw.length > MAX_CODE) throw new Error("That code is too long to be a Mosaic theme.");
  if (!raw.startsWith(PREFIX)) throw new Error("That isn't a Mosaic theme code (they start with MOSAIC-THEME:).");
  let data;
  try { data = JSON.parse(fromB64(raw.slice(PREFIX.length).replace(/\s+/g, ""))); } catch { throw new Error("That theme code is damaged or incomplete."); }
  let removed = 0;
  if (data && typeof data === "object" && typeof data.css === "string" && data.css.length <= MAX_CSS) {
    ({ css: data.css, removed } = stripOutsideLinks(data.css));
  }
  const summary = applyLook(data);
  return removed ? `${summary} ${removed} link${removed === 1 ? "" : "s"} to outside images or fonts in its CSS ${removed === 1 ? "was" : "were"} left out.` : summary;
}

// A shared theme's CSS could load an image (or font, or another stylesheet) from someone else's server, which
// would tell that server your IP address, and when you open Mosaic. Imported codes keep only what's inside the
// code itself (data: URLs); every link elsewhere becomes "none". Your own CSS (typed in Settings, saved looks)
// is never touched, except the saved looks inside a restored backup file, which may be someone else's. The CSS is first read by the browser and written back out, which spells every url() the
// same plain way (no escapes or comments to hide one in); without that (tests), the text is checked as is.
export function stripOutsideLinks(css) {
  let text = String(css || "");
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text); // @import is ignored here, so it never survives
    text = [...sheet.cssRules].map((r) => r.cssText).join("\n");
  } catch { /* no CSSStyleSheet: check the raw text */ }
  // comments could hide where a string starts (only the no-CSSStyleSheet path still has them)
  text = text.replace(/\/\*[\s\S]*?\*\//g, "");
  // escapes left in custom properties (\75 rl( is url( in disguise): drop hex escapes, unescape the rest, then
  // drop any backslash left over (from \\), so the text checked below is the text the browser reads
  text = text.replace(/\\[0-9a-f]{1,6}\s?/gi, "").replace(/\\(.)/g, "$1").replace(/\\/g, "");
  let removed = 0;
  text = text.replace(/@import\b[^;]*;?/gi, () => { removed++; return ""; });
  text = text.replace(/url\(\s*(["']?)([\s\S]*?)\1\s*\)/gi, (m, q, u) => {
    if (/^data:/i.test(u.trim())) return m;
    removed++;
    return "none";
  });
  // image-set("https://...") and the like name an address as a plain string. any string the browser could read
  // as another server's address goes: one that starts with a scheme ("https:host/x" works without the //, and
  // the URL parser ignores tabs and line breaks in it) or with // or \\. data: stays, like url(data:...).
  // strings end at their own quote or a line break, as CSS reads them
  text = text.replace(/"[^"\n]*"|'[^'\n]*'/g, (m) => {
    const s = m.slice(1, -1).replace(/[\t\r\n]/g, "").replace(/^[\x00-\x20]+/, "");
    if (/^data:/i.test(s)) return m;
    if (/^[a-z][a-z0-9+.-]*:\S/i.test(s) || /^[\\/]{2}/.test(s)) { removed++; return '""'; }
    return m;
  });
  return { css: text, removed };
}

// check a look object and apply it (theme codes and saved looks both come through here); returns a summary
export function applyLook(data) {
  if (!data || typeof data !== "object" || data.v !== 1) throw new Error("That theme code is from a newer or unknown version of Mosaic.");

  const theme = THEME_PRESETS.some((p) => p.id === data.theme) ? data.theme : "mosaic";
  const accent = data.accent === "theme" || data.accent === "platform" || isHex(data.accent) ? data.accent : "theme";
  const colors = {};
  for (const p of THEME_PARTS) if (isHex(data.colors?.[p.key])) colors[p.key] = data.colors[p.key].toLowerCase();
  const parts = {};
  let skipped = 0;
  for (const [id, c] of Object.entries(data.parts && typeof data.parts === "object" ? data.parts : {})) {
    const part = CUSTOM_PARTS.find((p) => p.id === id);
    if (!part || !c || typeof c !== "object") { skipped++; continue; }
    const clean = {};
    // a background or border may carry an opacity (#rrggbbaa); the rest are plain colors
    for (const k of ["bg", "text", "border", "accent", "glow"]) {
      const ok = k === "bg" || k === "border" ? isHexA(c[k]) : isHex(c[k]);
      if (ok && part.ctl.includes(k)) clean[k] = c[k].toLowerCase();
    }
    if (Number.isFinite(c.size) && part.ctl.includes("size")) clean.size = Math.max(0.6, Math.min(2, c.size));
    if (Number.isFinite(c.radius) && part.ctl.includes("radius")) clean.radius = Math.max(0, Math.min(999, Math.round(c.radius)));
    if (c.hidden === true && part.ctl.includes("hide")) clean.hidden = true;
    if (Object.keys(clean).length) parts[id] = clean;
  }
  let css = typeof data.css === "string" ? data.css : "";
  if (css.length > MAX_CSS) throw new Error("The custom CSS in that code is too long.");
  // CSS can't run code, and it's set as text (never parsed as HTML); stray <style> tags are dropped anyway
  css = css.replace(/<\/?style[^>]*>/gi, "");

  setSetting("theme", theme);
  setSetting("themeAccent", accent);
  setSetting("themeColors", colors);
  setSetting("customParts", parts);
  setSetting("customCss", css);
  setSetting("customCssOn", data.cssOn !== false);

  const name = THEME_PRESETS.find((p) => p.id === theme)?.name || "Mosaic";
  const bits = [`${name} theme`];
  const n = Object.keys(parts).length;
  if (n) bits.push(`${n} customized part${n === 1 ? "" : "s"}`);
  if (css.trim()) bits.push("custom CSS");
  return `Theme applied: ${bits.join(", ")}.${skipped ? ` ${skipped} part${skipped === 1 ? "" : "s"} this version doesn't know were skipped.` : ""}`;
}

// ---- Saved looks (Settings > Appearance > Saved looks): named copies of whole looks, to switch in one click ----
const MAX_LOOKS = 20;
export const savedLooks = () => {
  const l = getSetting("savedLooks");
  return Array.isArray(l) ? l.filter((x) => x && typeof x.name === "string" && x.look && typeof x.look === "object") : [];
};
// a stable fingerprint of a look, to mark the saved one that matches what's on screen
const sameLook = (a, b) => {
  const norm = (l) => JSON.stringify({ t: l.theme, a: l.accent, c: sortObj(l.colors), p: sortObj(l.parts), css: l.css || "", on: !!l.cssOn });
  return norm(a) === norm(b);
};
function sortObj(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return o;
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortObj(o[k])]));
}
export const isCurrentLook = (look) => sameLook(look, currentLook());

// save what's on screen under a name (same name replaces it); returns the cleaned name
export function saveLook(name) {
  const n = String(name || "").trim().slice(0, 40);
  if (!n) throw new Error("Give the look a name.");
  const list = savedLooks().filter((l) => l.name.toLowerCase() !== n.toLowerCase());
  if (list.length >= MAX_LOOKS) throw new Error(`You can keep up to ${MAX_LOOKS} looks. Delete one first.`);
  list.push({ name: n, look: currentLook() });
  setSetting("savedLooks", list);
  return n;
}
export function deleteLook(name) {
  setSetting("savedLooks", savedLooks().filter((l) => l.name !== name));
}
export function useLook(name) {
  const l = savedLooks().find((x) => x.name === name);
  if (!l) throw new Error("That look no longer exists.");
  applyLook(l.look);
}
