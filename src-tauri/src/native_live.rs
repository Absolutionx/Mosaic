// a live Twitch stream without streamlink: asks Twitch for the playback token and playlist, then downloads the
// video piece by piece into a pipe, which the relay (stream_relay.rs) reads exactly as it reads streamlink's
// output. off unless Settings > Player > Built-in stream loader is on; when it can't start a stream, streamlink
// gets its turn.
//
// the token, the playlist's address and the rules for what counts as an ad are streamlink's
// (plugins/twitch.py, 8.7.0), so both see the same ads and skip the same segments.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncWriteExt, DuplexStream};

static ENABLED: AtomicBool = AtomicBool::new(true); // the setting's default, until the page says

pub(crate) fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

// what a running stream has done so far, for Stats for nerds. kept per channel, for both loaders, so the two can
// be compared
#[derive(Default)]
pub(crate) struct SourceInfo {
    login: String,
    native: AtomicBool,
    first_video_ms: AtomicU64,
    segments: AtomicU64,
    ads_skipped: AtomicU64,
    in_ad: AtomicBool, // right now: no video comes until it ends or another connection takes over
    switches: AtomicU64, // how often one did
    lost: AtomicU64,
    // when the newest video the player can have by now was made (Unix ms, 0: unknown), for the real delay
    edge: AtomicU64,
    first: AtomicU64,   // when the first video played was made
    written: AtomicU64, // how much has come out since, in ms (ts_remux.rs; 0 with ffmpeg)
    audio_moves: AtomicU64,
    as_is: AtomicBool, // it came as fMP4: nothing to repackage
    ffmpeg: Mutex<Option<String>>, // why ffmpeg is in use
    fell_back: Mutex<Option<String>>,
    recent: Mutex<std::collections::VecDeque<Segment>>, // the pieces of the last minutes (see recent_pieces)
}

// how much "save the last minutes" can reach back
const RECENT_SECS: f64 = 130.0;

impl SourceInfo {
    pub(crate) fn first_video(&self, native: bool, since: Instant) {
        self.native.store(native, Ordering::Relaxed);
        self.first_video_ms.store(since.elapsed().as_millis() as u64, Ordering::Relaxed);
    }
    pub(crate) fn set_written(&self, ticks: i64) {
        self.written.store((ticks / 90).max(0) as u64, Ordering::Relaxed);
    }
    pub(crate) fn set_audio_moves(&self, n: u64) { self.audio_moves.store(n, Ordering::Relaxed); }
    pub(crate) fn set_as_is(&self) { self.as_is.store(true, Ordering::Relaxed); }
    // only a piece's address is kept, never its video: saving gets them from Twitch again
    fn keep(&self, s: Segment) {
        let Ok(mut r) = self.recent.lock() else { return };
        r.push_back(s);
        let mut secs: f64 = r.iter().map(|s| s.secs).sum();
        while r.len() > 1 && secs - r[0].secs >= RECENT_SECS {
            secs -= r.pop_front().map_or(0.0, |s| s.secs);
        }
    }
    // a piece got while it was still being made has a temporary address: take the real one once it's listed
    fn relist(&self, listed: &[Segment]) {
        let Ok(mut r) = self.recent.lock() else { return };
        for kept in r.iter_mut().rev().take(12).filter(|s| s.prefetch) {
            if let Some(s) = listed.iter().find(|s| s.num == kept.num && !s.prefetch && same_time(s.start, kept.start)) { *kept = s.clone(); }
        }
    }
    pub(crate) fn set_ffmpeg(&self, why: String) {
        if let Ok(mut f) = self.ffmpeg.lock() { *f = Some(why); }
    }
    pub(crate) fn set_fell_back(&self, why: String) {
        if let Ok(mut f) = self.fell_back.lock() { *f = Some(why); }
    }
}

// another connection may count its pieces differently (see run)
fn same_time(a: Option<i64>, b: Option<i64>) -> bool {
    a.zip(b).is_none_or(|(a, b)| (a - b).abs() < 1000)
}

fn infos() -> &'static Mutex<HashMap<String, Arc<SourceInfo>>> {
    static INFOS: OnceLock<Mutex<HashMap<String, Arc<SourceInfo>>>> = OnceLock::new();
    INFOS.get_or_init(Default::default)
}

// a fresh record for a channel that's starting
pub(crate) fn track(login: &str) -> Arc<SourceInfo> {
    let info = Arc::new(SourceInfo { login: login.to_ascii_lowercase(), ..Default::default() });
    if let Ok(mut m) = infos().lock() {
        if m.len() > 50 { m.clear(); }
        m.insert(login.to_ascii_lowercase(), info.clone());
    }
    info
}

// the pieces that make up a channel's last secs seconds, oldest first (downloads.rs, save_recent)
pub(crate) fn recent_pieces(login: &str, secs: f64) -> Vec<Segment> {
    let info = infos().lock().ok().and_then(|m| m.get(&login.to_ascii_lowercase()).cloned());
    let Some(info) = info else { return Vec::new() };
    let Ok(r) = info.recent.lock() else { return Vec::new() };
    let mut have = 0.0;
    let mut out: Vec<Segment> = Vec::new();
    for s in r.iter().rev() {
        // one file has one format: stop where it changed
        if have >= secs || out.last().is_some_and(|l| l.map != s.map) { break; }
        have += s.secs;
        out.push(s.clone());
    }
    out.reverse();
    out
}

// enabled: turns the built-in loader on or off (applies to the next stream). channel: how that one is being loaded
#[tauri::command]
pub async fn live_source(enabled: Option<bool>, channel: Option<String>) -> Option<serde_json::Value> {
    if let Some(on) = enabled {
        ENABLED.store(on, Ordering::Relaxed);
        // about to be used: starting it takes a moment
        if !on { tauri::async_runtime::spawn(crate::stream_relay::know_streamlink_version()); }
    }
    let i = infos().lock().ok()?.get(&channel?.to_ascii_lowercase())?.clone();
    let n = |a: &AtomicU64| a.load(Ordering::Relaxed);
    // exact while nothing has been left out; the newest whole piece otherwise
    let edge = if n(&i.written) > 0 && n(&i.first) > 0 && n(&i.ads_skipped) == 0 && n(&i.lost) == 0 {
        n(&i.first) + n(&i.written)
    } else {
        n(&i.edge)
    };
    Some(serde_json::json!({
        "native": i.native.load(Ordering::Relaxed),
        "firstVideoMs": n(&i.first_video_ms),
        "segments": n(&i.segments),
        "adsSkipped": n(&i.ads_skipped),
        "inAd": i.in_ad.load(Ordering::Relaxed),
        "switches": n(&i.switches),
        "lost": n(&i.lost),
        "edge": edge,
        "audioMoves": n(&i.audio_moves),
        "repackagedBy": if n(&i.written) > 0 { "Mosaic" } else if i.as_is.load(Ordering::Relaxed) { "none" } else { "FFmpeg" },
        "ffmpegWhy": i.ffmpeg.lock().ok().and_then(|f| f.clone()),
        "fellBack": i.fell_back.lock().ok().and_then(|f| f.clone()),
    }))
}

// ---- playlists ----

type Attrs = HashMap<String, String>;

// KEY=value,KEY="quoted, value"
fn attrs(s: &str) -> Attrs {
    let mut out = Attrs::new();
    let mut rest = s;
    while let Some((key, after)) = rest.split_once('=') {
        let (value, next) = if let Some(q) = after.strip_prefix('"') {
            let (v, n) = q.split_once('"').unwrap_or((q, ""));
            (v, n.strip_prefix(',').unwrap_or(n))
        } else {
            after.split_once(',').unwrap_or((after, ""))
        };
        out.insert(key.trim().to_string(), value.to_string());
        rest = next;
    }
    out
}

fn absolute(base: &str, uri: &str) -> Option<String> {
    reqwest::Url::parse(base).ok()?.join(uri).ok().map(String::from)
}

#[derive(Debug, Clone)]
struct Variant {
    names: Vec<String>, // "1080p60", and what else the same quality may be called
    audio: bool,
    portrait: bool,
    rank: (u64, u64, u64), // height, frame rate, bandwidth
    url: String,
}

fn variants(master: &str, base: &str) -> Vec<Variant> {
    let mut out = Vec::new();
    let mut inf: Option<Attrs> = None;
    for line in master.lines().map(str::trim) {
        if let Some(a) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            inf = Some(attrs(a));
        } else if !line.is_empty() && !line.starts_with('#') {
            let (Some(a), Some(url)) = (inf.take(), absolute(base, line)) else { continue };
            let get = |k: &str| a.get(k).map(|v| v.to_ascii_lowercase()).unwrap_or_default();
            let id = get("STABLE-VARIANT-ID");
            let height = get("RESOLUTION").split_once('x').and_then(|(_, h)| h.parse::<u64>().ok()).unwrap_or(0);
            let fps = get("FRAME-RATE").parse::<f64>().map(|f| f.ceil() as u64).unwrap_or(0);
            let audio = id.starts_with("audio") || get("VIDEO") == "audio_only" || height == 0;
            let portrait = get("IVS-GROUPS") == "portrait";
            let mut names = Vec::new();
            if audio {
                names.push("audio_only".to_string());
            } else {
                let suffix = if portrait { "_portrait" } else { "" };
                if !id.is_empty() && !portrait { names.push(id); }
                if fps > 0 { names.push(format!("{height}p{fps}{suffix}")); }
                if fps <= 30 { names.push(format!("{height}p{suffix}")); }
            }
            out.push(Variant { names, audio, portrait, rank: (height, fps, get("BANDWIDTH").parse().unwrap_or(0)), url });
        }
    }
    out
}

// quality as streamlink takes it: a name, "best", "worst", or a comma-separated list to try in order
fn pick<'a>(list: &'a [Variant], quality: &str) -> Option<&'a Variant> {
    let video = || list.iter().filter(|v| !v.audio && !v.portrait);
    quality.split(',').map(str::trim).find_map(|q| match q {
        "best" => video().max_by_key(|v| v.rank).or_else(|| list.first()),
        "worst" => video().min_by_key(|v| v.rank).or_else(|| list.first()),
        name => list.iter().find(|v| v.names.iter().any(|n| n == name)),
    })
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Segment {
    num: u64,
    pub(crate) url: String,
    pub(crate) secs: f64,
    ad: bool,
    prefetch: bool,
    start: Option<i64>, // Unix ms
    pub(crate) map: Option<String>, // fMP4's init segment
}

#[derive(Debug, Default)]
pub(crate) struct Playlist {
    pub(crate) segments: Vec<Segment>,
    ad_break: bool, // it mentions one, playing or not
    ended: bool,
}

fn millis(date: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(date.trim()).ok().map(|d| d.timestamp_millis())
}

// the time an ad break covers (None at the end: still open), if this #EXT-X-DATERANGE is one
fn ad_range(a: &Attrs) -> Option<(i64, Option<i64>)> {
    let is_ad = a.get("CLASS").is_some_and(|c| c == "twitch-stitched-ad") || a.get("ID").is_some_and(|i| i.starts_with("stitched-ad-"));
    if !is_ad { return None; }
    let start = millis(a.get("START-DATE")?)?;
    let secs = |k: &str| a.get(k).and_then(|v| v.parse::<f64>().ok()).filter(|s| *s >= 0.0);
    let end = a.get("END-DATE").and_then(|d| millis(d))
        .or_else(|| secs("DURATION").or_else(|| secs("PLANNED-DURATION")).map(|s| start + (s * 1000.0) as i64));
    Some((start, end))
}

pub(crate) fn parse_playlist(text: &str, base: &str) -> Playlist {
    let mut out = Playlist::default();
    // read ahead of the segments: a break's range isn't always listed before the segments it covers
    let ads: Vec<(i64, Option<i64>)> = text.lines()
        .filter_map(|l| l.trim().strip_prefix("#EXT-X-DATERANGE:"))
        .filter_map(|a| ad_range(&attrs(a)))
        .collect();
    let in_ad = |date: Option<i64>| date.is_some_and(|d| ads.iter().any(|(s, e)| d >= *s && e.is_none_or(|e| d < e)));

    out.ad_break = !ads.is_empty();
    let mut num = 0u64;
    let mut inf: Option<(f64, String)> = None;
    let mut date: Option<i64> = None;
    let mut map: Option<String> = None;
    let mut gap = false; // a discontinuity with no segment after it yet
    for line in text.lines().map(str::trim) {
        if let Some(n) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            num = n.trim().parse().unwrap_or(0);
        } else if let Some(i) = line.strip_prefix("#EXTINF:") {
            let (d, title) = i.split_once(',').unwrap_or((i, ""));
            inf = Some((d.trim().parse().unwrap_or(2.0), title.to_string()));
        } else if let Some(d) = line.strip_prefix("#EXT-X-PROGRAM-DATE-TIME:") {
            date = millis(d);
        } else if let Some(m) = line.strip_prefix("#EXT-X-MAP:") {
            map = attrs(m).get("URI").and_then(|u| absolute(base, u));
        } else if line == "#EXT-X-DISCONTINUITY" {
            gap = true;
        } else if line.starts_with("#EXT-X-TWITCH-LIVE-SEQUENCE") {
            // the stream itself goes on from here, so what follows isn't an ad
            if out.segments.last().is_some_and(|s| !s.ad) { gap = false; }
        } else if line == "#EXT-X-ENDLIST" {
            out.ended = true;
        } else if let Some(u) = line.strip_prefix("#EXT-X-TWITCH-PREFETCH:") {
            // low latency: the next segments, listed while they're still being made. they carry no title or
            // date of their own; after a discontinuity they're taken for ads
            let Some(url) = absolute(base, u) else { continue };
            let Some(last) = out.segments.last() else { continue };
            let secs = if last.prefetch { last.secs } else {
                out.segments.iter().map(|s| s.secs).sum::<f64>() / out.segments.len() as f64
            };
            // date is already the end of the last segment (see below)
            out.segments.push(Segment { num, url, secs, ad: gap || in_ad(date), prefetch: true, start: date, map: map.clone() });
            num += 1;
            date = date.map(|d| d + (secs * 1000.0) as i64);
        } else if !line.is_empty() && !line.starts_with('#') {
            let (secs, title) = inf.take().unwrap_or((2.0, String::new()));
            if let Some(url) = absolute(base, line) {
                out.segments.push(Segment { num, url, secs, ad: title.contains("Amazon") || in_ad(date), prefetch: false, start: date, map: map.clone() });
            }
            num += 1;
            gap = false;
            date = date.map(|d| d + (secs * 1000.0) as i64);
        }
    }
    out
}

// dev builds with MOSAIC_TEST_ADS=1 (stream_relay.rs, live_token): writes what happens to "Mosaic ad test.txt" in
// Downloads, to leave a stream on overnight and read it later. besides the ads that were skipped, it notes every
// mark in the playlist an ordinary stream doesn't have, for an ad that isn't recognized as one
struct AdLog { login: String, seen: std::collections::HashSet<String>, wrote: Instant }
impl AdLog {
    fn start(login: &str) -> Option<AdLog> {
        if !crate::stream_relay::testing_ads() { return None; }
        let log = AdLog { login: login.to_string(), seen: Default::default(), wrote: Instant::now() };
        log.line("started");
        Some(log)
    }
    fn line(&self, text: &str) {
        use std::io::Write;
        let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) else { return };
        let path = std::path::Path::new(&home).join("Downloads").join("Mosaic ad test.txt");
        // opened for each line, and on the disk before going on: whatever ends the app, what's written stays
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "{}  {}: {text}", chrono::Local::now().format("%m-%d-%y %H:%M:%S"), self.login);
            let _ = f.sync_data();
        }
    }
    fn playlist(&mut self, text: &str, list: &Playlist, info: &SourceInfo) {
        for mark in unusual_marks(text) {
            if self.seen.len() < 200 && self.seen.insert(mark.clone()) {
                let skipping = list.segments.iter().any(|s| s.ad);
                self.line(&format!("unusual mark ({}): {mark}", if skipping { "an ad is being skipped" } else { "NOT taken for an ad, it plays" }));
            }
        }
        if self.wrote.elapsed() >= Duration::from_secs(60) {
            self.wrote = Instant::now();
            let n = |a: &AtomicU64| a.load(Ordering::Relaxed);
            self.line(&format!("{} loaded, {} ads skipped, {} lost", n(&info.segments), n(&info.ads_skipped), n(&info.lost)));
        }
    }
}

// what a plain live playlist doesn't have: a segment not titled "live", and date ranges other than the ones Twitch
// always sends. without what changes each time (ids, times, addresses), so each kind comes up once
fn unusual_marks(text: &str) -> Vec<String> {
    text.lines().map(str::trim).filter_map(|l| {
        if let Some(i) = l.strip_prefix("#EXTINF:") {
            let title = i.split_once(',').map_or("", |t| t.1).split('|').next().unwrap_or("").trim();
            return (!title.is_empty() && title != "live").then(|| format!("a piece titled {:?}", title.chars().take(60).collect::<String>()));
        }
        let a = attrs(l.strip_prefix("#EXT-X-DATERANGE:")?);
        let class = a.get("CLASS").cloned().unwrap_or_default();
        if ["timestamp", "twitch-session", "twitch-stream-source", "twitch-trigger", "twitch-assignment"].contains(&class.as_str()) { return None; }
        let id: String = a.get("ID").map(|i| i.chars().take_while(|c| !c.is_ascii_digit()).take(40).collect()).unwrap_or_default();
        Some(format!("a range of class {class:?}, id {id:?}"))
    }).collect()
}

// ---- downloading ----

// (tests serve their streams from this computer, which the app never fetches from)
fn allowed(url: &str) -> bool {
    cfg!(test) || crate::stream_relay::upstream_allowed(url)
}

pub(crate) async fn get(client: &reqwest::Client, url: &str) -> Result<reqwest::Response, String> {
    if !allowed(url) { return Err("address not allowed".into()); }
    let r = client.get(url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .header("Origin", "https://player.twitch.tv")
        .header("Referer", "https://player.twitch.tv/")
        .send().await
        // never the address itself: it can hold the playback token
        .map_err(|e| e.without_url().to_string())?;
    if !r.status().is_success() {
        // Twitch says why, as [{"error": "...", "error_code": "..."}]
        let status = r.status().as_u16();
        let why = tokio::time::timeout(Duration::from_secs(3), r.text()).await.ok().and_then(Result::ok)
            .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
            .map(|j| ["error_code", "error"].iter().filter_map(|k| j.pointer(&format!("/0/{k}")).and_then(|v| v.as_str())).collect::<Vec<_>>().join(": "))
            .filter(|w| !w.is_empty());
        return Err(match why { Some(w) => format!("HTTP {status}: {w}"), None => format!("HTTP {status}") });
    }
    Ok(r)
}

pub(crate) async fn get_text(client: &reqwest::Client, url: &str) -> Result<String, String> {
    get(client, url).await?.text().await.map_err(|e| e.without_url().to_string())
}

// how a segment's download went
enum Piece { Done, Failed, Closed }

// copies one file into the pipe as it arrives (a low-latency segment is still being made while it's read)
async fn copy(client: &reqwest::Client, url: &str, out: &mut DuplexStream) -> Piece {
    for attempt in 0..3u32 {
        if attempt > 0 { tokio::time::sleep(Duration::from_millis(250 * attempt as u64)).await; }
        let Ok(mut r) = get(client, url).await else { continue };
        let mut sent = false;
        loop {
            match r.chunk().await {
                Ok(Some(b)) => {
                    if out.write_all(&b).await.is_err() { return Piece::Closed; }
                    sent = true;
                }
                Ok(None) => return Piece::Done,
                // starting over would play the beginning twice
                Err(_) if sent => return Piece::Failed,
                Err(_) => break,
            }
        }
    }
    Piece::Failed
}

// stops the download when the stream is stopped or dropped
pub(crate) struct Loader(tokio::task::AbortHandle);
impl Loader {
    pub(crate) fn new<T>(task: &tokio::task::JoinHandle<T>) -> Loader { Loader(task.abort_handle()) }
}
impl Drop for Loader {
    fn drop(&mut self) { self.0.abort(); }
}

pub(crate) async fn open(login: &str, quality: &str, low_latency: bool, info: Arc<SourceInfo>) -> Result<(DuplexStream, Loader), String> {
    let client = crate::stream_relay::hls_client().map_err(|e| e.to_string())?;
    let list = live_qualities(login, false).await?;
    let url = pick(&list, quality).ok_or("that quality isn't available")?.url.clone();
    let (login, quality) = (login.to_string(), quality.to_string());
    let again: Again = Box::new(move || {
        let (login, quality) = (login.clone(), quality.clone());
        Box::pin(async move {
            Ok(pick(&live_qualities(&login, true).await?, &quality).ok_or("that quality isn't available")?.url.clone())
        })
    });
    start(client, url, low_latency, info, again).await
}

// what a live channel can be watched in
async fn live_qualities(login: &str, again: bool) -> Result<Vec<Variant>, String> {
    let client = crate::stream_relay::hls_client().map_err(|e| e.to_string())?;
    let login = login.to_ascii_lowercase();
    let (token, sig) = crate::stream_relay::live_token(&login, again).await?;
    let e = crate::stream_relay::pct_encode;
    let master_url = format!(
        "https://usher.ttvnw.net/api/v2/channel/hls/{login}.m3u8?platform=web&p={}&allow_source=true&allow_audio_only=true\
&playlist_include_framerate=true&multigroup_video=true&supported_codecs=h264&sig={}&token={}&fast_bread=true",
        rand::random::<u32>() % 999_999, e(&sig), e(&token),
    );
    // the words the app knows an offline channel by are streamlink's ("No playable streams")
    let master = get_text(&client, &master_url).await.map_err(|e| {
        if e.starts_with("HTTP 404") { format!("No playable streams found, {login} is offline") } else { format!("Twitch didn't give a playlist ({e})") }
    })?;
    Ok(variants(&master, &master_url))
}

async fn vod_qualities(video_id: &str) -> Result<Vec<Variant>, String> {
    let client = crate::stream_relay::hls_client().map_err(|e| e.to_string())?;
    let (token, sig) = crate::stream_relay::vod_token(video_id).await?;
    let e = crate::stream_relay::pct_encode;
    let master_url = format!(
        "https://usher.ttvnw.net/vod/v2/{video_id}.m3u8?platform=web&p={}&allow_source=true&allow_audio_only=true\
&playlist_include_framerate=true&multigroup_video=true&supported_codecs=h264&nauthsig={}&nauth={}",
        rand::random::<u32>() % 999_999, e(&sig), e(&token),
    );
    let master = get_text(&client, &master_url).await.map_err(|e| format!("Twitch didn't give the recording's playlist ({e})"))?;
    Ok(variants(&master, &master_url))
}

// the address of one quality
pub(crate) async fn live_url(login: &str, quality: &str) -> Result<String, String> {
    Ok(pick(&live_qualities(login, false).await?, quality).ok_or("that quality isn't available")?.url.clone())
}
pub(crate) async fn vod_url(video_id: &str, quality: &str) -> Result<String, String> {
    Ok(pick(&vod_qualities(video_id).await?, quality).ok_or("that quality isn't available")?.url.clone())
}

// the names for the quality menu, lowest first like streamlink's list
fn names(mut list: Vec<Variant>) -> Vec<String> {
    list.sort_by_key(|v| (!v.audio, v.rank));
    let mut out: Vec<String> = Vec::new();
    for v in list.into_iter().filter(|v| !v.portrait) {
        if let Some(n) = v.names.into_iter().next() { if !out.contains(&n) { out.push(n); } }
    }
    out
}
pub(crate) async fn live_names(login: &str) -> Result<Vec<String>, String> { Ok(names(live_qualities(login, false).await?)) }
pub(crate) async fn vod_names(video_id: &str) -> Result<Vec<String>, String> { Ok(names(vod_qualities(video_id).await?)) }

// a clip's best video file
pub(crate) async fn clip_url(slug: &str) -> Result<String, String> {
    let body = serde_json::json!({
        "operationName": "VideoAccessToken_Clip",
        "extensions": { "persistedQuery": { "version": 1, "sha256Hash": "993d9a5131f15a37bd16f32342c44ed1e0b1a9b968c6afdb662d2cddd595f6c5" } },
        "variables": { "slug": slug, "platform": "web" },
    });
    let r = crate::http::client()
        .post("https://gql.twitch.tv/gql")
        .header("Client-ID", "kimne78kx3ncx6brgo4mv6wki5h1ko")
        .header("Content-Type", "application/json")
        .timeout(Duration::from_secs(8))
        .body(body.to_string())
        .send().await.map_err(|e| format!("clip request failed: {}", e.without_url()))?;
    let json: serde_json::Value = r.json().await.map_err(|e| format!("clip answer: {}", e.without_url()))?;
    best_clip(&json).ok_or_else(|| "Twitch has no video for this clip".to_string())
}

fn best_clip(json: &serde_json::Value) -> Option<String> {
    let clip = json.pointer("/data/clip")?;
    let token = |k: &str| clip.pointer(&format!("/playbackAccessToken/{k}")).and_then(|v| v.as_str());
    let (sig, value) = (token("signature")?, token("value")?);
    let number = |v: Option<&serde_json::Value>| v.and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok())).unwrap_or(0.0) as u64;
    let best = clip.get("videoQualities")?.as_array()?.iter()
        .filter(|q| q.get("sourceURL").and_then(|u| u.as_str()).is_some_and(|u| u.starts_with("https://")))
        .max_by_key(|q| (number(q.get("quality")), number(q.get("frameRate"))))?;
    let mut url = reqwest::Url::parse(best.get("sourceURL")?.as_str()?).ok()?;
    url.query_pairs_mut().append_pair("sig", sig).append_pair("token", value);
    Some(url.into())
}

// how much waits between two parts of a stream's pipeline (here and in ts_remux.rs)
pub(crate) const PIPE: usize = 256 * 1024;

// asks Twitch for the same stream once more, for its playlist's address on a new connection
type Again = Box<dyn Fn() -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<String, String>> + Send>> + Send>;

async fn start(client: reqwest::Client, url: String, low_latency: bool, info: Arc<SourceInfo>, again: Again) -> Result<(DuplexStream, Loader), String> {
    let text = get_text(&client, &url).await.map_err(|e| format!("video playlist: {e}"))?;
    let first = parse_playlist(&text, &url);
    let mut log = AdLog::start(&info.login);
    if let Some(l) = &mut log { l.playlist(&text, &first, &info); }
    // with a limit, so a slow reader slows the download instead of filling memory. a small one: the pipe keeps the
    // most it ever held for as long as the stream plays, and a whole segment arrives at once
    let (tx, rx) = tokio::io::duplex(PIPE);
    let task = tokio::spawn(run(client, url, low_latency, first, tx, info, again, log));
    Ok((rx, Loader(task.abort_handle())))
}

// a new connection's playlist, if there's no ad in it
async fn without_ads(client: reqwest::Client, url: impl std::future::Future<Output = Result<String, String>>) -> Result<(String, Playlist), String> {
    let url = url.await?;
    let list = parse_playlist(&get_text(&client, &url).await?, &url);
    if list.segments.is_empty() || list.ended { return Err("it has no video".into()); }
    if list.ad_break || list.segments.iter().any(|s| s.ad) { return Err("it has an ad too".into()); }
    Ok((url, list))
}

// where to go on in another connection's playlist after the video up to end (Unix ms): the piece that follows it,
// or None (the live edge) when that's too long ago or can't be told
fn resume_at(list: &Playlist, end: Option<i64>) -> Option<u64> {
    let end = end?;
    let slack = |s: &Segment| ((s.secs * 250.0) as i64).min(500);
    let Some(i) = list.segments.iter().position(|s| s.start.is_some_and(|t| t >= end - slack(s))) else {
        // it isn't listed yet
        let last = list.segments.last()?;
        let early = (end - last.start?) as f64 / 1000.0 / last.secs.max(0.5);
        return (early < 5.0).then(|| last.num + early.round().max(1.0) as u64);
    };
    let behind: f64 = list.segments[i..].iter().map(|s| s.secs).sum();
    (behind <= 12.0 && list.segments[i].start? <= end + slack(&list.segments[i])).then_some(list.segments[i].num)
}

async fn run(client: reqwest::Client, mut url: String, low_latency: bool, first: Playlist, mut out: DuplexStream, info: Arc<SourceInfo>, again: Again, mut log: Option<AdLog>) {
    // how many segments behind the newest one to start (streamlink's numbers). the ones still being made
    // (prefetch) count, and are used with low latency off too, unlike streamlink: the player then keeps the same
    // few seconds in hand, of newer video
    const EDGE: usize = 3;
    const EDGE_LOW: usize = 2; // with low latency
    let mut next: Option<u64> = None;
    let mut map: Option<String> = None;
    let mut failures = 0u32;
    let mut ads = 0u32; // in a row
    let mut playlist = Some(first);
    // during an ad: another connection to the same stream, which may not have one. asked for right away and every
    // few seconds after that, until one takes over or the ad ends
    const LOOK_AGAIN: Duration = Duration::from_secs(8);
    let mut other: Option<tokio::task::JoinHandle<Result<(String, Playlist), String>>> = None;
    let mut looked: Option<Instant> = None;
    let mut played_to: Option<i64> = None; // Unix ms
    let mut asked = Instant::now();
    loop {
        let list = match playlist.take() {
            Some(p) => p,
            None => {
                asked = Instant::now();
                match get_text(&client, &url).await {
                    Ok(t) => {
                        failures = 0;
                        let list = parse_playlist(&t, &url);
                        if let Some(l) = &mut log { l.playlist(&t, &list, &info); }
                        list
                    }
                    Err(e) => {
                        failures += 1;
                        if failures >= 5 {
                            eprintln!("[native_live] the playlist stopped answering ({e}), ending");
                            if let Some(l) = &log { l.line(&format!("ended: the playlist stopped answering ({e})")); }
                            return;
                        }
                        tokio::time::sleep(Duration::from_millis(500 * failures as u64)).await;
                        continue;
                    }
                }
            }
        };
        info.relist(&list.segments);
        let mut segs: Vec<Segment> = list.segments;
        // around an ad break a prefetch segment can't be told from an ad for sure (it has no title): wait until
        // it's listed as a normal one
        let suspect = list.ad_break || segs.iter().any(|s| s.ad);
        segs.retain(|s| !s.prefetch || !(suspect || s.ad));
        let ahead = segs.last().is_some_and(|s| s.prefetch);
        // the numbers went back: Twitch restarted the playlist
        if let (Some(n), Some(last)) = (next, segs.last()) {
            if last.num + 10 < n { next = None; }
        }
        let from = next.unwrap_or_else(|| {
            let edge = if low_latency { EDGE_LOW } else { EDGE };
            segs.get(segs.len().saturating_sub(edge)).map_or(0, |s| s.num)
        });
        if let (Some(n), Some(s)) = (next, segs.first()) {
            if s.num > n { info.lost.fetch_add(s.num - n, Ordering::Relaxed); } // fell too far behind
        }
        if segs.iter().any(|s| s.ad && s.num >= from) {
            if other.is_none() && looked.is_none_or(|t| t.elapsed() >= LOOK_AGAIN) {
                looked = Some(Instant::now());
                other = Some(tokio::spawn(without_ads(client.clone(), again())));
            }
        }
        let wait = segs.last().map_or(2.0, |s| s.secs).clamp(0.5, 6.0);
        let mut fresh = false;
        for s in segs.into_iter().filter(|s| s.num >= from) {
            fresh = true;
            next = Some(s.num + 1);
            if s.ad {
                if ads == 0 {
                    eprintln!("[native_live] an ad started, skipping it");
                    if let Some(l) = &log { l.line("AN AD STARTED, skipping it"); }
                }
                ads += 1;
                info.in_ad.store(true, Ordering::Relaxed);
                info.ads_skipped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            if ads > 0 {
                eprintln!("[native_live] the stream is back, {ads} ad pieces skipped");
                if let Some(l) = &log { l.line(&format!("the stream is back, {ads} ad pieces skipped")); }
                ads = 0;
                info.in_ad.store(false, Ordering::Relaxed);
            }
            if s.map.is_some() && s.map != map {
                match copy(&client, s.map.as_deref().unwrap_or_default(), &mut out).await {
                    Piece::Closed => return,
                    Piece::Failed => { info.lost.fetch_add(1, Ordering::Relaxed); continue }
                    Piece::Done => map = s.map.clone(),
                }
            }
            // ffmpeg passes a segment's video on once the next one begins
            if let Some(t) = s.start {
                info.edge.store(t.max(0) as u64, Ordering::Relaxed);
                let _ = info.first.compare_exchange(0, t.max(0) as u64, Ordering::Relaxed, Ordering::Relaxed);
            }
            match copy(&client, &s.url, &mut out).await {
                Piece::Closed => return,
                Piece::Done => {
                    info.segments.fetch_add(1, Ordering::Relaxed);
                    played_to = s.start.map(|t| t + (s.secs * 1000.0) as i64);
                    info.keep(s);
                }
                Piece::Failed => { info.lost.fetch_add(1, Ordering::Relaxed); }
            }
        }
        if list.ended {
            if let Some(l) = &log { l.line("ended: the streamer stopped"); }
            return;
        }
        // the next look: a segment's length after the last one, sooner when nothing was new
        let wait = Duration::from_secs_f64(if fresh { wait } else if ahead { 0.5 } else { (wait / 2.0).max(0.5) });
        let sleep = tokio::time::sleep(wait.saturating_sub(asked.elapsed()));
        let Some(looking) = other.as_mut() else { sleep.await; continue };
        let found = tokio::select! { r = looking => r, _ = sleep => continue };
        other = None;
        match found {
            Ok(Ok(_)) if ads == 0 => {} // the ad is over already
            Ok(Ok((u, list))) => {
                next = resume_at(&list, played_to);
                eprintln!("[native_live] another connection has no ad, going on there");
                if let Some(l) = &log { l.line(if next.is_some() { "switched to a connection without the ad, nothing missed" } else { "switched to a connection without the ad, at the live edge" }); }
                url = u;
                playlist = Some(list);
                asked = Instant::now();
                looked = None;
                ads = 0;
                info.in_ad.store(false, Ordering::Relaxed);
                info.switches.fetch_add(1, Ordering::Relaxed);
            }
            Ok(Err(e)) => if let Some(l) = &log { l.line(&format!("looked for a connection without the ad: {e}")); },
            Err(_) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const BASE: &str = "https://a.example/x/live.m3u8";
    const MASTER: &str = "#EXTM3U\n\
#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS=\"avc1.64002A,mp4a.40.2\",VIDEO=\"chunked\",FRAME-RATE=60.000,STABLE-VARIANT-ID=\"1080p60\"\nhttps://a.example/1080.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1080x1920,FRAME-RATE=60.000,IVS-GROUPS=\"portrait\",STABLE-VARIANT-ID=\"p\"\nhttps://a.example/tall.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=852x480,FRAME-RATE=30.000,STABLE-VARIANT-ID=\"480p30\"\n480.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS=\"mp4a.40.2\",STABLE-VARIANT-ID=\"audio_only\"\nhttps://a.example/a.m3u8\n";

    #[test]
    fn picks_a_quality() {
        let v = variants(MASTER, BASE);
        let url = |q: &str| pick(&v, q).map(|v| v.url.as_str());
        assert_eq!(url("best"), Some("https://a.example/1080.m3u8"));
        assert_eq!(url("worst"), Some("https://a.example/x/480.m3u8"));
        assert_eq!(url("480p"), Some("https://a.example/x/480.m3u8"));
        assert_eq!(url("480p30"), Some("https://a.example/x/480.m3u8"));
        assert_eq!(url("720p60,720p,best"), Some("https://a.example/1080.m3u8"));
        assert_eq!(url("audio_only"), Some("https://a.example/a.m3u8"));
        assert_eq!(url("1920p60_portrait"), Some("https://a.example/tall.m3u8"));
        assert_eq!(url("720p60"), None);
    }

    #[test]
    fn notes_unusual_marks() {
        let plain = "#EXTM3U\n#EXT-X-DATERANGE:ID=\"source-1\",CLASS=\"twitch-stream-source\"\n#EXT-X-DATERANGE:ID=\"playlist-session-1\",CLASS=\"timestamp\"\n#EXTINF:2.0,live\na.ts\n#EXTINF:2.0,\nb.ts\n";
        assert!(unusual_marks(plain).is_empty());
        let ad = "#EXT-X-DATERANGE:ID=\"stitched-ad-17355\",CLASS=\"twitch-stitched-ad\"\n#EXTINF:2.0,Amazon|12345\na.ts\n";
        assert_eq!(unusual_marks(ad), ["a range of class \"twitch-stitched-ad\", id \"stitched-ad-\"", "a piece titled \"Amazon\""]);
    }

    #[test]
    fn remembers_the_last_pieces() {
        let seg = |num: u64, prefetch: bool, map: &str| Segment {
            num, url: format!("https://a.example/{num}{}", if prefetch { "?p" } else { "" }), secs: 2.0, ad: false, prefetch, start: None, map: Some(map.into()),
        };
        let info = track("keeps");
        assert!(recent_pieces("keeps", 60.0).is_empty());
        for n in 0..200 { info.keep(seg(n, n > 197, if n < 150 { "a" } else { "b" })); }
        assert_eq!(info.recent.lock().unwrap().len(), 65); // 130 s
        info.relist(&[seg(198, false, "b"), seg(199, true, "b")]);
        let got = recent_pieces("KEEPS", 30.0);
        assert_eq!((got.len(), got[0].num, got[14].num), (15, 185, 199));
        assert_eq!((got[13].url.as_str(), got[14].url.as_str()), ("https://a.example/198", "https://a.example/199?p"));
        assert_eq!(recent_pieces("keeps", 130.0)[0].num, 150); // another format before that
    }

    #[test]
    fn lists_qualities() {
        assert_eq!(names(variants(MASTER, BASE)), ["audio_only", "480p30", "1080p60"]);
    }

    #[test]
    fn finds_a_clips_best_file() {
        let j = serde_json::json!({ "data": { "clip": {
            "playbackAccessToken": { "signature": "ab", "value": "{\"x\":1}" },
            "videoQualities": [
                { "frameRate": 30, "quality": "480", "sourceURL": "https://c.example/480.mp4" },
                { "frameRate": 60.0, "quality": "1080", "sourceURL": "https://c.example/1080.mp4" },
                { "frameRate": 60, "quality": "1440", "sourceURL": "" },
            ] } } });
        assert_eq!(best_clip(&j).unwrap(), "https://c.example/1080.mp4?sig=ab&token=%7B%22x%22%3A1%7D");
        assert_eq!(best_clip(&serde_json::json!({ "data": { "clip": null } })), None);
    }

    fn ads(t: &str) -> Vec<bool> { parse_playlist(t, BASE).segments.iter().map(|s| s.ad).collect() }

    #[test]
    fn finds_ads() {
        // by title
        assert_eq!(ads("#EXT-X-MEDIA-SEQUENCE:5\n#EXTINF:2.0,Amazon|123\na.ts\n#EXTINF:2.0,live\nb.ts\n"), [true, false]);
        // by the break's time, with the title giving nothing away; segments without their own date count on
        assert_eq!(ads("#EXT-X-DATERANGE:ID=\"stitched-ad-1\",CLASS=\"twitch-stitched-ad\",START-DATE=\"2026-12-30T10:00:02Z\",DURATION=4.0\n\
#EXT-X-PROGRAM-DATE-TIME:2026-12-30T10:00:00Z\n#EXTINF:2.0,live\na.ts\n#EXTINF:2.0,\nb.ts\n#EXTINF:2.0,\nc.ts\n#EXTINF:2.0,live\nd.ts\n"),
            [false, true, true, false]);
        // other ranges aren't ads
        assert_eq!(ads("#EXT-X-DATERANGE:ID=\"source-1\",CLASS=\"twitch-stream-source\",START-DATE=\"2026-12-30T10:00:00Z\",END-ON-NEXT=YES\n\
#EXT-X-PROGRAM-DATE-TIME:2026-12-30T10:00:00Z\n#EXTINF:2.0,live\na.ts\n"), [false]);
    }

    #[test]
    fn low_latency_segments() {
        let p = parse_playlist("#EXT-X-MEDIA-SEQUENCE:9\n#EXTINF:2.0,live\na.ts\n#EXT-X-TWITCH-PREFETCH:https://a.example/b.ts\n#EXT-X-TWITCH-PREFETCH:https://a.example/c.ts\n", BASE);
        assert_eq!(p.segments.iter().map(|s| (s.num, s.prefetch, s.ad)).collect::<Vec<_>>(), [(9, false, false), (10, true, false), (11, true, false)]);
        // after a discontinuity they belong to an ad break
        assert_eq!(ads("#EXTINF:2.0,live\na.ts\n#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-PREFETCH:b.ts\n"), [false, true]);
        assert_eq!(ads("#EXTINF:2.0,live\na.ts\n#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:4\n#EXT-X-TWITCH-PREFETCH:b.ts\n"), [false, false]);
    }

    #[test]
    fn odd_playlists_never_panic() {
        for t in ["", "#EXTINF:", "#EXTINF:x\n\n", "#EXT-X-MAP:URI", "#EXT-X-DATERANGE:=\"", "#EXT-X-TWITCH-PREFETCH:", "#EXT-X-STREAM-INF:RESOLUTION=x\nu\n", "é,=\"é"] {
            parse_playlist(t, BASE);
            variants(t, BASE);
            attrs(t);
        }
    }

    // a small server with a stream that starts with an ad, has a break in the middle, drops one request and ends:
    // what comes out has every live segment once, in order, and no ads
    #[tokio::test]
    async fn plays_a_stream_without_its_ads() {
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", server.local_addr().unwrap());
        let polls = Arc::new(AtomicU64::new(0));
        let dropped = Arc::new(AtomicBool::new(false));
        tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = server.accept().await else { return };
                let (polls, dropped) = (polls.clone(), dropped.clone());
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = s.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let path = req.split(' ').nth(1).unwrap_or("").to_string();
                    let body = if path == "/live.m3u8" {
                        // two more segments each time
                        let end = 4 + polls.fetch_add(1, Ordering::SeqCst) * 2;
                        let from = end.saturating_sub(6);
                        let mut p = format!("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:{from}\n");
                        for i in from..end.min(14) {
                            let ad = i < 3 || (7..9).contains(&i);
                            p += &format!("#EXTINF:0.5,{}\n{i}.ts\n", if ad { "Amazon|1" } else { "live" });
                        }
                        if end >= 14 { p += "#EXT-X-ENDLIST\n"; }
                        p
                    } else {
                        if path == "/5.ts" && !dropped.swap(true, Ordering::SeqCst) { return; }
                        format!("[{}]", path.trim_matches(|c: char| !c.is_ascii_digit()))
                    };
                    let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
                });
            }
        });
        let info = Arc::new(SourceInfo::default());
        let (mut rx, _loader) = start(reqwest::Client::new(), format!("{base}/live.m3u8"), false, info.clone(), Box::new(|| Box::pin(async { Err("no".into()) }))).await.unwrap();
        let mut got = String::new();
        tokio::time::timeout(Duration::from_secs(20), rx.read_to_string(&mut got)).await.expect("ended").unwrap();
        assert_eq!(got, "[3][4][5][6][9][10][11][12][13]");
        assert_eq!(info.lost.load(Ordering::Relaxed), 0);
        assert_eq!(info.ads_skipped.load(Ordering::Relaxed), 4);
    }

    // an ad starts, and another connection to the same stream (with its own numbers) hasn't got one: every piece is
    // there once, in order
    #[tokio::test]
    async fn goes_on_elsewhere_during_an_ad() {
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", server.local_addr().unwrap());
        let began = Instant::now();
        tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = server.accept().await else { return };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = s.read(&mut buf).await.unwrap_or(0);
                    let path = String::from_utf8_lossy(&buf[..n]).split(' ').nth(1).unwrap_or("").to_string();
                    let body = if path.ends_with(".m3u8") {
                        let first = path == "/live.m3u8";
                        // a new piece every half second
                        let end = 6 + began.elapsed().as_millis() as u64 / 500;
                        let from = end - 6;
                        let mut p = format!("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:{}\n", if first { from } else { from + 700 });
                        for i in from..end.min(16) {
                            let at = chrono::DateTime::from_timestamp_millis(1_798_700_000_000 + i as i64 * 500).unwrap().to_rfc3339();
                            p += &format!("#EXT-X-PROGRAM-DATE-TIME:{at}\n#EXTINF:0.5,{}\n{i}.ts\n", if first && i >= 8 { "Amazon|1" } else { "live" });
                        }
                        if end >= 16 { p += "#EXT-X-ENDLIST\n"; }
                        p
                    } else {
                        format!("[{}]", path.trim_matches(|c: char| !c.is_ascii_digit()))
                    };
                    let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
                });
            }
        });
        let info = Arc::new(SourceInfo::default());
        let elsewhere = format!("{base}/other.m3u8");
        let again: Again = Box::new(move || { let u = elsewhere.clone(); Box::pin(async move { Ok(u) }) });
        let (mut rx, _loader) = start(reqwest::Client::new(), format!("{base}/live.m3u8"), false, info.clone(), again).await.unwrap();
        let mut got = String::new();
        tokio::time::timeout(Duration::from_secs(20), rx.read_to_string(&mut got)).await.expect("ended").unwrap();
        assert_eq!(got, "[3][4][5][6][7][8][9][10][11][12][13][14][15]");
        assert_eq!(info.switches.load(Ordering::Relaxed), 1);
        assert_eq!(info.lost.load(Ordering::Relaxed), 0);
        assert!(!info.in_ad.load(Ordering::Relaxed));
    }

    #[test]
    fn finds_its_place_in_another_playlist() {
        let p = parse_playlist("#EXT-X-MEDIA-SEQUENCE:70\n#EXT-X-PROGRAM-DATE-TIME:2026-12-30T10:00:00Z\n#EXTINF:2.0,live\na.ts\n#EXTINF:2.0,live\nb.ts\n#EXTINF:2.0,live\nc.ts\n", BASE);
        let t = p.segments[0].start.unwrap();
        assert_eq!(resume_at(&p, Some(t + 2010)), Some(71));
        assert_eq!(resume_at(&p, Some(t - 30_000)), None); // long ago
        assert_eq!(resume_at(&p, Some(t + 6000)), Some(73)); // not there yet
        assert_eq!(resume_at(&p, Some(t + 8000)), Some(74));
        assert_eq!(resume_at(&p, Some(t + 60_000)), None);
        assert_eq!(resume_at(&p, None), None);
    }

    // low latency off too: segments still being made are used, but never around an ad break
    #[test]
    fn a_break_is_noticed_before_it_plays() {
        let p = parse_playlist("#EXT-X-DATERANGE:ID=\"stitched-ad-1\",START-DATE=\"2026-12-30T10:00:10Z\",DURATION=30\n\
#EXT-X-PROGRAM-DATE-TIME:2026-12-30T10:00:00Z\n#EXTINF:2.0,live\na.ts\n#EXT-X-TWITCH-PREFETCH:b.ts\n", BASE);
        assert!(p.ad_break);
        assert_eq!(p.segments[1].start, Some(p.segments[0].start.unwrap() + 2000));
    }

    // stopping the stream stops the download
    #[tokio::test]
    async fn stops_when_dropped() {
        let (tx, mut rx) = tokio::io::duplex(64);
        let task = tokio::spawn(async move { let _hold = tx; std::future::pending::<()>().await });
        drop(Loader(task.abort_handle()));
        let mut b = [0u8; 1];
        assert_eq!(tokio::time::timeout(Duration::from_secs(2), rx.read(&mut b)).await.unwrap().unwrap(), 0);
    }
}
