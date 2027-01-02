// Twitch Helix REST API, proxied through Rust because api.twitch.tv fails inside WebView2. token
// comes from ChatState (where OAuth parks it); commands that require login go through require_auth(),
// the rest send whatever token is available and let the JS side handle a 401

use tauri::State;

use crate::oauth;
use crate::ChatState;

// shared HTTP fetch for both badge endpoints. always attaches Client-ID, and Authorization when a token is available
pub(crate) async fn helix_get(url: &str, access_token: Option<String>) -> Result<String, String> {
    let client = crate::http::client();
    let mut req = client
        .get(url)
        .header("Client-ID", oauth::CLIENT_ID);
    if let Some(token) = access_token {
        req = req.header("Authorization", format!("Bearer {token}"));
    }
    let response = req.send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Request failed with status {}", response.status()));
    }
    response.text().await.map_err(|e| e.to_string())
}

pub(crate) fn require_auth(state: &State<'_, ChatState>) -> Result<(String, String), String> {
    let guard = state.auth.lock().map_err(|e| e.to_string())?;
    let creds = guard
        .as_ref()
        .ok_or_else(|| "Not logged in".to_string())?;
    Ok((creds.access_token.clone(), creds.user_id.clone()))
}

// every followed channel for the logged-in user, paging through /helix/channels/followed until the cursor runs out
#[tauri::command]
pub async fn get_followed_channels(state: State<'_, ChatState>) -> Result<String, String> {
    let (token, user_id) = require_auth(&state)?;

    let mut all = Vec::new();
    let mut cursor: Option<String> = None;

    loop {
        let url = match &cursor {
            Some(c) => format!(
                "https://api.twitch.tv/helix/channels/followed?user_id={user_id}&first=100&after={}", urlencoding_encode(c)
            ),
            None => format!(
                "https://api.twitch.tv/helix/channels/followed?user_id={user_id}&first=100"
            ),
        };
        let body = helix_get(&url, Some(token.clone())).await?;
        let parsed: serde_json::Value =
            serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;

        if let Some(data) = parsed.get("data").and_then(|d| d.as_array()) {
            all.extend(data.clone());
        }

        cursor = parsed
            .get("pagination")
            .and_then(|p| p.get("cursor"))
            .and_then(|c| c.as_str())
            .filter(|c| !c.is_empty())
            .map(|c| c.to_string());

        if cursor.is_none() {
            break;
        }
    }

    serde_json::to_string(&all).map_err(|e| e.to_string())
}

// given broadcaster IDs, returns the subset currently live (with viewer_count/game_name/title/etc) via /helix/streams, chunked at 100 user_id params per request (Helix's max)
#[tauri::command]
pub async fn get_streams_for_users(
    state: State<'_, ChatState>,
    broadcaster_ids: Vec<String>,
) -> Result<String, String> {
    let (token, _) = require_auth(&state)?;
    let broadcaster_ids: Vec<String> = broadcaster_ids.into_iter().filter(|i| twitch_id_ok(i)).collect();

    let fetches = broadcaster_ids
        .chunks(100)
        .filter(|chunk| !chunk.is_empty())
        .map(|chunk| {
            let token = token.clone();
            let params = chunk
                .iter()
                .map(|id| format!("user_id={id}"))
                .collect::<Vec<_>>()
                .join("&");
            async move {
                let url = format!("https://api.twitch.tv/helix/streams?{params}&first=100");
                let body = helix_get(&url, Some(token)).await?;
                let parsed: serde_json::Value = serde_json::from_str(&body)
                    .map_err(|e| format!("Bad JSON from Helix: {e}"))?;
                Ok::<Vec<serde_json::Value>, String>(
                    parsed
                        .get("data")
                        .and_then(|d| d.as_array())
                        .cloned()
                        .unwrap_or_default(),
                )
            }
        });

    let chunked_results = futures_util::future::try_join_all(fetches).await?;
    let all: Vec<serde_json::Value> = chunked_results.into_iter().flatten().collect();

    serde_json::to_string(&all).map_err(|e| e.to_string())
}

// looks up the live-stream record (if any) for a single channel login via /helix/streams?user_login=,
// used by the manual "Watch" button, which (unlike the sidebar/home feed/browse page) starts with only
// a typed name and no stream object, so it has no tags array for the drops banner without a fresh
// lookup. returns "null" (not an error) if the channel isn't live, a normal case
#[tauri::command]
pub async fn get_stream_for_login(
    state: State<'_, ChatState>,
    login: String,
) -> Result<String, String> {
    let (token, _) = require_auth(&state)?;
    let url = format!(
        "https://api.twitch.tv/helix/streams?user_login={}",
        urlencoding_encode(&login)
    );
    let body = helix_get(&url, Some(token)).await?;
    let parsed: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let first = parsed
        .get("data")
        .and_then(|d| d.as_array())
        .and_then(|arr| arr.first())
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    serde_json::to_string(&first).map_err(|e| e.to_string())
}

// single user lookup by login, used when a channel is offline and we have no stream object (hence no user_id) for get_users_info. returns the first user from /helix/users?login=, or an error if the request fails or the login isn't found
#[tauri::command]
pub async fn get_user_by_login(
    state: State<'_, ChatState>,
    login: String,
) -> Result<String, String> {
    let (token, _) = require_auth(&state)?;
    let url = format!(
        "https://api.twitch.tv/helix/users?login={}",
        urlencoding_encode(&login)
    );
    let body = helix_get(&url, Some(token)).await?;
    let parsed: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let user = parsed
        .get("data")
        .and_then(|d| d.as_array())
        .and_then(|arr| arr.first())
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    serde_json::to_string(&user).map_err(|e| e.to_string())
}

// batched profile lookup (avatars + display names) via /helix/users, chunked at 100 ids/request
#[tauri::command]
pub async fn get_users_info(
    state: State<'_, ChatState>,
    user_ids: Vec<String>,
) -> Result<String, String> {
    // logged out: Twitch's public GQL (anon_feed.rs), same rows
    let Ok((token, _)) = require_auth(&state) else {
        return serde_json::to_string(&crate::anon_feed::users(&user_ids).await?).map_err(|e| e.to_string());
    };
    let user_ids: Vec<String> = user_ids.into_iter().filter(|i| twitch_id_ok(i)).collect();

    let fetches = user_ids
        .chunks(100)
        .filter(|chunk| !chunk.is_empty())
        .map(|chunk| {
            let token = token.clone();
            let params = chunk
                .iter()
                .map(|id| format!("id={id}"))
                .collect::<Vec<_>>()
                .join("&");
            async move {
                let url = format!("https://api.twitch.tv/helix/users?{params}");
                let body = helix_get(&url, Some(token)).await?;
                let parsed: serde_json::Value = serde_json::from_str(&body)
                    .map_err(|e| format!("Bad JSON from Helix: {e}"))?;
                Ok::<Vec<serde_json::Value>, String>(
                    parsed
                        .get("data")
                        .and_then(|d| d.as_array())
                        .cloned()
                        .unwrap_or_default(),
                )
            }
        });

    let chunked_results = futures_util::future::try_join_all(fetches).await?;
    let all: Vec<serde_json::Value> = chunked_results.into_iter().flatten().collect();

    serde_json::to_string(&all).map_err(|e| e.to_string())
}

// fetches a channel's past broadcasts (VODs) from /helix/videos. resolves login -> user_id first (one extra Helix call) so the frontend passes only the login it already knows.
// a page at a time: the newest 20, then 40 more per `after` (the previous page's cursor), for Load more and for
// searching a channel with a lot of them. returns {"data": [...], "cursor": "..."}; no cursor means no more.
// kind: "archive" (past broadcasts, the default) or "all" (highlights and uploads too, which the VODs page goes on
// to once the past broadcasts run out: Twitch keeps those only 7 to 60 days)
#[tauri::command]
pub async fn get_videos_for_login(
    state: State<'_, ChatState>,
    login: String,
    after: Option<String>,
    kind: Option<String>,
) -> Result<String, String> {
    let kind = match kind.as_deref() {
        None | Some("archive") => "archive",
        Some("all") => "all",
        Some(_) => return Err("invalid video type".into()),
    };
    let (token, _) = require_auth(&state)?;

    // resolve login -> user_id via /helix/users
    let users_url = format!(
        "https://api.twitch.tv/helix/users?login={}",
        urlencoding_encode(&login)
    );
    let users_body = helix_get(&users_url, Some(token.clone())).await?;
    let users_json: serde_json::Value =
        serde_json::from_str(&users_body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let user_id = users_json
        .get("data")
        .and_then(|d| d.as_array())
        .and_then(|arr| arr.first())
        .and_then(|u| u.get("id"))
        .and_then(|id| id.as_str())
        .ok_or_else(|| format!("No user found for login: {login}"))?
        .to_string();

    if !twitch_id_ok(&user_id) {
        return Err("invalid user".into());
    }

    let after = after.filter(|c| !c.is_empty());
    if after.as_ref().is_some_and(|c| c.len() > 1024) {
        return Err("invalid cursor".into());
    }
    let first = if after.is_some() { 40 } else { 20 };
    let mut vods_url = format!(
        "https://api.twitch.tv/helix/videos?user_id={}&type={}&first={}",
        user_id, kind, first
    );
    if let Some(c) = &after {
        vods_url.push_str(&format!("&after={}", urlencoding_encode(c)));
    }
    let vods_body = helix_get(&vods_url, Some(token)).await?;
    let vods_json: serde_json::Value =
        serde_json::from_str(&vods_body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let data = vods_json
        .get("data")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();
    // Helix hands back a cursor even when this page was the last (a short page, or an empty one after a full
    // one): only offer more after a full page, so Load more never shows for a page that brings nothing
    let cursor = vods_json
        .pointer("/pagination/cursor")
        .and_then(|c| c.as_str())
        .filter(|c| !c.is_empty() && data.len() >= first)
        .map(str::to_string);
    serde_json::to_string(&serde_json::json!({ "data": data, "cursor": cursor })).map_err(|e| e.to_string())
}

// the newest past broadcasts of many channels at once, for the Videos tab (videos-page.js): per_channel of each
// (1-20), six channels at a time. Helix only takes one user_id per /videos call. a channel whose lookup fails is
// left out rather than failing the lot; returns one flat array (each video carries user_login / user_name)
#[tauri::command]
pub async fn get_videos_for_users(
    state: State<'_, ChatState>,
    user_ids: Vec<String>,
    per_channel: u32,
) -> Result<String, String> {
    use futures_util::stream::{self, StreamExt};
    let (token, _) = require_auth(&state)?;
    let per_channel = per_channel.clamp(1, 20);
    let mut ids: Vec<String> = user_ids.into_iter().filter(|i| twitch_id_ok(i)).collect();
    ids.sort();
    ids.dedup();
    ids.truncate(1000);
    // Twitch allows about 800 requests a minute: a long follow list is asked more gently than a usual one
    let at_once = if ids.len() > 300 { 6 } else { 16 };
    let asked = ids.len();
    // each channel's videos go back to text right away ("{...},{...}"): parsed, they take three times the room
    let pages: Vec<Option<String>> = stream::iter(ids)
        .map(|id| {
            let token = token.clone();
            async move {
                let url = format!(
                    "https://api.twitch.tv/helix/videos?user_id={id}&type=archive&first={per_channel}"
                );
                let mut answer = helix_get(&url, Some(token.clone())).await;
                if answer.is_err() {
                    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
                    answer = helix_get(&url, Some(token)).await;
                }
                match answer {
                    Ok(body) => Some(
                        serde_json::from_str::<serde_json::Value>(&body)
                            .ok()
                            .and_then(|v| Some(video_rows(v.get("data")?.as_array()?)))
                            .unwrap_or_default(),
                    ),
                    Err(e) => {
                        eprintln!("[videos] channel {id}: {e}");
                        None
                    }
                }
            }
        })
        .buffer_unordered(at_once)
        .collect()
        .await;
    // not one answered (offline): an error, or it would read as "nobody has videos"
    if asked > 0 && pages.iter().all(Option::is_none) {
        return Err("Twitch didn't answer".into());
    }
    Ok(joined_rows(pages))
}

// each channel's rows as one list
fn joined_rows(pages: Vec<Option<String>>) -> String {
    let mut out = String::with_capacity(pages.iter().flatten().map(|p| p.len() + 1).sum::<usize>() + 2);
    out.push('[');
    for p in pages.into_iter().flatten().filter(|p| !p.is_empty()) {
        if out.len() > 1 { out.push(','); }
        out.push_str(&p);
    }
    out.push(']');
    out
}

fn video_rows(rows: &[serde_json::Value]) -> String {
    rows.iter().map(|r| r.to_string()).collect::<Vec<_>>().join(",")
}

// fetches the muted (DMCA/copyright) segment ranges for one VOD via /helix/videos?id=. each segment
// is {duration, offset} in seconds, Twitch mutes the audio (not video) for that range rather than
// removing the VOD. per a confirmed Twitch bug (twitchdev/issues#501), muted_segments is only
// populated with a USER access token, an app token gets null even for VODs that visibly have muted
// segments; require_auth only succeeds with a real user token, so this avoids that trap naturally.
// still returns an empty list (not an error) if the caller isn't logged in
#[tauri::command]
pub async fn get_vod_muted_segments(
    state: State<'_, ChatState>,
    video_id: String,
) -> Result<String, String> {
    let (token, _) = require_auth(&state)?;
    if !twitch_id_ok(&video_id) {
        return Err("invalid video".into());
    }

    let url = format!("https://api.twitch.tv/helix/videos?id={}", video_id);
    let body = helix_get(&url, Some(token)).await?;
    let json: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;

    let segments = json
        .get("data")
        .and_then(|d| d.as_array())
        .and_then(|arr| arr.first())
        .and_then(|video| video.get("muted_segments"))
        .cloned()
        .filter(|v| !v.is_null())
        .unwrap_or_else(|| serde_json::json!([]));

    serde_json::to_string(&segments).map_err(|e| e.to_string())
}

// returns the id and creation timestamp of the currently-recording VOD for a live channel, enabling
// live-DVR: seeking past the MSE relay's buffer by switching to HLS.js on the in-progress VOD. Twitch
// creates the VOD at stream start; it appears in /helix/videos as the most recent archive,
// distinguished from finished VODs by its thumbnail_url still containing the "%{width}x%{height}"
// template placeholder rather than a resolved URL. errors if the channel has no live VOD (VODs disabled, not live, or not created yet)
#[tauri::command]
pub async fn get_live_vod_info(
    state: State<'_, ChatState>,
    login: String,
) -> Result<String, String> {
    let (token, _) = require_auth(&state)?;

    // resolve login -> user_id
    let users_url = format!(
        "https://api.twitch.tv/helix/users?login={}",
        urlencoding_encode(&login)
    );
    let users_body = helix_get(&users_url, Some(token.clone())).await?;
    let users_json: serde_json::Value =
        serde_json::from_str(&users_body).map_err(|e| format!("Bad JSON: {e}"))?;
    let user_id = users_json
        .get("data").and_then(|d| d.as_array()).and_then(|a| a.first())
        .and_then(|u| u.get("id")).and_then(|id| id.as_str())
        .ok_or_else(|| format!("No user found for login: {login}"))?
        .to_string();

    // fetch the most recent archive VOD, the in-progress one is always first
    let vods_url = format!(
        "https://api.twitch.tv/helix/videos?user_id={}&type=archive&first=1",
        user_id
    );
    let vods_body = helix_get(&vods_url, Some(token)).await?;
    let vods_json: serde_json::Value =
        serde_json::from_str(&vods_body).map_err(|e| format!("Bad JSON: {e}"))?;

    let video = vods_json
        .get("data").and_then(|d| d.as_array()).and_then(|a| a.first())
        .ok_or_else(|| "No VOD found - channel may have VODs disabled or not be live".to_string())?;

    // a currently-recording VOD has a template thumbnail URL, not a real one, which distinguishes it from a finished stream's VOD that happens to be the most recent archive
    let thumb = video.get("thumbnail_url").and_then(|t| t.as_str()).unwrap_or("");
    if !thumb.contains("%{width}") {
        return Err("Most recent VOD is not currently recording (stream may be offline or VODs disabled)".to_string());
    }

    let video_id = video.get("id").and_then(|v| v.as_str())
        .ok_or("VOD has no id")?;
    let created_at = video.get("created_at").and_then(|v| v.as_str())
        .ok_or("VOD has no created_at")?;

    Ok(serde_json::json!({
        "video_id": video_id,
        "created_at": created_at
    }).to_string())
}

// fetches a page of VOD chat replay from the (deprecated but still functional) Kraken v5 comments
// endpoint. returns the raw JSON so JS can render messages at the right timestamps. cursor is the
// pagination token from the previous call (empty for the first page); offset_seconds is where in the VOD to start (ignored after the first page, the cursor takes over)
#[tauri::command]
pub async fn get_vod_chat(
    _state: State<'_, ChatState>,
    video_id: String,
    offset_seconds: f64,
    cursor: String,
) -> Result<String, String> {
    // Twitch's Kraken v5 API was shut down in Feb 2023. VOD chat is now only available via Twitch's
    // internal GQL endpoint. we use the same public Client-ID the twitch.tv web app uses, with the
    // VideoCommentsByOffsetOrCursor persisted query that's been stable since mid-2021. no user token
    // needed for public VODs. GQL persisted query hash for VideoCommentsByOffsetOrCursor:
    const GQL_URL: &str = "https://gql.twitch.tv/gql";
    const GQL_CLIENT_ID: &str = "kimne78kx3ncx6brgo4mv6wki5h1ko";
    const QUERY_HASH: &str =
        "b70a3591ff0f4e0313d126c6a1502d79a1c02baebb288227c582044aa76adf6a";

    let body = if cursor.is_empty() {
        serde_json::json!([{
            "operationName": "VideoCommentsByOffsetOrCursor",
            "variables": {
                "videoID": video_id,
                "contentOffsetSeconds": offset_seconds as i64
            },
            "extensions": {
                "persistedQuery": {
                    "version": 1,
                    "sha256Hash": QUERY_HASH
                }
            }
        }])
    } else {
        serde_json::json!([{
            "operationName": "VideoCommentsByOffsetOrCursor",
            "variables": {
                "videoID": video_id,
                "cursor": cursor
            },
            "extensions": {
                "persistedQuery": {
                    "version": 1,
                    "sha256Hash": QUERY_HASH
                }
            }
        }])
    };

    let client = crate::http::client();
    let response = client
        .post(GQL_URL)
        .header("Client-ID", GQL_CLIENT_ID)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !response.status().is_success() {
        return Err(format!("GQL request failed: {}", response.status()));
    }
    response.text().await.map_err(|e| e.to_string())
}

// ---- VOD top clips ----
// "1h2m3s" / "45m10s" / "30s" (Helix video duration) -> seconds
fn parse_twitch_duration(d: &str) -> u64 {
    let (mut total, mut num) = (0u64, 0u64);
    for c in d.chars() {
        // saturating: an absurd digit run (Twitch never sends one, the fuzz test does) can't overflow
        if let Some(v) = c.to_digit(10) {
            num = num.saturating_mul(10).saturating_add(v as u64);
        } else {
            total = total.saturating_add(num.saturating_mul(match c { 'h' => 3600, 'm' => 60, _ => 1 }));
            num = 0;
        }
    }
    total.saturating_add(num)
}

// The most-viewed clips made from a Twitch VOD, with where each sits in the VOD, for the seek-bar clip
// markers and the "Top clips" list. Helix Get Clips can't filter by video, so: look the VOD up (channel,
// start time, length), fetch the channel's clips created from the stream's start to 3 days after it ended
// (catching clips made from the VOD afterwards), and keep the ones whose video_id is this VOD and that
// have a vod_offset (Twitch leaves it null for clips it hasn't processed). Up to 10 pages (1000 clips),
// sorted by views, top 25 returned.
#[tauri::command]
pub async fn get_vod_top_clips(
    state: State<'_, ChatState>,
    video_id: String,
) -> Result<serde_json::Value, String> {
    use chrono::{SecondsFormat, Utc};
    if video_id.is_empty() || !video_id.chars().all(|c| c.is_ascii_digit()) {
        return Err("not a Twitch VOD id".to_string());
    }
    let (token, _) = require_auth(&state)?;

    let body = helix_get(
        &format!("https://api.twitch.tv/helix/videos?id={video_id}"),
        Some(token.clone()),
    )
    .await?;
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let video = json.pointer("/data/0").ok_or_else(|| "VOD not found".to_string())?;
    let user_id = video["user_id"].as_str().unwrap_or("").to_string();
    let created = video["created_at"].as_str().unwrap_or("");
    let duration = parse_twitch_duration(video["duration"].as_str().unwrap_or(""));
    if user_id.is_empty() {
        return Err("VOD has no broadcaster".to_string());
    }
    let start = chrono::DateTime::parse_from_rfc3339(created)
        .map_err(|e| e.to_string())?
        .with_timezone(&Utc);
    let end = (start + chrono::Duration::seconds(duration as i64) + chrono::Duration::days(3)).min(Utc::now());
    let started_at = start.to_rfc3339_opts(SecondsFormat::Secs, true);
    let ended_at = end.to_rfc3339_opts(SecondsFormat::Secs, true);

    let mut clips: Vec<serde_json::Value> = Vec::new();
    let mut cursor = String::new();
    for _ in 0..10 {
        let mut url = format!(
            "https://api.twitch.tv/helix/clips?broadcaster_id={user_id}&started_at={started_at}&ended_at={ended_at}&first=100"
        );
        if !cursor.is_empty() {
            url.push_str(&format!("&after={}", urlencoding_encode(&cursor)));
        }
        let page_body = helix_get(&url, Some(token.clone())).await?;
        let page: serde_json::Value = serde_json::from_str(&page_body).map_err(|e| e.to_string())?;
        if let Some(arr) = page["data"].as_array() {
            for c in arr {
                if c["video_id"].as_str() != Some(video_id.as_str()) {
                    continue;
                }
                let Some(offset) = c["vod_offset"].as_f64() else { continue };
                clips.push(serde_json::json!({
                    "id": c["id"],
                    "title": c["title"],
                    "views": c["view_count"],
                    "offset": offset,
                    "duration": c["duration"],
                    "thumbnail": c["thumbnail_url"],
                    "url": c["url"],
                    "creator": c["creator_name"],
                }));
            }
        }
        cursor = page
            .pointer("/pagination/cursor")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if cursor.is_empty() {
            break;
        }
    }
    clips.sort_by(|a, b| {
        b["views"].as_u64().unwrap_or(0).cmp(&a["views"].as_u64().unwrap_or(0))
    });
    clips.truncate(25);
    Ok(serde_json::json!({ "clips": clips }))
}

// ---- clip cards in chat ----
// details for one clip (title, channel, views, length, thumbnail, clipper) so a clip link in chat can
// show as a card. slug validated to a clip id; an unknown/deleted clip returns null (the link stays a link)
#[tauri::command]
pub async fn get_clip_info(
    state: State<'_, ChatState>,
    slug: String,
) -> Result<serde_json::Value, String> {
    if slug.is_empty() || slug.len() > 100 || !slug.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("invalid clip id".to_string());
    }
    let (token, _) = require_auth(&state)?;
    let body = helix_get(&format!("https://api.twitch.tv/helix/clips?id={slug}"), Some(token)).await?;
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let Some(c) = json.pointer("/data/0") else { return Ok(serde_json::Value::Null) };
    Ok(serde_json::json!({
        "slug": slug,
        "title": c["title"],
        "channel": c["broadcaster_name"],
        "creator": c["creator_name"],
        "views": c["view_count"],
        "duration": c["duration"],
        "thumbnail": c["thumbnail_url"],
        "created_at": c["created_at"],
        "url": c["url"],
    }))
}

// ---- VOD chat heatmap ----
// Samples VOD chat activity at many positions for the seek-bar heatmap. For each requested offset,
// fetches ONE page of VOD chat starting there (same GQL query as get_vod_chat, first-page form) and
// returns only compact stats: how many comments the page had and the time span they cover. The frontend
// turns that into messages/second per sample. Parsing happens here so the webview never receives the
// full comment payloads (a couple hundred pages of them). Fetches run concurrently, capped at
// HEATMAP_CONCURRENCY to stay polite to Twitch. Per-sample failures are reported, not fatal.
const HEATMAP_CONCURRENCY: usize = 6;

async fn vod_chat_page_stats(
    client: &reqwest::Client,
    video_id: &str,
    offset_seconds: f64,
) -> Result<(usize, f64, f64), String> {
    const GQL_URL: &str = "https://gql.twitch.tv/gql";
    const GQL_CLIENT_ID: &str = "kimne78kx3ncx6brgo4mv6wki5h1ko";
    const QUERY_HASH: &str =
        "b70a3591ff0f4e0313d126c6a1502d79a1c02baebb288227c582044aa76adf6a";
    let body = serde_json::json!([{
        "operationName": "VideoCommentsByOffsetOrCursor",
        "variables": { "videoID": video_id, "contentOffsetSeconds": offset_seconds as i64 },
        "extensions": { "persistedQuery": { "version": 1, "sha256Hash": QUERY_HASH } }
    }]);
    let resp = client
        .post(GQL_URL)
        .header("Client-ID", GQL_CLIENT_ID)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GQL request failed: {}", resp.status()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let edges = json
        .pointer("/0/data/video/comments/edges")
        .and_then(|e| e.as_array())
        .cloned()
        .unwrap_or_default();
    let offsets: Vec<f64> = edges
        .iter()
        .filter_map(|e| e.pointer("/node/contentOffsetSeconds").and_then(|v| v.as_f64()))
        .collect();
    let first = offsets.iter().cloned().fold(f64::INFINITY, f64::min);
    let last = offsets.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    if offsets.is_empty() {
        Ok((0, offset_seconds, offset_seconds))
    } else {
        Ok((offsets.len(), first, last))
    }
}

#[tauri::command]
pub async fn get_vod_chat_density(
    video_id: String,
    offsets: Vec<f64>,
) -> Result<Vec<serde_json::Value>, String> {
    use futures_util::stream::{self, StreamExt};
    let client = crate::http::client();
    let results: Vec<(f64, Result<(usize, f64, f64), String>)> = stream::iter(offsets.into_iter().map(|off| {
        let client = client.clone();
        let vid = video_id.clone();
        async move { (off, vod_chat_page_stats(&client, &vid, off).await) }
    }))
    .buffer_unordered(HEATMAP_CONCURRENCY)
    .collect()
    .await;
    Ok(results
        .into_iter()
        .map(|(off, r)| match r {
            Ok((count, first, last)) => serde_json::json!({
                "offset": off, "count": count, "first": first, "last": last
            }),
            Err(_) => serde_json::json!({ "offset": off, "error": true }),
        })
        .collect())
}

// how many live streams to sample when approximating per-category viewer counts (see
// get_category_viewer_counts). larger = more accurate for lower-ranked categories at the cost of more
// Helix requests (paged at 100) and a slower Browse load; 1000 covers every category visible before "Show more"
const CATEGORY_VIEWER_SAMPLE_SIZE: usize = 1000;

// approximates live viewer and channel count per category by aggregating a sample of top streams,
// NOT exhaustive, and NOT the number twitch.tv shows (that comes from an internal service Helix doesn't
// expose; the Twitch dev forums confirm this has never been in the public API). the closest honest
// substitute: real currently-live counts, only as complete as the sample. good enough to rank and size the Browse cards
#[tauri::command]
pub async fn get_category_viewer_counts(state: State<'_, ChatState>) -> Result<String, String> {
    let token = state
        .auth
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|a| a.access_token.clone());
    if token.is_none() {
        return serde_json::to_string(&crate::anon_feed::category_counts().await?).map_err(|e| e.to_string());
    }

    let mut by_game: std::collections::HashMap<String, (i64, i64)> = std::collections::HashMap::new();
    let mut cursor: Option<String> = None;
    let mut fetched = 0usize;

    while fetched < CATEGORY_VIEWER_SAMPLE_SIZE {
        let url = match &cursor {
            Some(c) => format!("https://api.twitch.tv/helix/streams?first=100&after={}", urlencoding_encode(c)),
            None => "https://api.twitch.tv/helix/streams?first=100".to_string(),
        };
        let body = helix_get(&url, token.clone()).await?;
        let parsed: serde_json::Value =
            serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;

        let Some(data) = parsed.get("data").and_then(|d| d.as_array()) else { break };
        if data.is_empty() { break; }

        for stream in data {
            let Some(game_id) = stream.get("game_id").and_then(|v| v.as_str()) else { continue };
            if game_id.is_empty() { continue; }
            let viewers = stream.get("viewer_count").and_then(|v| v.as_i64()).unwrap_or(0);
            let entry = by_game.entry(game_id.to_string()).or_insert((0, 0));
            entry.0 += viewers;
            entry.1 += 1;
        }
        fetched += data.len();

        cursor = parsed
            .get("pagination")
            .and_then(|p| p.get("cursor"))
            .and_then(|c| c.as_str())
            .filter(|c| !c.is_empty())
            .map(|c| c.to_string());
        if cursor.is_none() { break; }
    }

    // {game_id: {viewer_count, channel_count}}, aggregated server-side so the frontend never parses the ~1000 stream objects itself, just looks up its game_id
    let mut out: serde_json::Map<String, serde_json::Value> = by_game
        .into_iter()
        .map(|(game_id, (viewers, channels))| {
            (game_id, serde_json::json!({ "viewer_count": viewers, "channel_count": channels }))
        })
        .collect();
    // Twitch's own counts for the top 100 categories over the estimates (a sample of the biggest streams comes out
    // well short, and Browse's Following tab shows the real number for the same category)
    match crate::anon_feed::category_counts().await {
        Ok(serde_json::Value::Object(exact)) => out.extend(exact),
        Ok(_) => {}
        Err(e) => eprintln!("[browse] category counts are estimates only: {e}"),
    }
    serde_json::to_string(&out).map_err(|e| e.to_string())
}

// top live channels overall, sorted by viewer count, the closest PUBLIC equivalent to the official
// site's personalized "Live Channels" rail. there's no public Helix endpoint for personalized
// recommendations (the real site's is an internal GraphQL service), so this substitutes general top-viewed live channels, needing only Client-ID
#[tauri::command]
pub async fn get_top_live_streams(state: State<'_, ChatState>) -> Result<String, String> {
    let token = state
        .auth
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|a| a.access_token.clone());
    if token.is_none() {
        let (rows, _) = crate::anon_feed::top_streams(None, 100).await?;
        return serde_json::to_string(&rows).map_err(|e| e.to_string());
    }
    let body = helix_get("https://api.twitch.tv/helix/streams?first=100", token).await?;
    let parsed: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let data = parsed
        .get("data")
        .cloned()
        .unwrap_or_else(|| serde_json::Value::Array(vec![]));
    serde_json::to_string(&data).map_err(|e| e.to_string())
}

// cursor-paginated sibling of get_top_live_streams, for the Browse page's Live Channels tab, which
// infinite-scrolls through every live channel like the Categories grid. kept separate rather than
// adding a cursor param to get_top_live_streams, which home.js and sidebar.js also call expecting a
// flat array; changing its shape would break them. same {"streams": [...], "cursor": ...} envelope as get_top_games
#[tauri::command]
pub async fn get_live_streams_page(
    state: State<'_, ChatState>,
    cursor: Option<String>,
    languages: Option<Vec<String>>,
) -> Result<String, String> {
    let langs = clean_languages(languages);
    let token = state
        .auth
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|a| a.access_token.clone());
    if token.is_none() {
        let (rows, next) = crate::anon_feed::top_streams_in(cursor, 100, &langs).await?;
        return serde_json::to_string(&serde_json::json!({ "streams": rows, "cursor": next })).map_err(|e| e.to_string());
    }

    let lq = language_query(&langs);
    let url = match &cursor {
        Some(c) => format!("https://api.twitch.tv/helix/streams?first=100{lq}&after={}", urlencoding_encode(c)),
        None => format!("https://api.twitch.tv/helix/streams?first=100{lq}"),
    };
    let body = helix_get(&url, token).await?;
    let parsed: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;

    let streams = parsed
        .get("data")
        .cloned()
        .unwrap_or_else(|| serde_json::Value::Array(vec![]));
    let next_cursor = parsed
        .get("pagination")
        .and_then(|p| p.get("cursor"))
        .and_then(|c| c.as_str())
        .filter(|c| !c.is_empty());

    serde_json::to_string(&serde_json::json!({
        "streams": streams,
        "cursor": next_cursor,
    }))
    .map_err(|e| e.to_string())
}

// live streams for a hand-picked set of games, for home-feed rows like "RPGs". Twitch's directory
// groups by genre via an internal service not in public Helix, so the closest public equivalent is
// resolving a few representative names to game_ids (one request; Helix accepts multiple name params) and pulling /helix/streams for them together, sorted by viewer count
#[tauri::command]
pub async fn get_streams_for_game_names(
    state: State<'_, ChatState>,
    game_names: Vec<String>,
) -> Result<String, String> {
    let token = state
        .auth
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|a| a.access_token.clone());

    if game_names.is_empty() {
        return Ok("[]".to_string());
    }
    if token.is_none() {
        return serde_json::to_string(&crate::anon_feed::streams_for_game_names(&game_names, 30).await?).map_err(|e| e.to_string());
    }

    let name_params = game_names
        .iter()
        .map(|n| format!("name={}", urlencoding_encode(n)))
        .collect::<Vec<_>>()
        .join("&");
    let games_url = format!("https://api.twitch.tv/helix/games?{name_params}");
    let games_body = helix_get(&games_url, token.clone()).await?;
    let games_parsed: serde_json::Value =
        serde_json::from_str(&games_body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let game_ids: Vec<String> = games_parsed
        .get("data")
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|g| g.get("id").and_then(|i| i.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    if game_ids.is_empty() {
        return Ok("[]".to_string());
    }

    let game_id_params = game_ids
        .iter()
        .map(|id| format!("game_id={id}"))
        .collect::<Vec<_>>()
        .join("&");
    let streams_url = format!("https://api.twitch.tv/helix/streams?{game_id_params}&first=100");
    let streams_body = helix_get(&streams_url, token).await?;
    let streams_parsed: serde_json::Value =
        serde_json::from_str(&streams_body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let mut data: Vec<serde_json::Value> = streams_parsed
        .get("data")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();

    // Helix returns each game_id's results in its own block, not merged by viewer count, re-sort across the combined set so the row reads highest-first like a real category page
    data.sort_by_key(|s| {
        std::cmp::Reverse(s.get("viewer_count").and_then(|v| v.as_i64()).unwrap_or(0))
    });

    serde_json::to_string(&data).map_err(|e| e.to_string())
}

// fuzzy category search, backing the Browse page's "Search Category Tags" box, matches by partial
// name, unlike get_streams_for_game_names (and /helix/games?name=) which resolve an EXACT name to its
// id. returns the same shape as get_top_games's cards (id/name/box_art_url) so the frontend reuses its card renderer
#[tauri::command]
pub async fn search_categories(
    state: State<'_, ChatState>,
    query: String,
) -> Result<String, String> {
    let token = state
        .auth
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|a| a.access_token.clone());

    if query.trim().is_empty() {
        return Ok("[]".to_string());
    }
    if token.is_none() {
        return serde_json::to_string(&crate::anon_feed::search_categories(query.trim()).await?).map_err(|e| e.to_string());
    }

    let url = format!(
        "https://api.twitch.tv/helix/search/categories?query={}&first=40",
        urlencoding_encode(query.trim())
    );
    let body = helix_get(&url, token).await?;
    let parsed: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let data = parsed
        .get("data")
        .cloned()
        .unwrap_or_else(|| serde_json::Value::Array(vec![]));
    serde_json::to_string(&data).map_err(|e| e.to_string())
}

// fetches one page of the top games/categories by current viewer count, the category-cards grid for
// the Browse page. cursor is the pagination token from the previous call (None for the first); a null
// cursor means Twitch has no more categories with a live viewer right now, the real end of the list.
// previously this returned a single fixed batch (200 items), so "Show more" could only reveal what was
// already fetched, even though Twitch's directory keeps going for thousands. this makes each page a fresh on-demand request, removing the cap
const GAMES_PAGE_SIZE: &str = "100"; // Helix's own max page size for this endpoint

#[tauri::command]
pub async fn get_top_games(
    state: State<'_, ChatState>,
    cursor: Option<String>,
    genre: Option<String>, // one of Twitch's category tag ids (browse.js GENRES)
) -> Result<String, String> {
    if let Some(tag) = genre {
        let (games, next) = crate::anon_feed::genre_games(&tag, cursor).await?;
        return serde_json::to_string(&serde_json::json!({ "games": games, "cursor": next })).map_err(|e| e.to_string());
    }
    let token = state
        .auth
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|a| a.access_token.clone());
    if token.is_none() {
        let (games, next) = crate::anon_feed::top_games(cursor).await?;
        return serde_json::to_string(&serde_json::json!({ "games": games, "cursor": next })).map_err(|e| e.to_string());
    }

    let url = match &cursor {
        Some(c) => format!("https://api.twitch.tv/helix/games/top?first={GAMES_PAGE_SIZE}&after={}", urlencoding_encode(c)),
        None => format!("https://api.twitch.tv/helix/games/top?first={GAMES_PAGE_SIZE}"),
    };
    let body = helix_get(&url, token).await?;
    let parsed: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;

    let games = parsed
        .get("data")
        .cloned()
        .unwrap_or_else(|| serde_json::Value::Array(vec![]));
    let next_cursor = parsed
        .get("pagination")
        .and_then(|p| p.get("cursor"))
        .and_then(|c| c.as_str())
        .filter(|c| !c.is_empty());

    serde_json::to_string(&serde_json::json!({
        "games": games,
        "cursor": next_cursor,
    }))
    .map_err(|e| e.to_string())
}

// live streams for a single game_id, sorted by viewer count, the streams grid after drilling into
// one category on Browse. separate from get_streams_for_game_names (which resolves names to ids first for the home feed's RPG list); here we already have the id from a get_top_games card
#[tauri::command]
pub async fn get_streams_for_game_id(
    state: State<'_, ChatState>,
    game_id: String,
    first: Option<u32>, // how many (100 without it)
) -> Result<String, String> {
    let first = first.unwrap_or(100).clamp(1, 100);
    let token = state
        .auth
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|a| a.access_token.clone());
    if !twitch_id_ok(&game_id) {
        return Err("invalid category".into());
    }
    if token.is_none() {
        return serde_json::to_string(&crate::anon_feed::streams_for_game(&game_id, first as usize).await?).map_err(|e| e.to_string());
    }
    let url = format!("https://api.twitch.tv/helix/streams?game_id={game_id}&first={first}");
    let body = helix_get(&url, token).await?;
    let parsed: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let data = parsed
        .get("data")
        .cloned()
        .unwrap_or_else(|| serde_json::Value::Array(vec![]));
    serde_json::to_string(&data).map_err(|e| e.to_string())
}

// one page of a category's live streams plus the cursor for the next, {"streams": [...], "cursor": ...} like
// a channel's About section under the player (channel-about.js): bio, followers, social links and panels,
// from Twitch's public GQL like twitch.tv's own About page. No token needed or sent
#[tauri::command]
pub async fn get_channel_about(login: String) -> Result<serde_json::Value, String> {
    let login = login.trim().to_ascii_lowercase();
    if login.is_empty() || login.len() > 25 || !login.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err("not a Twitch channel name".into());
    }
    crate::anon_feed::about(&login).await
}

// get_live_streams_page: Browse's category page and its Load more button (it used to stop at the first 100).
// get_streams_for_game_id stays a flat first page for home.js
#[tauri::command]
pub async fn get_streams_for_game_page(
    state: State<'_, ChatState>,
    game_id: String,
    cursor: Option<String>,
    languages: Option<Vec<String>>,
) -> Result<String, String> {
    let langs = clean_languages(languages);
    if game_id.is_empty() || !game_id.chars().all(|c| c.is_ascii_digit()) {
        return Err("invalid category".into());
    }
    let cursor = cursor.filter(|c| !c.is_empty());
    let token = state
        .auth
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|a| a.access_token.clone());
    if token.is_none() {
        let (rows, next) = crate::anon_feed::streams_for_game_page(&game_id, cursor, &langs).await?;
        return serde_json::to_string(&serde_json::json!({ "streams": rows, "cursor": next })).map_err(|e| e.to_string());
    }
    let url = match &cursor {
        Some(c) => format!("https://api.twitch.tv/helix/streams?game_id={game_id}&first=100{}&after={}", language_query(&langs), urlencoding_encode(c)),
        None => format!("https://api.twitch.tv/helix/streams?game_id={game_id}&first=100{}", language_query(&langs)),
    };
    let body = helix_get(&url, token).await?;
    let parsed: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let streams = parsed.get("data").cloned().unwrap_or_else(|| serde_json::Value::Array(vec![]));
    // Helix can hand back a cursor with an empty last page: no rows, no more
    let next = parsed["pagination"]["cursor"]
        .as_str()
        .filter(|c| !c.is_empty() && streams.as_array().is_some_and(|a| !a.is_empty()))
        .map(str::to_owned);
    serde_json::to_string(&serde_json::json!({ "streams": streams, "cursor": next })).map_err(|e| e.to_string())
}

// Browse's Language filter: the language codes to keep, checked (Helix wants ISO 639-1 like "en", plus its
// "other" and "asl"), at most 20 (Helix takes up to 100)
pub(crate) fn clean_languages(languages: Option<Vec<String>>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for l in languages.unwrap_or_default() {
        let l = l.trim().to_ascii_lowercase();
        let ok = (2..=5).contains(&l.len()) && l.chars().all(|c| c.is_ascii_lowercase() || c == '-');
        if ok && !out.contains(&l) {
            out.push(l);
        }
        if out.len() >= 20 {
            break;
        }
    }
    out
}

// "&language=en&language=de" for a Helix /streams URL ("" for every language)
fn language_query(langs: &[String]) -> String {
    langs.iter().map(|l| format!("&language={}", urlencoding_encode(l))).collect()
}

// a Twitch user/channel/game/video id: digits only (Twitch's are numeric). checked before an id goes into a
// Helix URL, so a value from the webview can't add query parameters to an authenticated request
pub(crate) fn twitch_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 20 && id.bytes().all(|b| b.is_ascii_digit())
}

// minimal percent-encoding for game names in query params (spaces, etc.), avoids pulling in a full urlencoding/url crate for this one narrow use
pub(crate) fn urlencoding_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for byte in s.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{:02X}", byte)),
        }
    }
    out
}

// pinned chat messages via Twitch's private GQL (GetPinnedChat). the official Helix pinned-message
// endpoint is moderator-only, so for a regular viewer this GQL op is the only way to read pins.
// PROBE: uses the Twitch Android client id (kd1unb4b3q4t58fwlpcbzcbnm76a8fp, which is integrity-free
// for this op) together with the logged-in user's existing OAuth token. that token was minted for a
// different client id, so Twitch may reject the pairing; if so we surface the exact error rather than
// failing silently, so we can decide whether an Android device-login flow is worth adding.
// hash captured by the StreamNook project (2026-03-25); response shape mirrors theirs.
#[tauri::command]
pub async fn get_pinned_chat_messages(
    channel_id: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    // uses the Android device-login token (see twitch_device_auth); the web-login token is rejected by
    // this GQL op. not connected -> no pins (not an error)
    let token = match crate::twitch_device_auth::get_device_token(&app).await {
        Some(t) => t,
        None => return Ok(serde_json::json!([])),
    };

    const GQL_URL: &str = "https://gql.twitch.tv/gql";
    const HASH: &str = "2d099d4c9b6af80a07d8440140c4f3dbb04d516b35c401aab7ce8f60765308d5";

    let body = serde_json::json!({
        "operationName": "GetPinnedChat",
        "variables": { "channelID": channel_id, "count": 10 },
        "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
    });

    let client = crate::http::client();
    let response = client
        .post(GQL_URL)
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .header("Accept", "*/*")
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| format!("pinned request failed: {e}"))?;

    let status = response.status();
    let text = response.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("GetPinnedChat HTTP {status}: {text}"));
    }

    let json: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("GetPinnedChat parse error: {e}"))?;
    if let Some(errors) = json.get("errors") {
        return Err(format!("GetPinnedChat GQL errors: {errors}"));
    }

    let mut pins = Vec::new();
    if let Some(edges) = json
        .pointer("/data/channel/pinnedChatMessages/edges")
        .and_then(|v| v.as_array())
    {
        for edge in edges {
            let node = match edge.get("node") {
                Some(n) => n,
                None => continue,
            };
            let msg = node
                .pointer("/pinnedMessage/content/text")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if msg.is_empty() {
                continue;
            }
            pins.push(serde_json::json!({
                "message_id": node.pointer("/pinnedMessage/id").and_then(|v| v.as_str()).unwrap_or(""),
                "text": msg,
                "sender_name": node.pointer("/pinnedMessage/sender/displayName").and_then(|v| v.as_str()).unwrap_or(""),
                "sender_color": node.pointer("/pinnedMessage/sender/chatColor").and_then(|v| v.as_str()).unwrap_or(""),
                "pinned_by": node.pointer("/pinnedBy/displayName").and_then(|v| v.as_str()).unwrap_or(""),
                "fragments": pin_fragments(node.pointer("/pinnedMessage/content/fragments")),
            }));
        }
    }
    Ok(serde_json::json!(pins))
}

// the pin's parsed parts as [{text, emote_id}] (emote_id null for plain text and mentions), so the
// frontend can draw Twitch emotes by id, like the IRC emotes tag. that includes a sender's sub emotes
// from other channels, which a name lookup can't find. UNVERIFIED: the public schema dump predates
// pinned chat, so this reads the usual Twitch fragment shape ({text, content: Emote{id|emoteID, token}})
// and returns [] when it isn't there; the frontend then falls back to matching emote names
fn pin_fragments(fragments: Option<&serde_json::Value>) -> serde_json::Value {
    let Some(list) = fragments.and_then(|v| v.as_array()) else {
        return serde_json::json!([]);
    };
    let mut out = Vec::with_capacity(list.len());
    for f in list {
        let text = f.get("text").and_then(|v| v.as_str()).unwrap_or("");
        let content = f.get("content").filter(|c| c.is_object());
        let is_emote = content.is_some_and(|c| {
            match c.get("__typename").and_then(|v| v.as_str()) {
                Some(t) => t == "Emote",
                // no typename: only trust the emote-only field (a mention's User also has an id)
                None => c.get("emoteID").is_some(),
            }
        });
        let emote_id = if is_emote {
            content
                .and_then(|c| c.get("emoteID").or_else(|| c.get("id")))
                .and_then(|v| v.as_str())
                // some Twitch fragment ids are "id;from;to"; the CDN wants the bare id
                .map(|id| id.split(';').next().unwrap_or("").to_string())
                .filter(|id| !id.is_empty() && id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_'))
        } else {
            None
        };
        out.push(serde_json::json!({ "text": text, "emote_id": emote_id }));
    }
    serde_json::json!(out)
}

#[cfg(test)]
mod pin_fragment_tests {
    use super::pin_fragments;
    use serde_json::json;

    #[test]
    fn emotes_mentions_and_text() {
        let f = json!([
            { "text": "hi ", "content": null },
            { "text": "@bob", "content": { "__typename": "User", "id": "123", "login": "bob" } },
            { "text": " ", "content": null },
            { "text": "Kappa", "content": { "__typename": "Emote", "id": "25", "token": "Kappa" } },
            { "text": " ", "content": null },
            { "text": "subHype", "content": { "emoteID": "emotesv2_abc123", "id": "emotesv2_abc123;9;15" } },
        ]);
        let out = pin_fragments(Some(&f));
        let ids: Vec<_> = out.as_array().unwrap().iter().map(|x| x["emote_id"].clone()).collect();
        assert_eq!(ids, vec![json!(null), json!(null), json!(null), json!("25"), json!(null), json!("emotesv2_abc123")]);
        assert_eq!(out[3]["text"], "Kappa");
    }

    #[test]
    fn missing_or_odd_shapes() {
        assert_eq!(pin_fragments(None), json!([]));
        assert_eq!(pin_fragments(Some(&json!("nope"))), json!([]));
        // a bad id (path characters) is dropped, never put into a URL
        let f = json!([{ "text": "x", "content": { "__typename": "Emote", "id": "../evil" } }]);
        assert_eq!(pin_fragments(Some(&f))[0]["emote_id"], json!(null));
    }
}

// live hype train for a channel via GQL (GetHypeTrainExecution). web client id, read-only (NO auth
// token, unlike pins), so it works for ANY channel you watch, unlike EventSub channel.hype_train which
// needs broadcaster scope. returns {active, level, progress, goal, total, is_golden, expires_at}.
// operation hash from the StreamNook project.
#[tauri::command]
pub async fn get_hype_train(channel_login: String) -> Result<serde_json::Value, String> {
    const GQL_URL: &str = "https://gql.twitch.tv/gql";
    const WEB_CLIENT_ID: &str = "kimne78kx3ncx6brgo4mv6wki5h1ko";
    const HASH: &str = "8a39e843c94c5109a4cfb9badc641733e2205c60f5ee30e9b55edf0ad9db870a";

    // random device/session ids like the web client sends (StreamNook includes these; harmless if optional)
    let mut rnd = [0u8; 16];
    let _ = getrandom::getrandom(&mut rnd);
    let device_id: String = rnd.iter().map(|b| format!("{b:02x}")).collect();

    let body = serde_json::json!({
        "operationName": "GetHypeTrainExecution",
        "variables": { "userLogin": channel_login },
        "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
    });

    let client = crate::http::client();
    let resp = client
        .post(GQL_URL)
        .header("Client-ID", WEB_CLIENT_ID)
        .header("Content-Type", "application/json")
        .header("Accept", "*/*")
        .header("X-Device-Id", device_id.as_str())
        .header("Client-Session-Id", device_id.as_str())
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GetHypeTrainExecution HTTP {}", resp.status()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;

    // the whole hypeTrain object goes to the frontend too (execution + approaching): it builds the rich
    // view (conductors, contributions, level rewards, record, approaching, end summary) from whatever
    // fields Twitch's response carries, and simply leaves out sections it doesn't
    let approaching = json
        .pointer("/data/user/channel/hypeTrain/approaching")
        .filter(|a| !a.is_null())
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let exec = match json.pointer("/data/user/channel/hypeTrain/execution") {
        Some(e) if !e.is_null() => e.clone(),
        _ => return Ok(serde_json::json!({ "active": false, "approaching": approaching })),
    };
    // an execution that has ended (endedAt set) is the just-finished train: reported as ended, not active
    let ended = exec.get("endedAt").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
    let prog = exec.pointer("/progress");
    let geti = |p: Option<&serde_json::Value>, key: &str| {
        p.and_then(|v| v.get(key)).and_then(|v| v.as_i64()).unwrap_or(0)
    };
    let level = prog
        .and_then(|p| p.pointer("/level/value"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let progress = geti(prog, "progression");
    let goal = geti(prog, "goal");
    let total = geti(prog, "total");
    let expires_at = exec.get("expiresAt").and_then(|v| v.as_str()).unwrap_or("");
    let is_golden = exec
        .get("isGoldenKappaTrain")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    Ok(serde_json::json!({
        "active": !ended,
        "ended": ended,
        "level": level,
        "progress": progress,
        "goal": goal,
        "total": total,
        "is_golden": is_golden,
        "expires_at": expires_at,
        "execution": exec,
        "approaching": approaching,
    }))
}

// active channel prediction via GQL (raw GetChannelPrediction query, no persisted hash). uses the
// Android device-login token (same one pins use), so it works for any channel you watch. returns the
// prediction (title/status/outcomes with point+user totals/timing) or null when there's none / not
// device-connected. query + shape from the StreamNook project.
// Twitch's web GraphQL (unofficial) with the device login, as used by pins / predictions / polls / points.
// GraphQL-level errors are returned as Err (with Twitch's message) instead of being read as "nothing
// active": a rejected query used to look exactly like "no prediction running", so breakage was invisible
async fn device_gql(
    app: &tauri::AppHandle,
    operation: &str,
    query: &str,
    variables: serde_json::Value,
) -> Result<Option<serde_json::Value>, String> {
    device_gql_as(app, operation, query, variables, None).await
}

// device: an X-Device-Id, for the answers that depend on one
async fn device_gql_as(
    app: &tauri::AppHandle,
    operation: &str,
    query: &str,
    variables: serde_json::Value,
    device: Option<&String>,
) -> Result<Option<serde_json::Value>, String> {
    let token = match crate::twitch_device_auth::get_device_token(app).await {
        Some(t) => t,
        None => return Ok(None), // not connected: callers treat as "nothing to show"
    };
    let mut req = crate::http::client()
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id());
    if let Some(d) = device {
        req = req.header("X-Device-Id", d).header("Accept-Language", "en-US"); // a list's title needs a language, see anon_gql
    }
    let resp = req
        .header("Authorization", format!("OAuth {token}"))
        .json(&serde_json::json!({ "operationName": operation, "query": query, "variables": variables }))
        // the shared client has no overall timeout (long downloads use it); a GQL call that never answers
        // must not hang whatever is waiting on it (the drops scan, the points panel)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("{operation} HTTP {}", resp.status()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(errs) = json.get("errors").and_then(|e| e.as_array()) {
        if !errs.is_empty() {
            let msg = errs[0].get("message").and_then(|m| m.as_str()).unwrap_or("GraphQL error");
            return Err(format!("{operation}: {msg}"));
        }
    }
    Ok(Some(json))
}

// get_followed_games' answer: the followed categories (id/name/box_art_url as get_top_games' cards, plus
// viewer_count), busiest first
fn followed_games_rows(json: &serde_json::Value) -> Result<Vec<serde_json::Value>, String> {
    let nodes = json
        .pointer("/data/currentUser/followedGames/nodes")
        .and_then(|n| n.as_array())
        .ok_or("no followedGames in the answer")?;
    let mut rows: Vec<serde_json::Value> = nodes
        .iter()
        .filter_map(game_with_viewers)
        .collect();
    rows.sort_by_key(|r| std::cmp::Reverse(r["viewer_count"].as_i64().unwrap_or(0)));
    Ok(rows)
}

// the categories you follow on Twitch (Browse > Following, issue #6). Helix has nothing for this, so it's the
// web client's own query with the device login. null = not connected, so there's nothing to show
#[tauri::command]
pub async fn get_followed_games(app: tauri::AppHandle) -> Result<Option<Vec<serde_json::Value>>, String> {
    const FIELDS: &str = "nodes { id name displayName viewersCount boxArtURL(width: 285, height: 380) }";
    // ALL: the ones nobody is live in right now too. the second form is in case Twitch renames the type
    let mut last = String::new();
    for args in ["first: 100, type: ALL", "first: 100"] {
        let query = format!("query FollowedGames {{ currentUser {{ id followedGames({args}) {{ {FIELDS} }} }} }}");
        match device_gql(&app, "FollowedGames", &query, serde_json::json!({})).await {
            Ok(None) => return Ok(None),
            Ok(Some(json)) => match followed_games_rows(&json) {
                Ok(rows) => return Ok(Some(rows)),
                Err(e) => last = e,
            },
            Err(e) => last = e,
        }
    }
    Err(last)
}

// the channels twitch.tv's own sidebar recommends to you (Settings > Sidebar > Live Channels shows), as Helix-shaped
// streams, in Twitch's order. Helix has nothing for this either. null = no linked account.
// without a device id Twitch answers with the same popular channels for everyone
#[tauri::command]
pub async fn get_recommended_streams(app: tauri::AppHandle) -> Result<Option<Vec<serde_json::Value>>, String> {
    const QUERY: &str = "query PersonalSections { personalSections(input: { sectionInputs: [RECOMMENDED_SECTION], \
        recommendationContext: { platform: \"web\" } }) { items { ... on PersonalSectionChannel { content { ... on Stream { \
        id title viewersCount createdAt type language freeformTags { name } \
        broadcaster { id login displayName profileImageURL(width: 70) } game { id name } } } } } } }";
    let Some(json) = device_gql_as(&app, "PersonalSections", QUERY, serde_json::json!({}), Some(recommendations_device())).await? else {
        return Ok(None);
    };
    recommended_rows(&json).map(Some)
}

// "X Viewers Also Watch", as twitch.tv's sidebar shows while you watch a channel (Settings > Sidebar > Viewers also
// watch): the same request with the channel in it. { name: how X is written, streams: Helix-shaped, in Twitch's order }.
// needs no account, but a device id: without one Twitch quietly sends its Popular Channels instead
#[tauri::command]
pub async fn get_similar_streams(app: tauri::AppHandle, channel: String) -> Result<serde_json::Value, String> {
    if !crate::stream_relay::valid_twitch_login(&channel) {
        return Err("not a channel name".into());
    }
    let query = format!(
        "query PersonalSections {{ personalSections(input: {{ sectionInputs: [SIMILAR_SECTION], contextChannelName: \"{}\", \
         recommendationContext: {{ platform: \"web\" }} }}) {{ type title {{ localizedTokens {{ ... on User {{ displayName }} }} }} \
         items {{ ... on PersonalSectionChannel {{ content {{ ... on Stream {{ \
         id title viewersCount createdAt type language freeformTags {{ name }} \
         broadcaster {{ id login displayName profileImageURL(width: 70) }} game {{ id name }} }} }} }} }} }} }}",
        channel.to_lowercase()
    );
    let device = recommendations_device();
    if let Ok(Some(json)) = device_gql_as(&app, "PersonalSections", &query, serde_json::json!({}), Some(device)).await {
        if let Ok(found) = similar_rows(&json, &channel) {
            if found["streams"].as_array().is_some_and(|s| !s.is_empty()) {
                return Ok(found);
            }
        }
    }
    similar_rows(&anon_gql(&query, Some(device), Vec::new()).await?, &channel)
}

fn similar_rows(json: &serde_json::Value, channel: &str) -> Result<serde_json::Value, String> {
    let kind = json.pointer("/data/personalSections/0/type").and_then(|t| t.as_str()).unwrap_or("SIMILAR_SECTION");
    if kind != "SIMILAR_SECTION" {
        return Ok(serde_json::json!({ "name": channel, "streams": [] })); // some other list: show nothing rather than that
    }
    let name = json.pointer("/data/personalSections/0/title/localizedTokens").and_then(|t| t.as_array())
        .and_then(|t| t.iter().find_map(|x| x["displayName"].as_str()))
        .unwrap_or(channel);
    Ok(serde_json::json!({ "name": name, "streams": recommended_rows(json)? }))
}

fn recommendations_device() -> &'static String {
    static DEVICE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    DEVICE.get_or_init(|| format!("{:032x}", rand::random::<u128>()))
}

// the categories Twitch recommends to you (Settings > Sidebar > Categories), shaped like get_followed_games and in
// Twitch's order. null = no linked account
#[tauri::command]
pub async fn get_recommended_games(app: tauri::AppHandle) -> Result<Option<Vec<serde_json::Value>>, String> {
    let mut last = String::new();
    // Browse's "Recommended for you" order on twitch.tv, asked the way its page does, then without the request id
    for request in [format!(", requestID: \"{:032x}\"", rand::random::<u128>()), String::new()] {
        let query = format!(
            "query Categories {{ games(first: 10, options: {{ sort: RELEVANCE, recommendationsContext: {{ platform: \"web\" }}{request} }}) {{ \
             edges {{ node {{ id name displayName viewersCount boxArtURL(width: 285, height: 380) }} }} }} }}"
        );
        match device_gql_as(&app, "Categories", &query, serde_json::json!({}), Some(recommendations_device())).await {
            Ok(None) => return Ok(None),
            Ok(Some(json)) => {
                let edges = json.pointer("/data/games/edges").and_then(|e| e.as_array()).cloned().unwrap_or_default();
                let rows: Vec<serde_json::Value> = edges.iter().filter_map(|e| game_with_viewers(&e["node"])).collect();
                if !rows.is_empty() {
                    return Ok(Some(rows));
                }
                last = "nothing in the answer".into();
            }
            Err(e) => last = e,
        }
        eprintln!("[sidebar] recommended categories: {last}");
    }
    Err(last)
}

fn game_with_viewers(node: &serde_json::Value) -> Option<serde_json::Value> {
    let mut row = crate::anon_feed::game_row(node)?;
    row["viewer_count"] = node["viewersCount"].as_i64().unwrap_or(0).into();
    Some(row)
}

fn recommended_rows(json: &serde_json::Value) -> Result<Vec<serde_json::Value>, String> {
    let sections = json.pointer("/data/personalSections").and_then(|s| s.as_array()).ok_or("no personalSections in the answer")?;
    Ok(sections
        .iter()
        .flat_map(|s| s["items"].as_array().into_iter().flatten())
        .filter_map(|i| crate::anon_feed::stream_row(&i["content"]))
        .collect())
}

// who's live in any of these categories, most viewers first (the sidebar, from the categories you follow)
#[tauri::command]
pub async fn get_streams_for_game_ids(state: State<'_, ChatState>, game_ids: Vec<String>) -> Result<String, String> {
    let token = state.auth.lock().map_err(|e| e.to_string())?.as_ref().map(|a| a.access_token.clone());
    let ids: Vec<String> = game_ids.iter().filter(|id| twitch_id_ok(id)).take(100).map(|id| format!("&game_id={id}")).collect();
    if ids.is_empty() {
        return Ok("[]".into());
    }
    if token.is_none() {
        return Err("log in to Twitch first".into());
    }
    let body = helix_get(&format!("https://api.twitch.tv/helix/streams?first=100{}", ids.concat()), token).await?;
    let parsed: serde_json::Value = serde_json::from_str(&body).map_err(|e| format!("Bad JSON from Helix: {e}"))?;
    let mut rows = parsed["data"].as_array().cloned().unwrap_or_default();
    rows.sort_by_key(|s| std::cmp::Reverse(s["viewer_count"].as_i64().unwrap_or(0)));
    serde_json::to_string(&rows).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_channel_prediction(
    channel_login: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    // Twitch's schema has no singular Channel.activePredictionEvent (the old query was always rejected, so
    // predictions never showed); its web client reads the plural lists on user.channel instead
    const FIELDS: &str = "id status title predictionWindowSeconds createdAt lockedAt endedAt winningOutcome { id } outcomes { id title color totalPoints totalUsers }";
    let query = format!(
        "query GetChannelPrediction($login: String!) {{ user(login: $login) {{ id channel {{ id activePredictionEvents {{ {FIELDS} }} lockedPredictionEvents {{ {FIELDS} }} }} }} }}"
    );
    let Some(json) = device_gql(&app, "GetChannelPrediction", &query,
        serde_json::json!({ "login": channel_login.to_lowercase() })).await? else {
        return Ok(serde_json::Value::Null);
    };
    // the running one (betting open) wins over a locked one waiting for its result
    let first_of = |key: &str| -> Option<serde_json::Value> {
        json.pointer(&format!("/data/user/channel/{key}"))
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .cloned()
    };
    let json = match first_of("activePredictionEvents").or_else(|| first_of("lockedPredictionEvents")) {
        Some(p) => serde_json::json!({ "data": { "channel": { "activePredictionEvent": p } } }),
        None => return Ok(serde_json::Value::Null),
    };

    let pred = match json.pointer("/data/channel/activePredictionEvent") {
        Some(p) if !p.is_null() => p.clone(),
        _ => return Ok(serde_json::Value::Null),
    };

    let mut outcomes = Vec::new();
    if let Some(arr) = pred.get("outcomes").and_then(|v| v.as_array()) {
        for o in arr {
            outcomes.push(serde_json::json!({
                "id": o.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                "title": o.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                "color": o.get("color").and_then(|v| v.as_str()).unwrap_or("BLUE"),
                "total_points": o.get("totalPoints").and_then(|v| v.as_i64()).unwrap_or(0),
                "total_users": o.get("totalUsers").and_then(|v| v.as_i64()).unwrap_or(0),
            }));
        }
    }

    Ok(serde_json::json!({
        "id": pred.get("id").and_then(|v| v.as_str()).unwrap_or(""),
        "title": pred.get("title").and_then(|v| v.as_str()).unwrap_or(""),
        "status": pred.get("status").and_then(|v| v.as_str()).unwrap_or("ACTIVE"),
        "window_seconds": pred.get("predictionWindowSeconds").and_then(|v| v.as_i64()).unwrap_or(60),
        "created_at": pred.get("createdAt").and_then(|v| v.as_str()).unwrap_or(""),
        "winning_outcome_id": pred.pointer("/winningOutcome/id").and_then(|v| v.as_str()),
        "outcomes": outcomes,
    }))
}

// The channel's current poll (unofficial GQL, device login), normalized for the chat poll card. null when
// there's no poll or the device login isn't connected; Err when Twitch rejects the query (surfaced by the
// "Preview predictions & polls" live check instead of silently showing nothing)
#[tauri::command]
pub async fn get_channel_poll(
    channel_login: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    // Where Twitch exposes the current poll isn't documented (Channel.viewablePoll was rejected), so try the
    // known locations in order and remember the first one Twitch accepts. only "Cannot query field" moves on
    // to the next; any other error is real and returned
    const FIELDS: &str = "id title status durationSeconds startedAt remainingDurationMilliseconds choices { id title votes { total } }";
    const CANDIDATES: &[(&str, &str)] = &[
        ("user(login: $login) { id viewablePoll { F } }", "/data/user/viewablePoll"),
        ("user(login: $login) { id activePoll { F } }", "/data/user/activePoll"),
        ("channel(name: $login) { id activePoll { F } }", "/data/channel/activePoll"),
        ("user(login: $login) { id channel { id activePoll { F } } }", "/data/user/channel/activePoll"),
        ("user(login: $login) { id channel { id viewablePoll { F } } }", "/data/user/channel/viewablePoll"),
    ];
    static WORKING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(usize::MAX);
    let vars = serde_json::json!({ "login": channel_login.to_lowercase() });
    let known = WORKING.load(std::sync::atomic::Ordering::Relaxed);
    let order: Vec<usize> = if known < CANDIDATES.len() { vec![known] } else { (0..CANDIDATES.len()).collect() };
    let mut schema_errors: Vec<String> = Vec::new();
    let mut found: Option<(serde_json::Value, &str)> = None;
    for i in order {
        let (shape, pointer) = CANDIDATES[i];
        let query = format!("query ChannelPoll($login: String!) {{ {} }}", shape.replace('F', FIELDS));
        match device_gql(&app, "ChannelPoll", &query, vars.clone()).await {
            Ok(Some(json)) => {
                WORKING.store(i, std::sync::atomic::Ordering::Relaxed);
                found = Some((json, pointer));
                break;
            }
            Ok(None) => return Ok(serde_json::Value::Null), // device login not connected
            Err(e) if e.contains("Cannot query field") => schema_errors.push(e),
            Err(e) => return Err(e),
        }
    }
    let Some((json, pointer)) = found else {
        return Err(format!("no poll field Twitch accepts ({})", schema_errors.join(" | ")));
    };
    let poll = match json.pointer(pointer) {
        Some(p) if !p.is_null() => p,
        _ => return Ok(serde_json::Value::Null),
    };
    let choices: Vec<serde_json::Value> = poll.get("choices").and_then(|v| v.as_array()).map(|arr| {
        arr.iter().map(|c| serde_json::json!({
            "id": c.get("id").and_then(|v| v.as_str()).unwrap_or(""),
            "title": c.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            "votes": c.pointer("/votes/total").and_then(|v| v.as_i64()).unwrap_or(0),
        })).collect()
    }).unwrap_or_default();
    Ok(serde_json::json!({
        "id": poll.get("id").and_then(|v| v.as_str()).unwrap_or(""),
        "title": poll.get("title").and_then(|v| v.as_str()).unwrap_or(""),
        "status": poll.get("status").and_then(|v| v.as_str()).unwrap_or("ACTIVE"),
        "duration_seconds": poll.get("durationSeconds").and_then(|v| v.as_i64()).unwrap_or(0),
        "started_at": poll.get("startedAt").and_then(|v| v.as_str()).unwrap_or(""),
        "remaining_ms": poll.get("remainingDurationMilliseconds").and_then(|v| v.as_i64()).unwrap_or(0),
        "choices": choices,
    }))
}

// Final state of a prediction that left the active/locked lists (i.e. it resolved or was canceled), so the
// card can show who won and whether you did. Where Twitch exposes finished predictions isn't documented, so
// the known shapes are tried in order (the first accepted one is remembered). Ok(Null) = not found (yet);
// the frontend then falls back to reading the result from your channel-points balance
#[tauri::command]
pub async fn get_prediction_result(
    channel_login: String,
    event_id: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    use std::sync::atomic::{AtomicUsize, Ordering as O};
    const F: &str = "id status title predictionWindowSeconds createdAt lockedAt endedAt winningOutcome { id } outcomes { id title color totalPoints totalUsers }";
    // (variable declaration, query body, pointer, is_list)
    const CANDIDATES: &[(&str, &str, &str, bool)] = &[
        ("($id: ID!)", "predictionEvent(id: $id) { F }", "/data/predictionEvent", false),
        ("($login: String!)", "user(login: $login) { id channel { id resolvedPredictionEvents { F } } }", "/data/user/channel/resolvedPredictionEvents", true),
        ("($login: String!)", "user(login: $login) { id channel { id predictionEvents { F } } }", "/data/user/channel/predictionEvents", true),
        ("($login: String!)", "user(login: $login) { id channel { id recentPredictionEvents { F } } }", "/data/user/channel/recentPredictionEvents", true),
    ];
    static WORKING: AtomicUsize = AtomicUsize::new(usize::MAX);
    let known = WORKING.load(O::Relaxed);
    let order: Vec<usize> = if known < CANDIDATES.len() { vec![known] } else { (0..CANDIDATES.len()).collect() };
    let mut schema_errors = Vec::new();
    for i in order {
        let (decl, body, pointer, is_list) = CANDIDATES[i];
        let query = format!("query PredictionResult{decl} {{ {} }}", body.replace(" F ", &format!(" {F} ")));
        let vars = if decl.contains("$id") {
            serde_json::json!({ "id": event_id })
        } else {
            serde_json::json!({ "login": channel_login.to_lowercase() })
        };
        match device_gql(&app, "PredictionResult", &query, vars).await {
            Ok(Some(json)) => {
                WORKING.store(i, O::Relaxed);
                let found = if is_list {
                    json.pointer(pointer).and_then(|v| v.as_array())
                        .and_then(|a| a.iter().find(|e| e.get("id").and_then(|v| v.as_str()) == Some(event_id.as_str())).cloned())
                } else {
                    json.pointer(pointer).filter(|v| !v.is_null()).cloned()
                };
                return Ok(found.map(|p| normalize_prediction(&p)).unwrap_or(serde_json::Value::Null));
            }
            Ok(None) => return Ok(serde_json::Value::Null),
            Err(e) if e.contains("Cannot query field") || e.contains("Unknown argument") => schema_errors.push(e),
            Err(e) => return Err(e),
        }
    }
    Err(format!("no prediction-result field Twitch accepts ({})", schema_errors.join(" | ")))
}

// the prediction shape the frontend uses (same as get_channel_prediction returns)
fn normalize_prediction(pred: &serde_json::Value) -> serde_json::Value {
    let outcomes: Vec<serde_json::Value> = pred.get("outcomes").and_then(|v| v.as_array()).map(|arr| {
        arr.iter().map(|o| serde_json::json!({
            "id": o.get("id").and_then(|v| v.as_str()).unwrap_or(""),
            "title": o.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            "color": o.get("color").and_then(|v| v.as_str()).unwrap_or("BLUE"),
            "total_points": o.get("totalPoints").and_then(|v| v.as_i64()).unwrap_or(0),
            "total_users": o.get("totalUsers").and_then(|v| v.as_i64()).unwrap_or(0),
        })).collect()
    }).unwrap_or_default();
    serde_json::json!({
        "id": pred.get("id").and_then(|v| v.as_str()).unwrap_or(""),
        "title": pred.get("title").and_then(|v| v.as_str()).unwrap_or(""),
        "status": pred.get("status").and_then(|v| v.as_str()).unwrap_or("RESOLVED"),
        "window_seconds": pred.get("predictionWindowSeconds").and_then(|v| v.as_i64()).unwrap_or(60),
        "created_at": pred.get("createdAt").and_then(|v| v.as_str()).unwrap_or(""),
        "winning_outcome_id": pred.pointer("/winningOutcome/id").and_then(|v| v.as_str()),
        "outcomes": outcomes,
    })
}

// ---- VOD page: a channel's clips ----
// most-viewed clips for a channel in a time range ("day" | "week" | "month" | "all"), one page at a time
// (cursor = Helix's pagination cursor, "" for the first page). Helix sorts by views within the range.
// ended_at is always set with started_at: Helix otherwise silently ends the range one week after the start
#[tauri::command]
pub async fn get_channel_clips(
    state: State<'_, ChatState>,
    login: String,
    period: String,
    cursor: String,
) -> Result<serde_json::Value, String> {
    use chrono::{Duration, SecondsFormat, Utc};
    let login = login.to_lowercase();
    if login.is_empty() || !login.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err("invalid channel".to_string());
    }
    if !cursor.chars().all(|c| c.is_ascii_alphanumeric() || c == '=' || c == '-' || c == '_') {
        return Err("invalid cursor".to_string());
    }
    let (token, _) = require_auth(&state)?;
    let users: serde_json::Value = serde_json::from_str(
        &helix_get(&format!("https://api.twitch.tv/helix/users?login={login}"), Some(token.clone())).await?,
    ).map_err(|e| e.to_string())?;
    let user_id = users.pointer("/data/0/id").and_then(|v| v.as_str()).ok_or("channel not found")?.to_string();

    let mut url = format!("https://api.twitch.tv/helix/clips?broadcaster_id={user_id}&first=24");
    let days = match period.as_str() { "day" => Some(1), "week" => Some(7), "month" => Some(30), _ => None };
    if let Some(d) = days {
        let now = Utc::now();
        url.push_str(&format!(
            "&started_at={}&ended_at={}",
            (now - Duration::days(d)).to_rfc3339_opts(SecondsFormat::Secs, true),
            now.to_rfc3339_opts(SecondsFormat::Secs, true)
        ));
    }
    if !cursor.is_empty() {
        url.push_str(&format!("&after={}", urlencoding_encode(&cursor)));
    }
    let page: serde_json::Value = serde_json::from_str(&helix_get(&url, Some(token)).await?).map_err(|e| e.to_string())?;
    let clips: Vec<serde_json::Value> = page["data"].as_array().cloned().unwrap_or_default().into_iter().map(|c| serde_json::json!({
        "slug": c["id"], "title": c["title"], "channel": c["broadcaster_name"], "creator": c["creator_name"],
        "views": c["view_count"], "duration": c["duration"], "thumbnail": c["thumbnail_url"],
        "created_at": c["created_at"], "url": c["url"],
    })).collect();
    let next = page.pointer("/pagination/cursor").and_then(|v| v.as_str()).unwrap_or("").to_string();
    Ok(serde_json::json!({ "clips": clips, "cursor": next }))
}

// ---- command palette: Twitch channel search ----
// channels matching what you typed (official Helix search), live ones first, for the command palette's
// "On Twitch" group. only the fields the palette shows are returned
#[tauri::command]
pub async fn search_twitch_channels(
    state: State<'_, ChatState>,
    query: String,
) -> Result<serde_json::Value, String> {
    let q = query.trim();
    if q.is_empty() || q.len() > 60 {
        return Ok(serde_json::json!([]));
    }
    let (token, _) = require_auth(&state)?;
    // percent-encode every UTF-8 byte (so non-ASCII names like "Mañana" encode correctly)
    let enc: String = q.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect();
    let url = format!("https://api.twitch.tv/helix/search/channels?query={enc}&first=8");
    let body = helix_get(&url, Some(token)).await?;
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let mut out: Vec<serde_json::Value> = json["data"].as_array().cloned().unwrap_or_default().into_iter().map(|c| serde_json::json!({
        "login": c["broadcaster_login"], "name": c["display_name"], "live": c["is_live"].as_bool().unwrap_or(false),
        "game": c["game_name"], "title": c["title"], "avatar": c["thumbnail_url"],
    })).collect();
    out.sort_by_key(|c| !c["live"].as_bool().unwrap_or(false)); // live first, Twitch's relevance order otherwise
    Ok(serde_json::Value::Array(out))
}

// ---- follow / unfollow ----
// Twitch removed follow/unfollow from its official API (Helix) in 2021, so this uses the web GQL mutations
// (unofficial, device login) like pins / predictions / badges. The channel is resolved from its login via
// Helix. follow=true -> followUser (Twitch's business errors come back in .error.code), false -> unfollowUser
#[tauri::command]
pub async fn follow_channel(
    state: State<'_, ChatState>,
    login: String,
    follow: bool,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let login = login.to_lowercase();
    if login.is_empty() || !login.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err("invalid channel".to_string());
    }
    let (token, _) = require_auth(&state)?;
    let body = helix_get(&format!("https://api.twitch.tv/helix/users?login={login}"), Some(token)).await?;
    let users: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let target_id = users.pointer("/data/0/id").and_then(|v| v.as_str())
        .ok_or_else(|| "channel not found".to_string())?
        .to_string();

    let not_connected = || "Connect Twitch (Enable pinned messages) to follow channels from Mosaic".to_string();
    if follow {
        const Q: &str = "mutation FollowUser($input: FollowUserInput!) { followUser(input: $input) { error { code } } }";
        let vars = serde_json::json!({ "input": { "targetID": target_id, "disableNotifications": false } });
        let json = device_gql(&app, "FollowUser", Q, vars).await?.ok_or_else(not_connected)?;
        if let Some(code) = json.pointer("/data/followUser/error/code").and_then(|c| c.as_str()) {
            return Err(match code {
                "TOO_MANY_FOLLOWS" => "You're following the maximum number of channels".to_string(),
                "FORBIDDEN" => "Twitch didn't allow following this channel".to_string(),
                other => format!("Twitch refused the follow ({other})"),
            });
        }
    } else {
        const Q: &str = "mutation UnfollowUser($input: UnfollowUserInput!) { unfollowUser(input: $input) { __typename } }";
        let vars = serde_json::json!({ "input": { "targetID": target_id } });
        device_gql(&app, "UnfollowUser", Q, vars).await?.ok_or_else(not_connected)?;
    }
    Ok(())
}

// ---- chat badge selection (chat identity) ----
// runs `candidates` (query body, JSON pointer to the list) in order until Twitch accepts one, remembering the
// winner in `cache`. only "Cannot query field" errors move on to the next candidate. Ok(None) = device login
// not connected
async fn gql_first_accepted(
    app: &tauri::AppHandle,
    operation: &str,
    var_decl: &str,
    candidates: &[(&str, &str)],
    vars: serde_json::Value,
    cache: &std::sync::atomic::AtomicUsize,
) -> Result<Option<Vec<serde_json::Value>>, String> {
    use std::sync::atomic::Ordering as O;
    let known = cache.load(O::Relaxed);
    let order: Vec<usize> = if known < candidates.len() { vec![known] } else { (0..candidates.len()).collect() };
    let mut schema_errors = Vec::new();
    for i in order {
        let (body, pointer) = candidates[i];
        let query = format!("query {operation}{var_decl} {{ {body} }}");
        match device_gql(app, operation, &query, vars.clone()).await {
            Ok(Some(json)) => {
                cache.store(i, O::Relaxed);
                let list = json.pointer(pointer).and_then(|v| v.as_array()).cloned().unwrap_or_default();
                return Ok(Some(list));
            }
            Ok(None) => return Ok(None),
            Err(e) if e.contains("Cannot query field") || e.contains("Unknown argument") => schema_errors.push(e),
            Err(e) => return Err(e),
        }
    }
    Err(format!("no badge field Twitch accepts ({})", schema_errors.join(" | ")))
}

// The badges you can wear: { global: [{setID, version}], channel: [{setID, version}] } for the channel you're
// in. Only set/version are requested (titles + images come from the badge lists Mosaic already loads), which
// keeps the query small and robust. Unknown schema -> Err with Twitch's messages (the picker offers a
// diagnostics button that lists the real field names)
#[tauri::command]
pub async fn get_badge_options(
    channel_login: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    const GLOBAL: &[(&str, &str)] = &[
        ("currentUser { id availableBadges { setID version } }", "/data/currentUser/availableBadges"),
        ("currentUser { id earnedBadges { setID version } }", "/data/currentUser/earnedBadges"),
        ("currentUser { id badges { setID version } }", "/data/currentUser/badges"),
    ];
    const CHANNEL: &[(&str, &str)] = &[
        ("user(login: $login) { id channel { id self { availableBadges { setID version } } } }", "/data/user/channel/self/availableBadges"),
        ("channel(name: $login) { id self { availableBadges { setID version } } }", "/data/channel/self/availableBadges"),
        ("user(login: $login) { id self { availableBadges { setID version } } }", "/data/user/self/availableBadges"),
    ];
    static G: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(usize::MAX);
    static C: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(usize::MAX);
    // each query declares only the variables it uses (GraphQL rejects unused ones): the global list needs none
    let global = gql_first_accepted(&app, "ChatBadgesGlobal", "", GLOBAL, serde_json::json!({}), &G).await?;
    let channel = gql_first_accepted(&app, "ChatBadgesChannel", "($login: String!)", CHANNEL,
        serde_json::json!({ "login": channel_login.to_lowercase() }), &C).await?;
    let (Some(global), Some(channel)) = (global, channel) else {
        return Err("Connect Twitch (Enable pinned messages) to change badges".to_string());
    };
    let norm = |list: Vec<serde_json::Value>| -> Vec<serde_json::Value> {
        list.into_iter()
            .filter_map(|b| {
                let set = b.get("setID").and_then(|v| v.as_str())?.to_string();
                let ver = b.get("version").and_then(|v| v.as_str()).unwrap_or("1").to_string();
                Some(serde_json::json!({ "setID": set, "version": ver }))
            })
            .collect()
    };
    Ok(serde_json::json!({ "global": norm(global), "channel": norm(channel) }))
}

// Wear a badge: scope "global" (selectGlobalBadge) or "channel" (selectChannelBadge for channel_id).
// Only __typename is selected, so a payload change can't break it; rejections come back as Err
#[tauri::command]
pub async fn set_chat_badge(
    scope: String,
    channel_id: String,
    set_id: String,
    version: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let (op, query, input) = if scope == "global" {
        ("SelectGlobalBadge",
         "mutation SelectGlobalBadge($input: SelectGlobalBadgeInput!) { selectGlobalBadge(input: $input) { __typename } }",
         serde_json::json!({ "input": { "badgeSetID": set_id, "badgeSetVersion": version } }))
    } else {
        ("SelectChannelBadge",
         "mutation SelectChannelBadge($input: SelectChannelBadgeInput!) { selectChannelBadge(input: $input) { __typename } }",
         serde_json::json!({ "input": { "channelID": channel_id, "badgeSetID": set_id, "badgeSetVersion": version } }))
    };
    match device_gql(&app, op, query, input).await? {
        Some(_) => Ok(()),
        None => Err("Connect Twitch (Enable pinned messages) to change badges".to_string()),
    }
}

// Bet channel points on a prediction outcome (unofficial GQL MakePrediction, device login). Twitch's
// business errors (not enough points, prediction locked, ...) come back in makePrediction.error.code and
// are returned as a readable Err for the bet UI
#[tauri::command]
pub async fn make_prediction(
    event_id: String,
    outcome_id: String,
    points: i64,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if points <= 0 {
        return Err("Enter an amount of channel points".to_string());
    }
    const QUERY: &str = "mutation MakePrediction($input: MakePredictionInput!) { makePrediction(input: $input) { error { code } } }";
    let input = serde_json::json!({ "input": {
        "eventID": event_id, "outcomeID": outcome_id, "points": points,
        "transactionID": uuid::Uuid::new_v4().simple().to_string(),
    }});
    let Some(json) = device_gql(&app, "MakePrediction", QUERY, input).await? else {
        return Err("Connect Twitch (Enable pinned messages) to predict".to_string());
    };
    if let Some(code) = json.pointer("/data/makePrediction/error/code").and_then(|c| c.as_str()) {
        return Err(match code {
            "NOT_ENOUGH_POINTS" => "You don't have enough channel points".to_string(),
            "EVENT_NOT_ACTIVE" | "PREDICTION_LOCKED" => "Predictions are locked".to_string(),
            "MAX_POINTS_PER_EVENT" | "EXCEEDS_MAX_POINTS" => "That's more than the maximum for this prediction".to_string(),
            "DUPLICATE_TRANSACTION" => "That prediction was already placed".to_string(),
            other => format!("Twitch refused the prediction ({other})"),
        });
    }
    Ok(())
}

// Vote in a poll (unofficial GQL VoteOnPoll, device login). only the typename is selected so a payload
// shape change can't break voting; GraphQL-level rejections still come back as Err via device_gql
#[tauri::command]
pub async fn vote_on_poll(
    poll_id: String,
    choice_id: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    const QUERY: &str = "mutation VoteOnPoll($input: VoteOnPollInput!) { voteOnPoll(input: $input) { __typename } }";
    let input = serde_json::json!({ "input": {
        "pollID": poll_id, "choiceID": choice_id, "voteID": uuid::Uuid::new_v4().to_string(),
    }});
    match device_gql(&app, "VoteOnPoll", QUERY, input).await? {
        Some(_) => Ok(()),
        None => Err("Connect Twitch (Enable pinned messages) to vote".to_string()),
    }
}

#[derive(serde::Serialize)]
pub struct ClipResult {
    id: String,
    edit_url: String,
    // which of the requested options Twitch accepted: "all" (length + title), "length" (title refused),
    // "none" (a plain default-length clip; Twitch refused the options for this account)
    options: String,
}

// creates a clip of the LIVE broadcast via Helix (needs the web login's clips:edit scope). returns as soon
// as Twitch accepts it: the frontend polls get_clip_info to show rendering progress and the finished clip
// (this used to block for up to ~24s with no feedback). duration (seconds, 5-60) and title are passed on;
// if Twitch refuses them it steps down (see below) and `options` says what was kept. the finished clip's
// real length is read back by the frontend, so it never claims a length Twitch didn't make
#[tauri::command]
pub async fn create_clip(
    broadcaster_id: String,
    duration: Option<f64>,
    title: Option<String>,
    state: State<'_, ChatState>,
) -> Result<ClipResult, String> {
    if broadcaster_id.is_empty() || !broadcaster_id.chars().all(|c| c.is_ascii_digit()) {
        return Err("Not a Twitch channel.".into());
    }
    let token = {
        let guard = state.auth.lock().map_err(|e| e.to_string())?;
        match guard.as_ref() {
            Some(c) => c.access_token.clone(),
            None => return Err("Log in to Twitch to create clips.".into()),
        }
    };
    let duration = duration.filter(|d| d.is_finite()).map(|d| d.clamp(5.0, 60.0));
    let title: Option<String> = title
        .map(|t| t.trim().chars().take(100).collect::<String>())
        .filter(|t| !t.is_empty());

    let client = crate::http::client();
    let send = |with_duration: bool, with_title: bool| {
        let mut q: Vec<(&str, String)> = vec![("broadcaster_id", broadcaster_id.clone())];
        if with_duration { if let Some(d) = duration { q.push(("duration", format!("{d:.1}"))); } }
        if with_title { if let Some(t) = &title { q.push(("title", t.clone())); } }
        client
            .post("https://api.twitch.tv/helix/clips")
            .query(&q)
            .header("Client-Id", oauth::CLIENT_ID)
            .header("Authorization", format!("Bearer {token}"))
            .send()
    };

    // Twitch may refuse the length / title options for an account (it answers 401/403 "not allowed", or
    // 400/422), so step down until it accepts: length + title, then length only, then a plain clip. only a
    // refused PLAIN clip is a real permission / availability problem
    let mut attempts: Vec<(bool, bool, &str)> = Vec::new();
    if duration.is_some() && title.is_some() { attempts.push((true, true, "all")); }
    if duration.is_some() { attempts.push((true, false, if title.is_some() { "length" } else { "all" })); }
    else if title.is_some() { attempts.push((false, true, "all")); }
    attempts.push((false, false, "none"));
    let mut resp = None;
    let mut options = "none";
    for (i, (d, t, label)) in attempts.iter().enumerate() {
        let r = send(*d, *t).await.map_err(|e| e.to_string())?;
        let st = r.status();
        let last = i + 1 == attempts.len();
        let refused_options = matches!(st.as_u16(), 400 | 401 | 403 | 422);
        if st.is_success() || last || !refused_options {
            options = label;
            resp = Some(r);
            break;
        }
    }
    let resp = resp.ok_or_else(|| "Couldn't create a clip.".to_string())?;

    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        // Twitch's own reason, when it gives one ({"error": ..., "message": ...})
        let twitch_says = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|j| j.get("message").and_then(|m| m.as_str()).map(|m| m.trim().to_string()))
            .filter(|m| !m.is_empty());
        let lead = match status.as_u16() {
            // 401: the login token itself isn't accepted
            401 => "Twitch didn't accept your login for clipping. Log out and back in to Twitch.",
            // 403: Twitch's answer when the CHANNEL doesn't let you clip right now (clips limited to
            // followers or subscribers, or turned off). it was previously shown as "permission missing"
            403 => "This channel isn't allowing you to clip right now. Clips may be limited to followers or subscribers, or turned off.",
            404 => "Twitch couldn't find a live stream to clip. The stream may have just ended.",
            503 => "Twitch's clip service is busy. Try again in a moment.",
            _ => "Couldn't create a clip.",
        };
        return Err(match twitch_says {
            Some(m) => format!("{lead} (Twitch: {m})"),
            None => format!("{lead} (Twitch error {})", status.as_u16()),
        });
    }
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let d = json.pointer("/data/0").ok_or_else(|| "Twitch returned no clip.".to_string())?;
    let id = d.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let edit_url = d.get("edit_url").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if id.is_empty() {
        return Err("Twitch returned no clip.".into());
    }
    Ok(ClipResult { id, edit_url, options: options.to_string() })
}

// --- Channel points + drops (device-login token; return empty/None when not connected) ---

// current channel-points balance for a channel (raw ChannelPointsContext query, like StreamNook)
#[tauri::command]
pub async fn get_channel_points(
    channel_login: String,
    app: tauri::AppHandle,
) -> Result<Option<i64>, String> {
    let token = match crate::twitch_device_auth::get_device_token(&app).await {
        Some(t) => t,
        None => return Ok(None),
    };
    const QUERY: &str = "query ChannelPointsContext($channelLogin: String!) { user(login: $channelLogin) { channel { self { communityPoints { balance } } } } }";
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .json(&serde_json::json!({
            "operationName": "ChannelPointsContext",
            "query": QUERY,
            "variables": { "channelLogin": channel_login.to_lowercase() }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(json
        .pointer("/data/user/channel/self/communityPoints/balance")
        .and_then(|v| v.as_i64()))
}

// active drops: campaigns in progress with per-drop minute progress + claimable state. Inventory
// persisted query + hashes from the StreamNook project.
#[tauri::command]
pub async fn get_drops_inventory(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let token = match crate::twitch_device_auth::get_device_token(&app).await {
        Some(t) => t,
        None => return Ok(serde_json::json!([])),
    };
    const HASH: &str = "d86775d0ef16a63a33ad52e80eaff963b2d5b72fada7c991504a57496e1d8e4b";
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .json(&serde_json::json!({
            "operationName": "Inventory",
            "variables": { "fetchRewardCampaigns": false },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(errors) = json.get("errors") {
        return Err(format!("Inventory GQL errors: {errors}"));
    }

    let mut out = Vec::new();
    if let Some(campaigns) = json
        .pointer("/data/currentUser/inventory/dropCampaignsInProgress")
        .and_then(|v| v.as_array())
    {
        for c in campaigns {
            let game = c
                .pointer("/game/displayName")
                .and_then(|v| v.as_str())
                .or_else(|| c.pointer("/game/name").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            let box_art = c.pointer("/game/boxArtURL").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let game_id = c.pointer("/game/id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let campaign = c.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();

            let mut drops = Vec::new();
            if let Some(tbd) = c.get("timeBasedDrops").and_then(|v| v.as_array()) {
                for d in tbd {
                    let name = d.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let required = d.get("requiredMinutesWatched").and_then(|v| v.as_i64()).unwrap_or(0);
                    let current = d.pointer("/self/currentMinutesWatched").and_then(|v| v.as_i64()).unwrap_or(0);
                    let claimed = d.pointer("/self/isClaimed").and_then(|v| v.as_bool()).unwrap_or(false);
                    let instance = d.pointer("/self/dropInstanceID").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let image = d
                        .pointer("/benefitEdges/0/benefit/imageAssetURL")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let claimable = !instance.is_empty() && !claimed;
                    drops.push(serde_json::json!({
                        "name": name,
                        "current": current,
                        "required": required,
                        "claimed": claimed,
                        "claimable": claimable,
                        "drop_instance_id": instance,
                        "image": image,
                    }));
                }
            }
            if !drops.is_empty() {
                let cid = c
                    .get("id")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("{game}|{campaign}"));
                let end = c.get("endAt").and_then(|v| v.as_str()).unwrap_or("").to_string();
                // whether the game account is linked (needed to receive most rewards), and where to link it. read
                // only when the answer has them: a missing field counts as linked, so there's never a false warning
                let connected = c.pointer("/self/isAccountConnected").and_then(|v| v.as_bool()).unwrap_or(true);
                let link_url = c.get("accountLinkURL").and_then(|v| v.as_str()).unwrap_or("").to_string();
                out.push(serde_json::json!({
                    "id": cid, "game": game, "game_id": game_id, "campaign": campaign, "box_art": box_art, "drops": drops, "end": end,
                    "connected": connected, "link_url": link_url
                }));
            }
        }
    }
    Ok(serde_json::json!(out))
}

// every drop campaign currently on Twitch (the drops hub's "Available" list), not just the ones you're
// earning. unofficial GQL on the device login (like the inventory). Err with Twitch's message when the query
// is rejected, so the hub can say so and still show your in-progress drops
#[tauri::command]
pub async fn get_drop_campaigns(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    const QUERY: &str = "query DropCampaigns { currentUser { id dropCampaigns { id name status startAt endAt detailsURL accountLinkURL game { id displayName boxArtURL } self { isAccountConnected } } } }";
    let Some(json) = device_gql(&app, "DropCampaigns", QUERY, serde_json::json!({})).await? else {
        return Ok(serde_json::json!([]));
    };
    // null (not an empty list) is Twitch declining to share the list with this client: the TV app's id, which
    // new Twitch connections use since 10-16-26, gets null here while the Android id got the full list. The hub
    // then builds the list a batch at a time from live drops streams (drop_campaigns_more)
    let Some(list) = json.pointer("/data/currentUser/dropCampaigns").and_then(|v| v.as_array()).cloned() else {
        return Err("unavailable".into());
    };
    let out: Vec<serde_json::Value> = list.iter().map(|c| serde_json::json!({
        "id": c.get("id").and_then(|v| v.as_str()).unwrap_or(""),
        "name": c.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "status": c.get("status").and_then(|v| v.as_str()).unwrap_or(""),
        "start": c.get("startAt").and_then(|v| v.as_str()).unwrap_or(""),
        "end": c.get("endAt").and_then(|v| v.as_str()).unwrap_or(""),
        "details_url": c.get("detailsURL").and_then(|v| v.as_str()).unwrap_or(""),
        "link_url": c.get("accountLinkURL").and_then(|v| v.as_str()).unwrap_or(""),
        "connected": c.pointer("/self/isAccountConnected").and_then(|v| v.as_bool()).unwrap_or(false),
        "game": c.pointer("/game/displayName").and_then(|v| v.as_str()).unwrap_or(""),
        "game_id": c.pointer("/game/id").and_then(|v| v.as_str()).unwrap_or(""),
        "box_art": c.pointer("/game/boxArtURL").and_then(|v| v.as_str()).unwrap_or(""),
    })).collect();
    Ok(serde_json::Value::Array(out))
}

// GQL for the public reads the Available list falls back to. Twitch answers some of these anonymous web
// client requests with "failed integrity check" depending on how they're sent, so this tries, in order: the
// Twitch connection's own login (device token), then the web client id with curl-like headers, then a
// browser-like set. First answer with data wins; each refusal is logged (numbers and Twitch's message only)
async fn public_gql(app: &tauri::AppHandle, query: &str) -> Result<serde_json::Value, String> {
    let mut why: Vec<String> = Vec::new();
    match device_gql(app, "MosaicDrops", query, serde_json::json!({})).await {
        Ok(Some(json)) => {
            return Ok(json);
        }
        Ok(None) => why.push("connection: not connected".into()),
        Err(e) => why.push(format!("connection: {e}")),
    }
    anon_gql(query, None, why).await
}

// without an account. device_id: for the answers that depend on one. why: what was tried before
async fn anon_gql(query: &str, device_id: Option<&str>, mut why: Vec<String>) -> Result<serde_json::Value, String> {
    let mut rnd = [0u8; 16];
    let _ = getrandom::getrandom(&mut rnd);
    let device: String = device_id.map(str::to_string).unwrap_or_else(|| rnd.iter().map(|b| format!("{b:02x}")).collect());
    let attempts: [(&str, &[(&str, &str)]); 2] = [
        ("plain", &[("User-Agent", "curl/8.13.0"), ("Accept", "*/*")]),
        ("browser", &[
            ("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"),
            ("Accept", "*/*"), ("Origin", "https://www.twitch.tv"), ("Referer", "https://www.twitch.tv/"),
            ("X-Device-Id", &device), ("Client-Session-Id", &device),
        ]),
    ];
    for (name, headers) in attempts {
        let mut req = crate::http::client()
            .post("https://gql.twitch.tv/gql")
            .header("Client-ID", "kimne78kx3ncx6brgo4mv6wki5h1ko")
            .header("Content-Type", "application/json")
            .timeout(std::time::Duration::from_secs(20))
            .body(serde_json::json!({ "query": query }).to_string());
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        if let Some(id) = device_id {
            if name == "plain" {
                req = req.header("X-Device-Id", id);
            }
            // the title of "X Viewers Also Watch" is translated text: with no language Twitch says "server error"
            req = req.header("Accept-Language", "en-US");
        }
        let json: serde_json::Value = match req.send().await {
            Ok(r) if r.status().is_success() => match r.json().await { Ok(j) => j, Err(e) => { why.push(format!("{name}: {e}")); continue } },
            Ok(r) => { why.push(format!("{name}: HTTP {}", r.status())); continue }
            Err(e) => { why.push(format!("{name}: {e}")); continue }
        };
        let err = json.pointer("/errors/0/message").and_then(|v| v.as_str());
        match err {
            Some(m) => why.push(format!("{name}: {m}")),
            None => {
                eprintln!("[gql] public answer via {name} (after: {})", why.join("; "));
                return Ok(json);
            }
        }
    }
    Err(why.join("; "))
}

// The Available list when Twitch won't share it with the connection's app id (see get_drop_campaigns), built in a
// single pass: Twitch's live streams filtered to drops-enabled ones (the directory's "Drops Enabled" filter;
// first pages only, see drop_scan_step), and for each game asks its top channels which campaigns they carry
// (channel.viewerDropCampaigns). Only game campaigns are
// kept: a streamer's own channel-only drops are left out. Covers every campaign someone is live with, which
// is what "Find streams" needs anyway. The scan is kept for a few minutes, so reopening the hub resumes it
struct DropScan {
    done: bool,
    games: std::collections::HashSet<String>,
    ids: std::collections::HashSet<String>,
    found: Vec<serde_json::Value>,
    at: std::time::Instant,
}

static DROP_SCAN: std::sync::Mutex<Option<DropScan>> = std::sync::Mutex::new(None);
static DROP_SCAN_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// reset: the hub (re)opened: answers everything found so far when the last scan is under 3 minutes old,
// otherwise starts over. Then each call scans the next batch. Returns { campaigns (new ones, or all on
// reset), done, busy (another batch is already running) }
#[tauri::command]
pub async fn drop_campaigns_more(reset: bool, app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    use std::sync::atomic::Ordering;
    if DROP_SCAN_BUSY.swap(true, Ordering::AcqRel) {
        return Ok(serde_json::json!({ "campaigns": [], "done": false, "busy": true }));
    }
    // cleared however this call ends (an early return, an error, or the call being dropped), so one failed
    // batch can never leave every later one answering "busy"
    struct Busy;
    impl Drop for Busy { fn drop(&mut self) { DROP_SCAN_BUSY.store(false, std::sync::atomic::Ordering::Release); } }
    let _busy = Busy;
    let taken = DROP_SCAN.lock().ok().and_then(|mut g| g.take());
    let fresh = || DropScan { done: false, games: Default::default(), ids: Default::default(), found: Vec::new(), at: std::time::Instant::now() };
    let mut scan = match taken {
        Some(s) if !reset || s.at.elapsed() < std::time::Duration::from_secs(180) => s,
        _ => fresh(),
    };
    let result = if reset && !scan.found.is_empty() {
        Ok(serde_json::json!({ "campaigns": scan.found, "done": scan.done }))
    } else if scan.done {
        Ok(serde_json::json!({ "campaigns": [], "done": true }))
    } else {
        match drop_scan_step(&app, &mut scan).await {
            Ok(new) => Ok(serde_json::json!({ "campaigns": new, "done": scan.done })),
            Err(e) => Err(e),
        }
    };
    if let Ok(mut g) = DROP_SCAN.lock() {
        *g = Some(scan);
    }
    result
}

async fn drop_scan_step(app: &tauri::AppHandle, scan: &mut DropScan) -> Result<Vec<serde_json::Value>, String> {
    const PER_GAME: usize = 4;
    const CHUNK: usize = 15;
    // categories by viewers, 100 a page: the games past the top 300 rarely have a campaign
    const TOP_GAME_PAGES: usize = 3;
    // Twitch now refuses the next page of a stream list ("failed integrity check" on any `after` cursor,
    // checked 10-21-26), so the scan could only ever see the first 30 streams: a handful of campaigns, after
    // several refused retries. Instead, one pass of first pages only: drops-enabled streams by most viewers,
    // fewest viewers and newest, and by most viewers in each common language. ~70 games in two requests
    // (Twitch allows 15 aliased lists per request)
    const SORTS: [&str; 3] = ["VIEWER_COUNT", "VIEWER_COUNT_ASC", "RECENT"];
    const LANGS: [&str; 19] = ["EN", "ES", "PT", "DE", "FR", "RU", "JA", "KO", "IT", "PL", "TR", "ZH", "TH", "UK", "AR", "NL", "SV", "HU", "CS"];
    const STREAMS: &str = "edges { node { broadcaster { login } game { id } } }";
    let lists: Vec<String> = SORTS
        .iter()
        .enumerate()
        .map(|(i, s)| format!("s{i}: streams(first: 30, options: {{systemFilters: [DROPS_ENABLED], sort: {s}}}) {{ {STREAMS} }}"))
        .chain(LANGS.iter().map(|l| {
            format!("l{l}: streams(first: 30, options: {{systemFilters: [DROPS_ENABLED], broadcasterLanguages: [{l}]}}) {{ {STREAMS} }}")
        }))
        .collect();
    // new games -> channels to ask, most viewers first (the lists are read in order, most viewers first)
    let mut batch: Vec<(String, Vec<String>)> = Vec::new();
    let mut answered = 0usize;
    let mut last_err = String::new();
    for chunk in lists.chunks(CHUNK) {
        let json = match public_gql(app, &format!("query MosaicDrops {{ {} }}", chunk.join(" "))).await {
            Ok(j) => j,
            Err(e) => { last_err = e; continue; }
        };
        let Some(data) = json.get("data").and_then(|v| v.as_object()) else {
            last_err = json.get("errors").map(|e| e.to_string()).unwrap_or_else(|| "no stream list".into());
            continue;
        };
        answered += 1;
        for list in data.values() {
            for e in list.pointer("/edges").and_then(|v| v.as_array()).into_iter().flatten() {
                let (Some(login), Some(game)) = (
                    e.pointer("/node/broadcaster/login").and_then(|v| v.as_str()),
                    e.pointer("/node/game/id").and_then(|v| v.as_str()),
                ) else { continue };
                if scan.games.contains(game) { continue; }
                match batch.iter_mut().find(|g| g.0 == game) {
                    Some(g) => { if g.1.len() < PER_GAME && !g.1.iter().any(|x| x == login) { g.1.push(login.to_string()); } }
                    None => batch.push((game.to_string(), vec![login.to_string()])),
                }
            }
        }
    }
    // those lists all lean on the same big games, so on their own they found about ten campaigns. Also go
    // through Twitch's top categories (the official API pages fine, unlike the stream lists) and ask each one
    // for its drops-enabled streams, 15 games per request
    let mut known: std::collections::HashSet<String> = scan.games.clone();
    known.extend(batch.iter().map(|g| g.0.clone()));
    let mut game_ids: Vec<String> = Vec::new();
    {
        use tauri::Manager;
        let token = app.state::<ChatState>().auth.lock().ok().and_then(|a| a.as_ref().map(|a| a.access_token.clone()));
        let mut cursor: Option<String> = None;
        for _ in 0..TOP_GAME_PAGES {
            let url = match &cursor {
                Some(c) => format!("https://api.twitch.tv/helix/games/top?first=100&after={}", urlencoding_encode(c)),
                None => "https://api.twitch.tv/helix/games/top?first=100".to_string(),
            };
            let Ok(body) = helix_get(&url, token.clone()).await else { break };
            let Ok(page) = serde_json::from_str::<serde_json::Value>(&body) else { break };
            for g in page.get("data").and_then(|v| v.as_array()).into_iter().flatten() {
                if let Some(id) = g.get("id").and_then(|v| v.as_str()) {
                    if !id.is_empty() && known.insert(id.to_string()) { game_ids.push(id.to_string()); }
                }
            }
            cursor = page.pointer("/pagination/cursor").and_then(|v| v.as_str()).filter(|c| !c.is_empty()).map(String::from);
            if cursor.is_none() { break; }
        }
    }
    {
        use futures_util::StreamExt;
        let answers: Vec<(Vec<String>, Result<serde_json::Value, String>)> = futures_util::stream::iter(
            game_ids.chunks(CHUNK).map(|c| c.to_vec()).collect::<Vec<_>>(),
        )
        .map(|chunk| {
            let app = app.clone();
            let body: Vec<String> = chunk.iter().enumerate()
                .map(|(i, id)| format!("g{i}: game(id: {}) {{ streams(first: {PER_GAME}, options: {{systemFilters: [DROPS_ENABLED]}}) {{ {STREAMS} }} }}", serde_json::json!(id)))
                .collect();
            async move {
                let r = public_gql(&app, &format!("query MosaicDrops {{ {} }}", body.join(" "))).await;
                (chunk, r)
            }
        })
        .buffer_unordered(4)
        .collect()
        .await;
        for (chunk, answer) in answers {
            let Ok(json) = answer else { continue };
            answered += 1;
            for (i, game) in chunk.iter().enumerate() {
                let logins: Vec<String> = json.pointer(&format!("/data/g{i}/streams/edges")).and_then(|v| v.as_array()).into_iter().flatten()
                    .filter_map(|e| e.pointer("/node/broadcaster/login").and_then(|v| v.as_str()).map(String::from))
                    .take(PER_GAME)
                    .collect();
                if !logins.is_empty() { batch.push((game.clone(), logins)); }
            }
        }
    }
    if answered == 0 {
        return Err(last_err.chars().take(300).collect());
    }
    // one pass covers everything there is to find this way
    scan.done = true;
    scan.games.extend(batch.iter().map(|g| g.0.clone()));
    let channels: Vec<String> = batch.into_iter().flat_map(|g| g.1).collect();
    // a few channels per request (aliased fields); when Twitch refuses a batch, that batch's channels one per
    // request (the single-channel form it always answered in testing, 10-17-26), a few at a time
    // accountLinkURL + self.isAccountConnected: the "Account not linked" note; self needs the Twitch connection
    // (public_gql asks through it first)
    const FIELDS: &str = "viewerDropCampaigns { id name endAt accountLinkURL self { isAccountConnected } game { id displayName boxArtURL } timeBasedDrops { name benefitEdges { benefit { name } } } }";
    let field = |i: usize, l: &str| format!("c{i}: channel(name: {}) {{ {FIELDS} }}", serde_json::json!(l));
    let mut lists: Vec<serde_json::Value> = Vec::new();
    let (mut refused, asked) = (0usize, channels.len());
    // the chunks run a few at a time (they used to go one after another)
    use futures_util::StreamExt;
    let chunk_answers: Vec<(Vec<String>, Result<serde_json::Value, String>)> = futures_util::stream::iter(
        channels.chunks(CHUNK).map(|c| c.to_vec()).collect::<Vec<_>>(),
    )
    .map(|chunk| {
        let app = app.clone();
        let body: Vec<String> = chunk.iter().enumerate().map(|(i, l)| field(i, l)).collect();
        async move {
            let r = public_gql(&app, &format!("query MosaicDrops {{ {} }}", body.join(" "))).await;
            (chunk, r)
        }
    })
    .buffer_unordered(4)
    .collect()
    .await;
    for (chunk, answer) in chunk_answers {
        if let Ok(json) = answer {
            lists.extend((0..chunk.len()).filter_map(|i| json.pointer(&format!("/data/c{i}/viewerDropCampaigns")).cloned()));
            continue;
        }
        let queries: Vec<String> = chunk.iter().map(|l| format!("query MosaicDrops {{ {} }}", field(0, l))).collect();
        let answers: Vec<Result<serde_json::Value, String>> = futures_util::stream::iter(queries)
            .map(|query| {
                let app = app.clone();
                async move { public_gql(&app, &query).await }
            })
            .buffer_unordered(6)
            .collect()
            .await;
        refused += answers.iter().filter(|a| a.is_err()).count();
        lists.extend(answers.into_iter().flatten().filter_map(|j| j.pointer("/data/c0/viewerDropCampaigns").cloned()));
    }
    if asked > 0 && refused == asked {
        return Err(format!("every channel lookup refused ({refused})"));
    }
    let mut new: Vec<serde_json::Value> = Vec::new();
    for c in lists.iter().filter_map(|l| l.as_array()).flatten() {
        let id = c.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let game = c.pointer("/game/displayName").and_then(|v| v.as_str()).unwrap_or("");
        // no game: a streamer's own channel-only campaign, left out
        if id.is_empty() || game.is_empty() || !scan.ids.insert(id.to_string()) { continue; }
        // Twitch sometimes runs the same campaign under two ids (one per region): one card for both
        let name = c.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if !scan.ids.insert(format!("{}\u{1f}{}", game.to_lowercase(), name.trim().to_lowercase())) { continue; }
        let rewards: Vec<String> = c.get("timeBasedDrops").and_then(|v| v.as_array()).into_iter().flatten()
            .flat_map(|d| {
                let names: Vec<String> = d.pointer("/benefitEdges").and_then(|v| v.as_array()).into_iter().flatten()
                    .filter_map(|b| b.pointer("/benefit/name").and_then(|v| v.as_str()).map(String::from)).collect();
                if names.is_empty() { d.get("name").and_then(|v| v.as_str()).map(String::from).into_iter().collect() } else { names }
            })
            .collect();
        new.push(serde_json::json!({
            "id": id,
            "name": c.get("name").and_then(|v| v.as_str()).unwrap_or(""),
            "status": "ACTIVE",
            "start": "",
            "end": c.get("endAt").and_then(|v| v.as_str()).unwrap_or(""),
            "details_url": "",
            "link_url": c.get("accountLinkURL").and_then(|v| v.as_str()).unwrap_or(""),
            // unknown (no self answer) counts as linked, so nothing is flagged by mistake
            "connected": c.pointer("/self/isAccountConnected").and_then(|v| v.as_bool()).unwrap_or(true),
            "game": game,
            "game_id": c.pointer("/game/id").and_then(|v| v.as_str()).unwrap_or(""),
            "box_art": c.pointer("/game/boxArtURL").and_then(|v| v.as_str()).unwrap_or(""),
            "rewards": rewards,
        }));
    }
    scan.found.extend(new.iter().cloned());
    scan.at = std::time::Instant::now();
    let unlinked = new.iter().filter(|c| c["connected"] == false && c["link_url"] != "").count();
    eprintln!("[drops] scan batch: {asked} channels ({refused} refused), {} new campaigns ({unlinked} not linked), {} total, done {}", new.len(), scan.found.len(), scan.done);
    Ok(new)
}

// Drops autopilot (drops-autopilot.js): the stream you were earning a campaign on ended, so find another
// live stream for that game that carries the same campaign. Reads the game's live drops-enabled streams
// (most watched first), then asks the top few channels which campaigns they carry, since some campaigns
// only count on certain channels. Returns the most watched one that has the campaign, or null
#[tauri::command]
pub async fn drops_autopilot_pick(
    game_id: Option<String>,
    game_name: Option<String>,
    campaign_id: String,
    exclude_login: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    const CHECK: usize = 8;
    let game = match (game_id.as_deref().filter(|s| !s.is_empty()), game_name.as_deref().filter(|s| !s.is_empty())) {
        (Some(id), _) => format!("game(id: {})", serde_json::json!(id)),
        (None, Some(name)) => format!("game(name: {})", serde_json::json!(name)),
        _ => return Err("no game".into()),
    };
    let query = format!("query MosaicDrops {{ {game} {{ streams(first: 20, options: {{systemFilters: [DROPS_ENABLED]}}) {{ edges {{ node {{ viewersCount broadcaster {{ login displayName }} }} }} }} }} }}");
    let json = public_gql(&app, &query).await?;
    let exclude = exclude_login.to_lowercase();
    let candidates: Vec<(String, String, i64)> = json.pointer("/data/game/streams/edges").and_then(|v| v.as_array()).into_iter().flatten()
        .filter_map(|e| {
            let login = e.pointer("/node/broadcaster/login")?.as_str()?.to_lowercase();
            if login == exclude { return None; }
            let name = e.pointer("/node/broadcaster/displayName").and_then(|v| v.as_str()).unwrap_or(&login).to_string();
            let viewers = e.pointer("/node/viewersCount").and_then(|v| v.as_i64()).unwrap_or(0);
            Some((login, name, viewers))
        })
        .take(CHECK)
        .collect();
    if candidates.is_empty() {
        return Ok(serde_json::Value::Null);
    }
    // one request for all of them, each channel's campaign ids
    let fields: Vec<String> = candidates.iter().enumerate()
        .map(|(i, (l, _, _))| format!("c{i}: channel(name: {}) {{ viewerDropCampaigns {{ id }} }}", serde_json::json!(l)))
        .collect();
    let json = public_gql(&app, &format!("query MosaicDrops {{ {} }}", fields.join(" "))).await?;
    for (i, (login, name, viewers)) in candidates.iter().enumerate() {
        let has = json.pointer(&format!("/data/c{i}/viewerDropCampaigns")).and_then(|v| v.as_array())
            .is_some_and(|list| list.iter().any(|c| c.get("id").and_then(|v| v.as_str()) == Some(campaign_id.as_str())));
        if has {
            return Ok(serde_json::json!({ "login": login, "name": name, "viewers": viewers }));
        }
    }
    Ok(serde_json::Value::Null)
}

// The balance pill's 60s check, which also claims the channel points bonus (the chest Twitch offers every
// ~15 minutes of watching) when claim is true (Settings > Twitch account > Auto-claim channel points bonus).
// Same unofficial GQL as the balance (device login): communityPoints.availableClaim is the ready bonus, and
// claimCommunityPoints claims it. Returns { balance, claimed }; null balance when not connected
#[tauri::command]
pub async fn channel_points_tick(
    channel_login: String,
    claim: bool,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    const QUERY: &str = "query ChannelPointsBonus($login: String!) { user(login: $login) { id channel { id self { communityPoints { balance availableClaim { id } } } } } }";
    let vars = serde_json::json!({ "login": channel_login.to_lowercase() });
    let Some(json) = device_gql(&app, "ChannelPointsBonus", QUERY, vars.clone()).await? else {
        return Ok(serde_json::json!({ "balance": null, "claimed": false }));
    };
    let balance = json.pointer("/data/user/channel/self/communityPoints/balance").and_then(|v| v.as_i64());
    let claim_id = json.pointer("/data/user/channel/self/communityPoints/availableClaim/id").and_then(|v| v.as_str());
    let channel_id = json.pointer("/data/user/channel/id").and_then(|v| v.as_str())
        .or_else(|| json.pointer("/data/user/id").and_then(|v| v.as_str()));
    let (Some(claim_id), Some(channel_id), true) = (claim_id, channel_id, claim) else {
        return Ok(serde_json::json!({ "balance": balance, "claimed": false }));
    };
    const MUTATION: &str = "mutation ClaimCommunityPoints($input: ClaimCommunityPointsInput!) { claimCommunityPoints(input: $input) { __typename } }";
    let input = serde_json::json!({ "input": { "channelID": channel_id, "claimID": claim_id } });
    if device_gql(&app, "ClaimCommunityPoints", MUTATION, input).await.is_err() {
        return Ok(serde_json::json!({ "balance": balance, "claimed": false }));
    }
    // the new balance (the bonus amount varies with multipliers, so read it rather than add 50)
    let after = device_gql(&app, "ChannelPointsBonus", QUERY, vars).await.ok().flatten()
        .and_then(|j| j.pointer("/data/user/channel/self/communityPoints/balance").and_then(|v| v.as_i64()))
        .or(balance);
    // "before" lets the points ledger (points-ledger.js) tell the chest apart from what watching earned
    Ok(serde_json::json!({ "balance": after, "before": balance, "claimed": true }))
}

// claim an earned drop by its instance id (DropsPage_ClaimDropRewards)
#[tauri::command]
pub async fn claim_drop(drop_instance_id: String, app: tauri::AppHandle) -> Result<bool, String> {
    let token = crate::twitch_device_auth::get_device_token(&app)
        .await
        .ok_or_else(|| "Not connected — enable device login first.".to_string())?;
    const HASH: &str = "a455deea71bdc9015b78eb49f4acfbce8baa7ccbedd28e549bb025bd0f751930";
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .json(&serde_json::json!({
            "operationName": "DropsPage_ClaimDropRewards",
            "variables": { "input": { "dropInstanceID": drop_instance_id } },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("claim failed: HTTP {}", resp.status()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    claim_result(&json)
}

// Twitch answers a claim with a status; only some mean the reward is yours. Ok(true) ONLY then, otherwise an
// Err with the reason. (this used to return Ok whenever there was no GQL error, and every caller took any
// Ok as success: refused claims showed "Drop claimed", stayed claimable, and auto-claim re-claimed and
// re-notified every few minutes)
fn claim_result(json: &serde_json::Value) -> Result<bool, String> {
    if let Some(errs) = json.get("errors").and_then(|e| e.as_array()) {
        let msg = errs.iter().filter_map(|e| e.get("message").and_then(|m| m.as_str())).collect::<Vec<_>>().join("; ");
        return Err(if msg.is_empty() { "Twitch returned an error".to_string() } else { format!("Twitch: {msg}") });
    }
    let payload = json.pointer("/data/claimDropRewards").filter(|p| !p.is_null());
    let Some(payload) = payload else {
        return Err("Twitch didn't confirm the claim".to_string());
    };
    let status = payload.get("status").and_then(|s| s.as_str()).unwrap_or("");
    match status {
        // granted, or it already was: either way the reward is the account's
        "ELIGIBLE_FOR_ALL" | "DROP_INSTANCE_ALREADY_CLAIMED" => Ok(true),
        // an answer with a payload but no status (older response shape): Twitch accepted it
        "" => Ok(true),
        s if s.contains("EXPIRED") || s.contains("ENDED") => Err(format!("the campaign's claim window has closed ({s})")),
        s if s.contains("ELIGIB") || s.contains("ACCOUNT") || s.contains("LINK") => Err(format!("not eligible: is the game account linked? ({s})")),
        s => Err(format!("Twitch refused the claim ({s})")),
    }
}

// --- Watch streaks (RewardList / ShareMilestone), mirrored from StreamNook. Web client id + the
// device-login token; returns the current channel's streak milestone (count, share status, bonus). ---

fn watch_streak_headers(token: &str) -> reqwest::header::HeaderMap {
    let mut rnd = [0u8; 16];
    let _ = getrandom::getrandom(&mut rnd);
    let id: String = rnd.iter().map(|b| format!("{b:02x}")).collect();
    let mut h = reqwest::header::HeaderMap::new();
    h.insert("Client-ID", "kimne78kx3ncx6brgo4mv6wki5h1ko".parse().unwrap());
    h.insert(reqwest::header::ACCEPT, "*/*".parse().unwrap());
    // a stored token with a character a header can't hold would panic here; without the header the request
    // just fails like any signed-out one
    if let Ok(mut v) = reqwest::header::HeaderValue::from_str(&format!("OAuth {token}")) {
        v.set_sensitive(true);
        h.insert("Authorization", v);
    }
    h.insert("X-Device-Id", id.parse().unwrap());
    h.insert("Client-Session-Id", id.parse().unwrap());
    h
}

#[allow(dead_code)]
// resolve a channel's numeric broadcaster id from its login (device token). used by the point/streak/
// redeem commands so they don't depend on the IRC room-id, which isn't reliably set on every channel.
pub(crate) async fn resolve_broadcaster_id(login: &str, token: &str) -> Result<String, String> {
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .json(&serde_json::json!({
            "query": "query R($login:String!){ user(login:$login){ id } }",
            "variables": { "login": login.to_lowercase() }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let j: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    j.pointer("/data/user/id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "couldn't resolve channel id".to_string())
}

#[tauri::command]
pub async fn get_watch_streak(
    channel_login: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let token = match crate::twitch_device_auth::get_device_token(&app).await {
        Some(t) => t,
        None => return Ok(serde_json::Value::Null),
    };
    let channel_id = resolve_broadcaster_id(&channel_login, &token).await?;
    const HASH: &str = "0b1471876d7647993731b9e3c6a13bf304c67fb31d07f06a945d42286ee377c4";
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .headers(watch_streak_headers(&token))
        .json(&serde_json::json!({
            "operationName": "RewardList",
            "variables": { "channelID": channel_id, "shouldIncludeAllSuspendedStreaks": false },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;

    let milestone = match json.pointer("/data/channel/self/watchStreakMilestone") {
        Some(m) if !m.is_null() => m.clone(),
        _ => return Ok(serde_json::Value::Null),
    };
    let count = milestone
        .pointer("/watchStreakMilestone/value")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    if count <= 0 {
        return Ok(serde_json::Value::Null);
    }
    Ok(serde_json::json!({
        "count": count,
        "milestone_id": milestone.pointer("/watchStreakMilestone/id").and_then(|v| v.as_str()).unwrap_or(""),
        "share_status": milestone.pointer("/watchStreakMilestone/shareStatus").and_then(|v| v.as_str()).unwrap_or(""),
        "threshold": milestone.get("watchStreakThreshold").and_then(|v| v.as_i64()).unwrap_or(0),
        "bonus": milestone.get("watchStreakCopoBonus").and_then(|v| v.as_i64()).unwrap_or(0),
    }))
}

// a broken watch streak's rescue: what twitch.tv's /save-streak/<channel> page (the "watch a clip, VOD or stream in
// the next 24h" notification) plays, picked the same way (SaveStreakChannelPage, checked 10-19-26). While the
// streak is suspended: a clip from the last day of a missed stream (featured first, then the channel's own), else
// a past broadcast of a missed stream at least 5 minutes long. Twitch tries the channel's stories first; Mosaic
// can't play those, so it goes straight to clips. Watching it in Mosaic counts (replay-watch.js).
// { state: "suspended" | "recovered" | "expired", clip: { slug, url, title, channel, creator, views } | null,
//   vod: { id, length, title } | null }, or null without a Twitch connection
#[tauri::command]
pub async fn get_streak_rescue(
    channel_login: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let login = channel_login.trim().to_lowercase();
    if login.is_empty() || login.len() > 25 || !login.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err("invalid channel".to_string());
    }
    let token = match crate::twitch_device_auth::get_device_token(&app).await {
        Some(t) => t,
        None => return Ok(serde_json::Value::Null),
    };
    let channel_id = resolve_broadcaster_id(&login, &token).await?;
    const HASH: &str = "0b1471876d7647993731b9e3c6a13bf304c67fb31d07f06a945d42286ee377c4";
    let resp = crate::http::client()
        .post("https://gql.twitch.tv/gql")
        .headers(watch_streak_headers(&token))
        .json(&serde_json::json!({
            "operationName": "RewardList",
            "variables": { "channelID": channel_id, "shouldIncludeAllSuspendedStreaks": true },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(msg) = json["errors"][0]["message"].as_str() {
        return Err(format!("RewardList: {msg}"));
    }
    let milestone = json.pointer("/data/channel/self/watchStreakMilestone").cloned().unwrap_or_default();
    let missed = streak_broadcasts(&milestone, "SUSPENDED");
    if milestone["state"].as_str() != Some("SUSPENDED") || missed.is_empty() {
        let state = if !streak_broadcasts(&milestone, "RECOVERED").is_empty() { "recovered" } else { "expired" };
        return Ok(serde_json::json!({ "state": state, "clip": null, "vod": null }));
    }
    const QUERY: &str = "query MosaicStreakRescue($login: String!) { user(login: $login) { \
        clips(first: 20, criteria: { filter: LAST_DAY }) { edges { node { slug url title viewCount isFeatured \
        broadcastIdentifier { id } broadcaster { id displayName } curator { displayName } } } } \
        videos(first: 10, type: ARCHIVE, sort: TIME) { edges { node { id title lengthSeconds broadcastIdentifier { id } } } } } }";
    let data = device_gql(&app, "MosaicStreakRescue", QUERY, serde_json::json!({ "login": login }))
        .await?
        .unwrap_or_default();
    let user = data.pointer("/data/user").cloned().unwrap_or_default();
    Ok(pick_streak_rescue(&missed, &channel_id, &user))
}

// the broadcast ids of a streak's missed streams in this state (SUSPENDED = still to save)
fn streak_broadcasts(milestone: &serde_json::Value, state: &str) -> Vec<String> {
    milestone["missedStreams"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|m| m["state"].as_str() == Some(state))
                .flat_map(|m| m["broadcastIdentifiers"].as_array().cloned().unwrap_or_default())
                .filter_map(|b| b["id"].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn pick_streak_rescue(missed: &[String], channel_id: &str, user: &serde_json::Value) -> serde_json::Value {
    let is_missed = |n: &serde_json::Value| n["broadcastIdentifier"]["id"].as_str().map_or(false, |id| missed.iter().any(|m| m == id));
    let mut clips: Vec<&serde_json::Value> = user["clips"]["edges"]
        .as_array()
        .map(|e| e.iter().map(|x| &x["node"]).filter(|n| n["slug"].is_string() && is_missed(n)).collect())
        .unwrap_or_default();
    // Twitch's order: featured clips first, then the channel's own (sort_by is stable, like Twitch's)
    clips.sort_by_key(|n| {
        let featured = n["isFeatured"].as_bool().unwrap_or(false);
        let own = n["broadcaster"]["id"].as_str() == Some(channel_id);
        (!featured, !own)
    });
    let clip = clips.first().map(|n| {
        serde_json::json!({
            "slug": n["slug"], "url": n["url"], "title": n["title"], "views": n["viewCount"],
            "channel": n["broadcaster"]["displayName"], "creator": n["curator"]["displayName"],
        })
    });
    let vod = if clip.is_some() {
        None
    } else {
        user["videos"]["edges"].as_array().and_then(|e| {
            e.iter()
                .map(|x| &x["node"])
                .find(|n| is_missed(n) && n["lengthSeconds"].as_i64().unwrap_or(0) >= 301)
                .map(|n| serde_json::json!({ "id": n["id"], "length": n["lengthSeconds"], "title": n["title"] }))
        })
    };
    serde_json::json!({ "state": "suspended", "clip": clip, "vod": vod })
}

#[cfg(test)]
mod streak_rescue_tests {
    use super::*;

    #[test]
    fn browse_languages_are_checked() {
        let l = clean_languages(Some(vec!["EN".into(), " de ".into(), "en".into(), "x".into(), "e&n".into(), "other".into()]));
        assert_eq!(l, vec!["en", "de", "other"]);
        assert_eq!(language_query(&l), "&language=en&language=de&language=other");
        assert!(clean_languages(None).is_empty());
        assert_eq!(clean_languages(Some((0..40).map(|i| format!("a{}", (b'a' + (i % 26) as u8) as char).repeat(1)).collect())).len(), 20.min(26));
    }
    use serde_json::json;
    #[test]
    fn picks_like_twitch() {
        let milestone = json!({ "state": "SUSPENDED", "missedStreams": [
            { "state": "SUSPENDED", "broadcastIdentifiers": [{ "id": "b1" }] },
            { "state": "RECOVERED", "broadcastIdentifiers": [{ "id": "b0" }] } ] });
        let missed = streak_broadcasts(&milestone, "SUSPENDED");
        assert_eq!(missed, vec!["b1".to_string()]);
        let user = json!({
            "clips": { "edges": [
                { "node": { "slug": "other", "isFeatured": false, "broadcastIdentifier": { "id": "b9" }, "broadcaster": { "id": "1" } } },
                { "node": { "slug": "raider", "isFeatured": false, "broadcastIdentifier": { "id": "b1" }, "broadcaster": { "id": "2" } } },
                { "node": { "slug": "own", "isFeatured": false, "broadcastIdentifier": { "id": "b1" }, "broadcaster": { "id": "1" } } } ] },
            "videos": { "edges": [ { "node": { "id": "v1", "lengthSeconds": 9000, "broadcastIdentifier": { "id": "b1" } } } ] } });
        let r = pick_streak_rescue(&missed, "1", &user);
        assert_eq!(r["clip"]["slug"], "own");
        assert!(r["vod"].is_null());
        let no_clips = json!({ "clips": { "edges": [] }, "videos": { "edges": [
            { "node": { "id": "short", "lengthSeconds": 120, "broadcastIdentifier": { "id": "b1" } } },
            { "node": { "id": "v2", "lengthSeconds": 4000, "broadcastIdentifier": { "id": "b1" } } } ] } });
        let r = pick_streak_rescue(&missed, "1", &no_clips);
        assert!(r["clip"].is_null());
        assert_eq!(r["vod"]["id"], "v2");
        let r = pick_streak_rescue(&missed, "1", &json!({}));
        assert!(r["clip"].is_null() && r["vod"].is_null());
    }
}

// share the streak milestone to chat -> grants the channel-points bonus
#[tauri::command]
pub async fn share_watch_streak(
    channel_login: String,
    milestone_id: String,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    let token = crate::twitch_device_auth::get_device_token(&app)
        .await
        .ok_or_else(|| "Not connected — enable device login first.".to_string())?;
    let channel_id = resolve_broadcaster_id(&channel_login, &token).await?;
    const HASH: &str = "25d20e60945d10123e8d466e30f21a1f1f578dfdea52c72095030b118eda9f39";
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .headers(watch_streak_headers(&token))
        .json(&serde_json::json!({
            "operationName": "ShareMilestone",
            "variables": { "input": { "milestoneID": milestone_id, "channelID": channel_id } },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("share failed: HTTP {}", resp.status()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(json.get("errors").is_none())
}

// --- Spending channel points: list a channel's custom rewards + redeem one (mirrored from StreamNook) ---

#[tauri::command]
pub async fn get_channel_rewards(
    channel_login: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let token = match crate::twitch_device_auth::get_device_token(&app).await {
        Some(t) => t,
        None => return Ok(serde_json::json!([])),
    };
    const HASH: &str = "374314de591e69925fce3ddc2bcf085796f56ebb8cad67a0daa3165c03adc345";
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .json(&serde_json::json!({
            "operationName": "ChannelPointsContext",
            "variables": { "channelLogin": channel_login.to_lowercase(), "includeGoalTypes": ["CREATOR", "BOOST"] },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;

    let settings = json
        .pointer("/data/community/channel/communityPointsSettings")
        .or_else(|| json.pointer("/data/channel/communityPointsSettings"));
    let mut out = Vec::new();
    if let Some(rewards) = settings
        .and_then(|s| s.get("customRewards"))
        .and_then(|v| v.as_array())
    {
        for r in rewards {
            let id = match r.get("id").and_then(|v| v.as_str()) {
                Some(i) => i.to_string(),
                None => continue,
            };
            let image = r
                .pointer("/image/url")
                .and_then(|v| v.as_str())
                .or_else(|| r.pointer("/defaultImage/url").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            // isEnabled is the field Twitch actually enforces (a disabled reward redeem returns DISABLED);
            // isPaused/isInStock were unreliable in this response, so don't gate on them here.
            let available = r.get("isEnabled").and_then(|v| v.as_bool()).unwrap_or(true);
            out.push(serde_json::json!({
                "id": id,
                "title": r.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                "cost": r.get("cost").and_then(|v| v.as_i64()).unwrap_or(0),
                "prompt": r.get("prompt").and_then(|v| v.as_str()).unwrap_or(""),
                "requires_input": r.get("isUserInputRequired").and_then(|v| v.as_bool()).unwrap_or(false),
                "image": image,
                "available": available,
                "automatic": false,
                "reward_type": "",
            }));
        }
    }
    // Twitch's built-in "automatic" rewards (Highlight My Message, Unlock a Random Sub Emote, etc.).
    // These aren't customRewards; they use per-type mutations. Cost is `cost` (streamer override) else
    // `defaultCost` — NOT minimumCost, which causes a server-side cost mismatch. Mirrors StreamNook.
    if let Some(autos) = settings
        .and_then(|s| s.get("automaticRewards"))
        .and_then(|v| v.as_array())
    {
        for r in autos {
            let id = match r.get("id").and_then(|v| v.as_str()) {
                Some(i) => i.to_string(),
                None => continue,
            };
            let rtype = r.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if r.get("pricingType").and_then(|v| v.as_str()) == Some("BITS") {
                continue;
            }
            let title = match rtype {
                "SEND_HIGHLIGHTED_MESSAGE" => "Highlight My Message".to_string(),
                "SINGLE_MESSAGE_BYPASS_SUB_MODE" => "Send a Message in Sub-Only Mode".to_string(),
                "RANDOM_SUB_EMOTE_UNLOCK" => "Unlock a Random Sub Emote".to_string(),
                "CHOSEN_SUB_EMOTE_UNLOCK" => "Choose an Emote to Unlock".to_string(),
                "CHOSEN_MODIFIED_SUB_EMOTE_UNLOCK" => "Modify a Single Emote".to_string(),
                "SEND_GIGANTIFIED_EMOTE" => "Gigantify an Emote".to_string(),
                other => other.replace('_', " "),
            };
            let cost = r
                .get("cost")
                .and_then(|v| v.as_i64())
                .or_else(|| r.get("defaultCost").and_then(|v| v.as_i64()))
                .unwrap_or(0);
            if cost == 0 {
                continue;
            }
            let available = r.get("isEnabled").and_then(|v| v.as_bool()).unwrap_or(true);
            let image = r
                .pointer("/image/url")
                .and_then(|v| v.as_str())
                .or_else(|| r.pointer("/defaultImage/url").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            let requires_input =
                rtype == "SEND_HIGHLIGHTED_MESSAGE" || rtype == "SINGLE_MESSAGE_BYPASS_SUB_MODE";
            out.push(serde_json::json!({
                "id": id,
                "title": title,
                "cost": cost,
                "prompt": "",
                "requires_input": requires_input,
                "image": image,
                "available": available,
                "automatic": true,
                "reward_type": rtype,
            }));
        }
    }
    out.sort_by(|a, b| a["cost"].as_i64().unwrap_or(0).cmp(&b["cost"].as_i64().unwrap_or(0)));
    Ok(serde_json::json!(out))
}

// Fetch the emotes the logged-in user can actually use in this channel (subscriber, follower, unlocked,
// and modified emotes) via AvailableEmotesForChannel. Reverse-engineered — StreamNook defines this hash
// but never calls it — so the response shape is parsed defensively: we recursively collect every object
// that has both a string `id` and a string `token`, which is what an emote node looks like regardless of
// the exact nesting.
#[tauri::command]
pub async fn get_available_emotes(
    channel_login: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let token = match crate::twitch_device_auth::get_device_token(&app).await {
        Some(t) => t,
        None => return Ok(serde_json::json!([])),
    };
    let channel_id = resolve_broadcaster_id(&channel_login, &token).await?;
    // Twitch renamed this persisted query to AvailableEmotesForChannelPaginated (same hash) and made
    // pageLimit required (10-16-26: the old name answered "Variable $pageLimit ... was not provided", so
    // sub emotes from other channels quietly stopped loading). pages are followed by cursor while Twitch
    // says there are more; a later page failing keeps what the earlier ones returned
    const HASH: &str = "6c45e0ecaa823cc7db3ecdd1502af2223c775bdcfb0f18a3a0ce9a0b7db8ef6c";
    const PAGE_LIMIT: u32 = 350;
    const MAX_PAGES: usize = 10;
    let client = crate::http::client();
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut cursor: Option<String> = None;
    for page in 0..MAX_PAGES {
        let mut variables = serde_json::json!({ "channelID": channel_id, "withOwner": true, "pageLimit": PAGE_LIMIT });
        if let Some(c) = &cursor {
            variables["cursor"] = serde_json::json!(c);
        }
        let resp = client
            .post("https://gql.twitch.tv/gql")
            .header("Client-Id", crate::twitch_device_auth::device_client_id())
            .header("Authorization", format!("OAuth {token}"))
            .json(&serde_json::json!({
                "operationName": "AvailableEmotesForChannelPaginated",
                "variables": variables,
                "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
            }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        // surface a GQL error (wrong hash/variables) on the first page instead of silently returning nothing
        if let Some(errs) = json.get("errors").and_then(|v| v.as_array()) {
            if !errs.is_empty() {
                if page > 0 {
                    break;
                }
                let msg = errs[0]
                    .pointer("/message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("GraphQL error");
                return Err(format!("AvailableEmotesForChannel: {msg}"));
            }
        }
        collect_emotes(&json, &mut out, &mut seen);
        match next_emote_page_cursor(&json) {
            Some(c) if cursor.as_deref() != Some(c.as_str()) => cursor = Some(c),
            _ => break,
        }
    }
    Ok(serde_json::json!(out))
}

// the cursor for the next page of availableEmoteSetsPaginated, when Twitch says there is one: a connection's
// pageInfo.hasNextPage plus the last edge's cursor. None when there are no more pages or the shape differs
fn next_emote_page_cursor(json: &serde_json::Value) -> Option<String> {
    let conn = json.pointer("/data/channel/self/availableEmoteSetsPaginated")?;
    if conn.pointer("/pageInfo/hasNextPage").and_then(|v| v.as_bool()) != Some(true) {
        return None;
    }
    let cursor = conn.get("edges")?.as_array()?.last()?.get("cursor")?.as_str()?;
    (!cursor.is_empty() && cursor.len() <= 1024).then(|| cursor.to_string())
}

#[cfg(test)]
mod emote_page_tests {
    use super::next_emote_page_cursor;
    use serde_json::json;

    #[test]
    fn follows_pages_only_when_twitch_says_more() {
        let more = json!({"data":{"channel":{"self":{"availableEmoteSetsPaginated":{
            "edges":[{"cursor":"a","node":{}},{"cursor":"b","node":{}}],"pageInfo":{"hasNextPage":true}}}}}});
        assert_eq!(next_emote_page_cursor(&more).as_deref(), Some("b"));
        let last = json!({"data":{"channel":{"self":{"availableEmoteSetsPaginated":{
            "edges":[{"cursor":"c"}],"pageInfo":{"hasNextPage":false}}}}}});
        assert_eq!(next_emote_page_cursor(&last), None);
        let anon = json!({"data":{"channel":{"self":{"availableEmoteSetsPaginated":null}}}});
        assert_eq!(next_emote_page_cursor(&anon), None);
    }
}

fn collect_emotes(
    v: &serde_json::Value,
    out: &mut Vec<serde_json::Value>,
    seen: &mut std::collections::HashSet<String>,
) {
    match v {
        serde_json::Value::Object(map) => {
            let id = map.get("id").and_then(|x| x.as_str());
            let token = map.get("token").and_then(|x| x.as_str());
            if let (Some(id), Some(token)) = (id, token) {
                if !id.is_empty() && !token.is_empty() && seen.insert(id.to_string()) {
                    out.push(serde_json::json!({ "id": id, "token": token }));
                }
            }
            for (_, val) in map {
                collect_emotes(val, out, seen);
            }
        }
        serde_json::Value::Array(arr) => {
            for val in arr {
                collect_emotes(val, out, seen);
            }
        }
        _ => {}
    }
}

// Redeem the two simplest automatic rewards. Others (emote picker / gigantify) need more UI and aren't
// wired yet. Mirrors StreamNook's per-type mutations.
#[tauri::command]
pub async fn redeem_highlight_message(
    channel_login: String,
    message: String,
    cost: i64,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    let token = crate::twitch_device_auth::get_device_token(&app)
        .await
        .ok_or_else(|| "Not connected — enable device login first.".to_string())?;
    let channel_id = resolve_broadcaster_id(&channel_login, &token).await?;
    const HASH: &str = "bb187d763156dc5c25c6457e1b32da6c5033cb7504854e6d33a8b876d10444b6";
    automatic_redeem(
        &token,
        "SendHighlightedChatMessage",
        HASH,
        serde_json::json!({
            "channelID": channel_id, "cost": cost, "message": message,
            "transactionID": rand_hex(),
        }),
    )
    .await
}

#[tauri::command]
pub async fn redeem_random_emote(
    channel_login: String,
    cost: i64,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let token = crate::twitch_device_auth::get_device_token(&app)
        .await
        .ok_or_else(|| "Not connected — enable device login first.".to_string())?;
    let channel_id = resolve_broadcaster_id(&channel_login, &token).await?;
    const HASH: &str = "f548e89966b21d0094f3dc35233232eb6ec76d63e02594c8a494407712a85350";
    let json = post_redeem_json(
        &token,
        serde_json::json!({
            "operationName": "UnlockRandomSubscriberEmote",
            "variables": { "input": { "channelID": channel_id, "cost": cost, "transactionID": rand_hex() } },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }),
    )
    .await?;
    // surface which emote was unlocked so the UI can reveal it
    let data = json.pointer("/data/unlockRandomSubscriberEmote");
    let emote = data
        .and_then(|d| d.get("unlockedEmote").or_else(|| d.get("emote")))
        .and_then(|e| {
            let id = e.get("id").and_then(|v| v.as_str())?;
            let token_name = e
                .get("token")
                .and_then(|v| v.as_str())
                .or_else(|| e.get("name").and_then(|v| v.as_str()))
                .unwrap_or(id);
            Some(serde_json::json!({ "id": id, "token": token_name }))
        });
    Ok(emote.unwrap_or(serde_json::Value::Null))
}

fn rand_hex() -> String {
    let mut r = [0u8; 16];
    let _ = getrandom::getrandom(&mut r);
    r.iter().map(|b| format!("{b:02x}")).collect()
}

async fn automatic_redeem(
    token: &str,
    op: &str,
    hash: &str,
    input: serde_json::Value,
) -> Result<bool, String> {
    post_redeem(
        token,
        serde_json::json!({
            "operationName": op,
            "variables": { "input": input },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": hash } }
        }),
    )
    .await
}

// core POST for the automatic/emote reward mutations: sends the given GQL payload with the device token
// + dashless ids, turns a nested `error.code` into a friendly message, and returns the response JSON.
async fn post_redeem_json(token: &str, payload: serde_json::Value) -> Result<serde_json::Value, String> {
    let did = rand_hex();
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .header("X-Device-Id", did.as_str())
        .header("Client-Session-Id", &did[..16])
        .json(&payload)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(errs) = json.get("errors").and_then(|v| v.as_array()) {
        if !errs.is_empty() {
            let msg = errs[0].pointer("/message").and_then(|v| v.as_str()).unwrap_or("rejected");
            return Err(msg.to_string());
        }
    }
    if let Some(code) = find_error_code(&json) {
        let friendly = match code.as_str() {
            "INSUFFICIENT_POINTS" => "Not enough points.".to_string(),
            "COOLDOWN" => "Reward is on cooldown.".to_string(),
            "MAX_PER_STREAM_EXCEEDED" => "Max redemptions this stream reached.".to_string(),
            "ALREADY_UNLOCKED" | "EMOTE_ALREADY_UNLOCKED" => "You already have that emote.".to_string(),
            other => format!("Redemption failed: {other}"),
        };
        return Err(friendly);
    }
    Ok(json)
}

async fn post_redeem(token: &str, payload: serde_json::Value) -> Result<bool, String> {
    post_redeem_json(token, payload).await.map(|_| true)
}

// List a channel's unlockable / modifiable sub emotes for the reward picker (from ChannelPointsContext's
// emoteVariants). Mirrors StreamNook's get_modifiable_emotes.
#[tauri::command]
pub async fn get_channel_emotes(
    channel_login: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let token = match crate::twitch_device_auth::get_device_token(&app).await {
        Some(t) => t,
        None => return Ok(serde_json::json!([])),
    };
    const HASH: &str = "374314de591e69925fce3ddc2bcf085796f56ebb8cad67a0daa3165c03adc345";
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .json(&serde_json::json!({
            "operationName": "ChannelPointsContext",
            "variables": { "channelLogin": channel_login.to_lowercase() },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let variants = json
        .pointer("/data/community/channel/communityPointsSettings/emoteVariants")
        .or_else(|| json.pointer("/data/channel/communityPointsSettings/emoteVariants"))
        .and_then(|v| v.as_array());
    let mut out = Vec::new();
    if let Some(variants) = variants {
        for v in variants {
            if !v.get("isUnlockable").and_then(|b| b.as_bool()).unwrap_or(false) {
                continue;
            }
            let emote = match v.get("emote") {
                Some(e) => e,
                None => continue,
            };
            let id = emote.get("id").and_then(|i| i.as_str()).unwrap_or("");
            if id.is_empty() {
                continue;
            }
            let token_name = emote.get("token").and_then(|t| t.as_str()).unwrap_or(id);
            let mut mods = Vec::new();
            if let Some(ms) = v.get("modifications").and_then(|m| m.as_array()) {
                for m in ms {
                    let me = m.get("emote");
                    let modifier = m.get("modifier");
                    if let (Some(me), Some(modifier)) = (me, modifier) {
                        let mid = me.get("id").and_then(|i| i.as_str()).unwrap_or("");
                        if mid.is_empty() {
                            continue;
                        }
                        mods.push(serde_json::json!({
                            "id": mid,
                            "token": me.get("token").and_then(|t| t.as_str()).unwrap_or(mid),
                            "modifier_id": modifier.get("id").and_then(|i| i.as_str()).unwrap_or(""),
                        }));
                    }
                }
            }
            out.push(serde_json::json!({ "id": id, "token": token_name, "modifications": mods }));
        }
    }
    Ok(serde_json::json!(out))
}

#[tauri::command]
pub async fn unlock_chosen_emote(
    channel_login: String,
    emote_id: String,
    cost: i64,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    let token = crate::twitch_device_auth::get_device_token(&app)
        .await
        .ok_or_else(|| "Not connected — enable device login first.".to_string())?;
    let channel_id = resolve_broadcaster_id(&channel_login, &token).await?;
    post_redeem(
        &token,
        serde_json::json!({
            "operationName": "UnlockChosenSubscriberEmote",
            "query": "mutation UnlockChosenSubscriberEmote($input: UnlockChosenSubscriberEmoteInput!) { unlockChosenSubscriberEmote(input: $input) { balance error { code __typename } __typename } }",
            "variables": { "input": {
                "channelID": channel_id, "emoteID": emote_id, "cost": cost, "transactionID": rand_hex(),
            }}
        }),
    )
    .await
}

#[tauri::command]
pub async fn unlock_modified_emote(
    channel_login: String,
    emote_id: String,
    cost: i64,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    let token = crate::twitch_device_auth::get_device_token(&app)
        .await
        .ok_or_else(|| "Not connected — enable device login first.".to_string())?;
    let channel_id = resolve_broadcaster_id(&channel_login, &token).await?;
    const HASH: &str = "30e8cc29b1d6d96809f5e35f5e7a550ae8bf5d26966a9637d919477ffd0bfc52";
    automatic_redeem(
        &token,
        "UnlockModifiedEmote",
        HASH,
        serde_json::json!({
            "channelID": channel_id, "emoteID": emote_id, "cost": cost, "transactionID": rand_hex(),
        }),
    )
    .await
}

fn find_error_code(v: &serde_json::Value) -> Option<String> {
    if let Some(obj) = v.get("error").and_then(|e| e.as_object()) {
        if let Some(c) = obj.get("code").and_then(|c| c.as_str()) {
            return Some(c.to_string());
        }
    }
    if let Some(map) = v.as_object() {
        for (_, val) in map {
            if let Some(c) = find_error_code(val) {
                return Some(c);
            }
        }
    }
    None
}

#[tauri::command]
pub async fn redeem_reward(
    channel_login: String,
    reward_id: String,
    cost: i64,
    title: String,
    prompt: Option<String>,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    let token = crate::twitch_device_auth::get_device_token(&app)
        .await
        .ok_or_else(|| "Not connected — enable device login first.".to_string())?;
    let channel_id = resolve_broadcaster_id(&channel_login, &token).await?;
    const HASH: &str = "d56249a7adb4978898ea3412e196688d4ac3cea1c0c2dfd65561d229ea5dcc42";
    let hexid = || {
        let mut r = [0u8; 16];
        let _ = getrandom::getrandom(&mut r);
        r.iter().map(|b| format!("{b:02x}")).collect::<String>()
    };
    let transaction_id = hexid();
    let device_id = hexid();
    let session_id = hexid();
    let prompt_sent = prompt.unwrap_or_default();

    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .header("X-Device-Id", device_id.as_str())
        .header("Client-Session-Id", &session_id[..16])
        .json(&serde_json::json!({
            "operationName": "RedeemCustomReward",
            "variables": { "input": {
                "channelID": channel_id,
                "cost": cost,
                "pricingType": "POINTS",
                "prompt": prompt_sent,
                "rewardID": reward_id,
                "title": title,
                "transactionID": transaction_id,
            }},
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("redeem failed: HTTP {}", resp.status()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(errs) = json.get("errors").and_then(|v| v.as_array()) {
        if !errs.is_empty() {
            let msg = errs[0]
                .pointer("/message")
                .and_then(|v| v.as_str())
                .unwrap_or("Twitch rejected the redemption");
            return Err(msg.to_string());
        }
    }
    // payload has been seen under both field names; an `error` object means failure, otherwise success
    let payload = json
        .pointer("/data/redeemCommunityPointsCustomReward")
        .or_else(|| json.pointer("/data/redeemCustomReward"));
    if let Some(err) = payload.and_then(|p| p.get("error")).filter(|e| e.is_object()) {
        let code = err.get("code").and_then(|v| v.as_str()).unwrap_or("UNKNOWN");
        let friendly = match code {
            "INSUFFICIENT_POINTS" => "Not enough points.".to_string(),
            "NOT_AVAILABLE" => "This reward isn't available right now.".to_string(),
            "MAX_PER_STREAM_EXCEEDED" => "Max redemptions this stream reached.".to_string(),
            "MAX_PER_USER_PER_STREAM_EXCEEDED" => "You've already redeemed this this stream.".to_string(),
            "COOLDOWN" => "Reward is on cooldown.".to_string(),
            "PROPERTIES_MISMATCH" => "Reward changed — reopen and try again.".to_string(),
            other => format!("Redemption failed: {other}"),
        };
        return Err(friendly);
    }
    Ok(true)
}

// Bulk "does this channel have an active hype train right now" for lists (sidebar/home/browse), so we
// badge live rows without one request per channel. BulkAllActiveHypeTrainStatusesQuery, web client id,
// no auth. Mirrors StreamNook's get_bulk_hype_train_status.
#[tauri::command]
pub async fn get_active_hype_trains(channel_ids: Vec<String>) -> Result<serde_json::Value, String> {
    if channel_ids.is_empty() {
        return Ok(serde_json::json!([]));
    }
    const HASH: &str = "88e62c2cbd13b7bdce93cc8934727003a5cadd821938538f74848199fbfe84a0";
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", "kimne78kx3ncx6brgo4mv6wki5h1ko")
        .json(&serde_json::json!({
            "operationName": "BulkAllActiveHypeTrainStatusesQuery",
            "variables": { "channelIDs": channel_ids },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(arr) = json
        .pointer("/data/allActiveHypeTrainStatuses")
        .and_then(|v| v.as_array())
    {
        for t in arr {
            let cid = t
                .pointer("/channel/id")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty());
            let Some(cid) = cid else { continue };
            out.push(serde_json::json!({
                "channel_id": cid,
                "level": t.get("level").and_then(|v| v.as_i64()).unwrap_or(0),
                "golden": t.get("isGoldenKappaTrain").and_then(|v| v.as_bool()).unwrap_or(false),
            }));
        }
    }
    Ok(serde_json::json!(out))
}

// ---- "You and this channel": the panel behind the Subscribe button (src/channel-you.js) ----

fn valid_login(login: &str) -> bool {
    !login.is_empty() && login.len() <= 25 && login.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

// When you followed a channel. Official API (Helix "Get Followed Channels" narrowed to one broadcaster),
// with the user:read:follows scope the login already has. { following, followed_at } (followed_at is an
// RFC 3339 time, null when you don't follow the channel)
#[tauri::command]
pub async fn get_follow_info(
    state: State<'_, ChatState>,
    login: String,
) -> Result<serde_json::Value, String> {
    let login = login.to_lowercase();
    if !valid_login(&login) {
        return Err("invalid channel".to_string());
    }
    let (token, user_id) = require_auth(&state)?;
    let body = helix_get(&format!("https://api.twitch.tv/helix/users?login={login}"), Some(token.clone())).await?;
    let users: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let broadcaster_id = users.pointer("/data/0/id").and_then(|v| v.as_str())
        .ok_or_else(|| "channel not found".to_string())?
        .to_string();
    let body = helix_get(
        &format!("https://api.twitch.tv/helix/channels/followed?user_id={user_id}&broadcaster_id={broadcaster_id}"),
        Some(token),
    ).await?;
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let followed_at = json.pointer("/data/0/followed_at").and_then(|v| v.as_str());
    Ok(serde_json::json!({ "following": followed_at.is_some(), "followed_at": followed_at }))
}

// Your subscription to a channel, read-only. Twitch's web GraphQL (unofficial) with the device login, like
// the points balance and the resub banner. null when the device login isn't connected.
//
// Sent as three small queries, not one: a GraphQL query is rejected as a whole when a single field is
// unknown, and these field names come from a public dump of Twitch's schema, not from a documented API. If
// Twitch renames one, only the rows that query fed go blank; `errors` carries Twitch's message for the
// console.
//   core:   subscribed or not, tier, Prime                      -> subscribed / tier / prime
//   detail: renewal / end date, gift + gifter, founder, follow  -> renews_at / ends_at / is_gift / gifter / ...
//   tenure: months subscribed in total and in a row             -> months / streak_months
//   anniversary: days until the next sub anniversary (the date your months count up, which can differ from
//                the billing date)                              -> anniversary_days
// `subscribed` is null when the core query failed, so "unknown" is never shown as "not subscribed".
// details = false sends only the core query: that's all the button's "Subscribed" label needs, and it runs
// on every channel you open
#[tauri::command]
pub async fn get_subscription_info(
    channel_login: String,
    details: bool,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let login = channel_login.to_lowercase();
    if !valid_login(&login) {
        return Err("invalid channel".to_string());
    }
    const CORE: &str = "query MosaicSubCore($login: String!) { user(login: $login) { id self { subscriptionBenefit { id tier purchasedWithPrime } } } }";
    const DETAIL: &str = "query MosaicSubDetail($login: String!) { user(login: $login) { id self { isFounder follower { followedAt } subscriptionBenefit { id renewsAt endsAt gift { isGift giftDate gifter { id displayName } } } } } }";
    const TENURE: &str = "query MosaicSubTenure($login: String!) { user(login: $login) { id self { cumulative: subscriptionTenure(tenureMethod: CUMULATIVE) { months } streak: subscriptionTenure(tenureMethod: STREAK) { months } } } }";
    // on its own: daysRemaining is the field twitch.tv's "Sub Anniversary in 2 days" reads, but it isn't in a
    // documented API, so if Twitch rejects it only the anniversary row goes missing
    const ANNIVERSARY: &str = "query MosaicSubAnniversary($login: String!) { user(login: $login) { id self { cumulative: subscriptionTenure(tenureMethod: CUMULATIVE) { daysRemaining } } } }";
    let vars = serde_json::json!({ "login": login });
    if !details {
        return Ok(match device_gql(&app, "MosaicSubCore", CORE, vars).await {
            Ok(None) => serde_json::Value::Null, // no device login
            Ok(core) => subscription_summary(core.as_ref(), None, None, Vec::new(), false),
            Err(e) => subscription_summary(None, None, None, vec![e], false),
        });
    }
    let (core, detail, tenure, anniversary) = tokio::join!(
        device_gql(&app, "MosaicSubCore", CORE, vars.clone()),
        device_gql(&app, "MosaicSubDetail", DETAIL, vars.clone()),
        device_gql(&app, "MosaicSubTenure", TENURE, vars.clone()),
        device_gql(&app, "MosaicSubAnniversary", ANNIVERSARY, vars.clone()),
    );
    // Ok(None) from device_gql = no device login, and then all three say so
    if matches!((&core, &detail, &tenure), (Ok(None), Ok(None), Ok(None))) {
        return Ok(serde_json::Value::Null);
    }
    let mut errors: Vec<String> = Vec::new();
    let mut take = |r: Result<Option<serde_json::Value>, String>| -> Option<serde_json::Value> {
        match r {
            Ok(v) => v,
            Err(e) => {
                errors.push(e);
                None
            }
        }
    };
    let (core, detail, tenure, anniversary) = (take(core), take(detail), take(tenure), take(anniversary));
    let mut summary = subscription_summary(core.as_ref(), detail.as_ref(), tenure.as_ref(), errors, true);
    summary["anniversary_days"] = anniversary_days(anniversary.as_ref());
    Ok(summary)
}

// days until the next sub anniversary, from the anniversary query's answer (null when it didn't answer or
// gave no number)
fn anniversary_days(json: Option<&serde_json::Value>) -> serde_json::Value {
    json.and_then(|j| j.pointer("/data/user/self/cumulative/daysRemaining"))
        .and_then(|v| v.as_i64())
        .filter(|d| (0..=400).contains(d))
        .map(serde_json::Value::from)
        .unwrap_or(serde_json::Value::Null)
}

#[cfg(test)]
mod anniversary_tests {
    use super::anniversary_days;
    use serde_json::json;

    #[test]
    fn sub_anniversary_days_read_safely() {
        let ok = json!({ "data": { "user": { "id": "1", "self": { "cumulative": { "daysRemaining": 2 } } } } });
        assert_eq!(anniversary_days(Some(&ok)), json!(2));
        let none = json!({ "data": { "user": { "id": "1", "self": { "cumulative": null } } } });
        assert!(anniversary_days(Some(&none)).is_null());
        assert!(anniversary_days(None).is_null());
        let silly = json!({ "data": { "user": { "self": { "cumulative": { "daysRemaining": -5 } } } } });
        assert!(anniversary_days(Some(&silly)).is_null());
    }
}

// the three answers folded into one flat object. split out so it has no I/O.
// every key is always present, so two flags say what a null means: `detailed` = the detail and tenure
// queries were asked for; `dates_known` = the detail query answered, so a null renews_at / ends_at really is
// "no such date" and not "didn't ask" or "couldn't ask"
fn subscription_summary(
    core: Option<&serde_json::Value>,
    detail: Option<&serde_json::Value>,
    tenure: Option<&serde_json::Value>,
    errors: Vec<String>,
    detailed: bool,
) -> serde_json::Value {
    let ptr = |v: Option<&serde_json::Value>, p: &str| -> Option<serde_json::Value> {
        v.and_then(|j| j.pointer(p)).filter(|x| !x.is_null()).cloned()
    };
    // a channel that doesn't exist (or is banned) answers with user: null
    let channel_found = [core, detail, tenure].iter().any(|v| ptr(*v, "/data/user/id").is_some());
    let benefit = ptr(core, "/data/user/self/subscriptionBenefit");
    // answered and no benefit -> not subscribed. no answer, or no such channel -> unknown
    let subscribed = if channel_found { core.map(|_| benefit.is_some()) } else { None };
    serde_json::json!({
        "channel_found": channel_found,
        "detailed": detailed,
        "dates_known": detail.is_some(),
        "subscribed": subscribed,
        "tier": benefit.as_ref().and_then(|b| b.get("tier")).and_then(|v| v.as_str()),
        "prime": benefit.as_ref().and_then(|b| b.get("purchasedWithPrime")).and_then(|v| v.as_bool()),
        "renews_at": ptr(detail, "/data/user/self/subscriptionBenefit/renewsAt"),
        "ends_at": ptr(detail, "/data/user/self/subscriptionBenefit/endsAt"),
        "is_gift": ptr(detail, "/data/user/self/subscriptionBenefit/gift/isGift"),
        "gift_date": ptr(detail, "/data/user/self/subscriptionBenefit/gift/giftDate"),
        "gifter": ptr(detail, "/data/user/self/subscriptionBenefit/gift/gifter/displayName"),
        "founder": ptr(detail, "/data/user/self/isFounder"),
        "followed_at": ptr(detail, "/data/user/self/follower/followedAt"),
        "months": ptr(tenure, "/data/user/self/cumulative/months"),
        "streak_months": ptr(tenure, "/data/user/self/streak/months"),
        "errors": errors,
    })
}

// Every subscription the device-login account has, for the "ending soon" reminders (src/sub-expiry.js).
// Unofficial GraphQL, like get_subscription_info: currentUser.subscriptionBenefits, one page of 100. null
// without the device login; Err (with Twitch's message) when Twitch rejects the query, so the caller can tell
// "no subscriptions" from "couldn't ask". { user_id, subs: [{ login, name, tier, prime, is_gift, renews_at,
// ends_at }] }. renews_at is null for a subscription that won't renew (gifted, Prime, canceled); ends_at
// is then the day it runs out
#[tauri::command]
pub async fn get_my_subscriptions(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    const QUERY: &str = "query MosaicMySubs { currentUser { id subscriptionBenefits(first: 100, criteria: { filter: ALL }) { edges { node { id tier purchasedWithPrime renewsAt endsAt gift { isGift } user { id login displayName } } } } } }";
    let Some(json) = device_gql(&app, "MosaicMySubs", QUERY, serde_json::json!({})).await? else {
        return Ok(serde_json::Value::Null);
    };
    Ok(my_subscriptions_list(&json))
}

fn my_subscriptions_list(json: &serde_json::Value) -> serde_json::Value {
    let edges = json.pointer("/data/currentUser/subscriptionBenefits/edges").and_then(|e| e.as_array());
    let subs: Vec<serde_json::Value> = edges
        .map(|edges| {
            edges
                .iter()
                .filter_map(|edge| {
                    let node = edge.get("node").filter(|n| n.is_object())?;
                    // a benefit with no channel behind it (Turbo) has nothing to open or name
                    let login = node.pointer("/user/login").and_then(|v| v.as_str()).filter(|l| !l.is_empty())?;
                    Some(serde_json::json!({
                        "login": login.to_lowercase(),
                        "name": node.pointer("/user/displayName").and_then(|v| v.as_str()).unwrap_or(login),
                        "tier": node.get("tier").and_then(|v| v.as_str()),
                        "prime": node.get("purchasedWithPrime").and_then(|v| v.as_bool()).unwrap_or(false),
                        "is_gift": node.pointer("/gift/isGift").and_then(|v| v.as_bool()).unwrap_or(false),
                        "renews_at": node.get("renewsAt").and_then(|v| v.as_str()),
                        "ends_at": node.get("endsAt").and_then(|v| v.as_str()),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();
    serde_json::json!({
        "user_id": json.pointer("/data/currentUser/id").and_then(|v| v.as_str()),
        "subs": subs,
    })
}

// Twitch's own notifications (the bell on twitch.tv): "emote unlocked", "your gift sub expired", stream
// streaks, VOD uploads, drops... unofficial GraphQL with the device login, like the rest of these. the panel
// is notifications-panel.js. Null = no device login (the panel offers to connect)
const NOTIFICATIONS_QUERY: &str = "query MosaicNotifications($first: Int, $after: Cursor, $displayType: OnsiteNotificationDisplayType, $language: String) { currentUser { id notifications(first: $first, after: $after, displayType: $displayType, language: $language) { edges { cursor node { id body createdAt isRead thumbnailURL type category destinationType actions { id label type url } creators { login displayName } extra { __typename ... on User { login displayName } ... on Video { id lengthSeconds owner { login } } ... on Clip { slug url } ... on Game { name } ... on OnsiteNotificationExternalLink { url } } } } pageInfo { hasNextPage } summary { unseenCount viewerUnreadSummary { unreadCount } creatorUnreadSummary { unreadCount } } } } }";

#[tauri::command]
pub async fn get_onsite_notifications(
    app: tauri::AppHandle,
    display_type: Option<String>,
    after: Option<String>,
    first: Option<i64>,
) -> Result<serde_json::Value, String> {
    let kind = match display_type.as_deref() {
        Some("CREATOR") => "CREATOR",
        _ => "VIEWER",
    };
    let vars = serde_json::json!({
        "first": first.unwrap_or(30).clamp(1, 50),
        "after": after,
        "displayType": kind,
        "language": "en",
    });
    let Some(json) = device_gql(&app, "MosaicNotifications", NOTIFICATIONS_QUERY, vars).await? else {
        return Ok(serde_json::Value::Null);
    };
    Ok(notifications_list(&json))
}

// { user_id, items: [{ id, body, created_at, read, thumbnail, type, category, cursor, actions: [{ label, url }],
//   creator, target: { kind: "channel"|"vod"|"clip"|"game"|"link", ... } }], has_more, unseen, unread_viewer,
//   unread_creator }
fn notifications_list(json: &serde_json::Value) -> serde_json::Value {
    let conn = json.pointer("/data/currentUser/notifications");
    let s = |v: Option<&serde_json::Value>| v.and_then(|x| x.as_str()).map(str::to_owned);
    let items: Vec<serde_json::Value> = conn
        .and_then(|c| c.get("edges"))
        .and_then(|e| e.as_array())
        .map(|edges| {
            edges
                .iter()
                .filter_map(|edge| {
                    let n = edge.get("node").filter(|n| n.is_object())?;
                    let id = s(n.get("id"))?;
                    let extra = n.get("extra").filter(|x| x.is_object());
                    let target = extra.and_then(|x| match x.get("__typename").and_then(|t| t.as_str()) {
                        Some("User") => Some(serde_json::json!({ "kind": "channel", "login": s(x.get("login")), "name": s(x.get("displayName")) })),
                        Some("Video") => Some(serde_json::json!({ "kind": "vod", "id": s(x.get("id")), "length": x.get("lengthSeconds").and_then(|v| v.as_i64()), "login": s(x.pointer("/owner/login")) })),
                        Some("Clip") => Some(serde_json::json!({ "kind": "clip", "slug": s(x.get("slug")), "url": s(x.get("url")) })),
                        Some("Game") => Some(serde_json::json!({ "kind": "game", "name": s(x.get("name")) })),
                        Some("OnsiteNotificationExternalLink") => Some(serde_json::json!({ "kind": "link", "url": s(x.get("url")) })),
                        _ => None,
                    });
                    let actions: Vec<serde_json::Value> = n
                        .get("actions")
                        .and_then(|a| a.as_array())
                        .map(|a| {
                            a.iter()
                                .map(|x| serde_json::json!({ "label": s(x.get("label")), "url": s(x.get("url")), "type": s(x.get("type")) }))
                                .collect()
                        })
                        .unwrap_or_default();
                    let creator = n
                        .get("creators")
                        .and_then(|c| c.as_array())
                        .and_then(|c| c.iter().find(|u| u.is_object()))
                        .map(|u| serde_json::json!({ "login": s(u.get("login")), "name": s(u.get("displayName")) }));
                    Some(serde_json::json!({
                        "id": id,
                        "cursor": s(edge.get("cursor")),
                        "body": s(n.get("body")).unwrap_or_default(),
                        "created_at": s(n.get("createdAt")),
                        "read": n.get("isRead").and_then(|v| v.as_bool()).unwrap_or(true),
                        "thumbnail": s(n.get("thumbnailURL")),
                        "type": s(n.get("type")),
                        "category": s(n.get("category")),
                        "destination": s(n.get("destinationType")),
                        "actions": actions,
                        "creator": creator,
                        "target": target,
                    }))
                })
                .collect()
        })
        .unwrap_or_default();
    serde_json::json!({
        "user_id": json.pointer("/data/currentUser/id").and_then(|v| v.as_str()),
        "items": items,
        "has_more": conn.and_then(|c| c.pointer("/pageInfo/hasNextPage")).and_then(|v| v.as_bool()).unwrap_or(false),
        "unseen": conn.and_then(|c| c.pointer("/summary/unseenCount")).and_then(|v| v.as_i64()).unwrap_or(0),
        "unread_viewer": conn.and_then(|c| c.pointer("/summary/viewerUnreadSummary/unreadCount")).and_then(|v| v.as_i64()).unwrap_or(0),
        "unread_creator": conn.and_then(|c| c.pointer("/summary/creatorUnreadSummary/unreadCount")).and_then(|v| v.as_i64()).unwrap_or(0),
    })
}

// what the panel does to them: "seen" (opening the panel clears the count on the bell), read (one or more),
// all read, delete. Ok(false) = no device login
#[tauri::command]
pub async fn notifications_action(
    app: tauri::AppHandle,
    action: String,
    ids: Option<Vec<String>>,
    user_id: Option<String>,
) -> Result<bool, String> {
    let ids: Vec<String> = ids.unwrap_or_default().into_iter().filter(|i| !i.is_empty()).take(100).collect();
    let (op, query, vars) = match action.as_str() {
        "seen" => ("MosaicNotificationsSeen", "mutation MosaicNotificationsSeen { viewedNotifications { user { id } } }", serde_json::json!({})),
        "read" if !ids.is_empty() => (
            "MosaicNotificationsRead",
            "mutation MosaicNotificationsRead($ids: [ID!]!) { readNotifications(input: { ids: $ids }) { count } }",
            serde_json::json!({ "ids": ids }),
        ),
        "read_all" => {
            let uid = user_id.filter(|u| !u.is_empty() && u.chars().all(|c| c.is_ascii_digit())).ok_or("missing user id")?;
            (
                "MosaicNotificationsReadAll",
                "mutation MosaicNotificationsReadAll($id: ID!) { markAllViewerNotificationsAsRead(input: { userID: $id }) { hasSucceeded } }",
                serde_json::json!({ "id": uid }),
            )
        }
        "delete" if ids.len() == 1 => (
            "MosaicNotificationsDelete",
            "mutation MosaicNotificationsDelete($id: ID!) { deleteNotification(input: { id: $id }) { notification { id } } }",
            serde_json::json!({ "id": ids[0] }),
        ),
        _ => return Err(format!("unknown notifications action {action}")),
    };
    Ok(device_gql(&app, op, query, vars).await?.is_some())
}

// Amazon Luna benefits (the crown on twitch.tv, formerly Prime Gaming): this month's games and in-game
// loot to claim with Prime. unofficial GraphQL with the device login; luna-panel.js shows them. asks for
// the offers with your eligibility first and falls back to the plain list (no claimed/eligible info) if
// Twitch refuses that. Null = no device login
const PRIME_OFFERS_ELIGIBILITY: &str = "query MosaicPrimeOffers { primeOffersWithEligibility { id catalogOfferID title description imageURL priority deliveryMethod claimInstructions tags content { publisher externalURL categories game { name displayName } } offerEligibility { canClaim isClaimed isPrimeGaming hasRequiredAccount offerState status } } }";
const PRIME_OFFERS_PLAIN: &str = "query MosaicPrimeOffersPlain { primeOffers { id catalogOfferID title description imageURL priority deliveryMethod claimInstructions tags claimHint content { publisher externalURL categories game { name displayName } } self { hasEntitlement status claimData } } }";

#[tauri::command]
pub async fn get_prime_offers(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let first = device_gql(&app, "MosaicPrimeOffers", PRIME_OFFERS_ELIGIBILITY, serde_json::json!({})).await;
    match first {
        Ok(None) => Ok(serde_json::Value::Null),
        Ok(Some(json)) => Ok(prime_offers_list(&json, true)),
        Err(e1) => match device_gql(&app, "MosaicPrimeOffersPlain", PRIME_OFFERS_PLAIN, serde_json::json!({})).await {
            Ok(None) => Ok(serde_json::Value::Null),
            Ok(Some(json)) => Ok(prime_offers_list(&json, false)),
            Err(e2) => Err(format!("{e1} | {e2}")),
        },
    }
}

// { eligibility: bool (whether claimed/eligible are known), offers: [{ id, title, description, image, priority,
//   delivery, instructions, tags, publisher, url, game, claimed, can_claim, prime, state, status, claim_data }] }
// sorted by Twitch's priority, expired ones left out
fn prime_offers_list(json: &serde_json::Value, eligibility: bool) -> serde_json::Value {
    let key = if eligibility { "primeOffersWithEligibility" } else { "primeOffers" };
    let s = |v: Option<&serde_json::Value>| v.and_then(|x| x.as_str()).map(str::to_owned);
    let b = |v: Option<&serde_json::Value>| v.and_then(|x| x.as_bool());
    let mut offers: Vec<serde_json::Value> = json
        .pointer(&format!("/data/{key}"))
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|o| {
                    let id = s(o.get("id"))?;
                    let el = o.get("offerEligibility").filter(|e| e.is_object());
                    let state = el.and_then(|e| s(e.get("offerState")));
                    if state.as_deref() == Some("EXPIRED") {
                        return None;
                    }
                    let claimed = if eligibility {
                        el.and_then(|e| b(e.get("isClaimed")))
                    } else {
                        b(o.pointer("/self/hasEntitlement")).or_else(|| {
                            s(o.get("claimHint")).map(|h| h.starts_with("CLAIMED"))
                        })
                    };
                    Some(serde_json::json!({
                        "id": id,
                        "catalog_id": s(o.get("catalogOfferID")),
                        "title": s(o.get("title")).unwrap_or_default(),
                        "description": s(o.get("description")).unwrap_or_default(),
                        "image": s(o.get("imageURL")),
                        "priority": o.get("priority").and_then(|v| v.as_i64()).unwrap_or(99),
                        "delivery": s(o.get("deliveryMethod")),
                        "instructions": s(o.get("claimInstructions")).unwrap_or_default(),
                        "tags": o.get("tags").cloned().unwrap_or_else(|| serde_json::json!([])),
                        "publisher": s(o.pointer("/content/publisher")),
                        "url": s(o.pointer("/content/externalURL")),
                        "game": s(o.pointer("/content/game/displayName")).or_else(|| s(o.pointer("/content/game/name"))),
                        "claimed": claimed,
                        "can_claim": el.and_then(|e| b(e.get("canClaim"))),
                        "prime": el.and_then(|e| b(e.get("isPrimeGaming"))),
                        "state": state,
                        "status": el.and_then(|e| s(e.get("status"))).or_else(|| s(o.pointer("/self/status"))),
                        "claim_data": s(o.pointer("/self/claimData")).filter(|c| !c.is_empty()),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();
    offers.sort_by_key(|o| o["priority"].as_i64().unwrap_or(99));
    serde_json::json!({ "eligibility": eligibility, "offers": offers })
}

// claim one offer in the app (Twitch's claim for loot and codes). { ok, claimed, claim_data, error }.
// a game delivered elsewhere (EXTERNAL_OFFER) isn't claimed here: the panel opens its page instead
#[tauri::command]
pub async fn claim_prime_offer(app: tauri::AppHandle, offer_id: String) -> Result<serde_json::Value, String> {
    if offer_id.is_empty() || offer_id.len() > 128 {
        return Err("bad offer id".into());
    }
    const QUERY: &str = "mutation MosaicClaimPrimeOffer($id: ID!) { claimPrimeOffer(input: { offerID: $id }) { error { code } self { hasEntitlement status claimData } } }";
    let Some(json) = device_gql(&app, "MosaicClaimPrimeOffer", QUERY, serde_json::json!({ "id": offer_id })).await? else {
        return Ok(serde_json::Value::Null);
    };
    let p = json.pointer("/data/claimPrimeOffer");
    let code = p.and_then(|x| x.pointer("/error/code")).and_then(|v| v.as_str());
    let has = p.and_then(|x| x.pointer("/self/hasEntitlement")).and_then(|v| v.as_bool()).unwrap_or(false);
    Ok(serde_json::json!({
        "ok": code.is_none() && has,
        "claimed": has || code == Some("OFFER_ALREADY_CLAIMED"),
        "claim_data": p.and_then(|x| x.pointer("/self/claimData")).and_then(|v| v.as_str()).filter(|c| !c.is_empty()),
        "error": code,
    }))
}

// Sub-anniversary ("resub") share: detect a pending anniversary the user can share in chat, and share it.
// Mirrors StreamNook's resub commands (Chat_ShareResub_ChannelData / Chat_ShareResub_UseResubToken).
#[tauri::command]
pub async fn get_resub_notification(
    channel_login: String,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let token = match crate::twitch_device_auth::get_device_token(&app).await {
        Some(t) => t,
        None => return Ok(serde_json::Value::Null),
    };
    const HASH: &str = "beb55e2ecdbae3dd29c51a60597014d526466bc8f94fb88f3c3482110f4da1aa";
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .json(&serde_json::json!({
            "operationName": "Chat_ShareResub_ChannelData",
            "variables": { "channelLogin": channel_login.to_lowercase() },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let r = json.pointer("/data/user/self/resubNotification");
    match r {
        Some(r) if r.is_object() => Ok(serde_json::json!({
            "token": r.get("token").and_then(|v| v.as_str()).unwrap_or(""),
            "cumulative_months": r.get("cumulativeTenureMonths").and_then(|v| v.as_i64()).unwrap_or(0),
            "streak_months": r.get("streakTenureMonths").and_then(|v| v.as_i64()).unwrap_or(0),
            "months": r.get("months").and_then(|v| v.as_i64()).unwrap_or(0),
        })),
        _ => Ok(serde_json::Value::Null),
    }
}

#[tauri::command]
pub async fn share_resub(
    channel_login: String,
    message: Option<String>,
    include_streak: bool,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    let token = crate::twitch_device_auth::get_device_token(&app)
        .await
        .ok_or_else(|| "Not connected — enable device login first.".to_string())?;
    const HASH: &str = "61045d4a4bb10d25080bc0a01a74232f1fa67a6a530e0f2ebf05df2f1ba3fa59";
    let mut input = serde_json::json!({
        "channelLogin": channel_login.to_lowercase(),
        "includeStreak": include_streak,
    });
    if let Some(msg) = message {
        if !msg.trim().is_empty() {
            input["message"] = serde_json::Value::String(msg);
        }
    }
    let client = crate::http::client();
    let resp = client
        .post("https://gql.twitch.tv/gql")
        .header("Client-Id", crate::twitch_device_auth::device_client_id())
        .header("Authorization", format!("OAuth {token}"))
        .json(&serde_json::json!({
            "operationName": "Chat_ShareResub_UseResubToken",
            "variables": { "input": input },
            "extensions": { "persistedQuery": { "version": 1, "sha256Hash": HASH } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if json.get("errors").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false) {
        return Err("Twitch rejected the share.".into());
    }
    Ok(true)
}

#[cfg(test)]
mod fuzz_tests {
    #[test]
    fn duration_parsing_never_panics() {
        for s in crate::fuzz_support::strings(8, 60_000, 12) {
            let _ = super::parse_twitch_duration(&s);
            let _ = super::valid_login(&s);
        }
    }
}

#[cfg(test)]
mod videos_tests {
    #[test]
    fn many_channels_make_one_list() {
        let (a, b, c) = (serde_json::json!({ "id": "1", "title": "a, \"b\" ]" }), serde_json::json!({ "id": "2" }), serde_json::json!({ "id": "3" }));
        let pages = vec![Some(super::video_rows(&[a.clone(), b.clone()])), None, Some(super::video_rows(&[])), Some(super::video_rows(&[c.clone()]))];
        assert_eq!(super::joined_rows(pages), serde_json::to_string(&[a, b, c]).unwrap());
        assert_eq!(super::joined_rows(vec![Some(String::new())]), "[]");
    }
}

#[cfg(test)]
mod followed_games_tests {
    #[test]
    fn recommended_channels_keep_twitchs_order() {
        let ch = |login: &str, v: i64| serde_json::json!({ "content": { "id": "1", "title": "t", "viewersCount": v, "broadcaster": { "id": "9", "login": login, "displayName": login }, "game": { "id": "7", "name": "G" } } });
        let json = serde_json::json!({ "data": { "personalSections": [{ "items": [ch("small", 229), ch("big", 33000), { "content": null }, {}] }] } });
        let rows = super::recommended_rows(&json).unwrap();
        assert_eq!(rows.iter().map(|r| r["user_login"].as_str().unwrap()).collect::<Vec<_>>(), ["small", "big"]);
        assert_eq!(rows[0]["viewer_count"], 229);
        assert!(super::recommended_rows(&serde_json::json!({ "data": null })).is_err());
        // "X Viewers Also Watch": X as Twitch writes it
        let mut json = json;
        assert_eq!(super::similar_rows(&json, "x").unwrap()["name"], "x");
        json["data"]["personalSections"][0]["title"] = serde_json::json!({ "localizedTokens": [{ "displayName": "TheX" }, {}] });
        let s = super::similar_rows(&json, "thex").unwrap();
        assert_eq!((s["name"].as_str(), s["streams"].as_array().unwrap().len()), (Some("TheX"), 2));
        // Twitch's answer when it has no "also watch" list: everyone's popular channels
        json["data"]["personalSections"][0]["type"] = "POPULAR_SECTION".into();
        assert!(super::similar_rows(&json, "thex").unwrap()["streams"].as_array().unwrap().is_empty());
    }

    #[test]
    fn rows_are_cards_busiest_first() {
        let json = serde_json::json!({ "data": { "currentUser": { "followedGames": { "nodes": [
            { "id": "1", "name": "slots", "displayName": "Slots", "viewersCount": 5, "boxArtURL": "https://x/1-285x380.jpg" },
            { "id": "2", "name": "dota 2", "displayName": "Dota 2", "viewersCount": 900, "boxArtURL": "https://x/2-285x380.jpg" },
            { "id": "3", "name": "quiet", "displayName": "Quiet", "viewersCount": null, "boxArtURL": null },
        ] } } } });
        let rows = super::followed_games_rows(&json).unwrap();
        let ids: Vec<_> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["2", "1", "3"]);
        assert_eq!(rows[0]["name"], "Dota 2");
        assert_eq!(rows[0]["viewer_count"], 900);
        assert!(super::followed_games_rows(&serde_json::json!({ "data": { "currentUser": null } })).is_err());
    }
}
