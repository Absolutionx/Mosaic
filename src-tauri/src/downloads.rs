// VOD downloads: save a Twitch VOD (or a time range of it) to an MP4 in the Downloads folder.
//
// The VOD's playlist URL is resolved exactly as for playback (stream_relay::resolve_vod_cdn_url), then ffmpeg
// copies the chosen range: -ss before -i seeks inside the HLS playlist, so skipped parts are never
// downloaded; -c copy means no re-encoding (original quality, fast); +faststart puts the index up front so
// the file opens instantly anywhere. Progress comes from ffmpeg's -progress output and is emitted as
// "vod-download-progress" { id, seconds }; completion as "vod-download-done" { id, ok, path?, error? }.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Default)]
pub struct DownloadsState {
    cancels: Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
    // files this app wrote: the only paths "show in folder" will reveal
    files: Mutex<Vec<PathBuf>>,
}

// a safe file name from a title: no path separators or characters Windows rejects, reasonable length
fn sanitize(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(|c: char| c == '.' || c == ' ');
    let short: String = trimmed.chars().take(120).collect();
    if short.is_empty() {
        return "Mosaic VOD".to_string();
    }
    // names Windows keeps for devices ("CON.mp4" is the console, not a file), whatever the extension
    let base = short.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    let reserved = matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (base.len() == 4
            && (base.starts_with("COM") || base.starts_with("LPT"))
            && base.as_bytes()[3].is_ascii_digit());
    if reserved { format!("{short} (VOD)") } else { short }
}

// "name.mp4", or "name (2).mp4" etc. when it already exists. the file is created (empty) right here, so two
// downloads of the same VOD started together can't pick the same name: the second used to be refused by
// ffmpeg, and its cleanup then deleted the first one's file
fn unique_path(dir: &std::path::Path, stem: &str, ext: &str) -> Result<PathBuf, String> {
    let candidates = std::iter::once(dir.join(format!("{stem}.{ext}")))
        .chain((2..1000).map(|n| dir.join(format!("{stem} ({n}).{ext}"))));
    for p in candidates {
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(_) => return Ok(p),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("too many files with this name in the Downloads folder".to_string())
}

#[tauri::command]
pub async fn start_vod_download(
    app: tauri::AppHandle,
    state: State<'_, DownloadsState>,
    video_id: String,
    quality: String,
    start_secs: Option<f64>,
    end_secs: Option<f64>,
    name: String,
) -> Result<serde_json::Value, String> {
    if quality.is_empty() || !quality.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == ',') {
        return Err("invalid quality".to_string());
    }
    let start = start_secs.filter(|s| s.is_finite() && *s > 0.0);
    let end = end_secs.filter(|e| e.is_finite() && *e > start.unwrap_or(0.0));

    let url = crate::stream_relay::resolve_vod_cdn_url(&video_id, &quality).await?;

    let dir = app.path().download_dir().or_else(|_| app.path().app_data_dir()).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let audio_only = quality == "audio_only";
    let path = unique_path(&dir, &sanitize(&name), if audio_only { "m4a" } else { "mp4" })?;

    if crate::native_live::enabled() {
        match crate::vod_file::prepare(&url, start, end).await {
            Ok(plan) => return save_natively(app, state, plan, path),
            Err(why) => eprintln!("[vod_file] {why}, using ffmpeg"),
        }
    }

    let mut cmd = Command::new(crate::stream_relay::resolve_dep_path("ffmpeg"));
    cmd.args(["-hide_banner", "-nostdin", "-nostats", "-loglevel", "error", "-progress", "pipe:1"]);
    if let Some(s) = start {
        cmd.arg("-ss").arg(format!("{s:.3}"));
    }
    // the playlist and every part it lists may only come over the web: ffmpeg refuses any other kind of address in
    // it (a local file, a pipe, its concat/subfile tricks), so a tampered playlist can't make it read this
    // computer's files into the download. ffmpeg's own HLS rules mostly do this already; this makes it explicit
    cmd.arg("-protocol_whitelist").arg("https,http,tls,tcp,crypto");
    cmd.arg("-i").arg(&url);
    if let Some(e) = end {
        cmd.arg("-t").arg(format!("{:.3}", e - start.unwrap_or(0.0)));
    }
    if audio_only {
        cmd.arg("-vn");
    }
    // -y: the (empty) file unique_path reserved is this download's own
    cmd.args(["-c", "copy", "-movflags", "+faststart", "-y"])
        .arg(&path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    crate::stream_relay::augment_child_path(&mut cmd);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let _ = std::fs::remove_file(&path); // the reserved empty file
            return Err(crate::stream_relay::launch_error("ffmpeg", &e));
        }
    };
    let id = uuid::Uuid::new_v4().simple().to_string();
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();
    state.cancels.lock().map_err(|e| e.to_string())?.insert(id.clone(), cancel_tx);

    // progress: ffmpeg prints key=value lines; out_time_us is the position written so far
    if let Some(stdout) = child.stdout.take() {
        let app2 = app.clone();
        let id2 = id.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
            while let Ok(Some(line)) = lines.next_line().await {
                let v = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms="));
                if let Some(us) = v.and_then(|v| v.trim().parse::<i64>().ok()) {
                    if last_emit.elapsed().as_millis() >= 500 {
                        last_emit = std::time::Instant::now();
                        let _ = app2.emit("vod-download-progress", serde_json::json!({ "id": id2, "seconds": us as f64 / 1_000_000.0 }));
                    }
                }
            }
        });
    }
    let mut stderr = child.stderr.take();

    let app3 = app.clone();
    let id3 = id.clone();
    let path3 = path.clone();
    tokio::spawn(async move {
        let result = tokio::select! {
            status = child.wait() => Some(status),
            _ = cancel_rx => {
                let _ = child.kill().await;
                None
            }
        };
        let mut err_text = String::new();
        if let Some(mut e) = stderr.take() {
            let _ = e.read_to_string(&mut err_text).await;
        }
        let downloads = app3.state::<DownloadsState>();
        if let Ok(mut c) = downloads.cancels.lock() {
            c.remove(&id3);
        }
        match result {
            Some(Ok(status)) if status.success() => {
                if let Ok(mut f) = downloads.files.lock() {
                    f.push(path3.clone());
                }
                let _ = app3.emit("vod-download-done", serde_json::json!({ "id": id3, "ok": true, "path": path3.to_string_lossy() }));
            }
            other => {
                let _ = std::fs::remove_file(&path3); // never leave a broken partial file behind
                let cancelled = other.is_none();
                let last = err_text.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim().to_string();
                let _ = app3.emit("vod-download-done", serde_json::json!({
                    "id": id3, "ok": false, "cancelled": cancelled,
                    "error": if cancelled { "Canceled".to_string() } else if last.is_empty() { "ffmpeg stopped unexpectedly".to_string() } else { last },
                }));
            }
        }
    });

    Ok(serde_json::json!({
        "id": id,
        "path": path.to_string_lossy(),
        "file": path.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default(),
    }))
}

// the last seconds of the live stream that's playing, as a file in Downloads. nothing was recorded for this: the
// built-in loader remembers where its last pieces came from, and they're downloaded again
#[tauri::command]
pub async fn save_recent(
    app: tauri::AppHandle,
    state: State<'_, DownloadsState>,
    channel: String,
    seconds: f64,
    audio_only: bool,
    name: String,
) -> Result<serde_json::Value, String> {
    let pieces = crate::native_live::recent_pieces(&channel, seconds.clamp(5.0, 130.0));
    let total: f64 = pieces.iter().map(|s| s.secs).sum();
    let plan = crate::vod_file::prepare_recent(pieces).await?;
    let dir = app.path().download_dir().or_else(|_| app.path().app_data_dir()).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = unique_path(&dir, &sanitize(&name), if audio_only { "m4a" } else { "mp4" })?;
    let mut answer = save_natively(app, state, plan, path)?;
    answer["total"] = total.into();
    Ok(answer)
}

// the download without ffmpeg (vod_file.rs), reporting the same way
fn save_natively(app: tauri::AppHandle, state: State<'_, DownloadsState>, plan: crate::vod_file::Plan, path: PathBuf) -> Result<serde_json::Value, String> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();
    state.cancels.lock().map_err(|e| e.to_string())?.insert(id.clone(), cancel_tx);
    let answer = serde_json::json!({
        "id": id,
        "path": path.to_string_lossy(),
        "file": path.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default(),
    });
    tokio::spawn(async move {
        let last = Mutex::new(None::<std::time::Instant>);
        let saved = std::sync::atomic::AtomicU64::new(0);
        let progress = |seconds: f64| {
            saved.store(seconds as u64, std::sync::atomic::Ordering::Relaxed);
            if let Ok(mut l) = last.lock() {
                if l.is_some_and(|t| t.elapsed().as_millis() < 500) { return; }
                *l = Some(std::time::Instant::now());
            }
            let _ = app.emit("vod-download-progress", serde_json::json!({ "id": id, "seconds": seconds }));
        };
        let result = tokio::select! {
            r = crate::vod_file::save(plan, &path, progress) => Some(r),
            _ = cancel_rx => None,
        };
        let downloads = app.state::<DownloadsState>();
        if let Ok(mut c) = downloads.cancels.lock() { c.remove(&id); }
        let done = match result {
            Some(Ok(())) => {
                if let Ok(mut f) = downloads.files.lock() { f.push(path.clone()); }
                serde_json::json!({ "id": id, "ok": true, "path": path.to_string_lossy(), "seconds": saved.load(std::sync::atomic::Ordering::Relaxed) })
            }
            other => {
                let _ = std::fs::remove_file(&path); // never leave a broken partial file behind
                let error = match &other { Some(Err(e)) => e.as_str(), _ => "Canceled" };
                serde_json::json!({ "id": id, "ok": false, "cancelled": other.is_none(), "error": error })
            }
        };
        let _ = app.emit("vod-download-done", done);
    });
    Ok(answer)
}

#[tauri::command]
pub fn cancel_vod_download(state: State<'_, DownloadsState>, id: String) -> Result<(), String> {
    if let Some(tx) = state.cancels.lock().map_err(|e| e.to_string())?.remove(&id) {
        let _ = tx.send(());
    }
    Ok(())
}

// select the finished file in the file manager. only files this app downloaded can be revealed
#[tauri::command]
pub fn reveal_download(state: State<'_, DownloadsState>, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    let known = state.files.lock().map_err(|e| e.to_string())?.iter().any(|f| *f == p);
    if !known || !p.exists() {
        return Err("file not found".to_string());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", p.display()))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg("-R").arg(&p).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(dir) = p.parent() {
            std::process::Command::new("xdg-open").arg(dir).spawn().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod download_name_tests {
    #[test]
    fn device_names_are_renamed() {
        assert_eq!(super::sanitize("con"), "con (VOD)");
        assert_eq!(super::sanitize("COM1"), "COM1 (VOD)");
        assert_eq!(super::sanitize("nul.part2"), "nul.part2 (VOD)");
        assert_eq!(super::sanitize("Console wars"), "Console wars");
        assert_eq!(super::sanitize("COMx"), "COMx");
    }

    #[test]
    fn same_name_twice_gets_two_files() {
        let d = std::env::temp_dir().join(format!("mosaic-dl-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        let a = super::unique_path(&d, "VOD", "mp4").unwrap();
        let b = super::unique_path(&d, "VOD", "mp4").unwrap();
        assert_ne!(a, b);
        assert!(b.to_string_lossy().ends_with("VOD (2).mp4"));
        let _ = std::fs::remove_dir_all(&d);
    }
}
