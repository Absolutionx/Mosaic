// downloading a VOD (or part of one) without ffmpeg: gets the pieces its playlist lists, four at a time, and
// writes them into one MP4 (mp4_file.rs). downloads.rs falls back to ffmpeg when prepare() says no.

use crate::mp4_file::{Mp4File, Piece, Source, TrackInfo};
use crate::native_live::{get_text, parse_playlist, Segment};
use futures_util::StreamExt;
use std::time::Duration;

pub(crate) struct Plan {
    client: reqwest::Client,
    segments: Vec<(f64, Segment)>, // with when each starts in the VOD
    init: Option<Vec<u8>>,
    from: f64,
    to: f64,
    live: bool, // the last minutes of a live stream: the oldest pieces may be gone already
}

// the last minutes of a live stream (native_live.rs, recent_pieces)
pub(crate) async fn prepare_recent(pieces: Vec<Segment>) -> Result<Plan, String> {
    let client = crate::stream_relay::clip_client().map_err(|e| e.to_string())?;
    let Some(first) = pieces.first() else { return Err("there's nothing to save yet".into()) };
    let init = match &first.map { Some(m) => Some(fetch(&client, m).await?), None => None };
    let mut at = 0.0;
    let segments = pieces.into_iter().map(|s| { let start = at; at += s.secs; (start, s) }).collect();
    Ok(Plan { client, segments, init, from: 0.0, to: f64::INFINITY, live: true })
}

// what to download, and the check that this can be done here at all (nothing is written yet)
pub(crate) async fn prepare(url: &str, from: Option<f64>, to: Option<f64>) -> Result<Plan, String> {
    let client = crate::stream_relay::clip_client().map_err(|e| e.to_string())?;
    let text = tokio::time::timeout(Duration::from_secs(20), get_text(&client, url)).await.map_err(|_| "the playlist didn't answer")??;
    if text.contains("#EXT-X-KEY") && !text.contains("METHOD=NONE") { return Err("it's encrypted".into()); }
    if text.contains("#EXT-X-BYTERANGE") { return Err("an unusual playlist".into()); }
    let (from, to) = (from.unwrap_or(0.0), to.unwrap_or(f64::INFINITY));
    let mut at = 0.0;
    let mut segments = Vec::new();
    for s in parse_playlist(&text, url).segments {
        let end = at + s.secs;
        if end > from && at < to { segments.push((at, s)); }
        at = end;
    }
    let Some((_, first)) = segments.first() else { return Err("nothing in that part of the VOD".into()) };
    let map = first.map.clone();
    if segments.iter().any(|(_, s)| s.map != map) { return Err("a VOD in several formats".into()); }
    let init = match map { Some(m) => Some(fetch(&client, &m).await?), None => None };
    if init.is_none() && first.url.split('?').next().is_some_and(|u| u.ends_with(".mp4") || u.ends_with(".m4s")) {
        return Err("an unusual format".into());
    }
    Ok(Plan { client, segments, init, from, to, live: false })
}

async fn fetch(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let mut why = String::new();
    for attempt in 0..5u64 {
        if attempt > 0 { tokio::time::sleep(Duration::from_millis(400 << attempt)).await; }
        let once = async {
            let mut r = tokio::time::timeout(Duration::from_secs(20), crate::native_live::get(client, url)).await.map_err(|_| "no answer")??;
            let mut out = Vec::with_capacity(r.content_length().unwrap_or(0).min(64 << 20) as usize);
            // a slow connection is fine, a silent one isn't
            while let Some(b) = tokio::time::timeout(Duration::from_secs(30), r.chunk()).await.map_err(|_| "it stopped partway")?.map_err(|e| e.without_url().to_string())? {
                out.extend_from_slice(&b);
                if out.len() > 512 << 20 { return Err("far too big".to_string()); }
            }
            Ok::<_, String>(out)
        };
        match once.await {
            Ok(b) => return Ok(b),
            Err(e) => why = e,
        }
        if why.starts_with("HTTP 403") || why.starts_with("HTTP 404") { break; } // it isn't there: asking again won't help
    }
    Err(why)
}

// writes the file. progress gets how many seconds are in it so far. cancelled by dropping it
pub(crate) async fn save(plan: Plan, path: &std::path::Path, progress: impl Fn(f64)) -> Result<(), String> {
    let Plan { client, segments, init, from, to, live } = plan;
    let disk = |e: std::io::Error| format!("couldn't write the file: {e}");
    let length = segments.iter().map(|(_, s)| s.secs).sum::<f64>();
    let (total, starts) = (segments.len(), segments.first().map_or(0.0, |s| s.0));
    let mut source = Source::new(init.as_deref())?;
    let mut pieces = futures_util::stream::iter(segments.into_iter().map(|(_, s)| {
        let client = client.clone();
        async move { fetch(&client, &s.url).await }
    }))
    .buffered(4);

    let mut file: Option<(Mp4File, Vec<TrackInfo>)> = None;
    let mut waiting: Vec<Piece> = Vec::new(); // until the start of the part that's wanted is in
    let mut missing = 0;
    loop {
        let (got, over) = match pieces.next().await {
            Some(Ok(b)) => (source.read(&b)?, false),
            Some(Err(e)) => {
                // Twitch loses a piece now and then: go on without it, but not without many
                missing += 1;
                if live && file.is_none() && missing < total { continue; }
                if live && missing == total { return Err("Twitch doesn't have that part anymore".into()); }
                if missing > 3 + total / 50 || (total == missing) { return Err(format!("couldn't download it: {e}")); }
                continue;
            }
            None => (source.end()?, true),
        };
        waiting.extend(got);
        if file.is_none() {
            let Some(tracks) = source.tracks() else {
                if over { return Err("there was no video in it".into()); }
                continue;
            };
            let time = |p: &Piece| starts + (p.dts + p.cts as i64) as f64 / tracks[p.track].scale as f64;
            let video = tracks.iter().position(|t| t.video);
            let main = video.unwrap_or(0);
            // it can only start on a keyframe: the last one before the chosen moment (like ffmpeg)
            if !over && !waiting.iter().any(|p| p.track == main && time(p) >= from) { continue; }
            let start = waiting.iter().filter(|p| p.track == main && p.sync && time(p) <= from + 0.001).map(&time).fold(f64::NEG_INFINITY, f64::max);
            if start.is_finite() && from > 0.0 {
                let first = waiting.iter().position(|p| p.track == main && p.sync && time(p) == start).unwrap_or(0);
                let mut n = 0;
                waiting.retain(|p| {
                    n += 1;
                    if p.track == main { n > first } else { time(p) >= start - 0.02 }
                });
            }
            // room for the index: about how many frames there will be, going by the first piece
            let per_sec = waiting.iter().filter(|p| p.track == main).count() as f64 / waiting.iter().filter(|p| p.track == main).map(|p| p.dur as f64 / tracks[main].scale as f64).sum::<f64>().max(0.1);
            let sound = tracks.iter().find(|t| !t.video).map_or(0.0, |t| t.scale as f64 / 1024.0);
            let secs = length + 60.0;
            let room = if video.is_some() { per_sec.min(130.0) * secs * 22.0 } else { 0.0 } + sound * secs * 6.0 + secs * 5.0 * 32.0 + 8192.0;
            file = Some((Mp4File::create(path, tracks, room as u64).map_err(disk)?, source.tracks().unwrap_or_default()));
        }
        let Some((f, tracks)) = file.as_mut() else { continue };
        let time = |p: &Piece| starts + (p.dts + p.cts as i64) as f64 / tracks[p.track].scale as f64;
        let done = waiting.iter().map(&time).fold(0.0, f64::max);
        // a picture is kept by when it's decoded: the ones right before the end can need one shown just after it
        waiting.retain(|p| if tracks[p.track].video { starts + p.dts as f64 / tracks[p.track].scale as f64 } else { time(p) } < to);
        f.write(&waiting).map_err(disk)?;
        let any = !waiting.is_empty();
        waiting.clear();
        if any { progress((done.min(to) - from.max(starts)).max(0.0)); }
        if over || done > to + 1.0 { break; }
    }
    drop(pieces);
    match file {
        Some((f, _)) => f.finish().map_err(disk),
        None => Err("there was no video in it".into()),
    }
}

#[cfg(test)]
mod tests {
    // a playlist on this computer, compared with ffmpeg's download of it (scripts outside the repo):
    // VOD_URL=http://127.0.0.1:8000/x.m3u8 VOD_OUT=out.mp4 [VOD_FROM=5 VOD_TO=9] cargo test download_a_vod -- --ignored
    #[tokio::test]
    #[ignore]
    async fn download_a_vod() {
        let var = |k: &str| std::env::var(k).ok();
        let (Some(url), Some(out)) = (var("VOD_URL"), var("VOD_OUT")) else { return };
        let secs = |k: &str| var(k).and_then(|v| v.parse().ok());
        let plan = super::prepare(&url, secs("VOD_FROM"), secs("VOD_TO")).await.unwrap();
        let last = std::cell::Cell::new(0.0);
        super::save(plan, std::path::Path::new(&out), |s| last.set(s)).await.unwrap();
        println!("saved {:.2} s", last.get());
    }

    // the same, as the last minutes of a live stream whose oldest GONE pieces Twitch doesn't have anymore
    #[tokio::test]
    #[ignore]
    async fn save_the_last_minutes() {
        let var = |k: &str| std::env::var(k).ok();
        let (Some(url), Some(out)) = (var("VOD_URL"), var("VOD_OUT")) else { return };
        let gone: usize = var("GONE").and_then(|v| v.parse().ok()).unwrap_or(0);
        let client = crate::stream_relay::clip_client().unwrap();
        let mut pieces = super::parse_playlist(&super::get_text(&client, &url).await.unwrap(), &url).segments;
        for p in pieces.iter_mut().take(gone) { p.url.push_str(".gone"); }
        let last = std::cell::Cell::new(0.0);
        let r = super::save(super::prepare_recent(pieces).await.unwrap(), std::path::Path::new(&out), |s| last.set(s)).await;
        println!("{r:?}, saved {:.2} s", last.get());
    }
}
