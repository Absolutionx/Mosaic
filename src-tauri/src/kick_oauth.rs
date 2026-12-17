// Kick OAuth 2.1 (Authorization Code + PKCE) and authenticated chat send. Kick's counterpart to
// oauth.rs; see that file for the local-redirect-server strategy. differences: authorization-code +
// PKCE (not implicit), requires a client secret even for PKCE, separate hosts (id.kick.com for auth,
// api.kick.com for REST, neither behind Cloudflare so plain reqwest works), and ~1h tokens refreshed
// on demand. redirect port 17544 (Twitch uses 17543); register http://localhost:17544/ at kick.com/settings/developer

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

// public identifier, safe in source (same reasoning as oauth.rs's CLIENT_ID). both credentials can
// also come from BUILD-time env vars (KICK_CLIENT_ID / KICK_CLIENT_SECRET) so a real secret never has
// to be committed: set them before running the build and option_env! bakes them in
pub const CLIENT_ID: &str = match option_env!("KICK_CLIENT_ID") {
    Some(v) => v,
    None => "01M51TR1P2VSHYHGRNKWGT4ZTP",
};

// Kick demands this on the PKCE token exchange (see header). it ships inside the app (no way around that
// for a desktop client), but it is NOT kept in the source: it comes only from the KICK_CLIENT_SECRET
// environment variable at build time (a GitHub Actions secret for releases; set it yourself for a local
// build). without it the build simply has no Kick login (kick_oauth_configured below)
pub const CLIENT_SECRET: &str = match option_env!("KICK_CLIENT_SECRET") {
    Some(v) => v,
    None => "",
};

const REDIRECT_URI: &str = "http://localhost:17544/";
const REDIRECT_PORT: &str = "17544";

const AUTHORIZE_URL: &str = "https://id.kick.com/oauth/authorize";
const TOKEN_URL: &str = "https://id.kick.com/oauth/token";
const USERS_URL: &str = "https://api.kick.com/public/v1/users";
const CHAT_URL: &str = "https://api.kick.com/public/v1/chat";

// scopes: user:read to identify the account (get_me for the local echo's display name), chat:write to
// send. nothing else, this app doesn't moderate or manage the channel on Kick's side
const SCOPES: &str = "user:read chat:write";

// true once a real client secret has been filled in. the frontend hides the Kick "Log in" button (with a short explainer) while false, so a placeholder build doesn't offer a login that could only fail at the token exchange
#[tauri::command]
pub fn kick_oauth_configured() -> bool {
    !CLIENT_SECRET.is_empty() && !CLIENT_ID.is_empty()
}

// mirrors oauth.rs; separate file so the two providers never clobber each other's stored token

const TOKEN_FILE: &str = "kick_oauth_token.json";

#[derive(Serialize, Deserialize, Clone, Default)]
struct PersistedToken {
    access_token: String,
    refresh_token: String,
}

// stored via secret_store: Windows Credential Manager on Windows, a file elsewhere
fn save_token(app: &AppHandle, tok: &PersistedToken) {
    if let Ok(json) = serde_json::to_string(tok) {
        let _ = crate::secret_store::save(app, TOKEN_FILE, &json);
    }
}

fn load_token(app: &AppHandle) -> Option<PersistedToken> {
    let json = crate::secret_store::load(app, TOKEN_FILE)?;
    serde_json::from_str(&json).ok()
}

fn clear_token_file(app: &AppHandle) {
    crate::secret_store::delete(app, TOKEN_FILE);
}

#[derive(Default)]
struct PendingAuth {
    verifier: String,
    state: String,
}

// one login at a time; a new start_kick_oauth_login overwrites any abandoned prior attempt. global
// rather than per-call because the redirect arrives on a separate connection to the local server, with no handle back to the command that started the flow
static PENDING: Mutex<Option<PendingAuth>> = Mutex::new(None);

// self-contained SHA-256 (FIPS 180-4). inlined rather than pulling in sha2: PKCE needs one hash of one
// short string per login, so a ~40-line dependency-free implementation is the right trade and keeps
// the transitive tree (and its toolchain requirements) smaller. verified against the RFC 7636 test vector in this module's tests
fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    // pad: append 0x80, then zeros, then 64-bit big-endian bit length
    let bitlen = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bitlen.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (i, wi) in w.iter_mut().enumerate().take(16) {
            let j = i * 4;
            *wi = u32::from_be_bytes([chunk[j], chunk[j + 1], chunk[j + 2], chunk[j + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let mut v = h;
        for i in 0..64 {
            let s1 = v[4].rotate_right(6) ^ v[4].rotate_right(11) ^ v[4].rotate_right(25);
            let ch = (v[4] & v[5]) ^ ((!v[4]) & v[6]);
            let t1 = v[7]
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = v[0].rotate_right(2) ^ v[0].rotate_right(13) ^ v[0].rotate_right(22);
            let maj = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
            let t2 = s0.wrapping_add(maj);
            v = [
                t1.wrapping_add(t2),
                v[0],
                v[1],
                v[2],
                v[3].wrapping_add(t1),
                v[4],
                v[5],
                v[6],
            ];
        }
        for i in 0..8 {
            h[i] = h[i].wrapping_add(v[i]);
        }
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

// URL-safe base64 without padding (RFC 7636 code_challenge encoding)
fn b64url_nopad(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity((bytes.len() * 4 + 2) / 3);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | (b[2] as u32);
        out.push(ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(ALPHABET[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(ALPHABET[((n >> 6) & 63) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(ALPHABET[(n & 63) as usize] as char);
        }
    }
    out
}

// a high-entropy random token, base64url-encoded. used for both the PKCE code_verifier and the CSRF state. from the OS RNG via getrandom (already transitive; added explicitly in Cargo.toml)
fn random_token(nbytes: usize) -> String {
    let mut buf = vec![0u8; nbytes];
    getrandom::getrandom(&mut buf).expect("OS RNG unavailable");
    b64url_nopad(&buf)
}

fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[derive(Serialize, Clone)]
struct KickAuthResultEvent {
    ok: bool,
    // logged-in account's Kick username (for the local echo), when ok
    login: Option<String>,
    // present when !ok, a short reason for the status line
    error: Option<String>,
}

// opens Kick's authorize page in the default browser and starts the local redirect server. on success
// emits "kick-oauth-result" with {ok:true, login}; on failure the same event with {ok:false, error}.
// (oauth.rs emits a bare token and lets the frontend validate; here the exchange is server-side, so this reports the final outcome directly.)
#[tauri::command]
pub async fn start_kick_oauth_login(app: AppHandle) -> Result<(), String> {
    if !kick_oauth_configured() {
        return Err("Kick login isn't configured in this build.".into());
    }

    let verifier = random_token(48);
    let challenge = b64url_nopad(&sha256(verifier.as_bytes()));
    let state = random_token(24);

    *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(PendingAuth {
        verifier,
        state: state.clone(),
    });

    let auth_url = format!(
        "{AUTHORIZE_URL}?response_type=code&client_id={}&redirect_uri={}\
         &scope={}&code_challenge={}&code_challenge_method=S256&state={}",
        urlencode(CLIENT_ID),
        urlencode(REDIRECT_URI),
        urlencode(SCOPES),
        urlencode(&challenge),
        urlencode(&state),
    );

    let listener = match TcpListener::bind(format!("127.0.0.1:{REDIRECT_PORT}")).await {
        Ok(l) => l,
        Err(_) => {
            // port busy. ours (a prior attempt's server is still up): reopen the URL so the user can complete it
            // against that server, which reads the PENDING just replaced above. anyone else's: stop
            if KICK_SERVER_RUNNING.load(std::sync::atomic::Ordering::SeqCst) {
                open_browser(&app, &auth_url)?;
                return Ok(());
            }
            *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = None;
            return Err(format!("Another program is using port {REDIRECT_PORT}, which Mosaic's Kick login needs. Close it and try again."));
        }
    };
    // the redirect says "localhost", which a browser may reach over IPv6 ([::1]) first. listen there too, so the
    // code can't land at another program sitting on [::1]:17544 while Mosaic waits on 127.0.0.1 only (the
    // Twitch login does the same, oauth.rs). taken by someone else: stop. no IPv6 on this computer: fine
    let listener_v6 = match TcpListener::bind(format!("[::1]:{REDIRECT_PORT}")).await {
        Ok(l) => Some(l),
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = None;
            return Err(format!("Another program is using port {REDIRECT_PORT}, which Mosaic's Kick login needs. Close it and try again."));
        }
        Err(_) => None,
    };
    KICK_SERVER_RUNNING.store(true, std::sync::atomic::Ordering::SeqCst);

    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(300),
            run_redirect_server(listener, listener_v6, app2),
        )
        .await;
        KICK_SERVER_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
    });

    open_browser(&app, &auth_url)?;
    Ok(())
}

fn open_browser(app: &AppHandle, url: &str) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("Failed to open browser: {e}"))
}

// the page the browser ends on (login_page.html, the same design as Twitch's)
fn done_html(ok: bool) -> String {
    use crate::login_page::{render, State};
    if ok {
        render(State::Ok, "Kick account connected", "Mosaic is now connected to your Kick account.", "")
    } else {
        render(State::Err, "Kick sign-in didn't finish", "Go back to Mosaic and try connecting Kick again.", "")
    }
}

// true while our redirect server holds REDIRECT_PORT (see start: a busy port held by anything else is refused)
static KICK_SERVER_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn pending_state_is(state: Option<&str>) -> bool {
    let guard = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    matches!((guard.as_ref(), state), (Some(p), Some(s)) if p.state == s)
}

async fn run_redirect_server(listener: TcpListener, listener_v6: Option<TcpListener>, app: AppHandle) {
    // only one meaningful request: the browser hitting the redirect URI with ?code&state. loop so a stray favicon/preflight before it doesn't end the server early
    loop {
        // whichever address the browser came in on (127.0.0.1, or [::1] when there is one)
        let accepted = tokio::select! {
            r = listener.accept() => r,
            r = async {
                match &listener_v6 {
                    Some(l) => l.accept().await,
                    None => std::future::pending().await,
                }
            } => r,
        };
        let Ok((mut socket, _)) = accepted else {
            break;
        };
        let mut buf = vec![0u8; 8192];
        // bounded: connections are served one at a time, a silent one must not block the real redirect
        let n = match tokio::time::timeout(std::time::Duration::from_secs(5), socket.read(&mut buf)).await {
            Ok(Ok(n)) => n,
            _ => 0,
        };
        if n == 0 {
            continue;
        }
        let first_line = String::from_utf8_lossy(&buf[..n])
            .lines()
            .next()
            .unwrap_or("")
            .to_string();
        if !first_line.starts_with("GET /") || first_line.contains("favicon") {
            continue;
        }

        let query = first_line
            .split_whitespace()
            .nth(1)
            .and_then(|p| p.split('?').nth(1))
            .unwrap_or("");
        let (mut code, mut state) = (None, None);
        for kv in query.split('&') {
            if let Some(v) = kv.strip_prefix("code=") {
                code = Some(url_decode(v));
            } else if let Some(v) = kv.strip_prefix("state=") {
                state = Some(url_decode(v));
            }
        }

        // only Kick's redirect, carrying the state this login sent, ends the wait. anything else (a web page
        // poking this port, a stale tab) gets a 403 and the login keeps waiting, instead of being thrown away
        if !pending_state_is(state.as_deref()) {
            let _ = socket.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
            continue;
        }
        let outcome = finish_login(&app, code, state).await;
        let status = "200 OK";
        let body = done_html(outcome.is_ok());
        let resp = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = socket.write_all(resp.as_bytes()).await;

        let _ = app.emit(
            "kick-oauth-result",
            match outcome {
                Ok(login) => KickAuthResultEvent {
                    ok: true,
                    login: Some(login),
                    error: None,
                },
                Err(e) => KickAuthResultEvent {
                    ok: false,
                    login: None,
                    error: Some(e),
                },
            },
        );
        break; // one-shot
    }
}

// validates state, exchanges the code, persists tokens, fetches the username. returns the login on success
async fn finish_login(
    app: &AppHandle,
    code: Option<String>,
    state: Option<String>,
) -> Result<String, String> {
    let pending = PENDING.lock().unwrap_or_else(|e| e.into_inner()).take();
    let Some(pending) = pending else {
        return Err("no login in progress".into());
    };
    let code = code.ok_or("authorization was denied or canceled")?;
    // CSRF: the state we get back must equal the one we sent
    if state.as_deref() != Some(pending.state.as_str()) {
        return Err("state mismatch (possible CSRF) - login aborted".into());
    }

    let tok = exchange_code(&code, &pending.verifier).await.map_err(|e| match e {
        TokenError::AppUnavailable(_) => APP_UNAVAILABLE_MSG.to_string(),
        other => format!("Kick login failed: {other}"),
    })?;
    save_token(app, &tok);
    // best-effort username; login still counts as successful if this read fails (send works off broadcaster_user_id, not our name)
    let login = fetch_username(&tok.access_token).await.unwrap_or_default();
    Ok(login)
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: String,
}

// why a token request failed, because each needs a different response:
//   Rejected       - Kick turned down this login itself (revoked, or a refresh token already spent): sign out
//   AppUnavailable - Kick turned down Mosaic's app (invalid_client: secret rotated or app suspended; 429: app
//                    rate-limited). nobody can log in until that's fixed; say so plainly so it gets reported
//   Transient      - network trouble or a Kick server error: keep the login and try again later
#[derive(Debug)]
enum TokenError {
    Rejected(String),
    AppUnavailable(String),
    Transient(String),
}

const APP_UNAVAILABLE_MSG: &str = "Kick login is unavailable right now: Kick refused Mosaic's app (it may be \
rate-limited or suspended). Please report this on Mosaic's GitHub.";

impl TokenError {
    fn user_message(&self) -> String {
        match self {
            TokenError::Rejected(e) => format!("Kick session expired, please log in again ({e})"),
            TokenError::AppUnavailable(_) => APP_UNAVAILABLE_MSG.to_string(),
            TokenError::Transient(e) => format!("Couldn't reach Kick to renew your login, try again in a moment ({e})"),
        }
    }
}

impl std::fmt::Display for TokenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TokenError::Rejected(e) | TokenError::AppUnavailable(e) | TokenError::Transient(e) => f.write_str(e),
        }
    }
}

// sorts a failed token-endpoint answer into the kinds above
fn classify_token_failure(status: reqwest::StatusCode, body: &str) -> TokenError {
    let detail = format!("token endpoint returned {status}: {body}");
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS || body.contains("invalid_client") {
        TokenError::AppUnavailable(detail)
    } else if status.is_server_error() {
        TokenError::Transient(detail)
    } else {
        TokenError::Rejected(detail)
    }
}

async fn post_form(url: &str, form: &[(&str, &str)]) -> Result<TokenResponse, TokenError> {
    let client = crate::http::client();
    let resp = client
        .post(url)
        .form(form)
        .send()
        .await
        .map_err(|e| TokenError::Transient(format!("token request failed: {e}")))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if status == reqwest::StatusCode::TOO_MANY_REQUESTS || body.contains("invalid_client") {
            eprintln!("[kick-oauth] Kick refused Mosaic's app ({status}); the client secret may need rotating, see README");
        }
        return Err(classify_token_failure(status, &body));
    }
    serde_json::from_str(&body).map_err(|e| TokenError::Transient(format!("bad token response: {e}")))
}

async fn exchange_code(code: &str, verifier: &str) -> Result<PersistedToken, TokenError> {
    let t = post_form(
        TOKEN_URL,
        &[
            ("grant_type", "authorization_code"),
            ("client_id", CLIENT_ID),
            ("client_secret", CLIENT_SECRET),
            ("redirect_uri", REDIRECT_URI),
            ("code_verifier", verifier),
            ("code", code),
        ],
    )
    .await?;
    Ok(PersistedToken {
        access_token: t.access_token,
        refresh_token: t.refresh_token,
    })
}

async fn refresh(refresh_token: &str) -> Result<PersistedToken, TokenError> {
    if refresh_token.is_empty() {
        return Err(TokenError::Rejected("no refresh token stored".into()));
    }
    let t = post_form(
        TOKEN_URL,
        &[
            ("grant_type", "refresh_token"),
            ("client_id", CLIENT_ID),
            ("client_secret", CLIENT_SECRET),
            ("refresh_token", refresh_token),
        ],
    )
    .await?;
    Ok(PersistedToken {
        access_token: t.access_token,
        // Kick rotates the refresh token on use; fall back to the old one only if the response omitted a new one
        refresh_token: if t.refresh_token.is_empty() {
            refresh_token.to_string()
        } else {
            t.refresh_token
        },
    })
}

// Kick refresh tokens are single-use: spending one invalidates it. two refreshes at once (a chat send and the
// startup check, two sends right at expiry) would both spend the SAME token and the loser would be rejected,
// which used to sign the user out. so refreshes run one at a time, and one that queued behind another first
// checks whether the stored token already changed and, if so, uses that instead of spending again.
// only a real rejection signs out; a network hiccup or an app-level refusal keeps the login for later
static REFRESH_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn refresh_session(app: &AppHandle, spent_refresh_token: &str) -> Result<PersistedToken, TokenError> {
    let _guard = REFRESH_LOCK.lock().await;
    if let Some(current) = load_token(app) {
        if current.refresh_token != spent_refresh_token {
            return Ok(current); // another caller refreshed while this one waited
        }
    }
    match refresh(spent_refresh_token).await {
        Ok(fresh) => {
            save_token(app, &fresh);
            Ok(fresh)
        }
        Err(e) => {
            if matches!(e, TokenError::Rejected(_)) {
                clear_token_file(app);
            }
            Err(e)
        }
    }
}

async fn fetch_username(access_token: &str) -> Result<String, String> {
    let client = crate::http::client();
    let resp = client
        .get(USERS_URL)
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("users endpoint returned {}", resp.status()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    // public API wraps results as {data: [...]}. the current user is the sole entry; name is the display username
    json.pointer("/data/0/name")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "no username in users response".into())
}

// on startup: if a stored Kick token still identifies a user, report the login so the UI can show
// logged-in state and enable Kick chat input. a failed read triggers one refresh attempt before giving up. returns the login, or Null if not logged in / unrecoverable
#[tauri::command]
pub async fn restore_kick_session(app: AppHandle) -> Result<serde_json::Value, String> {
    let Some(mut tok) = load_token(&app) else {
        return Ok(serde_json::Value::Null);
    };
    // try the stored access token; on failure, refresh once and retry
    if let Ok(login) = fetch_username(&tok.access_token).await {
        return Ok(serde_json::json!({ "login": login }));
    }
    match refresh_session(&app, &tok.refresh_token).await {
        Ok(fresh) => {
            tok = fresh;
            match fetch_username(&tok.access_token).await {
                Ok(login) => Ok(serde_json::json!({ "login": login })),
                // a fresh token that still can't read the user: Kick is having trouble; keep it for next time
                Err(_) => Ok(serde_json::Value::Null),
            }
        }
        // Rejected already signed out; otherwise the login is kept and tried again next start
        Err(_) => Ok(serde_json::Value::Null),
    }
}

#[tauri::command]
pub fn kick_logout(app: AppHandle) {
    clear_token_file(&app);
}

// POSTs one chat message to broadcaster_user_id's channel as the logged-in user. on a 401 (expired
// access token) it refreshes once and retries, so a stale token after ~1h idle heals silently instead
// of surfacing as a failed send. broadcaster_user_id comes from KickLiveInfo (kick.rs), the frontend passes through the value it already has, so this needs no channel lookup
#[tauri::command]
pub async fn kick_send_chat_message(
    app: AppHandle,
    broadcaster_user_id: u64,
    message: String,
) -> Result<(), String> {
    let text = message.trim();
    if text.is_empty() {
        return Err("empty message".into());
    }
    // Kick's chat message cap is 500 chars; reject early with a clear reason rather than let the API 422
    if text.chars().count() > 500 {
        return Err("message exceeds Kick's 500-character limit".into());
    }

    let mut tok = load_token(&app).ok_or("not logged in to Kick")?;

    match post_chat(&tok.access_token, broadcaster_user_id, text).await {
        Ok(()) => Ok(()),
        Err(SendError::Unauthorized) => {
            // access token likely expired: refresh (one at a time, see refresh_session) and retry once
            tok = refresh_session(&app, &tok.refresh_token).await.map_err(|e| e.user_message())?;
            post_chat(&tok.access_token, broadcaster_user_id, text)
                .await
                .map_err(|e| e.to_string())
        }
        Err(other) => Err(other.to_string()),
    }
}

enum SendError {
    Unauthorized,
    Other(String),
}

impl std::fmt::Display for SendError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SendError::Unauthorized => write!(f, "unauthorized"),
            SendError::Other(s) => write!(f, "{s}"),
        }
    }
}

async fn post_chat(
    access_token: &str,
    broadcaster_user_id: u64,
    content: &str,
) -> Result<(), SendError> {
    let client = crate::http::client();
    let resp = client
        .post(CHAT_URL)
        .bearer_auth(access_token)
        .json(&serde_json::json!({
            // "user" posts as the authenticated user (vs "bot"). the broadcaster id targets whose channel to post into
            "type": "user",
            "content": content,
            "broadcaster_user_id": broadcaster_user_id,
        }))
        .send()
        .await
        .map_err(|e| SendError::Other(format!("send request failed: {e}")))?;

    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(SendError::Unauthorized);
    }
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(SendError::Other(format!("Kick API returned {status}: {body}")));
    }
    Ok(())
}

// percent-decode (redirect code/state may be URL-encoded). mirrors oauth.rs's url_decode
fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 3 <= bytes.len() => {
                if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                    if let Ok(byte) = u8::from_str_radix(hex, 16) {
                        out.push(byte as char);
                        i += 3;
                        continue;
                    }
                }
                out.push('%');
                i += 1;
            }
            b'+' => {
                out.push(' ');
                i += 1;
            }
            c => {
                out.push(c as char);
                i += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_matches_rfc7636_example() {
        // the canonical RFC 7636 Appendix B example: this exact verifier must produce this exact challenge.
        // proves our SHA-256 + base64url-nopad pipeline is spec-correct (a wrong challenge means Kick rejects every login at token exchange)
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = b64url_nopad(&sha256(verifier.as_bytes()));
        assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[test]
    fn b64url_has_no_padding_or_plus_slash() {
        let enc = b64url_nopad(&[0xff, 0xff, 0xff, 0xfe]);
        assert!(!enc.contains('='));
        assert!(!enc.contains('+'));
        assert!(!enc.contains('/'));
    }

    #[test]
    fn url_decode_roundtrips_reserved() {
        assert_eq!(url_decode("a%2Bb%20c"), "a+b c");
        assert_eq!(url_decode("plain"), "plain");
    }

    #[test]
    fn random_tokens_are_unique_and_urlsafe() {
        let a = random_token(24);
        let b = random_token(24);
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }
}

#[cfg(test)]
mod fuzz_tests {
    #[test]
    fn redirect_parsing_never_panics() {
        for s in crate::fuzz_support::strings(7, 60_000, 24) {
            let _ = super::url_decode(&s);
        }
    }
}

#[cfg(test)]
mod pending_tests {
    #[test]
    fn only_the_sent_state_matches() {
        *super::PENDING.lock().unwrap() = Some(super::PendingAuth { verifier: "v".into(), state: "abc".into() });
        assert!(super::pending_state_is(Some("abc")));
        assert!(!super::pending_state_is(Some("abd")) && !super::pending_state_is(None) && !super::pending_state_is(Some("")));
        *super::PENDING.lock().unwrap() = None;
        assert!(!super::pending_state_is(Some("abc")));
    }
}

#[cfg(test)]
mod token_error_tests {
    use super::{classify_token_failure, TokenError};
    use reqwest::StatusCode;

    #[test]
    fn failures_are_sorted() {
        assert!(matches!(classify_token_failure(StatusCode::BAD_REQUEST, r#"{"error":"invalid_grant"}"#), TokenError::Rejected(_)));
        assert!(matches!(classify_token_failure(StatusCode::UNAUTHORIZED, r#"{"error":"invalid_client"}"#), TokenError::AppUnavailable(_)));
        assert!(matches!(classify_token_failure(StatusCode::TOO_MANY_REQUESTS, ""), TokenError::AppUnavailable(_)));
        assert!(matches!(classify_token_failure(StatusCode::BAD_GATEWAY, ""), TokenError::Transient(_)));
    }
}
