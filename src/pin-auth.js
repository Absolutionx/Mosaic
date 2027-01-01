// "Link account": a one-time Twitch device-login that drops, channel points, recommendations, pinned messages,
// predictions and polls use. The main web login's token is rejected by those GQL ops (integrity gating), so
// this authorizes the app's Android client id on the same account via Twitch's device-code flow. See
// twitch_device_auth.rs. opts.reconnect (from the "Drops aren't counting" bar) skips straight to a fresh
// authorization, since Twitch has stopped accepting the saved one.

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { pushEscape } from "./escape-stack.js";
import { signedIn, logIn } from "./auth.js";

// (not imported from mobile.js, which needs this file first)
const isAndroid = /Android/i.test(navigator.userAgent);

// whether an account is linked: true, false, or null while it isn't known yet. what offers to link one (the sidebar's
// card, the profile menu, the welcome) follows it; body.account-unlinked is for the parts that only need CSS
let linked = null;
const linkListeners = new Set();
export const accountLinked = () => linked;
export function onLinkChange(fn) { linkListeners.add(fn); return () => linkListeners.delete(fn); }
export async function checkAccountLinked() {
  try { setLinked(!!await invoke("twitch_device_connected")); } catch { /* not known: nothing is offered */ }
  return linked;
}
function setLinked(v) {
  if (linked === v) return;
  const before = linked;
  linked = v;
  document.body.classList.toggle("account-unlinked", v === false);
  for (const fn of [...linkListeners]) { try { fn(v, before); } catch (err) { console.error("[link account]", err); } }
}

// Twitch's activation page with the code filled in. The login's code comes back as a link that already carries
// it (twitch.tv/activate?device-code=...), but the connection's (another Twitch client) comes back as the bare
// page, so the code is added the same way
export function activateUrl(uri, code) {
  try {
    const u = new URL(uri);
    if (code && /(^|\.)twitch\.tv$/.test(u.hostname) && !u.searchParams.has("device-code")) u.searchParams.set("device-code", code);
    return u.toString();
  } catch {
    return uri;
  }
}

let overlay = null;
let popEscape = null;

function close() {
  popEscape?.(); popEscape = null;
  if (overlay) {
    overlay.remove();
    overlay = null;
  }
}

// onConnected() is called after a successful authorization so the caller can kick off a pin fetch
export async function openPinAuthModal(onConnected, opts = {}) {
  if (overlay) close();

  overlay = document.createElement("div");
  overlay.className = "chat-filter-overlay pin-auth-overlay";
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });

  const modal = document.createElement("div");
  modal.className = "chat-filter-modal pin-auth-modal";
  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  popEscape = pushEscape(close); // only this, not what it was opened from

  // linking comes after the login: on its own it gives no follows and no chat
  if (!signedIn()) { renderLoginFirst(modal); return; }

  const connected = await checkAccountLinked();
  if (!modal.isConnected) return; // closed meanwhile

  if (opts.reconnect) {
    renderReconnect(modal, onConnected);
  } else if (connected) {
    renderConnected(modal, onConnected);
  } else {
    renderIntro(modal, onConnected);
  }
}

function header(modal, title) {
  const h = document.createElement("div");
  h.className = "chat-filter-header";
  h.innerHTML = `<span>${title}</span>`;
  const x = document.createElement("button");
  x.className = "chat-filter-close";
  x.textContent = "\u2715";
  x.addEventListener("click", close);
  h.appendChild(x);
  modal.appendChild(h);
}

function renderConnected(modal, onConnected) {
  modal.replaceChildren();
  header(modal, "Linked account");
  const p = document.createElement("div");
  p.className = "chat-filter-intro";
  p.textContent = "Your Twitch account is linked. Drops, channel points, recommendations, pinned messages, predictions and polls use it.";
  modal.appendChild(p);

  const row = document.createElement("div");
  row.className = "pin-auth-actions";
  const disconnect = document.createElement("button");
  disconnect.className = "pin-auth-btn ghost";
  disconnect.textContent = "Unlink";
  disconnect.addEventListener("click", async () => {
    try {
      await invoke("twitch_device_logout");
      setLinked(false);
    } catch {}
    renderIntro(modal, onConnected);
  });
  row.appendChild(disconnect);
  modal.appendChild(row);
}

function renderReconnect(modal, onConnected) {
  modal.replaceChildren();
  header(modal, "Link your account again");
  const p = document.createElement("div");
  p.className = "chat-filter-intro";
  p.textContent =
    "Twitch stopped accepting the link to your account, so drops and channel points aren't counting. Link it again, with the same Twitch account.";
  modal.appendChild(p);
  const row = document.createElement("div");
  row.className = "pin-auth-actions";
  const connect = document.createElement("button");
  connect.className = "pin-auth-btn primary";
  connect.textContent = "Link again";
  connect.addEventListener("click", () => startFlow(modal, onConnected));
  row.appendChild(connect);
  modal.appendChild(row);
}

const LINK_GETS = [
  "Drops and channel points",
  "Channels and categories picked for you",
  "Pinned messages, predictions and polls",
  "Your Twitch notifications and followed categories",
];

function renderLoginFirst(modal) {
  header(modal, "Log in first");
  const p = document.createElement("div");
  p.className = "chat-filter-intro";
  p.textContent = "This needs your Twitch account. Log in, and then you can link it here. Twitch opens in your browser.";
  const row = document.createElement("div");
  row.className = "pin-auth-actions";
  const go = document.createElement("button");
  go.className = "pin-auth-btn primary";
  go.textContent = "Log in with Twitch";
  go.addEventListener("click", () => { close(); logIn(); });
  row.appendChild(go);
  modal.append(p, row);
}

function renderIntro(modal, onConnected) {
  modal.replaceChildren();
  header(modal, "Link your account");
  const p = document.createElement("div");
  p.className = "chat-filter-intro";
  p.textContent = "Twitch keeps some features separate from the normal login, so they need your OK once more, with the same account. You approve it on twitch.tv, with a code that's filled in for you.";
  modal.appendChild(p);
  const list = document.createElement("ul");
  list.className = "pin-auth-list";
  for (const text of LINK_GETS) {
    const li = document.createElement("li");
    li.textContent = text;
    list.appendChild(li);
  }
  modal.appendChild(list);

  const row = document.createElement("div");
  row.className = "pin-auth-actions";
  const connect = document.createElement("button");
  connect.className = "pin-auth-btn primary";
  connect.textContent = "Link account";
  connect.addEventListener("click", () => startFlow(modal, onConnected));
  row.appendChild(connect);
  modal.appendChild(row);
}

async function startFlow(modal, onConnected) {
  modal.replaceChildren();
  header(modal, "Link your account");
  const status = document.createElement("div");
  status.className = "chat-filter-intro";
  status.textContent = "Starting\u2026";
  modal.appendChild(status);

  let info;
  try {
    info = await invoke("twitch_device_start");
  } catch (err) {
    status.textContent = `Couldn't start: ${err}`;
    return;
  }

  // show the code + activation link
  modal.replaceChildren();
  header(modal, "Link your account");
  const steps = document.createElement("div");
  steps.className = "pin-auth-steps";
  steps.innerHTML = `
    <div class="chat-filter-intro">Open Twitch in your browser and approve this code. It's filled in for you, so just check that it matches${isAndroid ? ", then come back here" : ""}:</div>
    <div class="pin-auth-code" id="pin-auth-code"></div>
    <div class="pin-auth-note">Twitch will call it <b>Twitch for TV</b>, not Mosaic. That's expected: Twitch only shares these features with its own apps, so Mosaic links through that one.</div>
    <div class="pin-auth-actions">
      <button class="pin-auth-btn primary" id="pin-auth-open">Open Twitch</button>
    </div>
    <div class="pin-auth-waiting" id="pin-auth-waiting"><span class="track-id-spinner"></span>Waiting for you to approve it\u2026</div>`;
  modal.appendChild(steps);
  steps.querySelector("#pin-auth-code").textContent = info.user_code;
  steps.querySelector("#pin-auth-open").addEventListener("click", () => {
    openUrl(activateUrl(info.verification_uri, info.user_code)).catch(() => {});
  });

  // poll (long-running) until authorized or expired
  try {
    const ok = await invoke("twitch_device_poll", {
      deviceCode: info.device_code,
      interval: info.interval,
      expiresIn: info.expires_in,
    });
    if (ok) {
      setLinked(true);
      if (typeof onConnected === "function") onConnected();
      renderSuccess(modal);
    }
  } catch (err) {
    // the modal may have been closed; only update if still open
    const w = document.getElementById("pin-auth-waiting");
    if (w) {
      const note = document.createElement("span");
      note.className = "pin-auth-error";
      note.textContent = String(err); // an error message, never markup
      w.replaceChildren(note);
    }
  }
}

function renderSuccess(modal) {
  if (!overlay) return;
  modal.replaceChildren();
  header(modal, "Link your account");
  const p = document.createElement("div");
  p.className = "chat-filter-intro";
  p.textContent = "Your account is linked. Drops and channel points count while you watch, and the sidebar shows channels picked for you.";
  modal.appendChild(p);
  const row = document.createElement("div");
  row.className = "pin-auth-actions";
  const done = document.createElement("button");
  done.className = "pin-auth-btn primary";
  done.textContent = "Done";
  done.addEventListener("click", close);
  row.appendChild(done);
  modal.appendChild(row);
}
