// spawns streamlink and relays its stdout over a local HTTP server on 127.0.0.1, so the webview can
// fetch() it (same-origin, no CORS) and feed the bytes to a <video> via MSE (see
// src/stream-player.js). streamlink is a plain process, so unlike a webview fetch of usher.ttvnw.net
// it isn't subject to CORS.
//
// streamlink outputs MPEG-TS or fMP4 depending on channel/CDN; MSE needs fMP4, so we pipe through
// ffmpeg (-c copy remux, movflags frag_keyframe+empty_moov+default_base_moof) before broadcasting. ffmpeg must be on PATH

use std::collections::VecDeque;
use std::process::Stdio;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::{Child, Command};
use tokio::sync::{broadcast, Mutex};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

// how many chunks the broadcast channel holds before it drops the oldest for slow subscribers. each
// chunk is whatever a single stdout read returned (commonly a few KB to ~64KB), which is why the old
// value of 256 was far too small: at a few KB per chunk and a normal live bitrate that's only ~1-2
// SECONDS of headroom, and a freshly-opened PiP window (subscribe -> boot webview -> parse codec ->
// ingest the catch-up snapshot) routinely needs more before it drains, making a lag (a clean
// disconnect+rejoin, see the Lagged branch) a coin-flip on every PiP open. 4096 chunks is minutes of
// headroom while costing almost nothing: the queue holds Arc clones of chunks that mostly already live in the overflow cache, so it's pointers, not copies
const CHUNK_BUFFER_CAPACITY: usize = 4096;

// catch-up snapshots larger than this get trimmed to init segment + newest fragment even when the
// cache is perfectly contiguous. every consumer plays at the live edge (the player seeks there once it
// has ~1s buffered), so history beyond the newest fragment is bytes the client downloads, appends, and
// immediately skips, and with the overflow cache holding up to 16 MB, that dead weight measurably
// delayed PiP first-frame by several seconds, GROWING with session age as the overflow filled. 4 MB
// keeps the original whole-cache behavior for young sessions (where it's cheap and the first-ever connection lives) while capping what an established-session joiner has to swallow
const SNAPSHOT_TAIL_TRIM_THRESHOLD: usize = 4 * 1024 * 1024;

// mirrors the search order the old resolve_dep() in main.rs used before the mpv-based player was removed: PATH lookup is the common case for anyone with streamlink installed (via pip, or the standalone Windows installer, both of which put it on PATH)
// Twitch ad filtering. streamlink 7.5 (July 2025) filters ads ALWAYS and deprecated --twitch-disable-ads
// ("has been disabled and will be removed in the future"); older versions only filter with the flag. once a
// future streamlink drops the flag, passing it would make every live stream fail to start, so it's sent only
// to versions that need it. the version is read once, when Streamlink is about to be used (right away with the
// built-in loader off); if it can't be read, the flag is sent, which works on every version released so far
static STREAMLINK_FILTERS_ADS_ITSELF: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn twitch_disable_ads_arg() -> &'static [&'static str] {
    if STREAMLINK_FILTERS_ADS_ITSELF.load(std::sync::atomic::Ordering::Relaxed) { &[] } else { &["--twitch-disable-ads"] }
}

// "streamlink 8.6.1" -> true when that version filters ads without the flag (7.5.0 and later)
fn version_filters_ads(version_output: &str) -> Option<bool> {
    let v = version_output.split_whitespace().find(|w| w.chars().next().is_some_and(|c| c.is_ascii_digit()))?;
    let mut parts = v.split(|c: char| !c.is_ascii_digit()).filter(|p| !p.is_empty()).map(|p| p.parse::<u32>().ok());
    let major = parts.next()??;
    let minor = parts.next().flatten().unwrap_or(0);
    Some(major > 7 || (major == 7 && minor >= 5))
}

// once, before Streamlink's first use
pub(crate) async fn know_streamlink_version() {
    static KNOWN: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();
    KNOWN.get_or_init(probe_streamlink_version).await;
}

pub async fn probe_streamlink_version() {
    let mut cmd = Command::new(resolve_streamlink_path());
    cmd.arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    augment_child_path(&mut cmd);
    let Ok(Ok(out)) = tokio::time::timeout(std::time::Duration::from_secs(20), cmd.output()).await else { return };
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if let Some(filters) = version_filters_ads(&text) {
        STREAMLINK_FILTERS_ADS_ITSELF.store(filters, std::sync::atomic::Ordering::Relaxed);
    }
}

fn resolve_streamlink_path() -> std::path::PathBuf {
    resolve_dep_path("streamlink")
}

// what to say when streamlink / ffmpeg couldn't be started. missing is by far the usual reason (a first install
// before the "Install" banner was used), and Windows' own words for it ("program not found") said nothing useful
pub(crate) fn launch_error(tool: &str, e: &std::io::Error) -> String {
    if e.kind() == std::io::ErrorKind::NotFound {
        if crate::native_live::enabled() {
            // the built-in loader couldn't do it, and the banner only shows with that off
            return format!("this one needs {tool}, which isn't installed. To install it, turn off Built-in stream loader in Settings, Player");
        }
        format!("{tool} isn't installed. Click Install in the banner at the top of Mosaic")
    } else {
        format!("couldn't run {tool}: {e}")
    }
}

// what may be handed to streamlink from the frontend. both end up on streamlink's command line: an
// unchecked quality like "--player=..." or "--plugin-dirs=..." would be read as an OPTION (writing files,
// loading code), so only plain values get through. Twitch logins are 1-25 of [A-Za-z0-9_]; a quality is
// streamlink's comma-separated name list ("best", "720p60,720p,best", "audio_only")
pub(crate) fn valid_twitch_login(s: &str) -> bool {
    !s.is_empty() && s.len() <= 25 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

pub(crate) fn valid_quality(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && !s.starts_with('-')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == ',' || c == '+')
}

fn check_login(channel: &str) -> Result<(), String> {
    if valid_twitch_login(channel) { Ok(()) } else { Err("invalid channel".into()) }
}

fn check_quality(quality: &str) -> Result<(), String> {
    if valid_quality(quality) { Ok(()) } else { Err("invalid quality".into()) }
}

// resolves an external binary (streamlink, ffmpeg) to a path we can spawn. on Windows and Linux a bare
// name is right: PATH lookup finds it, as it always has here. macOS needs more: an .app launched from
// Finder/Dock does NOT inherit the shell's PATH, it gets a minimal system PATH with neither
// /opt/homebrew/bin (Apple Silicon) nor /usr/local/bin (Intel). so a user who ran `brew install
// streamlink ffmpeg` and can run both from Terminal still gets "streamlink not found" the moment they
// double-click the app, while `npm run tauri dev` from a terminal works because it inherits the shell
// environment. a nasty asymmetry to debug, so we check the Homebrew locations explicitly and only then fall back to the bare name (which still covers terminal launches and anything on the system PATH)
// dev build only: MOSAIC_NO_TOOLS=1 acts like a PC without streamlink and ffmpeg, to test the built-in loader
// (native_live.rs) on its own
pub(crate) fn tools_hidden() -> bool {
    cfg!(debug_assertions) && std::env::var("MOSAIC_NO_TOOLS").is_ok_and(|v| v == "1")
}

pub(crate) fn resolve_dep_path(name: &str) -> std::path::PathBuf {
    if tools_hidden() {
        eprintln!("[deps] {name} hidden (MOSAIC_NO_TOOLS)");
        return std::path::PathBuf::from(format!("hidden-{name}"));
    }
    #[cfg(target_os = "linux")]
    if name == "streamlink" {
        if let Some(root) = crate::deps_check::linux_tools_dir() {
            let exe = root.join("current/bin/streamlink");
            if exe.is_file() { return exe; }
        }
    }
    #[cfg(target_os = "macos")]
    {
        // a Finder-launched .app gets a minimal PATH (often just /usr/bin:/bin:/usr/sbin:/sbin) with none of the places these tools install. check the common ones explicitly. order matters: Apple Silicon Homebrew first, then Intel Homebrew, then the two spots pip/pipx drop user installs
        let home = std::env::var("HOME").unwrap_or_default();
        let candidates = [
            format!("/opt/homebrew/bin/{name}"),      // Apple Silicon brew
            format!("/usr/local/bin/{name}"),         // Intel brew
            format!("{home}/.local/bin/{name}"),      // pipx / pip --user
            format!("/opt/local/bin/{name}"),         // MacPorts
        ];
        for c in candidates {
            let p = std::path::PathBuf::from(&c);
            // is_file() follows symlinks, so a Homebrew symlink into ../Cellar resolves correctly
            if p.is_file() {
                eprintln!("[deps] resolved {name} -> {c}");
                return p;
            }
        }
        eprintln!(
            "[deps] {name} not found in known macOS locations; \
             falling back to bare name (PATH lookup)"
        );
    }
    // Windows: PATH first, then the folders the installers use. a copy that's installed but not on PATH (the
    // PATH change not picked up yet, a second copy that winget's uninstall left behind, an entry removed by
    // hand) is then still found, instead of the "Missing streamlink" banner offering to reinstall it
    #[cfg(windows)]
    {
        let lad = std::env::var("LOCALAPPDATA").ok();
        let pf: Vec<String> = ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
            .iter()
            .filter_map(|k| std::env::var(k).ok())
            .collect();
        if let Some(p) = locate_tool(name, std::env::var_os("PATH").as_deref(), lad.as_deref(), &pf) {
            return p;
        }
    }
    std::path::PathBuf::from(name)
}

// where a Windows install of streamlink / ffmpeg is: the first <name>.exe on PATH, else the official
// installers' folders. streamlink's installer puts it in <root>\Streamlink\bin (root: %LOCALAPPDATA%\Programs
// for a per-user copy, Program Files for a system-wide one) with its own ffmpeg in <root>\Streamlink\ffmpeg;
// winget's ffmpeg (Gyan.FFmpeg) lives under %LOCALAPPDATA%\Microsoft\WinGet (a Links shortcut, and the
// package folder itself). platform-neutral so it can be tested anywhere; only Windows calls it
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn locate_tool(
    name: &str,
    path: Option<&std::ffi::OsStr>,
    local_app_data: Option<&str>,
    program_files: &[String],
) -> Option<std::path::PathBuf> {
    use std::path::{Path, PathBuf};
    let exe = format!("{name}.exe");
    if let Some(path) = path {
        if let Some(p) = std::env::split_paths(path).map(|d| d.join(&exe)).find(|p| p.is_file()) {
            return Some(p);
        }
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(l) = local_app_data.filter(|l| !l.is_empty()) {
        roots.push(Path::new(l).join("Programs"));
    }
    roots.extend(program_files.iter().filter(|p| !p.is_empty()).map(PathBuf::from));
    let mut candidates: Vec<PathBuf> = Vec::new();
    match name {
        "streamlink" => candidates.extend(roots.iter().map(|r| r.join("Streamlink").join("bin").join(&exe))),
        "ffmpeg" => {
            if let Some(l) = local_app_data.filter(|l| !l.is_empty()) {
                let winget = Path::new(l).join("Microsoft").join("WinGet");
                candidates.push(winget.join("Links").join(&exe));
                // Packages\Gyan.FFmpeg_<source id>\ffmpeg-<version>-full_build\bin\ffmpeg.exe
                if let Ok(pkgs) = std::fs::read_dir(winget.join("Packages")) {
                    // winget's uninstall leaves the old copy behind in a "..._disabled" folder: not that one
                    for pkg in pkgs.flatten().filter(|e| {
                        let n = e.file_name().to_string_lossy().to_string();
                        n.starts_with("Gyan.FFmpeg") && !n.ends_with("_disabled")
                    }) {
                        if let Ok(builds) = std::fs::read_dir(pkg.path()) {
                            candidates.extend(builds.flatten().map(|b| b.path().join("bin").join(&exe)));
                        }
                    }
                }
            }
            candidates.extend(roots.iter().map(|r| r.join("Streamlink").join("ffmpeg").join(&exe)));
        }
        _ => {}
    }
    candidates.into_iter().find(|p| p.is_file())
}

// contiguous byte cache for a single stream session. stores every byte produced since the last
// start_relay call in two tiers:
//   init_bytes - the first INIT_SEGMENT_CACHE_CAP bytes verbatim. always starts at stream byte 0.
//   overflow   - a bounded ring buffer of chunks produced after init_bytes is full. older chunks are
//                evicted once the total overflow byte count exceeds OVERFLOW_BUFFER_CAP.
// together they form a contiguous range [0, overflow_end). when a new HTTP connection arrives,
// handle_connection sends init_bytes + all overflow chunks, then subscribes to the live broadcast for
// what follows. pump_stdout_to_broadcast holds this struct's lock while sending each chunk, so the
// (subscribe + snapshot) pair in handle_connection is atomic with respect to new broadcast sends, the
// live subscription picks up exactly where the snapshot left off, no gap.
//
// WHY OVERFLOW IS NEEDED: tokio::sync::broadcast drops messages with no active receivers. between
// start_relay returning a URL and the frontend's fetch actually landing (~500-700 ms at typical Twitch
// bitrates), init_bytes fills and pump_stdout keeps sending to a broadcast with zero subscribers.
// without the overflow ring, everything produced in that gap is lost, handle_connection would send
// init_bytes (0-512 KB) then the first live chunk (now at byte ~600 KB+), and that non-contiguous fMP4 stream trips the browser's chunk demuxer (CHUNK_DEMUXER_ERROR_APPEND_FAILED), a permanent black screen
struct CachedStream {
    init_bytes: Vec<u8>,
    overflow: VecDeque<Arc<[u8]>>,
    // running total of bytes currently in overflow (to check the cap without iterating the whole deque on every write)
    overflow_byte_count: usize,
    // true once evict_overflow_if_needed has ever dropped a chunk this session. while false, init_bytes +
    // overflow really is the contiguous [0, now) range the struct doc describes and joiners can be fed the
    // whole thing. once true, that range has a hole in the middle, and any NEW connection (in practice: a
    // PiP window joining minutes in) must instead get the fragment-aligned late-join payload from
    // handle_connection, because init_bytes followed by post-eviction overflow is exactly the
    // non-contiguous stream that trips CHUNK_DEMUXER_ERROR_APPEND_FAILED and blackscreens the player, confirmed in the field: PiP reopened late in a session rendered pure black while the first, early open worked
    evicted_any: bool,
    // total bytes ever produced this session (init tier + overflow + evicted). overflow[0]'s absolute offset is total_bytes - overflow_byte_count, which is how latest_frag_abs (below) maps into the overflow snapshot at join time
    total_bytes: u64,
    // see BoxWalker, tracks the latest init segment and newest fragment offset as bytes flow, so late joins never guess
    walker: BoxWalker,
}

impl Default for CachedStream {
    fn default() -> Self {
        CachedStream {
            init_bytes: Vec::new(),
            overflow: VecDeque::new(),
            overflow_byte_count: 0,
            evicted_any: false,
            total_bytes: 0,
            walker: BoxWalker::new(),
        }
    }
}

// cap on the init_bytes tier. the fMP4 init segment (ftyp + moov) is typically a few KB; 512 KB is generous headroom that also captures a little leading media so the player has a head-start buffered range the instant it connects
const INIT_SEGMENT_CACHE_CAP: usize = 512 * 1024;

// cap on total bytes kept in the overflow ring. older chunks are evicted once this is reached. 16 MB at 6 Mbps covers ~21 seconds, far more than the typical frontend connection delay, so in practice overflow is never full when the first connection arrives
const OVERFLOW_BUFFER_CAP: usize = 16 * 1024 * 1024;

// holds the currently running streamlink process (if any), the broadcast sender new HTTP connections subscribe to, the local HTTP server's bound port, and the CachedStream that guarantees every new connection receives a contiguous byte range from stream byte 0 to the current live position, see CachedStream's doc for why a plain capped Vec wasn't enough
pub struct StreamRelayState {
    // all spawned child processes for the current stream: [ffmpeg, streamlink] for MPEG-TS input (two processes), or [streamlink] for native fMP4 (one, no ffmpeg). drained and killed on stop
    children: Mutex<Vec<Stage>>,
    chunk_tx: Mutex<Option<broadcast::Sender<Arc<[u8]>>>>,
    cache: Mutex<CachedStream>,
    port: AtomicU16,
    // bumped on every new stream start, lets in-flight HTTP handlers from a PREVIOUS stream notice they're stale and close themselves out, rather than serving old/wrong bytes to a client still connected from before a channel switch
    generation: std::sync::atomic::AtomicU64,
    // serializes start_relay so two concurrent channel switches can't interleave their (stop previous ->
    // spawn -> store children) steps. without it, rapid switching lets an OLDER start_relay's
    // stop_current_stream run AFTER a newer one already stored its pipeline, killing the newer relay, the
    // client then hits EOF, reports "relay stream ended", and the frontend fails over to Kick. held for the whole stop+spawn+store critical section
    start_lock: Mutex<()>,
    // incremented the instant a start_relay call begins (before it takes start_lock). a call captures this as its ticket; if a NEWER start has bumped it by the time this call finishes spawning, this call is stale and aborts, killing only its OWN just-spawned pipeline rather than storing it over the newer one's
    start_requests: std::sync::atomic::AtomicU64,
    // Settings > Player > Preload favorites: pipelines already running for favorites you might open next,
    // keyed by lowercase login (see the "Preloading" section below)
    warm: std::sync::Mutex<std::collections::HashMap<String, WarmEntry>>,
    // the live channel playing (or starting) in the main player, never preloaded alongside itself
    current_login: std::sync::Mutex<Option<String>>,
}

impl Default for StreamRelayState {
    fn default() -> Self {
        StreamRelayState {
            children: Mutex::new(Vec::new()),
            chunk_tx: Mutex::new(None),
            cache: Mutex::new(CachedStream::default()),
            port: AtomicU16::new(0),
            generation: std::sync::atomic::AtomicU64::new(0),
            start_lock: Mutex::new(()),
            start_requests: std::sync::atomic::AtomicU64::new(0),
            warm: std::sync::Mutex::new(std::collections::HashMap::new()),
            current_login: std::sync::Mutex::new(None),
        }
    }
}

// stops any currently running pipeline. safe to call when nothing is running. does NOT stop the HTTP server itself
async fn stop_current_stream(state: &StreamRelayState) {
    let mut children = state.children.lock().await;
    for stage in children.drain(..) {
        stage.stop().await;
    }
}

// one part of a running pipeline: a process (streamlink, ffmpeg), or the built-in loader (native_live.rs).
// dropping one stops it, as stop does
enum Stage {
    Process(Child),
    #[allow(dead_code)] // only held: dropping it is what stops it
    Loader(crate::native_live::Loader),
}
impl Stage {
    async fn stop(self) {
        if let Stage::Process(mut child) = self {
            let _ = child.kill().await;
        }
    }
}
type VideoBytes = Box<dyn AsyncRead + Unpin + Send + 'static>;

// outcome of format-probing the streamlink output. the two variants exist because native fMP4 and
// MPEG-TS need different handling:
//   Passthrough    - streamlink is already outputting fragmented MP4. the bytes are fed directly to the
//                    relay with no extra process. first_chunk is the probe bytes (already read); rest
//                    is the remaining stdout.
//   FfmpegMediated - streamlink is outputting MPEG-TS (or another non-fMP4 container). the bytes must
//                    go through ffmpeg to be remuxed into fragmented MP4. ff_child/ff_stdout/ff_stderr
//                    are the ffmpeg process handles; sl_child is streamlink (kept so it can be killed explicitly on stop rather than relying on the EPIPE cascade from ffmpeg dying)
enum PipelineResult {
    Passthrough {
        first_chunk: Vec<u8>,
        rest: VideoBytes,
        source: Stage,
    },
    // MPEG-TS repackaged by Mosaic itself (ts_remux.rs)
    Remuxed {
        first_chunk: Vec<u8>,
        rest: VideoBytes,
        source: Stage,
        remuxer: crate::native_live::Loader,
    },
    FfmpegMediated {
        ff_child: Child,
        ff_stdout: tokio::process::ChildStdout,
        ff_stderr: tokio::process::ChildStderr,
        source: Stage,
    },
}

// probes the first bytes of streamlink's output to determine the container format, then either passes
// the stream through directly (fMP4) or routes it through an ffmpeg remux (MPEG-TS -> fMP4).
//
// WHY NOT ALWAYS USE FFMPEG: ffmpeg's -movflags empty_moov writes the moov box before it has read the
// input moov. for native fMP4 input, the output moov can end up with wrong or missing codec
// parameters, causing Chrome's chunk demuxer to raise CHUNK_DEMUXER_ERROR_APPEND_FAILED on the very
// first appendBuffer. passing fMP4 through unchanged avoids this.
//
// WHY NO empty_moov FOR MPEG-TS: ffmpeg needs to probe the stream for codec parameters before writing
// the output moov. without empty_moov, ffmpeg waits until it has that info and writes a proper, complete moov, which Chrome's MSE accepts. with empty_moov, ffmpeg would write an incomplete placeholder first

// on macOS, ensures a child process (streamlink, ffmpeg) can find OTHER binaries it needs at runtime. a Finder-launched .app has a minimal PATH, and streamlink in particular shells out to ffmpeg for muxing, so even when we launch streamlink by absolute path, its own ffmpeg lookup fails unless we put the Homebrew/pip bin dirs on the PATH we hand it. prepends the known locations to the inherited PATH. no-op on Windows/Linux, where the inherited PATH is already correct
#[allow(unused_variables)]
pub(crate) fn augment_child_path(cmd: &mut Command) {
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var("HOME").unwrap_or_default();
        let extra = format!(
            "/opt/homebrew/bin:/usr/local/bin:{home}/.local/bin:/opt/local/bin"
        );
        let combined = match std::env::var("PATH") {
            Ok(existing) if !existing.is_empty() => format!("{extra}:{existing}"),
            _ => extra,
        };
        cmd.env("PATH", combined);
    }
}

async fn spawn_pipeline(
    target_url: &str,
    quality: &str,
    extra_args: &[String],
) -> std::io::Result<PipelineResult> {
    let since = std::time::Instant::now();
    let login = target_url.rsplit('/').next().unwrap_or_default();
    let info = crate::native_live::track(login);
    let mut native_error = None;
    if crate::native_live::enabled() {
        match open_native(login, quality, extra_args, &info).await {
            Ok((probe, rest, loader)) => {
                info.first_video(true, since);
                return remux_if_needed(probe, rest, Stage::Loader(loader), quality, &info).await;
            }
            // streamlink gets its turn, and its error is the one shown if that fails too
            Err(e) => {
                eprintln!("[native_live] {login}: {e}, using streamlink");
                info.set_fell_back(e.clone());
                native_error = Some(e);
            }
        }
    }
    know_streamlink_version().await;
    let mut sl_cmd = Command::new(resolve_streamlink_path());
    sl_cmd
        .arg(target_url)
        .arg(quality)
        .arg("--stdout")
        .args(twitch_disable_ads_arg())
        .args(extra_args)
        .stdout(Stdio::piped())
        // capture streamlink's stderr instead of discarding it. when streamlink launches but then fails (most commonly on macOS, where a pip-installed streamlink's own Python isn't on a Finder-launched app's minimal PATH, or a plugin can't resolve the stream) its diagnostics are the only thing that says why. discarding them (the old Stdio::null) turned every such failure into a silent black screen. the read loop drains this and logs it
        .stderr(Stdio::piped())
        .stdin(Stdio::null())
        // reap streamlink if this Child handle drops before the relay's read loop takes ownership. between spawn() here and that hand-off there are several early returns (a failed probe read, a zero-byte probe, a failed ffmpeg spawn), and tokio does NOT kill a child on drop by default, so without this each orphans a live streamlink process pulling the stream forever. same leak class as the post-Stop one, on the startup error paths
        .kill_on_drop(true);

    #[cfg(windows)]
    sl_cmd.creation_flags(CREATE_NO_WINDOW);

    augment_child_path(&mut sl_cmd);
    let mut sl_child = sl_cmd
        .spawn()
        .map_err(|e| match native_error {
            // no streamlink to fall back on: say what the built-in loader said
            Some(why) if e.kind() == std::io::ErrorKind::NotFound => std::io::Error::other(why),
            _ => std::io::Error::new(e.kind(), launch_error("streamlink", &e)),
        })?;
    let mut sl_stdout = sl_child
        .stdout
        .take()
        .expect("streamlink stdout not captured despite Stdio::piped()");
    // take stderr so we can report WHY streamlink produced nothing. drain it concurrently with the stdout probe read below: stderr must be drained even in the success path or a chatty streamlink could fill the pipe buffer and block, and in the failure path (probe_n == 0) its contents are exactly the diagnostic we want
    let sl_stderr = sl_child.stderr.take();
    let stderr_handle = sl_stderr.map(|mut e| {
        tokio::spawn(async move {
            let mut buf = String::new();
            let _ = e.read_to_string(&mut buf).await;
            buf
        })
    });

    // read up to one full pump-chunk to detect the container format. a full 64 KB means the probe bytes serve double-duty as the first_chunk for the passthrough case (init_bytes seed + first broadcast send), avoiding an extra read in start_relay
    let mut probe = vec![0u8; 64 * 1024];
    let probe_n = sl_stdout.read(&mut probe).await?;
    if probe_n == 0 {
        // streamlink opened its stdout but wrote nothing, then closed it. pull whatever it said on stderr so the error is actionable (streamlink not finding its Python, a plugin failing to resolve the stream, an auth problem) instead of a bare "no data"
        let detail = match stderr_handle {
            Some(h) => h.await.unwrap_or_default(),
            None => String::new(),
        };
        let detail = detail.trim();
        let msg = if detail.is_empty() {
            "streamlink closed its output without producing any data".to_string()
        } else {
            format!("streamlink produced no data. streamlink said: {detail}")
        };
        return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, msg));
    }
    // success path: don't leave the stderr drain task dangling. detach it, it finishes when streamlink eventually closes stderr, and the reaped string is only needed on the failure path above
    drop(stderr_handle);
    probe.truncate(probe_n);
    info.first_video(false, since);
    remux_if_needed(probe, Box::new(sl_stdout), Stage::Process(sl_child), quality, &info).await
}

// the built-in loader's first bytes, read the way spawn_pipeline reads streamlink's
async fn open_native(
    login: &str,
    quality: &str,
    extra_args: &[String],
    info: &Arc<crate::native_live::SourceInfo>,
) -> Result<(Vec<u8>, VideoBytes, crate::native_live::Loader), String> {
    let low_latency = extra_args.iter().any(|a| a == "--twitch-low-latency");
    let (mut rest, loader) = crate::native_live::open(login, quality, low_latency, info.clone()).await?;
    let mut probe = vec![0u8; 64 * 1024];
    let n = rest.read(&mut probe).await.map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("the stream ended before any video".into());
    }
    probe.truncate(n);
    Ok((probe, Box::new(rest), loader))
}

// the loader's output (streamlink's, or the built-in one's) as fMP4: through ffmpeg when it's MPEG-TS
// (or the built-in ts_remux.rs, when the built-in loader is on)
async fn remux_if_needed(
    mut probe: Vec<u8>,
    mut sl_stdout: VideoBytes,
    source: Stage,
    quality: &str,
    info: &Arc<crate::native_live::SourceInfo>,
) -> std::io::Result<PipelineResult> {
    if probe[0] == 0x47 && crate::native_live::enabled() {
        match crate::ts_remux::start(probe, sl_stdout, info.clone()).await {
            Ok((first_chunk, rest, remuxer)) => {
                return Ok(PipelineResult::Remuxed { first_chunk, rest: Box::new(rest), source, remuxer });
            }
            Err((why, read, rest)) => {
                eprintln!("[ts_remux] {why}, using ffmpeg");
                info.set_ffmpeg(why);
                (probe, sl_stdout) = (read, rest);
            }
        }
    }

    // MPEG-TS packets always start with sync byte 0x47. everything else (fMP4, ftyp box) starts with a
    // 4-byte big-endian box size (first byte 0x00 for any sane box < 16 MB). this single byte reliably
    // distinguishes the two in practice.
    //
    // macOS override: WebKit (the engine on macOS) rejects Twitch's raw passthrough fMP4, confirmed via a
    // console showing avc1.64002a decode as MEDIA_ERR_DECODE despite isTypeSupported reporting true, then
    // the SourceBuffer going invalid. the same bytes decode fine in Chromium (WebView2 on Windows), so
    // this is a WebKit-vs-Chromium fMP4-strictness difference, not a codec or dependency problem. routing
    // fMP4 through the SAME ffmpeg remux MPEG-TS uses re-writes it into a cleanly-structured fMP4 WebKit
    // accepts. -c copy keeps the identical codec (no re-encode, no quality loss, negligible CPU), it just rebuilds the container boxes. only on macOS: on Windows/Linux passthrough works and is cheaper
    #[cfg(target_os = "macos")]
    let force_remux = true;
    #[cfg(not(target_os = "macos"))]
    let force_remux = false;

    if probe[0] == 0x47 || force_remux {
        // MPEG-TS -> ffmpeg remux, OR fMP4-on-macOS forced through remux. no empty_moov here: ffmpeg probes the input first, then writes a complete moov once it knows the codec parameters. frag_keyframe + default_base_moof produce self-contained fragments MSE's SourceBuffer expects
        let mut ff_cmd = Command::new(resolve_dep_path("ffmpeg"));
        ff_cmd.arg("-loglevel").arg("error");
        // audio-only arrives at ~20 KB/s (vs ~750 KB/s for video), so ffmpeg's default input analysis and
        // output buffering, sized for video, each cost seconds. AAC's parameters are in its very first frame,
        // so a short analysis is enough. (input options must come before -i)
        if quality == "audio_only" {
            ff_cmd.arg("-probesize").arg("32768").arg("-analyzeduration").arg("500000");
        }
        ff_cmd
            .arg("-i")
            .arg("pipe:0")
            .arg("-c")
            .arg("copy")
            .arg("-f")
            .arg("mp4")
            .arg("-movflags")
            .arg("frag_keyframe+default_base_moof");
        // Audio-only quality (the player's "Audio only" option): frag_keyframe cuts fragments at VIDEO
        // keyframes, and an audio-only stream has none, so ffmpeg would never emit a fragment and the
        // player would get nothing. Cut a fragment every second instead. Video streams are untouched.
        // flush_packets: write each fragment to the pipe right away instead of waiting to fill ffmpeg's 32 KB
        // output buffer (~1.6s per flush at audio bitrates). 0.5s fragments so the player's 1s start buffer
        // fills sooner. video is untouched
        if quality == "audio_only" {
            ff_cmd.arg("-frag_duration").arg("500000").arg("-flush_packets").arg("1");
        }
        ff_cmd
            .arg("pipe:1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            // same reasoning as streamlink above: reap ffmpeg on any early return between here and the read loop owning it
            .kill_on_drop(true);

        #[cfg(windows)]
        ff_cmd.creation_flags(CREATE_NO_WINDOW);

        augment_child_path(&mut ff_cmd);
        let mut ff_child = ff_cmd
            .spawn()
            .map_err(|e| std::io::Error::new(e.kind(), launch_error("ffmpeg", &e)))?;
        let mut ff_stdin = ff_child
            .stdin
            .take()
            .expect("ffmpeg stdin not captured despite Stdio::piped()");
        let ff_stdout = ff_child
            .stdout
            .take()
            .expect("ffmpeg stdout not captured despite Stdio::piped()");
        let ff_stderr = ff_child
            .stderr
            .take()
            .expect("ffmpeg stderr not captured despite Stdio::piped()");

        // feed probe bytes (already read) + rest of streamlink's stdout to ffmpeg's stdin in a background task
        tauri::async_runtime::spawn(async move {
            let _ = ff_stdin.write_all(&probe).await;
            let _ = tokio::io::copy(&mut sl_stdout, &mut ff_stdin).await;
            // dropping ff_stdin closes ffmpeg's stdin, so ffmpeg flushes its output and exits cleanly
        });

        Ok(PipelineResult::FfmpegMediated {
            ff_child,
            ff_stdout,
            ff_stderr,
            source,
        })
    } else {
        info.set_as_is();
        // native fMP4 (or at least not MPEG-TS), pass through directly. the probe bytes are the first chunk; sl_stdout continues from where the probe read left off
        Ok(PipelineResult::Passthrough {
            first_chunk: probe,
            rest: sl_stdout,
            source,
        })
    }
}

// reads child's stdout in a loop, publishing each chunk to chunk_tx and keeping state.cache current so
// every late-subscribing connection sees a contiguous byte range from stream byte 0.
//
// ATOMICITY INVARIANT (now covering two cache tiers): the cache write and the chunk_tx.send() for the
// same chunk both happen while still holding state.cache's lock. handle_connection holds the same lock
// across its (subscribe + snapshot) pair. so at any moment:
//   (a) if this loop holds the lock: the new subscriber sees this chunk in the cache snapshot it takes
//       once the lock is released, and its broadcast subscription starts AFTER this send, so it won't
//       receive this chunk from broadcast (already snapshotted).
//   (b) if handle_connection holds the lock first: it subscribes before this send, so it receives this
//       chunk via broadcast; and its cache snapshot doesn't include this chunk yet, no duplication.
// either ordering is consistent and gap-free
async fn pump_stdout_to_broadcast(
    mut stdout: Box<dyn AsyncRead + Unpin + Send + 'static>,
    chunk_tx: broadcast::Sender<Arc<[u8]>>,
    state: Arc<StreamRelayState>,
    my_generation: u64,
) {
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        match stdout.read(&mut buf).await {
            Ok(0) => break, // EOF, stream ended or process exited
            Ok(n) => {
                let mut cache = state.cache.lock().await;
                // HTTP connections have always checked the generation; the pump never did, and an OLD session's pump
                // can deliver one last pipe-buffered read after the new session's cache reset (its process is killed,
                // but kill->EOF isn't instant). one stale chunk keeps the tier accounting self-consistent while feeding
                // the fresh BoxWalker foreign bytes at wrong offsets, after which every fragment offset the walker
                // reports is shifted, every trimmed join slices into mid-media garbage, and the client shows the exact
                // pair of failures from the field log (demuxer waiting forever on a garbage "box" of absurd declared
                // size, or RunSegmentParserLoop failure). timing-dependent via the kill/EOF race, hence "worked great, then black screens" across sessions
                if state.generation.load(Ordering::SeqCst) != my_generation {
                    eprintln!("[stream_relay] stale pump from a previous session tried to write after restart - stopping it");
                    break;
                }

                // walk the boxes as they flow past (cheap, header parses and body skips) so join-time trimming has authoritative answers. must happen before total_bytes advances: the walker's absolute offsets are defined by the pre-chunk total
                let abs_base = cache.total_bytes;
                cache.walker.feed(&buf[..n], abs_base);
                cache.total_bytes += n as u64;

                // one shared copy of the chunk: the cache and every viewer hold the same bytes (an Arc clone is a
                // reference count, not a copy)
                let chunk_arc: Arc<[u8]> = Arc::from(&buf[..n]);
                if cache.init_bytes.len() < INIT_SEGMENT_CACHE_CAP {
                    // init_bytes still has room: fill it first
                    let space = INIT_SEGMENT_CACHE_CAP - cache.init_bytes.len();
                    let init_take = space.min(n);
                    cache.init_bytes.extend_from_slice(&buf[..init_take]);

                    if init_take < n {
                        // this chunk straddles the init_bytes/overflow boundary. the remainder goes to overflow
                        let remainder: Arc<[u8]> = Arc::from(&buf[init_take..n]);
                        evict_overflow_if_needed(&mut cache, remainder.len());
                        cache.overflow_byte_count += remainder.len();
                        cache.overflow.push_back(remainder);
                    }
                } else {
                    // init_bytes is full; the whole chunk goes to overflow
                    evict_overflow_if_needed(&mut cache, chunk_arc.len());
                    cache.overflow_byte_count += chunk_arc.len();
                    cache.overflow.push_back(chunk_arc.clone());
                }

                // still holding cache's lock here, deliberately, see the function doc above.
                // errors here just mean there are currently no subscribers (e.g. between a channel switch and the new HTTP request landing), not fatal, the next chunk might have a subscriber by then
                let _ = chunk_tx.send(chunk_arc);
            }
            Err(e) => {
                eprintln!("[stream_relay] stdout read error (stopping pump): {e}");
                break;
            }
        }
    }
}

// evicts the oldest overflow chunks until adding incoming_bytes more wouldn't exceed OVERFLOW_BUFFER_CAP. called while the cache lock is already held, before pushing a new chunk into overflow
fn evict_overflow_if_needed(cache: &mut CachedStream, incoming_bytes: usize) {
    while cache.overflow_byte_count + incoming_bytes > OVERFLOW_BUFFER_CAP {
        match cache.overflow.pop_front() {
            Some(evicted) => {
                cache.overflow_byte_count -= evicted.len();
                // the cache is no longer contiguous from byte 0, see evicted_any's declaration for what this changes about how new connections must be served
                cache.evicted_any = true;
            }
            None => break,
        }
    }
    // past this size a new viewer only gets what starts at the newest fragment (see SNAPSHOT_TAIL_TRIM_THRESHOLD),
    // so what lies before it isn't kept: about 4 MB per stream instead of 16
    let w = &cache.walker;
    let Some(newest) = w.latest_frag_abs.filter(|_| !w.dead && w.latest_init_complete) else { return };
    while cache.overflow_byte_count > SNAPSHOT_TAIL_TRIM_THRESHOLD {
        let start = cache.total_bytes - (cache.overflow_byte_count + incoming_bytes) as u64;
        if cache.overflow.front().is_none_or(|c| start + c.len() as u64 > newest) { break; }
        if let Some(c) = cache.overflow.pop_front() {
            cache.overflow_byte_count -= c.len();
            cache.evicted_any = true;
        }
    }
}

#[cfg(test)]
mod cache_tests {
    use super::*;
    fn b(kind: &[u8; 4], body: usize) -> Vec<u8> {
        let mut v = ((body + 8) as u32).to_be_bytes().to_vec();
        v.extend_from_slice(kind);
        v.resize(body + 8, 7);
        v
    }
    // an hour of stream: the cache stays small, and always still holds the newest fragment from its start
    #[test]
    fn keeps_little_and_always_the_newest_fragment() {
        for (mdat, limit) in [(300_000, 4_500_000), (6_000_000, 13_000_000)] {
            let mut stream = [b(b"ftyp", 16), b(b"moov", 900)].concat();
            for _ in 0..40_000_000 / mdat { stream.extend([b(b"moof", 100), b(b"mdat", mdat)].concat()); }
            let mut c = CachedStream::default();
            for chunk in stream.chunks(64 * 1024) {
                let base = c.total_bytes;
                c.walker.feed(chunk, base);
                c.total_bytes += chunk.len() as u64;
                evict_overflow_if_needed(&mut c, chunk.len());
                c.overflow_byte_count += chunk.len();
                c.overflow.push_back(Arc::from(chunk));
                assert!(c.overflow_byte_count <= limit, "{}", c.overflow_byte_count);
                let start = c.total_bytes - c.overflow_byte_count as u64;
                if let Some(f) = c.walker.latest_frag_abs {
                    assert!(f >= start);
                    let flat = c.overflow.iter().cloned().collect::<Vec<_>>().concat();
                    let at = (f - start) as usize;
                    if flat.len() >= at + 8 { assert_eq!(&flat[at + 4..at + 8], b"moof"); }
                }
            }
            assert!(c.evicted_any);
        }
    }
}

// incremental top-level ISO-BMFF box walker, fed every byte the pump produces (in order, under the
// cache lock). exists to answer the two questions a late joiner needs answered CORRECTLY, not guessed:
//   1. what init segment describes the newest fragments? join-time parsing took the SESSION-HEAD init
//      (bytes 0..) and glued it to the newest cached fragment, but streamlink pipelines restart their
//      output mid-session (Twitch ad transitions do this), emitting a fresh ftyp+moov whose track
//      configuration the old moov doesn't describe. MSE then discards every appended frame for the
//      unknown tracks WITHOUT ERRORING (appendBuffer succeeds, updateend fires, and buffered stays
//      empty forever), precisely the field log that motivated this walker (PiP black screen,
//      "buffered.length is 0" after megabytes of successful appends, main window unaffected because it consumed the mid-stream init in sequence).
//   2. where does the newest fragment start? tracked as an absolute offset while the bytes flow past, instead of pattern-searching 16 MB of cache at join time.
// the walker only parses 16-byte headers and skips box bodies, so its cost is a few comparisons per
// chunk. if it ever desyncs (nonsense size, size-0 "to end of file" box), it marks itself dead and joiners fall back to the full contiguous payload, degraded, never wrong
struct BoxWalker {
    state: WalkState,
    // most recent COMPLETE init segment: ftyp through everything preceding the first moof that follows it. updated wholesale when a mid-stream pipeline restart emits a new ftyp
    latest_init: Vec<u8>,
    latest_init_complete: bool,
    // absolute stream offset of the newest fragment (moof) start
    latest_frag_abs: Option<u64>,
    // in-progress init capture; promoted to latest_init by the next moof
    capture: Option<Vec<u8>>,
    // the stream marks the fragments a player can start at with a styp (ts_remux.rs); those count, the others don't
    marked: bool,
    dead: bool,
}

enum WalkState {
    // accumulating the (8- or 16-byte) header of the box starting at absolute offset header_abs
    Header { header_abs: u64, have: Vec<u8> },
    // inside a box body with remaining bytes left; capturing says whether those bytes belong to an init segment being captured
    Body { remaining: u64, capturing: bool },
}

// init captures larger than this abort (a sane ftyp+moov is a few KB; megabytes means the walker latched onto something that isn't an init segment, or an absurd stream, either way stop hoarding memory)
const INIT_CAPTURE_CAP: usize = 2 * 1024 * 1024;

impl BoxWalker {
    fn new() -> Self {
        BoxWalker {
            state: WalkState::Header { header_abs: 0, have: Vec::new() },
            latest_init: Vec::new(),
            latest_init_complete: false,
            latest_frag_abs: None,
            capture: None,
            marked: false,
            dead: false,
        }
    }

    // feeds the next bytes of the stream; abs_base is the absolute offset of bytes[0]. handles headers straddling chunk boundaries (chunks are arbitrary stdout read sizes, so a 16-byte header split across two chunks is routine)
    fn feed(&mut self, bytes: &[u8], abs_base: u64) {
        if self.dead {
            return;
        }
        let mut i: usize = 0;
        while i < bytes.len() {
            match &mut self.state {
                WalkState::Header { header_abs, have } => {
                    let need = if have.len() >= 8
                        && u32::from_be_bytes([have[0], have[1], have[2], have[3]]) == 1
                    { 16 } else { 8 };
                    let take = (need - have.len()).min(bytes.len() - i);
                    have.extend_from_slice(&bytes[i..i + take]);
                    i += take;
                    // a just-completed 8-byte header may reveal size==1 (64-bit largesize) and need 8 more; loop around
                    let need = if have.len() >= 8
                        && u32::from_be_bytes([have[0], have[1], have[2], have[3]]) == 1
                    { 16 } else { 8 };
                    if have.len() < need {
                        continue; // header still straddling into the next chunk
                    }
                    let box_start = *header_abs;
                    let header = std::mem::take(have);
                    let Some((box_type, size)) = read_box_header(&header, 0) else {
                        eprintln!("[stream_relay] box walker desynced (unparseable header at {box_start}) - late-join trimming disabled for this session");
                        self.dead = true;
                        return;
                    };
                    if size < header.len() as u64 {
                        eprintln!("[stream_relay] box walker desynced (box size {size} at {box_start}) - late-join trimming disabled for this session");
                        self.dead = true;
                        return;
                    }
                    let mut capturing = false;
                    if &box_type == b"ftyp" {
                        // new init segment beginning (session start, or a mid-stream pipeline restart, see the struct doc)
                        self.capture = Some(header.clone());
                        capturing = true;
                    } else if &box_type == b"moof" || &box_type == b"styp" {
                        if let Some(cap) = self.capture.take() {
                            self.latest_init = cap;
                            self.latest_init_complete = true;
                        }
                        self.marked |= &box_type == b"styp";
                        if &box_type == b"styp" || !self.marked {
                            self.latest_frag_abs = Some(box_start);
                        }
                    } else if let Some(cap) = self.capture.as_mut() {
                        cap.extend_from_slice(&header);
                        capturing = true;
                    }
                    self.state = WalkState::Body {
                        remaining: size - header.len() as u64,
                        capturing,
                    };
                }
                WalkState::Body { remaining, capturing } => {
                    let take = usize::try_from(*remaining)
                        .unwrap_or(usize::MAX)
                        .min(bytes.len() - i);
                    if *capturing {
                        if let Some(cap) = self.capture.as_mut() {
                            if cap.len() + take > INIT_CAPTURE_CAP {
                                eprintln!("[stream_relay] init-segment capture exceeded {INIT_CAPTURE_CAP} bytes - aborting capture");
                                self.capture = None;
                            } else {
                                cap.extend_from_slice(&bytes[i..i + take]);
                            }
                        }
                    }
                    *remaining -= take as u64;
                    i += take;
                    if *remaining == 0 {
                        self.state = WalkState::Header {
                            header_abs: abs_base + i as u64,
                            have: Vec::new(),
                        };
                    }
                }
            }
        }
    }
}

// reads a top-level ISO-BMFF box header at offset in bytes. returns (box_type, total_box_size) or None if there isn't a whole, sane header there. handles the 64-bit largesize form (size == 1) since some pipelines emit it for large mdat boxes
fn read_box_header(bytes: &[u8], offset: usize) -> Option<([u8; 4], u64)> {
    let header = bytes.get(offset..offset + 8)?;
    let size32 = u32::from_be_bytes(header[0..4].try_into().ok()?) as u64;
    let box_type: [u8; 4] = header[4..8].try_into().ok()?;
    let size = if size32 == 1 {
        let large = bytes.get(offset + 8..offset + 16)?;
        u64::from_be_bytes(large.try_into().ok()?)
    } else {
        size32
    };
    if size < 8 {
        return None; // size 0 = "to end of file", never valid mid-live-stream
    }
    Some((box_type, size))
}

// top-level box types that can legitimately appear in the fMP4 streams this relay carries (streamlink remux output). anything else at top level means we're not looking at a real box boundary
fn is_known_top_level_box(t: &[u8; 4]) -> bool {
    matches!(
        t,
        b"ftyp" | b"moov" | b"moof" | b"mdat" | b"styp" | b"sidx" | b"free" | b"skip"
            | b"prft" | b"emsg" | b"uuid" | b"mfra" | b"meta"
    )
}

// forward-walks top-level boxes starting at start, returning every (offset, type) found, or None if
// the walk hits anything that isn't a clean, known box chain. the final box may be truncated (its
// declared size runs past the window end, the window's tail is the live edge, mid-box by nature) but
// every header that IS in the window must parse as a known type with sizes linking exactly. this is
// what makes join-time re-derivation safe where BoxWalker's docs call unvalidated pattern-matching
// "actively dangerous": a false 4CC hit inside video payload has no realistic chance of chaining valid known-type headers through megabytes of window, so a chain that validates end-to-end IS a real box boundary
fn validate_box_chain(window: &[u8], start: usize) -> Option<Vec<(usize, [u8; 4])>> {
    let mut boxes: Vec<(usize, [u8; 4])> = Vec::new();
    let mut saw_moof = false;
    let mut off = start;
    while off < window.len() {
        if off + 8 > window.len() {
            break; // trailing partial header, live bytes will complete it
        }
        let (box_type, size) = read_box_header(window, off)?;
        if !is_known_top_level_box(&box_type) {
            return None;
        }
        if &box_type == b"moof" {
            saw_moof = true;
        }
        boxes.push((off, box_type));
        let next = off.checked_add(usize::try_from(size).ok()?)?;
        if next > window.len() {
            break; // truncated final box, expected at the live edge
        }
        off = next;
    }
    if saw_moof { Some(boxes) } else { None }
}

// join-time recovery when the pump's BoxWalker can't answer (desynced, init capture never completed,
// or its offset math diverged from the cache): re-derive a decodable (init, fragment start) directly
// from the cached window. returns (init_found_in_window, serve_offset):
//   - serve_offset is the NEWEST moof of the first validated box chain (the same "latest fragment" semantics the walker path serves).
//   - init is Some only if the window itself contains a complete ftyp..moof init segment (a mid-stream
//     pipeline restart landed in the cache), the freshest possible truth, which the caller must prefer over any session-head init that may no longer describe these fragments
fn derive_join_facts(window: &[u8]) -> Option<(Option<Vec<u8>>, usize)> {
    let mut p = 0usize;
    let chain = loop {
        if p + 8 > window.len() {
            return None;
        }
        let cc = &window[p + 4..p + 8];
        if cc == b"moof" || cc == b"ftyp" || cc == b"styp" {
            if let Some(chain) = validate_box_chain(window, p) {
                break chain; // earliest candidate that validates wins
            }
        }
        p += 1;
    };
    // newest complete init inside the window: the last ftyp that has a moof after it (the moof both terminates the init capture and proves the fragment sequence started)
    let mut init_range: Option<(usize, usize)> = None;
    for (idx, (off, t)) in chain.iter().enumerate() {
        if t == b"ftyp" {
            let rest = &chain[idx + 1..];
            if let Some(pos) = rest.iter().position(|(_, tt)| tt == b"moof" || tt == b"styp") {
                // only a moov-bearing init can configure a decoder; a ftyp..moof span without one isn't an init segment
                if rest[..pos].iter().any(|(_, tt)| tt == b"moov") {
                    init_range = Some((*off, rest[pos].0));
                }
            }
        }
    }
    // the newest fragment a player can start at (see BoxWalker's marked)
    let last_moof = chain.iter().rev().find(|(_, t)| t == b"styp").or_else(|| chain.iter().rev().find(|(_, t)| t == b"moof"))?.0;
    Some(match init_range {
        // fragments after an in-window init must be served under THAT init; last_moof is >= the init's first moof by construction, .max() is belt-and-braces
        Some((fs, fe)) => (Some(window[fs..fe].to_vec()), last_moof.max(fe)),
        None => (None, last_moof),
    })
}

// extracts the session-head init segment (ftyp through everything before the first fragment) from the init_bytes tier. used as the last-resort init source when neither the window nor the walker has a fresher one. None if the head doesn't start at ftyp or the init runs past what the tier cached (both mean it can't be trusted)
fn extract_init_from_session_head(head: &[u8]) -> Option<Vec<u8>> {
    if head.len() < 8 || &head[4..8] != b"ftyp" {
        return None;
    }
    let mut saw_moov = false;
    let mut off = 0usize;
    while off + 8 <= head.len() {
        let (box_type, size) = read_box_header(head, off)?;
        if &box_type == b"moof" || &box_type == b"styp" {
            // first fragment reached, everything before it is the init, but only a moov-bearing init can configure a decoder
            return if saw_moov && off > 0 { Some(head[..off].to_vec()) } else { None };
        }
        if !is_known_top_level_box(&box_type) {
            return None;
        }
        if &box_type == b"moov" {
            saw_moov = true;
        }
        let next = off.checked_add(usize::try_from(size).ok()?)?;
        if next > head.len() {
            // this box is cut by the tier cap. the COMPLETE boxes before it are all init boxes (no moof seen yet), a valid init if moov is among them
            return if saw_moov && off > 0 { Some(head[..off].to_vec()) } else { None };
        }
        off = next;
    }
    // ran out of the head exactly at a box boundary (or with a partial trailing header) without meeting a fragment: same reasoning
    if saw_moov && off > 0 { Some(head[..off].to_vec()) } else { None }
}

// how long to wait for streamlink to either produce its first byte or exit on its own, before giving up with a timeout error. generous enough for a normal "resolve playback token + start receiving the live edge" startup (a few seconds in practice), without leaving the frontend's Watch button looking stuck for an unreasonable length of time if something is genuinely stuck rather than just slow
const STARTUP_TIMEOUT_SECONDS: u64 = 15;

// races reading the first chunk of stdout against child exiting on its own, with an overall timeout,
// this turns a streamlink failure that happens AFTER start_relay would otherwise have returned success
// (wrong quality, channel went offline between the Helix check and here, any other plugin-side error)
// into a real error message instead of a relay URL that silently never produces bytes. on success,
// returns the first chunk read (which the caller must not drop, it has to be the first thing fed to the broadcast channel/init cache) along with the still-open stdout handle to keep reading from
async fn wait_for_first_chunk_or_exit(
    child: &mut Child,
    mut stdout: tokio::process::ChildStdout,
    mut stderr: tokio::process::ChildStderr,
) -> Result<(Vec<u8>, tokio::process::ChildStdout), String> {
    let mut buf = vec![0u8; 64 * 1024];
    let timeout_sleep = tokio::time::sleep(std::time::Duration::from_secs(STARTUP_TIMEOUT_SECONDS));

    let select_result: Result<Vec<u8>, String> = tokio::select! {
        read_result = stdout.read(&mut buf) => {
            match read_result {
                Ok(0) => Err("pipeline closed its output without producing any data".to_string()),
                Ok(n) => Ok(buf[..n].to_vec()),
                Err(e) => Err(format!("Failed to read pipeline output: {e}")),
            }
        }
        wait_result = child.wait() => {
            // the process exited before ever producing output, whatever it printed to stderr is almost certainly the actual reason (e.g. "No playable streams found on this URL", "Unable to open URL", an invalid-quality message)
            let mut stderr_output = String::new();
            let _ = stderr.read_to_string(&mut stderr_output).await;
            let status_desc = match wait_result {
                Ok(status) => format!("exited with {status}"),
                Err(e) => format!("wait() failed: {e}"),
            };
            if stderr_output.trim().is_empty() {
                Err(format!("pipeline (ffmpeg) {status_desc} before producing any output"))
            } else {
                Err(format!("pipeline (ffmpeg) {status_desc}: {}", stderr_output.trim()))
            }
        }
        _ = timeout_sleep => {
            Err(format!(
                "Timed out after {STARTUP_TIMEOUT_SECONDS}s waiting for the stream pipeline to start producing output"
            ))
        }
    };

    match select_result {
        Ok(first_chunk) => Ok((first_chunk, stdout)),
        Err(e) => Err(e),
    }
}

// a pipeline that is producing: its first bytes (already read, never to be dropped), the rest of its fMP4
// output, and the processes behind it
type ReadyPipeline = (Vec<u8>, VideoBytes, Vec<Stage>);

// spawns streamlink (+ ffmpeg when needed) and waits for the first fMP4 bytes. used for every live start and
// for preloading
// streamlink failing because a connection to Twitch dropped on the way, not because the stream can't play:
// a TLS connection cut mid-handshake (seen on a VPN, 12-04-26: "SSLEOFError ... UNEXPECTED_EOF_WHILE_READING"
// fetching gql.twitch.tv), a reset, a DNS hiccup. trying again a moment later almost always works (F5 did).
// offline channels ("No playable streams found"), a bad quality or a missing tool never match, and neither does
// our own 15 s startup timeout, so those still fail right away
fn transient_network_error(msg: &str) -> bool {
    const SIGNS: &[&str] = &[
        "SSLError", "SSLEOFError", "UNEXPECTED_EOF", "Max retries exceeded", "ConnectionError",
        "Connection reset", "Connection aborted", "ConnectionResetError", "RemoteDisconnected",
        "Read timed out", "connect timeout", "Temporary failure in name resolution", "getaddrinfo failed",
        "NameResolutionError",
    ];
    SIGNS.iter().any(|s| msg.contains(s))
}

// launch_pipeline, tried up to 3 times when the failure is a dropped connection (transient_network_error).
// still_wanted is checked before each retry, so a stream the viewer has already switched away from isn't
// relaunched
async fn launch_pipeline_retrying(
    target_url: &str,
    quality: &str,
    extra_args: &[String],
    still_wanted: impl Fn() -> bool,
) -> Result<ReadyPipeline, String> {
    const RETRY_DELAYS_MS: [u64; 2] = [600, 1500];
    let mut attempt = 0;
    loop {
        match launch_pipeline(target_url, quality, extra_args).await {
            Err(e) if attempt < RETRY_DELAYS_MS.len() && transient_network_error(&e) => {
                eprintln!("[stream_relay] connection to Twitch dropped starting {target_url}, retrying ({}): {e}", attempt + 1);
                tokio::time::sleep(std::time::Duration::from_millis(RETRY_DELAYS_MS[attempt])).await;
                attempt += 1;
                if !still_wanted() {
                    return Err(e);
                }
            }
            // still dropping after the retries: say so plainly, with streamlink's own words after
            Err(e) if transient_network_error(&e) => {
                return Err(format!(
                    "The connection to Twitch kept dropping. Try again in a moment; on a VPN, another server may help. ({e})"
                ))
            }
            r => return r,
        }
    }
}

async fn launch_pipeline(target_url: &str, quality: &str, extra_args: &[String]) -> Result<ReadyPipeline, String> {
    let pipeline = spawn_pipeline(target_url, quality, extra_args)
        .await
        // a missing tool already says what to do (launch_error); anything else keeps the context
        .map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { e.to_string() } else { format!("Failed to launch stream pipeline: {e}") })?;
    match pipeline {
        PipelineResult::Passthrough { first_chunk, rest, source } => {
            Ok((first_chunk, rest, vec![source]))
        }
        PipelineResult::Remuxed { first_chunk, rest, source, remuxer } => {
            Ok((first_chunk, rest, vec![Stage::Loader(remuxer), source]))
        }
        PipelineResult::FfmpegMediated { mut ff_child, ff_stdout, ff_stderr, source } => {
            match wait_for_first_chunk_or_exit(&mut ff_child, ff_stdout, ff_stderr).await {
                Ok((first_chunk, rest_stdout)) => {
                    let stream: Box<dyn AsyncRead + Unpin + Send + 'static> = Box::new(rest_stdout);
                    Ok((first_chunk, stream, vec![Stage::Process(ff_child), source]))
                }
                Err(e) => {
                    let _ = ff_child.kill().await;
                    Err(e)
                }
            }
        }
    }
}

// starts (or restarts) the relay for target_url, returning the local HTTP URL the frontend should
// point its <video>/MSE feeder at. idempotent with respect to the HTTP server: the first call binds a
// fresh ephemeral port and spawns the accept-loop task; subsequent calls (channel switches) reuse that
// same port/server and just swap which streamlink process + broadcast channel is currently "live", bumping generation so old connections know to stop.
// ready: a pipeline that's already producing (a preloaded favorite, see take_warm), so there's nothing to
// launch and the handover happens right away; None launches one
async fn start_relay_with(
    state: Arc<StreamRelayState>,
    target_url: String,
    quality: String,
    extra_args: Vec<String>,
    ready: Option<ReadyPipeline>,
    // a quality switch on the channel already playing: if the new pipeline can't start, the one playing is
    // left alone (the frontend keeps it and says the switch failed) instead of being killed with nothing to
    // replace it
    keep_current_on_fail: bool,
) -> Result<String, String> {
    // claim a ticket the instant we're called, BEFORE contending for the lock. if another start_relay is claimed after this, our ticket is no longer the newest and we're stale, checked after spawning below
    let my_ticket = state.start_requests.fetch_add(1, Ordering::SeqCst) + 1;

    // serialize the whole stop+spawn+store critical section. without this, two rapid channel switches interleave: an older call's stop_current_stream can run after a newer call already stored its pipeline, killing the newer relay, whose client then hits EOF, reports "relay stream ended", and the frontend fails over to Kick. (the "switch fast, last stream fails over" bug.)
    let _start_guard = state.start_lock.lock().await;

    // if a newer start_relay claimed a ticket while we waited for the lock, don't bother spawning, the newer one owns the session
    if state.start_requests.load(Ordering::SeqCst) != my_ticket {
        return Err("superseded by a newer stream start".to_string());
    }

    // the PREVIOUS stream keeps playing while the new one starts up (streamlink launch, playlist fetch,
    // remux, first chunk: a few seconds). it used to be killed right here, before spawning, which left the
    // viewer frozen or silent for that whole startup on every quality switch / channel change. now it's
    // stopped at the handover below (or on any failure, so a failed switch can't leave it playing)
    // resolve the pipeline into (first_chunk, fmp4_stream, children). for native fMP4 (Passthrough), the probe bytes are already the first chunk and we skip the wait step. for MPEG-TS (FfmpegMediated), we race a read of ffmpeg's stdout against ffmpeg exiting to detect startup failures early (launch_pipeline)
    let preloaded = ready.is_some();
    let (mut first_chunk, mut fmp4_stream, mut pipeline_children) = match ready {
        Some(p) => p,
        None => match launch_pipeline_retrying(&target_url, &quality, &extra_args, || {
            state.start_requests.load(Ordering::SeqCst) == my_ticket
        })
        .await
        {
            Ok(p) => p,
            Err(e) => {
                // failed switch to another channel: don't leave the old one playing. a failed quality switch keeps it
                if !keep_current_on_fail {
                    stop_current_stream(&state).await;
                }
                return Err(e);
            }
        },
    };

    // Audio-only: bank ~2s of audio before the handover. the handover used to happen at the very first chunk,
    // and audio arrives slowly (~20 KB/s, in ~2s bursts), so the player got too little to start on and sat in
    // silence waiting for more. the previous stream keeps playing while this banks, so the listener hears no
    // gap, and the player can start the moment it attaches. bounded by a deadline so a trickle can't hang the
    // switch; the banked bytes stay contiguous with what the pump reads next (it resumes after them)
    if quality == "audio_only" && !preloaded {
        const AUDIO_PREROLL_BYTES: usize = 40 * 1024; // ~2s at Twitch's ~160 kbps audio_only
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(4);
        let mut buf = vec![0u8; 16 * 1024];
        while first_chunk.len() < AUDIO_PREROLL_BYTES {
            match tokio::time::timeout_at(deadline, fmp4_stream.read(&mut buf)).await {
                Ok(Ok(n)) if n > 0 => first_chunk.extend_from_slice(&buf[..n]),
                _ => break, // deadline, EOF, or read error: hand over with what we have (EOF/errors surface via the pump as usual)
            }
        }
    }

    // spawning took real time (streamlink launch + first-chunk wait). if a newer start_relay claimed its ticket meanwhile, WE are stale: storing our children/chunk_tx now would make us the "current" relay over the newer one, and our later stop_current_stream (or the newer call's) would then kill whichever pipeline the user actually wants. kill our own just-spawned processes and abort instead. (kill_on_drop would reap them anyway, but do it explicitly and promptly.)
    if state.start_requests.load(Ordering::SeqCst) != my_ticket {
        for stage in pipeline_children.drain(..) {
            stage.stop().await;
        }
        return Err("superseded by a newer stream start".to_string());
    }

    // handover: the new pipeline is producing, so stop the previous one now (it only knows the children
    // still registered in state, i.e. the old ones; ours aren't stored until just below)
    stop_current_stream(&state).await;

    let (chunk_tx, _initial_rx) = broadcast::channel(CHUNK_BUFFER_CAPACITY);

    {
        let mut guard = state.children.lock().await;
        *guard = pipeline_children;
    }
    {
        let mut guard = state.chunk_tx.lock().await;
        *guard = Some(chunk_tx.clone());
    }
    {
        // fresh stream, fresh cache, clear both tiers and seed init_bytes with the first chunk we already read above (see pump_stdout_to_broadcast's call below, which resumes reading AFTER this chunk, it must not be read twice, and must not be dropped, since it very likely contains the fMP4 init segment)
        let mut cache = state.cache.lock().await;
        cache.init_bytes.clear();
        cache.init_bytes.extend_from_slice(&first_chunk);
        cache.overflow.clear();
        cache.overflow_byte_count = 0;
        // fresh session, fresh contiguity, see evicted_any's declaration
        cache.evicted_any = false;
        cache.total_bytes = first_chunk.len() as u64;
        cache.walker = BoxWalker::new();
        cache.walker.feed(&first_chunk, 0);
        // bump the generation BEFORE releasing the cache lock. the old pump checks the generation under this
        // same lock, so with the bump inside it there's no window where an old pump sees the reset cache but
        // the old generation and appends a stale chunk into the new session (the "worked great, then black
        // screens" corruption). that window used to exist but was mostly harmless because the old stream had
        // been killed well before; now it keeps playing until the handover, so it must be closed
        state.generation.fetch_add(1, Ordering::SeqCst);
    }
    // the first chunk's bytes need a subscriber-visible path too, same as every later chunk gets via pump_stdout_to_broadcast, sending it here (before any HTTP connection could possibly have subscribed) is fine precisely because handle_connection's snapshot-then-subscribe sequence reads init_cache under the same lock this chunk was just written under, so it'll see this chunk in its snapshot regardless of subscribing before or after this send
    let _ = chunk_tx.send(Arc::from(first_chunk.as_slice()));

    // generation captured synchronously AFTER this session's bump, so the guard inside the pump is exact even if the task's first poll is delayed
    let pump_generation = state.generation.load(Ordering::SeqCst);
    tauri::async_runtime::spawn(pump_stdout_to_broadcast(fmp4_stream, chunk_tx, state.clone(), pump_generation));

    // first call: bind the HTTP server and start accepting connections. reading port with a SeqCst load/compare-exchange-style check avoids binding a second listener if this is somehow called twice concurrently before the first bind finishes
    ensure_listener_running(&state).await?;

    let port = state.port.load(Ordering::SeqCst);
    Ok(format!("http://127.0.0.1:{port}/stream?k={}", proxy_key()))
}

// binds the hls-proxy / relay HTTP listener if it isn't already running (i.e. if state.port is still 0). called from both start_relay (live streams) and get_vod_m3u8_url (VODs), without this, watching a VOD on a fresh launch where no live stream was ever started leaves port=0 and makes the proxy URL unusable (black screen)
async fn ensure_listener_running(state: &Arc<StreamRelayState>) -> Result<(), String> {
    if state.port.load(Ordering::SeqCst) == 0 {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Failed to bind local relay server: {e}"))?;
        let bound_port = listener
            .local_addr()
            .map_err(|e| e.to_string())?
            .port();
        state.port.store(bound_port, Ordering::SeqCst);

        let accept_state = state.clone();
        tauri::async_runtime::spawn(async move {
            run_accept_loop(listener, accept_state).await;
        });
    }
    Ok(())
}

// accepts incoming connections forever, spawning a handler task for each. runs for the lifetime of the app once started, see start_relay's "first call binds, later calls reuse" comment for why this only starts once despite start_relay running on every channel switch

// HLS proxy: fetches Twitch CDN URLs with CORS headers so HLS.js can work

// percent-encodes a string for use as a URL query-parameter value
pub(crate) fn pct_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9'
            | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => {
                out.push('%');
                out.push(char::from_digit((b >> 4) as u32, 16).unwrap().to_ascii_uppercase());
                out.push(char::from_digit((b & 0xf) as u32, 16).unwrap().to_ascii_uppercase());
            }
        }
    }
    out
}

// A secret that every URL of the local server carries (?k=...), generated once per run.
//
// The server listens on 127.0.0.1 only, but that doesn't keep web pages out: any page open in a browser on
// this computer can send requests to 127.0.0.1 as well. /hls-proxy fetches whatever URL it is handed (it has
// to stay host-agnostic for Kick and the CDNs) and answers with Access-Control-Allow-Origin: *, so without a
// secret a page could find the port and read things only this computer can reach (a router's pages, other
// local services) through it. Only URLs this app built carry the key; anything else gets a 403.
fn proxy_key() -> &'static str {
    static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    KEY.get_or_init(|| uuid::Uuid::new_v4().simple().to_string())
}

// "http://127.0.0.1:PORT/<route>?k=KEY&url=<upstream, encoded>"
fn proxy_url(proxy_base: &str, route: &str, upstream: &str) -> String {
    format!("{proxy_base}/{route}?k={}&url={}", proxy_key(), pct_encode(upstream))
}

// does this request path ("/route?a=b&k=...") carry the key
fn has_proxy_key(path: &str) -> bool {
    path.split_once('?')
        .map(|(_, query)| query.split('&').any(|p| p.strip_prefix("k=") == Some(proxy_key())))
        .unwrap_or(false)
}

// decodes a percent-encoded query-parameter value
fn pct_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    // collected as bytes and read as UTF-8 at the end: pushing each decoded byte as its own char mangled any
    // non-ASCII character (every UTF-8 byte became a separate Latin-1 letter)
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h = char::from(bytes[i + 1]).to_digit(16);
            let l = char::from(bytes[i + 2]).to_digit(16);
            if let (Some(h), Some(l)) = (h, l) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

// returns everything up to and including the last '/' of a URL (the base directory), used to resolve relative segment paths in an M3U8 playlist
fn m3u8_base(url: &str) -> &str {
    url.rfind('/').map(|i| &url[..=i]).unwrap_or(url)
}

// rewrites every URI in an M3U8 playlist to go through the local proxy. handles bare segment lines
// (relative or absolute paths) and #EXT-X-MAP:URI="..." init-segment attributes
// the URIs inside point back at the same `route` (/hls-proxy or /hls-preview). on the "hls-preview" route (live hover previews,
// whose playlist comes straight from Twitch rather than through streamlink) Twitch's stitched-ad segments
// are dropped too, the job --twitch-disable-ads does for the other paths
// "hls-live" (the phone's live player with Low latency on) is "hls-preview" that also plays Twitch's
// prefetched segments, see prefetch_as_segments
fn rewrite_m3u8_route(content: &str, base_url: &str, proxy_base: &str, route: &str) -> String {
    if route == "hls-live" {
        let filtered = strip_twitch_ad_segments(&prefetch_as_segments(content));
        return rewrite_m3u8_lines(&filtered, base_url, proxy_base, route);
    }
    if route == "hls-preview" || route == "hls-tile" {
        let filtered = strip_twitch_ad_segments(content);
        // a MultiView tile stays on for hours: when an ad break fills the whole playlist it plays the break, as it
        // did through streamlink's URL, instead of being left with nothing to load
        if route == "hls-tile" && content.contains("#EXTINF") && !filtered.contains("#EXTINF") {
            return rewrite_m3u8_lines(content, base_url, proxy_base, route);
        }
        return rewrite_m3u8_lines(&filtered, base_url, proxy_base, route);
    }
    rewrite_m3u8_lines(content, base_url, proxy_base, route)
}

fn rewrite_m3u8_lines(content: &str, base_url: &str, proxy_base: &str, route: &str) -> String {
    let mut out = String::with_capacity(content.len() * 2);
    for line in content.lines() {
        let t = line.trim();
        if t.is_empty() {
            out.push('\n');
        } else if !t.starts_with('#') {
            // media segment (relative or absolute URL)
            let abs = if t.starts_with("http") {
                t.to_owned()
            } else {
                format!("{base_url}{t}")
            };
            out.push_str(&proxy_url(proxy_base, route, &abs));
            out.push('\n');
        } else if t.starts_with("#EXT-X-MAP:") {
            // init-segment reference, rewrite URI="..." inside the tag
            out.push_str(&rewrite_tag_uri_route(t, base_url, proxy_base, route));
            out.push('\n');
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

// Twitch's low-latency playlists (usher's fast_bread) end with the next segment or two as
// #EXT-X-TWITCH-PREFETCH:<url>, listed before they're finished; fetching one gets it as it's being made.
// streamlink's --twitch-low-latency plays them as ordinary segments, which is what puts playback seconds
// closer to live, and this does the same for hls.js: each becomes a segment as long as the last listed one,
// titled "live". Not during an ad break: when the last segment is an ad, the prefetched ones are too, and
// they're left out (strip_twitch_ad_segments drops the listed ad segments)
fn prefetch_as_segments(content: &str) -> String {
    if !content.contains("#EXT-X-TWITCH-PREFETCH:") {
        return content.to_owned();
    }
    let mut out = String::with_capacity(content.len() + 128);
    let mut last_dur = String::from("2.000");
    let mut last_live = true;
    for l in content.lines() {
        let t = l.trim();
        if let Some(rest) = t.strip_prefix("#EXTINF:") {
            let (dur, title) = rest.split_once(',').unwrap_or((rest, ""));
            if !dur.trim().is_empty() {
                last_dur = dur.trim().to_string();
            }
            let title = title.trim();
            last_live = title.is_empty() || title.eq_ignore_ascii_case("live");
        } else if let Some(url) = t.strip_prefix("#EXT-X-TWITCH-PREFETCH:") {
            let url = url.trim();
            if last_live && !url.is_empty() {
                out.push_str(&format!("#EXTINF:{last_dur},live\n{url}\n"));
            }
            continue;
        }
        out.push_str(l);
        out.push('\n');
    }
    out
}

// drops Twitch's stitched ad segments from a live media playlist (a master playlist passes through
// unchanged). Twitch titles a live segment "live" on its #EXTINF line and an ad segment something else
// ("Amazon", "...stitched-ad..."), the same signal streamlink keys on. a segment's own tags (#EXTINF,
// #EXT-X-PROGRAM-DATE-TIME, #EXT-X-BYTERANGE) go with it. ads come in one contiguous block (a pre-roll or
// a break), so #EXT-X-MEDIA-SEQUENCE is moved past ads dropped from the front, keeping the remaining
// segments' sequence numbers right, and a discontinuity marks a gap left in the middle
fn strip_twitch_ad_segments(content: &str) -> String {
    if !content.contains("#EXTINF") {
        return content.to_owned();
    }
    let lines: Vec<&str> = content.lines().collect();
    // first pass: which segments are ads, in order
    let mut is_ad: Vec<bool> = Vec::new();
    let mut pending_title: Option<String> = None;
    for l in &lines {
        let t = l.trim();
        if let Some(rest) = t.strip_prefix("#EXTINF:") {
            pending_title = Some(rest.split_once(',').map(|(_, title)| title.trim().to_string()).unwrap_or_default());
        } else if !t.is_empty() && !t.starts_with('#') {
            let title = pending_title.take().unwrap_or_default();
            is_ad.push(!title.is_empty() && !title.eq_ignore_ascii_case("live"));
        }
    }
    if !is_ad.iter().any(|&a| a) {
        return content.to_owned();
    }
    let leading_ads = is_ad.iter().take_while(|&&a| a).count() as u64;

    let mut out = String::with_capacity(content.len());
    let mut seg_tags: Vec<&str> = Vec::new(); // the current segment's own tags, held until its URI decides
    let mut idx = 0usize;
    let mut dropped_since_kept = false;
    let mut kept_any = false;
    for l in &lines {
        let t = l.trim();
        if let Some(seq) = t.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            match seq.trim().parse::<u64>() {
                Ok(n) => out.push_str(&format!("#EXT-X-MEDIA-SEQUENCE:{}\n", n + leading_ads)),
                Err(_) => { out.push_str(l); out.push('\n'); }
            }
        } else if t.starts_with("#EXTINF:") || t.starts_with("#EXT-X-PROGRAM-DATE-TIME:") || t.starts_with("#EXT-X-BYTERANGE:") {
            seg_tags.push(l);
        } else if !t.is_empty() && !t.starts_with('#') {
            let ad = is_ad.get(idx).copied().unwrap_or(false);
            idx += 1;
            if ad {
                seg_tags.clear();
                if kept_any { dropped_since_kept = true; }
                continue;
            }
            if dropped_since_kept {
                out.push_str("#EXT-X-DISCONTINUITY\n");
                dropped_since_kept = false;
            }
            for tag in seg_tags.drain(..) { out.push_str(tag); out.push('\n'); }
            out.push_str(l);
            out.push('\n');
            kept_any = true;
        } else {
            out.push_str(l);
            out.push('\n');
        }
    }
    out
}

// rewrites the URI="..." attribute inside an HLS tag line (e.g. EXT-X-MAP)
fn rewrite_tag_uri_route(tag: &str, base_url: &str, proxy_base: &str, route: &str) -> String {
    const MARK: &str = "URI=\"";
    if let Some(s) = tag.find(MARK) {
        let uri_start = s + MARK.len();
        if let Some(uri_len) = tag[uri_start..].find('"') {
            let uri = &tag[uri_start..uri_start + uri_len];
            let abs = if uri.starts_with("http") {
                uri.to_owned()
            } else {
                format!("{base_url}{uri}")
            };
            let proxied = proxy_url(proxy_base, route, &abs);
            return format!(
                "{}URI=\"{}\"{}",
                &tag[..s],
                proxied,
                &tag[uri_start + uri_len + 1..]
            );
        }
    }
    tag.to_owned()
}

// max attempts for the upstream CDN fetch below, and the backoff between them. targets a real,
// observed failure: some VOD/segment CDN edges intermittently fail to connect (DNS hiccup, a slow/flaky
// edge, connection reset), reqwest's send() returns Err outright then, categorically different from the
// CDN actually responding with an error status (e.g. a real 403). a connection-level failure is exactly
// what manifests in the browser as a bare CORS rejection with no HTTP status to show, because the old
// error path returned a response with no Access-Control-Allow-Origin header at all (the one below now
// always includes it, see handle_hls_proxy), and it's exactly the kind of thing a quick retry fixes,
// matching the reported "switching to a different VOD and back made it start working" behavior. a genuine non-2xx response (the CDN actually answering 403) is NOT retried, that would just slow down a real error; only the connection failing to complete is
const HLS_PROXY_MAX_ATTEMPTS: u32 = 3;
const HLS_PROXY_RETRY_DELAY_MS: u64 = 250;
// generous but bounded, VOD manifest/segment fetches complete well under this on any working connection; a request hung this long is failing, not just slow, and should free the attempt for a retry rather than leave the browser's own (unpredictable, often much longer) XHR timeout as the only thing that ever gives up
const HLS_PROXY_TIMEOUT_SECS: u64 = 15;

// handles a GET /hls-proxy?url=ENCODED_URL request. fetches the target from Twitch's CDN and returns it with Access-Control-Allow-Origin: *. for M3U8 playlists, all segment/map URIs are rewritten through this proxy so subsequent HLS.js segment fetches also go through localhost
async fn handle_hls_proxy(
    socket: &mut tokio::net::TcpStream,
    state: &Arc<StreamRelayState>,
    path: &str,
) -> std::io::Result<()> {
    // /hls-preview is /hls-proxy plus ad-segment filtering (live hover previews), see rewrite_m3u8_route
    // (/hls-tile: the same for MultiView's tiles)
    let route = if path.starts_with("/hls-preview") {
        "hls-preview"
    } else if path.starts_with("/hls-live") {
        "hls-live"
    } else if path.starts_with("/hls-tile") {
        "hls-tile"
    } else {
        "hls-proxy"
    };
    // extract ?url= query parameter
    let raw_url = path.split('?').nth(1)
        .and_then(|q| q.split('&').find(|p| p.starts_with("url=")))
        .map(|p| pct_decode(&p[4..]))
        .unwrap_or_default();

    if raw_url.is_empty() || !upstream_allowed(&raw_url) {
        // every error response below includes the CORS header, even this one, a 400 with no Access-Control-Allow-Origin would surface in the browser as a CORS violation, masking what's actually a 400, the same confusing symptom this function's error paths had for every other status before this
        let resp = b"HTTP/1.1 400 Bad Request\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n";
        socket.write_all(resp).await?;
        return Ok(());
    }
    // what the log lines print: the address without its query, which can hold a signed playback token
    let log_url = raw_url.split('?').next().unwrap_or("").to_string();

    let port = state.port.load(Ordering::Relaxed);
    let proxy_base = format!("http://127.0.0.1:{port}");

    let client = match hls_client()
    {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[hls-proxy] failed to build HTTP client: {e}");
            let resp = b"HTTP/1.1 500 Internal Server Error\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n";
            socket.write_all(resp).await?;
            return Ok(());
        }
    };

    let mut last_err: Option<reqwest::Error> = None;
    let mut response = None;
    for attempt in 1..=HLS_PROXY_MAX_ATTEMPTS {
        let fetch = client
            .get(&raw_url)
            // pass headers that Twitch's CDN expects from a browser player
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
            .header("Origin", "https://player.twitch.tv")
            .header("Referer", "https://player.twitch.tv/")
            .send()
            .await;

        match fetch {
            Ok(r) => {
                response = Some(r);
                break;
            }
            Err(e) => {
                let e = e.without_url();
                eprintln!(
                    "[hls-proxy] fetch attempt {attempt}/{HLS_PROXY_MAX_ATTEMPTS} \
                     failed for {log_url}: {e}"
                );
                last_err = Some(e);
                if attempt < HLS_PROXY_MAX_ATTEMPTS {
                    tokio::time::sleep(std::time::Duration::from_millis(
                        HLS_PROXY_RETRY_DELAY_MS,
                    ))
                    .await;
                }
            }
        }
    }

    let response = match response {
        Some(r) => r,
        None => {
            eprintln!(
                "[hls-proxy] all {HLS_PROXY_MAX_ATTEMPTS} attempts failed for {log_url}: \
                 {}",
                last_err.map(|e| e.to_string()).unwrap_or_default()
            );
            let resp = b"HTTP/1.1 502 Bad Gateway\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n";
            socket.write_all(resp).await?;
            return Ok(());
        }
    };

    // the CDN responded, but not successfully (e.g. a real 403/404), NOT retried (see HLS_PROXY_MAX_ATTEMPTS), but a meaningfully different failure than the connection-level one above, so it gets its own status passed through rather than flattened into a generic 502, lets the browser console show the real status instead of every failure looking identical
    if !response.status().is_success() {
        let status = response.status();
        eprintln!("[hls-proxy] upstream returned {status} for {log_url}");
        let resp = format!(
            "HTTP/1.1 {} {}\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n",
            status.as_u16(),
            status.canonical_reason().unwrap_or("Error"),
        );
        socket.write_all(resp.as_bytes()).await?;
        return Ok(());
    }

    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_owned();

    let is_playlist = raw_url.contains(".m3u8")
        || content_type.contains("mpegURL")
        || content_type.contains("m3u8");

    // a segment (video bytes) is passed through as it arrives, so the player starts on the first bytes
    // instead of waiting for the whole segment to download here first (which added a full segment's
    // download time to every VOD/Kick/preview fetch and every seek). playlists are small and need
    // rewriting, so they're still read whole below
    if !is_playlist {
        return stream_segment(socket, response).await;
    }

    let body_bytes = match response.bytes().await {
        Ok(b) => b,
        Err(e) => {
            eprintln!("[hls-proxy] body error: {}", e.without_url());
            let resp = b"HTTP/1.1 502 Bad Gateway\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n";
            socket.write_all(resp).await?;
            return Ok(());
        }
    };

    // a playlist (segments returned above): every URI inside is pointed back through this proxy
    let text = String::from_utf8_lossy(&body_bytes);
    let rewritten = rewrite_m3u8_route(&text, m3u8_base(&raw_url), &proxy_base, route);
    let (out_type, out_body): (&str, Vec<u8>) = ("application/x-mpegURL; charset=utf-8", rewritten.into_bytes());

    // no-store: without it the webview writes every response to its disk cache (Chromium caches a response
    // that has no caching headers at all), and nothing here is ever read back from there: playlists change
    // every few seconds and a segment is fetched once. watching through this proxy (VODs, Kick, clips) wrote
    // the whole video to disk as it played, a few GB an hour, pushing the images worth caching out
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {out_type}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        out_body.len()
    );
    socket.write_all(header.as_bytes()).await?;
    socket.write_all(&out_body).await?;
    Ok(())
}

// sends one upstream segment response on to the player chunk by chunk. with a known length the header
// carries it; without one the body simply ends when the connection closes (HTTP/1.1 allows that with
// Connection: close), so the player can never mistake a cut-off segment for a whole one: a short body
// with a Content-Length is an error to it, and an upstream failure mid-way just closes the socket
async fn stream_segment(
    socket: &mut tokio::net::TcpStream,
    response: reqwest::Response,
) -> std::io::Result<()> {
    use futures_util::StreamExt;
    let length = response
        .content_length()
        .map(|n| format!("Content-Length: {n}\r\n"))
        .unwrap_or_default();
    // same no-store reasoning as the playlist path below
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\n{length}Connection: close\r\n\r\n"
    );
    socket.write_all(header.as_bytes()).await?;
    let mut body = response.bytes_stream();
    while let Some(chunk) = body.next().await {
        match chunk {
            Ok(bytes) => socket.write_all(&bytes).await?,
            Err(e) => {
                eprintln!("[hls-proxy] segment body error: {}", e.without_url());
                break; // closing the socket ends the response; with Content-Length the player sees it short
            }
        }
    }
    socket.flush().await
}

// Streams a Twitch clip MP4 to the in-app clip player. Unlike /hls-proxy (which buffers whole, small HLS
// segments), clips can be tens of MB: this passes the body through as it arrives (no total timeout) and
// forwards the player's Range header, so playback starts right away and seeking works. It also sends the
// Twitch-player Origin/Referer the clip CDN expects (the webview's own origin can be refused), and serving
// from 127.0.0.1 keeps it within the CSP's media-src. Only https Twitch CDN hosts at public addresses are fetched
async fn handle_clip_proxy(
    socket: &mut tokio::net::TcpStream,
    path: &str,
    req_str: &str,
) -> std::io::Result<()> {
    use futures_util::StreamExt;
    let raw_url = path.split('?').nth(1)
        .and_then(|q| q.split('&').find(|p| p.starts_with("url=")))
        .map(|p| pct_decode(&p[4..]))
        .unwrap_or_default();
    let host_ok = upstream_allowed(&raw_url) && reqwest::Url::parse(&raw_url).ok()
        .filter(|u| u.scheme() == "https")
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .map(|h| ["twitchcdn.net", "twitch.tv", "ttvnw.net", "cloudfront.net"]
            .iter().any(|d| h == *d || h.ends_with(&format!(".{d}"))))
        .unwrap_or(false);
    if !host_ok {
        socket.write_all(b"HTTP/1.1 400 Bad Request\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n").await?;
        return Ok(());
    }
    // the player's Range header (seeking / resumed loads), forwarded as-is
    let range = req_str.lines()
        .find(|l| l.to_ascii_lowercase().starts_with("range:"))
        .map(|l| l[6..].trim().to_string());

    let client = match clip_client()
    {
        Ok(c) => c,
        Err(_) => {
            socket.write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n").await?;
            return Ok(());
        }
    };
    let mut req = client
        .get(&raw_url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .header("Origin", "https://player.twitch.tv")
        .header("Referer", "https://player.twitch.tv/");
    if let Some(r) = &range {
        req = req.header("Range", r);
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[clip-proxy] fetch failed: {}", e.without_url());
            socket.write_all(b"HTTP/1.1 502 Bad Gateway\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n").await?;
            return Ok(());
        }
    };
    let status = resp.status();
    if !status.is_success() {
        eprintln!("[clip-proxy] upstream returned {status}");
    }
    let h = resp.headers();
    let get = |name: &str| h.get(name).and_then(|v| v.to_str().ok()).map(str::to_owned);
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n",
        status.as_u16(),
        status.canonical_reason().unwrap_or("OK"),
        get("content-type").unwrap_or_else(|| "video/mp4".to_string()),
    );
    if let Some(v) = get("content-length") { head.push_str(&format!("Content-Length: {v}\r\n")); }
    if let Some(v) = get("content-range") { head.push_str(&format!("Content-Range: {v}\r\n")); }
    head.push_str("\r\n");
    socket.write_all(head.as_bytes()).await?;

    let mut body = resp.bytes_stream();
    while let Some(chunk) = body.next().await {
        match chunk {
            Ok(bytes) => {
                if socket.write_all(&bytes).await.is_err() {
                    break; // player closed / seeked elsewhere
                }
            }
            Err(e) => {
                eprintln!("[clip-proxy] body error: {}", e.without_url());
                break;
            }
        }
    }
    Ok(())
}

async fn run_accept_loop(listener: TcpListener, state: Arc<StreamRelayState>) {
    loop {
        match listener.accept().await {
            Ok((socket, _addr)) => {
                let state = state.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = handle_connection(socket, state).await;
                });
            }
            Err(e) => {
                eprintln!("[stream_relay] accept() error: {e}");
                // a failing accept() usually keeps failing for a while (out of handles, say): without a
                // pause this loop spins at full speed, printing the same error
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            }
        }
    }
}

// serves one HTTP connection: sends a minimal chunked-transfer-encoding response header, then forwards
// every broadcast chunk it receives as an HTTP chunk, until the streamlink process's generation changes
// (channel switch) or the socket write fails (client disconnected/navigated away). a deliberately
// minimal hand-rolled HTTP/1.1 response, no request parsing beyond "a connection arrived", no routing,
// since the only thing ever fetched from this server is this one continuous stream endpoint. pulling in a full HTTP framework (axum/hyper) for one endpoint that never needs routing or header inspection would be a lot of dependency weight for nothing it'd use
async fn handle_connection(
    mut socket: TcpStream,
    state: Arc<StreamRelayState>,
) -> std::io::Result<()> {
    // read the HTTP request to determine which handler to use (previously this was a discard; now we need the path)
    let mut req_buf = [0u8; 8192];
    // bounded in time: a connection that never sends a request is dropped instead of held forever
    let n = match tokio::time::timeout(std::time::Duration::from_secs(10), socket.read(&mut req_buf)).await {
        Ok(Ok(n)) => n,
        _ => 0,
    };
    if n == 0 {
        return Ok(());
    }
    let req_str = std::str::from_utf8(&req_buf[..n]).unwrap_or("");
    let path = req_str.lines().next()
        .and_then(|l| l.split_whitespace().nth(1))
        .unwrap_or("/stream");

    // every URL this app hands out carries the key (see proxy_key). no key: not ours
    if !has_proxy_key(path) {
        let _ = socket
            .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return Ok(());
    }

    // route: /hls-proxy?url=... proxies a Twitch CDN request with CORS headers. all other paths fall through to the stream relay
    if path.starts_with("/hls-proxy") || path.starts_with("/hls-preview") || path.starts_with("/hls-live") || path.starts_with("/hls-tile") {
        return handle_hls_proxy(&mut socket, &state, path).await;
    }
    // route: /clip-proxy?url=... streams a Twitch clip MP4 (chat clip cards' in-app player)
    if path.starts_with("/clip-proxy") {
        return handle_clip_proxy(&mut socket, path, req_str).await;
    }

    let my_generation = state.generation.load(Ordering::SeqCst);

    // subscribe to the broadcast channel AND snapshot both cache tiers (init_bytes + overflow) while holding the cache lock. same atomicity guarantee as before, now covering both tiers: pump_stdout holds the same lock while sending each chunk, so the subscription point is exactly contiguous with the end of the overflow snapshot, no byte missed, none sent twice
    let (mut rx, init_bytes, overflow_chunks, cache_has_gap, walker_facts, walker_fallback_init) = {
        let tx_guard = state.chunk_tx.lock().await;
        let tx = match tx_guard.as_ref() {
            Some(tx) => tx,
            None => {
                // nothing has ever started streaming yet, respond with a plain 503 rather than hang the connection forever
                let _ = socket
                    .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n")
                    .await;
                return Ok(());
            }
        };
        let cache_guard = state.cache.lock().await;
        let init_bytes = cache_guard.init_bytes.clone();
        let overflow_chunks: Vec<Arc<[u8]>> = cache_guard.overflow.iter().cloned().collect();
        let walker_facts = if cache_guard.walker.dead || !cache_guard.walker.latest_init_complete {
            None
        } else {
            cache_guard.walker.latest_frag_abs.map(|frag_abs| {
                (cache_guard.walker.latest_init.clone(), frag_abs, cache_guard.total_bytes)
            })
        };
        // snapshotted separately from walker_facts: even when the frag OFFSET is unusable (evicted, or the offset math diverged), a complete latest_init is still the best record of the current decoder config, the re-derivation path below pairs it with a boundary it finds on its own
        let walker_fallback_init = if !cache_guard.walker.dead && cache_guard.walker.latest_init_complete {
            Some(cache_guard.walker.latest_init.clone())
        } else {
            None
        };
        (tx.subscribe(), init_bytes, overflow_chunks, cache_guard.evicted_any, walker_facts, walker_fallback_init)
    };

    // decide the catch-up bytes this connection gets before going live. contiguous cache (first connection, or joining within the overflow window): init_bytes + overflow verbatim. gapped cache (a late joiner, e.g. PiP opening mid-session): init + post-eviction overflow has a hole that decodes to black, so rebuild from the true init segment plus cached data at a validated moof boundary; fall back to the contiguous payload if a parse fails
    let overflow_total: usize = overflow_chunks.iter().map(|c| c.len()).sum();
    let want_trim = cache_has_gap || overflow_total > SNAPSHOT_TAIL_TRIM_THRESHOLD;
    // three tiers, most-trusted first:
    //   1. walker-aligned: latest init + newest fragment from the box walker.
    //   2. re-derived: when the walker can't answer, re-derive the boundary from the cached bytes via validate_box_chain (init from the window, the walker's latest, or the session head).
    //   3. full contiguous payload, only when the cache is truly contiguous; a gapped stream is the CHUNK_DEMUXER_ERROR_APPEND_FAILED poison. if gapped and underivable, refuse with a 503 so the client retries against a fresher cache
    let decided: Option<(Vec<u8>, Vec<Arc<[u8]>>, String)> = if want_trim {
        // flattened once; both the walker-aligned path and the re-derivation recovery index into the same window. overflow[0] sits at absolute offset total_bytes - overflow_total
        let flat: Vec<u8> = overflow_chunks.concat();
        let aligned = walker_facts.and_then(|(latest_init, frag_abs, total_bytes)| {
            let overflow_start_abs = total_bytes - overflow_total as u64;
            if frag_abs < overflow_start_abs {
                return None; // newest fragment already evicted (huge fragment or tiny cache)
            }
            let window_off = usize::try_from(frag_abs - overflow_start_abs).ok()?;
            if window_off >= flat.len() {
                return None;
            }
            // self-check: the walker SAYS this offset is a moof; a fragment start that isn't one means the walker's world-model has diverged from the cache contents (e.g. the stale-pump corruption fixed in pump_stdout_to_broadcast), hand over to re-derivation
            let tail = &flat[window_off..];
            if tail.len() >= 8 && (&tail[4..8] == b"moof" || &tail[4..8] == b"styp") {
                Some((latest_init, window_off))
            } else {
                eprintln!(
                    "[stream_relay] walker-aligned offset isn't a moof (head {:02x?}) - re-deriving from cache",
                    &tail[..12.min(tail.len())]
                );
                None
            }
        });
        match aligned {
            Some((init_seg, window_off)) => {
                let note = format!(
                    "trimmed({}); init={}B tail={}B discarded={}B",
                    if cache_has_gap { "gap" } else { "large" },
                    init_seg.len(), flat.len() - window_off, window_off
                );
                Some((init_seg, vec![Arc::from(&flat[window_off..])], note))
            }
            None => match derive_join_facts(&flat) {
                Some((window_init, window_off)) => {
                    let (init_src, init_seg) = match window_init {
                        Some(seg) => ("window", Some(seg)),
                        None => match walker_fallback_init {
                            Some(seg) => ("walker", Some(seg)),
                            None => ("session-head", extract_init_from_session_head(&init_bytes)),
                        },
                    };
                    match init_seg {
                        Some(init_seg) => {
                            let note = format!(
                                "rederived({}); init[{}]={}B tail={}B discarded={}B",
                                if cache_has_gap { "gap" } else { "large" },
                                init_src, init_seg.len(), flat.len() - window_off, window_off
                            );
                            Some((init_seg, vec![Arc::from(&flat[window_off..])], note))
                        }
                        // boundary found but no init segment from any source, undecodable either way
                        None if cache_has_gap => None,
                        None => Some((
                            init_bytes.clone(), overflow_chunks.clone(),
                            format!("full-contiguous(no-init-derivable); overflow={overflow_total}B"),
                        )),
                    }
                }
                // no validated boundary in the window at all. contiguous cache: the full payload is valid, just big, serve it. gapped cache: refuse rather than poison
                None if cache_has_gap => None,
                None => Some((
                    init_bytes.clone(), overflow_chunks.clone(),
                    format!("full-contiguous(underivable); overflow={overflow_total}B"),
                )),
            },
        }
    } else {
        Some((
            init_bytes.clone(), overflow_chunks.clone(),
            format!("full-contiguous; init={}B overflow={}B", init_bytes.len(), overflow_total),
        ))
    };
    let (first_payload, second_payload, snapshot_note): (Vec<u8>, Vec<Arc<[u8]>>, String) = match decided {
        Some(t) => t,
        None => {
            eprintln!(
                "[stream_relay] gapped cache and no decodable join payload derivable - refusing with 503 so the client retries against a fresher cache"
            );
            let _ = socket
                .write_all(b"HTTP/1.1 503 Service Unavailable\r\nRetry-After: 1\r\nContent-Length: 0\r\n\r\n")
                .await;
            return Ok(());
        }
    };
    eprintln!("[stream_relay] joiner snapshot: {snapshot_note}");

    // written only now, because the snapshot decision above rides along as a diagnostic header: the PiP window's console prints it (see stream-player.js), so black-screen reports carry the relay's own account of what it served without needing terminal access
    let header = format!(concat!(
        "HTTP/1.1 200 OK\r\n",
        "Content-Type: video/mp4\r\n",
        "Cache-Control: no-store\r\n",
        "Access-Control-Allow-Origin: *\r\n",
        "Access-Control-Expose-Headers: X-Relay-Snapshot\r\n",
        "X-Relay-Snapshot: {}\r\n",
        "Transfer-Encoding: chunked\r\n",
        "Connection: close\r\n",
        "\r\n",
    ), snapshot_note.replace(['\r', '\n'], " "));
    socket.write_all(header.as_bytes()).await?;

    // send the head payload as one HTTP chunk
    if !first_payload.is_empty() {
        let size_line = format!("{:x}\r\n", first_payload.len());
        socket.write_all(size_line.as_bytes()).await?;
        socket.write_all(&first_payload).await?;
        socket.write_all(b"\r\n").await?;
    }

    // send the catch-up chunks (contiguous mode: bytes INIT_SEGMENT_CACHE_CAP..subscription_point; gapped mode: the single fragment-aligned slice) before switching to the live broadcast. in both modes the subscription point is exactly contiguous with the end of this data (the snapshot + subscribe pair is atomic, see above), so the SourceBuffer receives a gap-free fMP4 byte stream from its very first box onward
    for chunk in &second_payload {
        let size_line = format!("{:x}\r\n", chunk.len());
        if socket.write_all(size_line.as_bytes()).await.is_err() {
            let _ = socket.write_all(b"0\r\n\r\n").await;
            return Ok(());
        }
        if socket.write_all(chunk).await.is_err() {
            let _ = socket.write_all(b"0\r\n\r\n").await;
            return Ok(());
        }
        if socket.write_all(b"\r\n").await.is_err() {
            let _ = socket.write_all(b"0\r\n\r\n").await;
            return Ok(());
        }
    }

    loop {
        // a channel switch bumped the generation counter, this connection belongs to a now-stale stream and should stop rather than keep forwarding (now-wrong) bytes from whatever process currently holds chunk_tx
        if state.generation.load(Ordering::SeqCst) != my_generation {
            break;
        }

        match rx.recv().await {
            Ok(chunk) => {
                let size_line = format!("{:x}\r\n", chunk.len());
                if socket.write_all(size_line.as_bytes()).await.is_err() {
                    break;
                }
                if socket.write_all(&chunk).await.is_err() {
                    break;
                }
                if socket.write_all(b"\r\n").await.is_err() {
                    break;
                }
            }
            // Lagged: this connection fell behind the broadcast buffer's capacity. the old handling was `continue`
            // ("losing a little buffered history is far less disruptive than dropping the connection"), which is
            // exactly wrong for this data: resuming from wherever the channel skips to splices a BYTE GAP into the
            // middle of an fMP4 stream, and a non-contiguous byte stream poisons the client's chunk demuxer
            // (CHUNK_DEMUXER_ERROR_APPEND_FAILED, the same failure CachedStream's docs describe), after which the
            // video plays out its buffer and freezes forever. confirmed in the field via the PiP window, which is
            // practically designed to lag on open: it subscribes, then boots an entire webview and ingests the
            // multi-MB catch-up snapshot while live chunks pile into its queue. terminating instead is the CLEAN
            // recovery: both windows auto-reattach, and the fragment-aligned late-join path hands the reconnect a decodable stream. never corrupt a stream you could instead end honestly
            Err(broadcast::error::RecvError::Lagged(skipped)) => {
                eprintln!("[stream_relay] subscriber lagged by {skipped} chunks - closing its connection so it can rejoin cleanly");
                break;
            }
            Err(broadcast::error::RecvError::Closed) => break,
        }
    }

    // best-effort final chunk terminator, ignore errors, the client may already be gone
    let _ = socket.write_all(b"0\r\n\r\n").await;
    Ok(())
}

// asks streamlink to resolve a VOD's authenticated CDN playlist URL without downloading anything, then wraps it in the local HLS proxy so HLS.js can fetch playlists and segments through localhost (bypassing Twitch's missing CORS headers on their CDN)
#[tauri::command]
pub async fn get_vod_m3u8_url(
    video_id: String,
    quality: String,
    state: tauri::State<'_, Arc<StreamRelayState>>,
) -> Result<String, String> {
    // Android has no streamlink: the VOD's playlist straight from Twitch (direct_hls.rs)
    if cfg!(target_os = "android") {
        if video_id.is_empty() || video_id.len() > 20 || !video_id.chars().all(|c| c.is_ascii_digit()) {
            return Err("invalid video id".into());
        }
        check_quality(&quality)?;
        return direct_playlist(&state, &vod_usher_url(&video_id).await?, &quality, "hls-proxy").await;
    }
    let cdn_url = resolve_vod_cdn_url(&video_id, &quality).await?;
    // wrap in the local proxy so HLS.js fetches through localhost, sidestepping the Twitch CDN's missing CORS headers
    proxied_hls_url(&state, &cdn_url).await
}

// the VOD's authenticated CDN playlist URL for a quality (streamlink --stream-url, nothing downloaded).
// shared by playback (above) and VOD downloads (downloads.rs), so both get exactly the same access
pub(crate) async fn resolve_vod_cdn_url(video_id: &str, quality: &str) -> Result<String, String> {
    if video_id.is_empty() || !video_id.chars().all(|c| c.is_ascii_digit()) {
        return Err("invalid video id".to_string());
    }
    check_quality(quality)?;
    native_first(crate::native_live::vod_url(video_id, quality), streamlink_vod_url(video_id, quality)).await
}

async fn streamlink_vod_url(video_id: &str, quality: &str) -> Result<String, String> {
    let target = format!("https://www.twitch.tv/videos/{video_id}");
    let mut cmd = Command::new(resolve_streamlink_path());
    cmd.arg(&target)
        .arg(quality)
        .arg("--stream-url")
        .arg("--twitch-disable-ads")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    augment_child_path(&mut cmd);
    let output = cmd.output().await.map_err(|e| launch_error("streamlink", &e))?;

    String::from_utf8(output.stdout)
        .map_err(|e| e.to_string())?
        .lines()
        .find(|l| l.starts_with("http"))
        .map(str::to_owned)
        .ok_or_else(|| {
            let stderr = String::from_utf8_lossy(&output.stderr);
            format!("streamlink produced no URL: {stderr}")
        })
}

// Resolves a Twitch clip for the in-app clip player (chat clip cards). Helix doesn't expose clip video files;
// streamlink does (it handles Twitch's clip access token). Returns { kind, url } with the url routed through
// the local server: an MP4 via /clip-proxy (streamed, Range-aware, Twitch-player headers), an HLS playlist
// via /hls-proxy (played with hls.js). slug is validated so it can only ever be a clip id
#[tauri::command]
pub async fn resolve_clip_url(
    slug: String,
    state: tauri::State<'_, Arc<StreamRelayState>>,
) -> Result<serde_json::Value, String> {
    if slug.is_empty() || slug.len() > 100 || !slug.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("invalid clip id".to_string());
    }
    let cdn_url = native_first(crate::native_live::clip_url(&slug), streamlink_clip_url(&slug)).await?;

    if cdn_url.contains(".m3u8") {
        let url = proxied_hls_url(&state, &cdn_url).await?;
        return Ok(serde_json::json!({ "kind": "hls", "url": url }));
    }
    ensure_listener_running(&state).await?;
    let port = state.port.load(Ordering::Relaxed);
    Ok(serde_json::json!({
        "kind": "mp4",
        "url": proxy_url(&format!("http://127.0.0.1:{port}"), "clip-proxy", &cdn_url),
    }))
}

async fn streamlink_clip_url(slug: &str) -> Result<String, String> {
    let target = format!("https://clips.twitch.tv/{slug}");
    let mut cmd = Command::new(resolve_streamlink_path());
    cmd.arg(&target)
        .arg("best")
        .arg("--stream-url")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    augment_child_path(&mut cmd);
    let output = cmd.output().await.map_err(|e| launch_error("streamlink", &e))?;
    String::from_utf8(output.stdout)
        .map_err(|e| e.to_string())?
        .lines()
        .map(str::trim)
        .find(|l| l.starts_with("https://"))
        .map(str::to_owned)
        .ok_or_else(|| {
            let stderr = String::from_utf8_lossy(&output.stderr);
            format!("streamlink produced no clip URL: {stderr}")
        })
}

// live-channel counterpart of get_vod_m3u8_url: resolves a LIVE channel's ad-free HLS playlist URL
// (via streamlink, so --twitch-disable-ads still strips ads) and wraps it in the local proxy for CORS.
// exists for the macOS native-HLS playback path. on macOS the app plays live through hls.js / native
// HLS (attachHlsDvr) instead of the fMP4 byte-relay + MSE pipeline, because WebKit's MSE is unreliable
// (classic MediaSource half-works then decode-fails; ManagedMediaSource has strict append-timing
// rules). native HLS on WebKit is hardware-accelerated and sidesteps that whole class of problem.
//
// AD NOTE: ad-stripping is preserved because it happens in streamlink (--twitch-disable-ads selects the
// ad-reduced variant during URL resolution), exactly as for the byte-relay path. the one difference:
// streamlink isn't kept in the loop to splice out ads injected mid-stream after resolution, so dynamically-stitched ads COULD leak where the pipe path would have caught them. that's the known trade-off of native-HLS, and why the byte-relay path stays the default on Windows
#[tauri::command]
pub async fn get_live_m3u8_url(
    channel: String,
    quality: String,
    low_latency: Option<bool>,
    state: tauri::State<'_, Arc<StreamRelayState>>,
) -> Result<String, String> {
    check_login(&channel)?;
    check_quality(&quality)?;
    // Android has no streamlink: the live playlist straight from Twitch, ads filtered by /hls-preview, and with
    // Low latency (the phone player's Options; off unless turned on) Twitch's prefetched segments played too (/hls-live)
    if cfg!(target_os = "android") {
        let route = if low_latency == Some(true) { "hls-live" } else { "hls-preview" };
        return direct_playlist(&state, &live_usher_url(&channel, "embed").await?, &quality, route).await;
    }
    if crate::native_live::enabled() {
        match crate::native_live::live_url(&channel, &quality).await {
            // /hls-tile leaves ads out of the playlist, which streamlink's address doesn't
            Ok(url) => {
                ensure_listener_running(&state).await?;
                let port = state.port.load(Ordering::Relaxed);
                return Ok(proxy_url(&format!("http://127.0.0.1:{port}"), "hls-tile", &url));
            }
            Err(e) => eprintln!("[native_live] {channel}: {e}, asking streamlink"),
        }
    }
    let target = format!("https://www.twitch.tv/{channel}");
    let mut cmd = Command::new(resolve_streamlink_path());
    cmd.arg(&target)
        .arg(&quality)
        .arg("--stream-url")
        .arg("--twitch-disable-ads")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    augment_child_path(&mut cmd);
    let output = cmd.output().await.map_err(|e| launch_error("streamlink", &e))?;

    let cdn_url = String::from_utf8(output.stdout)
        .map_err(|e| e.to_string())?
        .lines()
        .find(|l| l.starts_with("http"))
        .map(str::to_owned)
        .ok_or_else(|| {
            let stderr = String::from_utf8_lossy(&output.stderr);
            format!("streamlink produced no URL: {stderr}")
        })?;

    proxied_hls_url(&state, &cdn_url).await
}

// the playback-token query for get_live_preview_url (Twitch's web GQL, no login needed)
pub(crate) const PREVIEW_TOKEN_QUERY: &str = "query PlaybackAccessToken($login: String!, $playerType: String!) { \
streamPlaybackAccessToken(channelName: $login, params: {platform: \"web\", playerBackend: \"mediaplayer\", playerType: $playerType}) \
{ value signature } }";

// dev build only, MOSAIC_TEST_ADS=1: asks the way twitch.tv's own player does, to see ads being skipped, and keeps
// a log of them (native_live.rs, AdLog)
pub(crate) fn testing_ads() -> bool {
    cfg!(debug_assertions) && std::env::var("MOSAIC_TEST_ADS").is_ok_and(|v| v == "1")
}

// a live channel's playback token (value, signature), asked for the way streamlink does (native_live.rs)
// again: for the connection that takes over during an ad
pub(crate) async fn live_token(login: &str, again: bool) -> Result<(String, String), String> {
    if testing_ads() && !again {
        eprintln!("[native_live] {login}: asking as twitch.tv's player (MOSAIC_TEST_ADS)");
        return preview_token(PREVIEW_TOKEN_QUERY, serde_json::json!({ "login": login, "playerType": "site" }), "streamPlaybackAccessToken").await;
    }
    preview_token(
        &PREVIEW_TOKEN_QUERY.replace("\"web\"", "\"site\""),
        serde_json::json!({ "login": login, "playerType": "embed" }),
        "streamPlaybackAccessToken",
    )
    .await
}

// the same for a VOD
pub(crate) async fn vod_token(video_id: &str) -> Result<(String, String), String> {
    preview_token(
        &VOD_PREVIEW_TOKEN_QUERY.replace("\"web\"", "\"site\""),
        serde_json::json!({ "id": video_id, "playerType": "embed" }),
        "videoPlaybackAccessToken",
    )
    .await
}

// with the built-in loader on: what it finds, or streamlink's answer when it can't. without streamlink installed,
// the built-in one's own reason is the useful one
async fn native_first<T>(
    native: impl std::future::Future<Output = Result<T, String>>,
    streamlink: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    if !crate::native_live::enabled() { return streamlink.await; }
    match native.await {
        Ok(v) => Ok(v),
        Err(why) => {
            eprintln!("[native_live] {why}, asking streamlink");
            streamlink.await.map_err(|e| if e.contains("isn't installed") { why } else { e })
        }
    }
}

// the VOD counterpart of PREVIEW_TOKEN_QUERY, for get_vod_preview_url
const VOD_PREVIEW_TOKEN_QUERY: &str = "query PlaybackAccessToken($id: ID!, $playerType: String!) { \
videoPlaybackAccessToken(id: $id, params: {platform: \"web\", playerBackend: \"mediaplayer\", playerType: $playerType}) \
{ value signature } }";

// one anonymous web-GQL playback token (value, signature) for a live channel or a VOD, see
// get_live_preview_url / get_vod_preview_url
async fn preview_token(query: &str, variables: serde_json::Value, field: &str) -> Result<(String, String), String> {
    let body = serde_json::json!({ "operationName": "PlaybackAccessToken", "query": query, "variables": variables });
    let resp = crate::http::client()
        .post("https://gql.twitch.tv/gql")
        .header("Client-ID", "kimne78kx3ncx6brgo4mv6wki5h1ko")
        .header("Content-Type", "application/json")
        .timeout(std::time::Duration::from_secs(8))
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| format!("preview token request failed: {e}"))?;
    let json: serde_json::Value = resp.json().await.map_err(|e| format!("preview token parse error: {e}"))?;
    let tok = json.pointer(&format!("/data/{field}"));
    let value = tok.and_then(|t| t.get("value")).and_then(|v| v.as_str()).unwrap_or("");
    let sig = tok.and_then(|t| t.get("signature")).and_then(|v| v.as_str()).unwrap_or("");
    if value.is_empty() || sig.is_empty() {
        return Err("no playback token".into());
    }
    Ok((value.to_string(), sig.to_string()))
}

// a Twitch VOD's playlist for the hover preview, fast (one token request, no streamlink), like
// get_live_preview_url. sub-only VODs refuse the anonymous token; the frontend then falls back to
// get_vod_m3u8_url. through /hls-proxy, VODs carry no stitched ads
#[tauri::command]
pub async fn get_vod_preview_url(
    video_id: String,
    state: tauri::State<'_, Arc<StreamRelayState>>,
) -> Result<String, String> {
    let id = video_id.trim().to_string();
    if id.is_empty() || id.len() > 20 || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err("invalid video id".into());
    }
    let usher = vod_usher_url(&id).await?;
    proxied_hls_url(&state, &usher).await
}

// a VOD's master playlist on usher, with an anonymous web playback token (no streamlink)
async fn vod_usher_url(id: &str) -> Result<String, String> {
    let (value, sig) = preview_token(
        VOD_PREVIEW_TOKEN_QUERY,
        serde_json::json!({ "id": id, "playerType": "site" }),
        "videoPlaybackAccessToken",
    )
    .await
    .map_err(|e| format!("{e} for VOD {id}"))?;
    Ok(format!(
        "https://usher.ttvnw.net/vod/{id}.m3u8?sig={}&token={}&allow_source=true&allow_audio_only={}\
&p={}&player_backend=mediaplayer&playlist_include_framerate=true&supported_codecs=avc1",
        pct_encode(&sig),
        pct_encode(&value),
        // the phone also offers Audio only, and plays it in the background (a video stops when the screen locks)
        cfg!(target_os = "android"),
        rand::random::<u32>() % 10_000_000,
    ))
}

// a live channel's playlist for the hover preview (live-preview.js), FAST: one GQL request for the
// playback token plus Twitch's usher URL, instead of starting streamlink (a Python process launch, then
// the same token request) which made a first hover take seconds. served through /hls-preview, which drops
// stitched ad segments the way --twitch-disable-ads does for the streamlink paths. the frontend falls back
// to get_live_m3u8_url if this fails.
// tile: for a MultiView tile (or its pop-out) rather than a hover: the token streamlink asks for (Twitch's embed
// player), and the /hls-tile route. the playlist lists every quality, so the player can fit it to the tile
#[tauri::command]
pub async fn get_live_preview_url(
    channel: String,
    tile: Option<bool>,
    state: tauri::State<'_, Arc<StreamRelayState>>,
) -> Result<String, String> {
    let login = channel.trim().to_ascii_lowercase();
    check_login(&login)?;
    // the phone always asks as "embed": see live_usher_url
    let tile = tile.unwrap_or(false);
    let usher = live_usher_url(&login, if tile || cfg!(target_os = "android") { "embed" } else { "site" }).await?;
    ensure_listener_running(&state).await?;
    let port = state.port.load(Ordering::Relaxed);
    Ok(proxy_url(&format!("http://127.0.0.1:{port}"), if tile { "hls-tile" } else { "hls-preview" }, &usher))
}

// a live channel's master playlist on usher, with an anonymous web playback token (no streamlink)
async fn live_usher_url(login: &str, player_type: &str) -> Result<String, String> {
    // "embed", as streamlink asks: since 11-02-26 a "site" token gets a playlist of nothing but stitched ads
    // (they never end), which the ad filter empties, so the stream never starts
    let (value, sig) = preview_token(
        PREVIEW_TOKEN_QUERY,
        serde_json::json!({ "login": login, "playerType": player_type }),
        "streamPlaybackAccessToken",
    )
    .await
    .map_err(|e| format!("{e} for {login}"))?;
    Ok(format!(
        "https://usher.ttvnw.net/api/channel/hls/{login}.m3u8?sig={}&token={}&allow_source=true&allow_audio_only={}\
&fast_bread=true&p={}&player_backend=mediaplayer&playlist_include_framerate=true&supported_codecs=avc1",
        pct_encode(&sig),
        pct_encode(&value),
        // the phone also offers Audio only, and plays it in the background (a video stops when the screen locks)
        cfg!(target_os = "android"),
        rand::random::<u32>() % 10_000_000,
    ))
}

// ---- Android: playback without streamlink (direct_hls.rs) ----
// the usher playlist from a web playback token, one quality picked from it the way streamlink picks
// ("720p60,720p,best"). live goes through /hls-preview or /hls-live, which drop Twitch's stitched ads
// (streamlink's job on desktop); VODs carry no stitched ads and go through /hls-proxy
async fn direct_playlist(state: &Arc<StreamRelayState>, master: &str, quality: &str, route: &str) -> Result<String, String> {
    let variants = crate::direct_hls::fetch_variants(master).await?;
    let v = crate::direct_hls::pick(&variants, quality).ok_or("That quality isn't available for this stream.")?;
    ensure_listener_running(state).await?;
    let port = state.port.load(Ordering::Relaxed);
    Ok(proxy_url(&format!("http://127.0.0.1:{port}"), route, &v.url))
}

// builds a localhost hls-proxy URL for an arbitrary upstream HLS URL, starting the proxy listener first if it isn't running. that ensure step matters: on a fresh launch where playback starts through here without start_relay ever running, state.port is still 0 and any URL built from it is unusable (black screen). shared by get_vod_m3u8_url above and the Kick failover (kick.rs), the proxy itself is host-agnostic (it fetches whatever ?url= says with browser headers and rewrites playlist URIs recursively through itself), so non-Twitch HLS rides through it the same way
pub(crate) async fn proxied_hls_url(
    state: &Arc<StreamRelayState>,
    upstream: &str,
) -> Result<String, String> {
    ensure_listener_running(state).await?;
    let port = state.port.load(Ordering::Relaxed);
    Ok(proxy_url(&format!("http://127.0.0.1:{port}"), "hls-proxy", upstream))
}

#[tauri::command]
pub async fn start_stream(
    state: tauri::State<'_, Arc<StreamRelayState>>,
    channel: String,
    quality: Option<String>,
    low_latency: Option<bool>,
) -> Result<String, String> {
    check_login(&channel)?;
    let quality = quality.unwrap_or_else(|| "best".to_string());
    check_quality(&quality)?;
    let target = format!("https://www.twitch.tv/{channel}");
    let mut extra_args: Vec<String> = Vec::new();
    if low_latency == Some(true) {
        // enables Twitch's native low-latency mode (TLLS): smaller HLS segments and a tighter PLR delay target, typically cutting stream delay from ~10-15s to ~3-5s. live channels only; VODs don't go through the relay at all
        extra_args.push("--twitch-low-latency".to_string());
    }
    // the same channel as the one playing (or starting): a quality switch (or a reconnect)
    let same_channel = state
        .current_login
        .lock()
        .map(|cur| cur.as_deref() == Some(channel.to_ascii_lowercase().as_str()))
        .unwrap_or(false);
    // claimed before taking the preload, so a preload_set landing in between doesn't start it again
    if let Ok(mut cur) = state.current_login.lock() {
        *cur = Some(channel.to_ascii_lowercase());
    }
    let ready = take_warm(state.inner(), &channel, &quality, low_latency == Some(true)).await;
    if ready.is_some() {
        eprintln!("[preload] {channel}: using the preloaded stream");
    }
    start_relay_with(
        state.inner().clone(),
        target,
        quality,
        extra_args,
        ready,
        same_channel,
    )
    .await
}

// ---------------------------------------------------------------------------------------------------------
// Preloading (Settings > Player > Preload favorites)
//
// Opening a stream normally waits for the whole pipeline to start: streamlink launches, asks Twitch for a
// playback token and playlist, downloads the first segments, and ffmpeg remuxes them. That's a few seconds
// before the first frame. A preloaded favorite has that pipeline already running in the background, reading
// the stream and keeping only the init segment and the newest couple of fragments. Opening it hands the
// running pipeline to start_relay_with as if it had just been launched, with its first chunk being that init
// segment plus the newest fragments, so the player has a couple of seconds buffered the moment it attaches.
//
// The frontend (src/preload.js) decides which channels (live favorites, the setting's count and picks, never
// the one already playing) and calls preload_set with the full list whenever it changes; this side starts,
// keeps and stops pipelines to match. Each one costs about what watching it does (the whole stream is
// downloaded), which is why the setting is off by default and capped at WARM_MAX.
// ---------------------------------------------------------------------------------------------------------

const WARM_MAX: usize = 4;
// a preloaded stream keeps from the second-newest fragment on (a complete fragment plus the one arriving);
// this cap only matters if fragments are absurdly long
const WARM_TAIL_CAP: usize = 24 * 1024 * 1024;
// a channel whose pipeline failed (went offline, streamlink error) isn't retried for this long
const WARM_RETRY_AFTER: std::time::Duration = std::time::Duration::from_secs(120);

pub struct WarmEntry {
    quality: String,
    low_latency: bool,
    id: u64,
    // the running task's mailbox; None once it has failed (then retry_after says when to try again)
    cmd: Option<tokio::sync::mpsc::Sender<WarmCmd>>,
    retry_after: Option<std::time::Instant>,
}

enum WarmCmd {
    // hand the pipeline over (None if it isn't producing yet or can't start cleanly)
    Adopt(tokio::sync::oneshot::Sender<Option<ReadyPipeline>>),
}

static WARM_IDS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

// what a preloaded stream keeps while it waits: the bytes from the second-newest fragment on, plus the
// walker's init segment (see BoxWalker) to put in front of them
struct WarmBuffer {
    walker: BoxWalker,
    total: u64,
    tail: Vec<u8>,
    tail_abs: u64,
    frag_starts: VecDeque<u64>,
}

impl WarmBuffer {
    fn new() -> Self {
        WarmBuffer { walker: BoxWalker::new(), total: 0, tail: Vec::new(), tail_abs: 0, frag_starts: VecDeque::new() }
    }

    fn feed(&mut self, bytes: &[u8]) {
        self.walker.feed(bytes, self.total);
        self.total += bytes.len() as u64;
        self.tail.extend_from_slice(bytes);
        if let Some(f) = self.walker.latest_frag_abs {
            if self.frag_starts.back() != Some(&f) {
                self.frag_starts.push_back(f);
                while self.frag_starts.len() > 2 {
                    self.frag_starts.pop_front();
                }
            }
        }
        // keep from the older of the two newest fragment starts; past the cap, from the newest
        let keep_from = if self.tail.len() > WARM_TAIL_CAP {
            self.frag_starts.back().copied()
        } else if self.frag_starts.len() == 2 {
            self.frag_starts.front().copied()
        } else {
            None
        };
        if let Some(k) = keep_from {
            if k > self.tail_abs {
                let cut = usize::try_from(k - self.tail_abs).unwrap_or(usize::MAX).min(self.tail.len());
                self.tail.drain(..cut);
                self.tail_abs += cut as u64;
            }
        }
    }

    // the bytes a player starts from: the stream from byte 0 if nothing was trimmed yet (it starts with the
    // init segment), else the init segment followed by the kept fragments. None if the walker lost track
    fn start_bytes(&self) -> Option<Vec<u8>> {
        if self.walker.dead || self.frag_starts.is_empty() {
            return None;
        }
        if self.tail_abs == 0 {
            return Some(self.tail.clone());
        }
        if !self.walker.latest_init_complete || !self.frag_starts.contains(&self.tail_abs) {
            return None;
        }
        let mut out = Vec::with_capacity(self.walker.latest_init.len() + self.tail.len());
        out.extend_from_slice(&self.walker.latest_init);
        out.extend_from_slice(&self.tail);
        Some(out)
    }
}

fn warm_target_args(low_latency: bool) -> Vec<String> {
    if low_latency { vec!["--twitch-low-latency".to_string()] } else { Vec::new() }
}

// one preloaded channel: launch, then keep reading until asked to hand over or told to stop (the mailbox
// closing: the entry was removed). the processes die with the pipeline when this returns (kill_on_drop)
async fn run_warm(
    state: Arc<StreamRelayState>,
    login: String,
    quality: String,
    low_latency: bool,
    id: u64,
    delay: std::time::Duration,
    mut rx: tokio::sync::mpsc::Receiver<WarmCmd>,
) {
    tokio::time::sleep(delay).await;
    let target = format!("https://www.twitch.tv/{login}");
    let args = warm_target_args(low_latency);
    let launched = tokio::select! {
        r = launch_pipeline_retrying(&target, &quality, &args, || true) => r,
        cmd = rx.recv() => {
            // asked before it was ready, or removed: nothing to give
            if let Some(WarmCmd::Adopt(reply)) = cmd { let _ = reply.send(None); }
            forget_warm(&state, &login, id, false);
            return;
        }
    };
    let (first, mut stream, children) = match launched {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[preload] {login}: couldn't start ({e})");
            forget_warm(&state, &login, id, true);
            return;
        }
    };
    eprintln!("[preload] {login}: ready");
    let mut buf = WarmBuffer::new();
    buf.feed(&first);
    let mut read = vec![0u8; 64 * 1024];
    loop {
        tokio::select! {
            r = stream.read(&mut read) => match r {
                Ok(n) if n > 0 => buf.feed(&read[..n]),
                _ => {
                    eprintln!("[preload] {login}: stream ended");
                    forget_warm(&state, &login, id, true);
                    return;
                }
            },
            cmd = rx.recv() => {
                match cmd {
                    Some(WarmCmd::Adopt(reply)) => {
                        let pipeline = buf.start_bytes().map(|first| (first, stream, children));
                        let _ = reply.send(pipeline);
                    }
                    None => {}
                }
                return; // handed over, or removed: either way this task is done
            }
        }
    }
}

// drops this task's entry (if it's still the current one for the login); failed ones stay listed, paused
fn forget_warm(state: &StreamRelayState, login: &str, id: u64, failed: bool) {
    let Ok(mut warm) = state.warm.lock() else { return };
    if warm.get(login).map(|e| e.id) != Some(id) {
        return;
    }
    if failed {
        if let Some(e) = warm.get_mut(login) {
            e.cmd = None;
            e.retry_after = Some(std::time::Instant::now() + WARM_RETRY_AFTER);
        }
    } else {
        warm.remove(login);
    }
}

// the preloaded pipeline for this channel, if one is running with the same quality and latency mode and
// is producing. it's removed either way (an unusable one would only be restarted)
async fn take_warm(state: &Arc<StreamRelayState>, channel: &str, quality: &str, low_latency: bool) -> Option<ReadyPipeline> {
    let login = channel.to_ascii_lowercase();
    let cmd = {
        let mut warm = state.warm.lock().ok()?;
        let matches = warm.get(&login).is_some_and(|e| e.quality == quality && e.low_latency == low_latency && e.cmd.is_some());
        if !matches {
            return None;
        }
        warm.remove(&login)?.cmd?
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    cmd.send(WarmCmd::Adopt(tx)).await.ok()?;
    tokio::time::timeout(std::time::Duration::from_secs(2), rx).await.ok()?.ok()?
}

// makes the running preloads match channels: the first `count` of them (at most WARM_MAX) in priority order,
// skipping the one already playing. returns the channels being preloaded now
#[tauri::command]
pub async fn preload_set(
    state: tauri::State<'_, Arc<StreamRelayState>>,
    channels: Vec<String>,
    count: usize,
    quality: String,
    low_latency: bool,
) -> Result<Vec<String>, String> {
    let count = count.min(WARM_MAX);
    check_quality(&quality)?;
    let state = state.inner().clone();
    // the channel already playing is never preloaded too
    let current = state.current_login.lock().ok().and_then(|c| c.clone());
    let mut wanted: Vec<String> = Vec::new();
    // audio-only isn't preloaded: its start needs the separate audio preroll, and it's cheap to start anyway
    if quality != "audio_only" {
        for c in channels {
            let c = c.to_ascii_lowercase();
            if valid_twitch_login(&c) && !wanted.contains(&c) && Some(&c) != current.as_ref() {
                wanted.push(c);
            }
            if wanted.len() >= count {
                break;
            }
        }
    }
    let mut warm = state.warm.lock().map_err(|_| "preload state poisoned".to_string())?;
    // stop the ones no longer wanted, or wanted with other settings (dropping the mailbox ends the task)
    warm.retain(|login, e| wanted.contains(login) && e.quality == quality && e.low_latency == low_latency);
    let now = std::time::Instant::now();
    let mut started = 0u32;
    for login in &wanted {
        let due = match warm.get(login) {
            None => true,
            Some(e) => e.cmd.is_none() && e.retry_after.is_some_and(|t| now >= t),
        };
        if !due {
            continue;
        }
        let id = WARM_IDS.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        warm.insert(login.clone(), WarmEntry { quality: quality.clone(), low_latency, id, cmd: Some(tx), retry_after: None });
        // a couple of seconds apart, so several launches don't all hit the CPU and network at once
        let delay = std::time::Duration::from_millis(1500 * started as u64);
        started += 1;
        tauri::async_runtime::spawn(run_warm(state.clone(), login.clone(), quality.clone(), low_latency, id, delay, rx));
    }
    Ok(wanted.into_iter().filter(|l| warm.get(l).is_some_and(|e| e.cmd.is_some())).collect())
}

// stops whatever is currently relaying, if anything. called on Stop / before switching channels/VODs (start_stream also stops the previous one itself, but an explicit Stop button needs this even when nothing new is about to start)
#[tauri::command]
pub async fn stop_stream(state: tauri::State<'_, Arc<StreamRelayState>>) -> Result<(), String> {
    // bump the start-request counter so any start_relay currently spawning (e.g. the user hit Stop while a channel was still starting) sees itself superseded and aborts, rather than completing and storing a fresh relay that plays after the user asked to stop
    let ticket = state.start_requests.fetch_add(1, Ordering::SeqCst) + 1;
    stop_current_stream(state.inner()).await;
    {
        // give the kept video back too (some 5 MB), unless a newer start owns it by now. locked in the order
        // handle_connection uses, and the generation moves on so a last read from the old pump is dropped
        let mut tx = state.chunk_tx.lock().await;
        let mut cache = state.cache.lock().await;
        if state.start_requests.load(Ordering::SeqCst) == ticket {
            *tx = None;
            *cache = CachedStream::default();
            state.generation.fetch_add(1, Ordering::SeqCst);
        }
    }
    if let Ok(mut cur) = state.current_login.lock() {
        *cur = None;
    }
    Ok(())
}

// runs `streamlink <target_url>` with NO quality argument and no --stdout, which makes it just print
// the available stream names and exit without starting playback, streamlink's own documented behavior
// for "list what's available". deliberately parses streamlink's stable plain-text line rather than
// --json: the plain "Available streams: ..." line has been in its docs for years with an unchanged format, while the exact JSON schema for this no-quality-argument case isn't pinned down clearly enough to risk silently breaking
async fn list_available_qualities(target_url: &str) -> Result<Vec<String>, String> {
    let mut cmd = Command::new(resolve_streamlink_path());
    cmd.arg(target_url).stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    augment_child_path(&mut cmd);
    let output = cmd
        .output()
        .await
        .map_err(|e| launch_error("streamlink", &e))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    let line = stdout
        .lines()
        .find(|line| line.contains("Available streams:"))
        .ok_or_else(|| {
            format!(
                "Could not find available streams (target may be offline). stdout: {stdout} stderr: {stderr}"
            )
        })?;

    let list_part = line
        .split("Available streams:")
        .nth(1)
        .ok_or("Malformed 'Available streams:' line")?;

    // each entry looks like "1080p60 (best)" or "audio_only", strip the optional "(best)"/"(worst)" annotation streamlink prints inline next to the highest/lowest-ranked entries, keeping just the plain quality name
    let qualities: Vec<String> = list_part
        .split(',')
        .map(|entry| {
            entry
                .trim()
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_string()
        })
        .filter(|q| !q.is_empty())
        .collect();

    Ok(qualities)
}

// lists available qualities for a live channel
#[tauri::command]
pub async fn get_available_qualities(channel: String) -> Result<Vec<String>, String> {
    check_login(&channel)?;
    if cfg!(target_os = "android") {
        let variants = crate::direct_hls::fetch_variants(&live_usher_url(&channel, "embed").await?).await?;
        return Ok(crate::direct_hls::names_ascending(&variants));
    }
    native_first(crate::native_live::live_names(&channel), list_available_qualities(&format!("https://www.twitch.tv/{channel}"))).await
}

// lists available qualities for a VOD
#[tauri::command]
pub async fn get_available_vod_qualities(video_id: String) -> Result<Vec<String>, String> {
    if video_id.is_empty() || video_id.len() > 20 || !video_id.chars().all(|c| c.is_ascii_digit()) {
        return Err("invalid video id".into());
    }
    if cfg!(target_os = "android") {
        let variants = crate::direct_hls::fetch_variants(&vod_usher_url(&video_id).await?).await?;
        return Ok(crate::direct_hls::names_ascending(&variants));
    }
    native_first(crate::native_live::vod_names(&video_id), list_available_qualities(&format!("https://www.twitch.tv/videos/{video_id}"))).await
}


// Long-lived media clients: the HLS proxy fetches every playlist + segment (every couple of seconds while
// watching) and the clip proxy streams MP4 ranges. Building a client per request meant a fresh connection
// and TLS handshake each time; these are built once and keep connections warm. Decompression is OFF so
// media bytes and their headers pass through exactly as the CDN sent them.
static HLS_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
static CLIP_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();

pub(crate) fn hls_client() -> Result<reqwest::Client, reqwest::Error> {
    if let Some(c) = HLS_CLIENT.get() {
        return Ok(c.clone());
    }
    let c = media_client_builder()
        .timeout(std::time::Duration::from_secs(HLS_PROXY_TIMEOUT_SECS))
        .build()?;
    let _ = HLS_CLIENT.set(c.clone());
    Ok(c)
}

pub(crate) fn clip_client() -> Result<reqwest::Client, reqwest::Error> {
    if let Some(c) = CLIP_CLIENT.get() {
        return Ok(c.clone());
    }
    let c = media_client_builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()?;
    let _ = CLIP_CLIENT.set(c.clone());
    Ok(c)
}

// what both media clients share. the proxies fetch addresses that came from playlists and the webview, so
// like link previews they only ever reach public addresses: the DNS step drops local/private ones (a public
// name pointed at 127.0.0.1 or the LAN fails), every redirect is checked the same way, and no proxy from
// the environment is used (it would look names up itself, past that check). CDN names resolve to public
// addresses, so playback is unaffected
fn media_client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .no_gzip()
        .no_brotli()
        .dns_resolver(std::sync::Arc::new(crate::link_preview::PublicOnlyResolver))
        .redirect(crate::link_preview::public_redirects(10))
        .no_proxy()
}

// an upstream address the proxies may fetch: http(s), and not a literal local address or local-only name
// (names that resolve locally are caught by the resolver). checked before any request is made
pub(crate) fn upstream_allowed(raw: &str) -> bool {
    reqwest::Url::parse(raw)
        .map(|u| matches!(u.scheme(), "http" | "https") && !crate::link_preview::is_local_target(&u))
        .unwrap_or(false)
}

#[cfg(test)]
mod streamlink_version_tests {
    use super::version_filters_ads;
    #[test]
    fn reads_versions() {
        assert_eq!(version_filters_ads("streamlink 8.6.1"), Some(true));
        assert_eq!(version_filters_ads("streamlink 7.5.0\n"), Some(true));
        assert_eq!(version_filters_ads("streamlink 7.4.0"), Some(false));
        assert_eq!(version_filters_ads("streamlink 6.11.0+12.g1234"), Some(false));
        assert_eq!(version_filters_ads("streamlink 10.0"), Some(true));
        assert_eq!(version_filters_ads("command not found"), None);
        assert_eq!(version_filters_ads(""), None);
    }
}

#[cfg(test)]
mod preview_ad_tests {
    use super::strip_twitch_ad_segments;

    #[test]
    fn no_ads_passes_through() {
        let p = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:2.000,live\na.ts\n#EXTINF:2.000,live\nb.ts\n";
        assert_eq!(strip_twitch_ad_segments(p), p);
        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n360p.m3u8\n";
        assert_eq!(strip_twitch_ad_segments(master), master);
    }

    #[test]
    fn leading_ads_dropped_and_sequence_moved() {
        let p = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n\
#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:00Z\n#EXTINF:2.000,Amazon|123\nad1.ts\n\
#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:02Z\n#EXTINF:2.000,Amazon|123\nad2.ts\n\
#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:04Z\n#EXTINF:2.000,live\nl1.ts\n";
        let out = strip_twitch_ad_segments(p);
        assert!(out.contains("#EXT-X-MEDIA-SEQUENCE:102\n"), "{out}");
        assert!(!out.contains("ad1.ts") && !out.contains("ad2.ts") && !out.contains("Amazon"));
        assert!(out.contains("#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:04Z\n#EXTINF:2.000,live\nl1.ts"));
        assert!(!out.contains("00:00:00Z") && !out.contains("DISCONTINUITY"));
    }

    #[test]
    fn mid_ads_leave_a_discontinuity() {
        let p = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n#EXTINF:2.000,live\nl1.ts\n#EXTINF:2.000,stitched-ad-x\nad.ts\n#EXTINF:2.000,live\nl2.ts\n";
        let out = strip_twitch_ad_segments(p);
        assert!(out.contains("#EXT-X-MEDIA-SEQUENCE:5\n"));
        assert!(out.contains("l1.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nl2.ts"), "{out}");
        assert!(!out.contains("ad.ts"));
    }

    #[test]
    fn a_tile_plays_an_ad_break_that_fills_the_playlist() {
        let all_ads = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2.000,Amazon\na.ts\n";
        let mixed = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2.000,Amazon\na.ts\n#EXTINF:2.000,live\nb.ts\n";
        let run = |p: &str, route: &str| super::rewrite_m3u8_route(p, "https://c/", "http://127.0.0.1:1", route);
        assert!(run(all_ads, "hls-tile").contains("a.ts"));
        assert!(!run(all_ads, "hls-preview").contains("a.ts"));
        let out = run(mixed, "hls-tile");
        assert!(!out.contains("a.ts") && out.contains("b.ts") && out.contains("/hls-tile?"), "{out}");
    }

    #[test]
    fn all_ads_leaves_no_segments() {
        let p = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2.000,Amazon\na.ts\n#EXTINF:2.000,Amazon\nb.ts\n";
        let out = strip_twitch_ad_segments(p);
        assert!(!out.contains(".ts") && out.contains("#EXT-X-MEDIA-SEQUENCE:3"));
    }
}

#[cfg(test)]
mod prefetch_tests {
    use super::{prefetch_as_segments, rewrite_m3u8_route};

    const LIVE: &str = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n\
#EXTINF:2.002,live\nhttps://cdn/a/100.ts\n#EXTINF:2.002,live\nhttps://cdn/a/101.ts\n\
#EXT-X-TWITCH-PREFETCH:https://cdn/a/102.ts\n#EXT-X-TWITCH-PREFETCH:https://cdn/a/103.ts\n";

    // the prefetched segments become ordinary ones, as long as the last listed, after the listed ones
    #[test]
    fn prefetched_segments_are_played() {
        let out = prefetch_as_segments(LIVE);
        assert!(!out.contains("PREFETCH"), "{out}");
        assert!(out.ends_with("#EXTINF:2.002,live\nhttps://cdn/a/102.ts\n#EXTINF:2.002,live\nhttps://cdn/a/103.ts\n"), "{out}");
        assert!(out.contains("#EXT-X-MEDIA-SEQUENCE:100\n"));
    }

    // during an ad break the prefetched segments are ads too: left out, and the ad itself is dropped
    #[test]
    fn not_during_an_ad_break() {
        let p = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n#EXTINF:2.000,live\nhttps://cdn/a/5.ts\n\
#EXTINF:2.000,Amazon|123\nhttps://cdn/ad/6.ts\n#EXT-X-TWITCH-PREFETCH:https://cdn/ad/7.ts\n";
        let out = rewrite_m3u8_route(p, "https://cdn/a/", "http://127.0.0.1:1", "hls-live");
        assert!(!out.contains("ad%2F6") && !out.contains("ad%2F7") && !out.contains("PREFETCH"), "{out}");
        assert!(out.contains("hls-live?"), "{out}");
    }

    // the other routes leave the prefetch tags alone (players there ignore them)
    #[test]
    fn only_on_the_live_route() {
        let out = rewrite_m3u8_route(LIVE, "https://cdn/a/", "http://127.0.0.1:1", "hls-preview");
        assert!(out.contains("#EXT-X-TWITCH-PREFETCH:"), "{out}");
    }
}

#[cfg(test)]
mod streamlink_arg_tests {
    use super::{valid_quality, valid_twitch_login};

    #[test]
    fn qualities() {
        for ok in ["best", "worst", "audio_only", "720p60", "1080p60,1080p,best", "360p30,360p,480p30,480p,worst"] {
            assert!(valid_quality(ok), "{ok}");
        }
        for bad in ["", "--player=calc.exe", "-o", "best --output x", "best;rm", "../x", "best\n--record=x"] {
            assert!(!valid_quality(bad), "{bad}");
        }
    }

    #[test]
    fn logins() {
        for ok in ["xqc", "TheBurntPeanut", "a_b_1"] {
            assert!(valid_twitch_login(ok), "{ok}");
        }
        for bad in ["", "--help", "x y", "x/../y", "abcdefghijklmnopqrstuvwxyz", "x?y"] {
            assert!(!valid_twitch_login(bad), "{bad}");
        }
    }
}

#[cfg(test)]
mod segment_stream_tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    // a slow CDN: sends half a segment, waits, sends the rest. the player side must see the first half
    // well before the CDN finishes (the old code waited for all of it), and the whole body intact
    #[tokio::test]
    async fn segment_bytes_arrive_before_the_upstream_finishes() {
        let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_addr = upstream.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = upstream.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let _ = s.read(&mut buf).await;
            s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 200000\r\n\r\n").await.unwrap();
            s.write_all(&vec![1u8; 100_000]).await.unwrap();
            s.flush().await.unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
            s.write_all(&vec![2u8; 100_000]).await.unwrap();
        });
        let resp = reqwest::get(format!("http://{up_addr}/seg.m4s")).await.unwrap();

        let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let p_addr = proxy.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = proxy.accept().await.unwrap();
            super::stream_segment(&mut s, resp).await.unwrap();
        });
        let t0 = std::time::Instant::now();
        let mut player = tokio::net::TcpStream::connect(p_addr).await.unwrap();
        let mut got = Vec::new();
        let mut first_half_at = None;
        let mut buf = vec![0u8; 65536];
        loop {
            let n = player.read(&mut buf).await.unwrap();
            if n == 0 { break; }
            got.extend_from_slice(&buf[..n]);
            if first_half_at.is_none() && got.len() > 100_000 { first_half_at = Some(t0.elapsed()); }
        }
        let head_end = got.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        let head = String::from_utf8_lossy(&got[..head_end]).to_string();
        let body = &got[head_end..];
        assert!(head.contains("Content-Length: 200000") && head.contains("no-store"), "{head}");
        assert_eq!(body.len(), 200_000);
        assert!(body[..100_000].iter().all(|&b| b == 1) && body[100_000..].iter().all(|&b| b == 2));
        let first = first_half_at.unwrap();
        assert!(first < std::time::Duration::from_millis(600), "first half took {first:?}");
        assert!(t0.elapsed() >= std::time::Duration::from_millis(950));
    }
}

#[cfg(test)]
mod fuzz_tests {
    #[test]
    fn proxy_parsers_never_panic() {
        for s in crate::fuzz_support::strings(3, 40_000, 30) {
            let _ = super::pct_decode(&s);
            let _ = super::has_proxy_key(&s);
            let _ = super::has_proxy_key(&format!("/hls-proxy?{s}"));
            let _ = super::strip_twitch_ad_segments(&s);
            let _ = super::rewrite_m3u8_route(&s, "https://cdn.example/a/", "http://127.0.0.1:1", "hls-preview");
            let _ = super::rewrite_m3u8_route(&s, "https://cdn.example/a/", "http://127.0.0.1:1", "hls-proxy");
            let _ = super::rewrite_tag_uri_route(&s, "https://cdn.example/a/", "http://127.0.0.1:1", "hls-proxy");
            let _ = super::valid_quality(&s);
            let _ = super::valid_twitch_login(&s);
        }
    }

    // whatever the playlist, the ad filter only ever removes lines: every line it outputs is an input line,
    // or one of the two lines it may write itself (a moved sequence number, a discontinuity marker)
    #[test]
    fn ad_filter_only_removes() {
        for s in crate::fuzz_support::strings(4, 20_000, 30) {
            let out = super::strip_twitch_ad_segments(&s);
            for l in out.lines() {
                assert!(s.lines().any(|x| x == l) || l.starts_with("#EXT-X-MEDIA-SEQUENCE:") || l == "#EXT-X-DISCONTINUITY",
                    "invented line {l:?} from {s:?}");
            }
        }
    }
}

#[cfg(test)]
mod warm_buffer_tests {
    use super::WarmBuffer;

    fn bx(kind: &[u8; 4], body: usize) -> Vec<u8> {
        let mut b = ((8 + body) as u32).to_be_bytes().to_vec();
        b.extend_from_slice(kind);
        b.extend(std::iter::repeat(kind[0]).take(body));
        b
    }

    // a preloaded stream must always offer the player a clean start: the init segment, then whole fragments
    // from the second-newest one on, contiguous with what the pipeline reads next
    // fragments that don't start with a keyframe (ts_remux.rs) are never where a late joiner starts
    #[test]
    fn joins_at_marked_fragments_only() {
        let init = [bx(b"ftyp", 8), bx(b"moov", 40)].concat();
        let frag = |marked: bool, n: usize| [if marked { bx(b"styp", 16) } else { Vec::new() }, bx(b"moof", n), bx(b"mdat", 100)].concat();
        let all = [init.clone(), frag(true, 21), frag(false, 22), frag(true, 23), frag(false, 24), frag(false, 25)].concat();
        let newest = [frag(true, 23), frag(false, 24), frag(false, 25)].concat();
        let (found, at) = super::derive_join_facts(&all).unwrap();
        assert_eq!(found.unwrap(), init);
        assert_eq!(&all[at..], &newest[..]);
        assert_eq!(super::extract_init_from_session_head(&all).unwrap(), init);
        let mut w = WarmBuffer::new();
        for c in [all, frag(true, 26), frag(false, 27)].concat().chunks(7) { w.feed(c); }
        assert_eq!(w.start_bytes().unwrap(), [init, newest, frag(true, 26), frag(false, 27)].concat());
    }

    #[test]
    fn starts_with_init_then_newest_fragments() {
        let init = [bx(b"ftyp", 8), bx(b"moov", 40)].concat();
        let frag = |n: u8| [bx(b"moof", 16 + n as usize), bx(b"mdat", 200 + n as usize)].concat();
        let mut stream = init.clone();
        for n in 0..5 { stream.extend(frag(n)); }

        // fed in odd-sized pieces, like pipe reads
        let mut w = WarmBuffer::new();
        for piece in stream.chunks(37) { w.feed(piece); }
        let start = w.start_bytes().expect("a clean start");
        let expected = [init.clone(), frag(3), frag(4)].concat();
        assert_eq!(start, expected);

        // before anything is trimmed, the stream itself (from byte 0) is the start
        let mut early = WarmBuffer::new();
        early.feed(&[init.clone(), frag(0)].concat());
        assert_eq!(early.start_bytes().unwrap(), [init.clone(), frag(0)].concat());

        // nothing to start from yet: no fragment seen
        let mut none = WarmBuffer::new();
        none.feed(&init);
        assert!(none.start_bytes().is_none());
    }
}

#[cfg(test)]
mod locate_tool_tests {
    use super::locate_tool;
    use std::fs;

    fn touch(p: &std::path::Path) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, b"").unwrap();
    }

    #[test]
    fn finds_installs_that_are_not_on_path() {
        let base = std::env::temp_dir().join(format!("mosaic-locate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let lad = base.join("Local");
        let pf = base.join("Program Files");
        let lad_s = lad.to_string_lossy().to_string();
        let pfs = vec![pf.to_string_lossy().to_string()];

        // nothing installed
        assert_eq!(locate_tool("streamlink", None, Some(&lad_s), &pfs), None);
        assert_eq!(locate_tool("ffmpeg", None, Some(&lad_s), &pfs), None);

        // a system-wide streamlink (with its bundled ffmpeg), nothing on PATH
        let sl_machine = pf.join("Streamlink").join("bin").join("streamlink.exe");
        let ff_bundled = pf.join("Streamlink").join("ffmpeg").join("ffmpeg.exe");
        touch(&sl_machine);
        touch(&ff_bundled);
        assert_eq!(locate_tool("streamlink", None, Some(&lad_s), &pfs), Some(sl_machine.clone()));
        assert_eq!(locate_tool("ffmpeg", None, Some(&lad_s), &pfs), Some(ff_bundled.clone()));

        // a copy winget's uninstall set aside is never used
        touch(&lad.join("Microsoft").join("WinGet").join("Packages")
            .join("Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe_disabled").join("ffmpeg-8.1.1-full_build").join("bin").join("ffmpeg.exe"));
        assert_eq!(locate_tool("ffmpeg", None, Some(&lad_s), &pfs), Some(ff_bundled.clone()));

        // a per-user copy wins over the system-wide one; winget's ffmpeg over streamlink's bundled one
        let sl_user = lad.join("Programs").join("Streamlink").join("bin").join("streamlink.exe");
        touch(&sl_user);
        let ff_winget = lad.join("Microsoft").join("WinGet").join("Packages")
            .join("Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe").join("ffmpeg-8.0-full_build").join("bin").join("ffmpeg.exe");
        touch(&ff_winget);
        assert_eq!(locate_tool("streamlink", None, Some(&lad_s), &pfs), Some(sl_user.clone()));
        assert_eq!(locate_tool("ffmpeg", None, Some(&lad_s), &pfs), Some(ff_winget.clone()));

        // whatever is on PATH comes first, as for a plain launch
        let on_path = base.join("tools");
        touch(&on_path.join("streamlink.exe"));
        let path = std::env::join_paths([base.join("empty"), on_path.clone()]).unwrap();
        assert_eq!(locate_tool("streamlink", Some(&path), Some(&lad_s), &pfs), Some(on_path.join("streamlink.exe")));

        // other names aren't looked for anywhere but PATH
        assert_eq!(locate_tool("python", None, Some(&lad_s), &pfs), None);
        let _ = fs::remove_dir_all(&base);
    }
}

#[cfg(test)]
mod upstream_tests {
    use super::upstream_allowed;
    #[test]
    fn proxies_refuse_local_and_odd_addresses() {
        assert!(upstream_allowed("https://video-weaver.sea02.hls.ttvnw.net/v1/playlist/x.m3u8"));
        assert!(upstream_allowed("https://d2nvs31859zcd8.cloudfront.net/abc/chunked/index-dvr.m3u8"));
        assert!(upstream_allowed("http://example-cdn.example.com/seg.ts"));
        for bad in [
            "http://127.0.0.1:8080/", "http://localhost/x", "http://192.168.1.1/", "http://10.0.0.5/a",
            "http://[::1]/", "http://169.254.169.254/latest/meta-data/", "http://router/", "http://nas.local/",
            "file:///C:/Windows/win.ini", "ftp://example.com/", "httpx://example.com/", "", "not a url",
            "http://0.0.0.0/", "http://[::ffff:127.0.0.1]/",
        ] {
            assert!(!upstream_allowed(bad), "{bad} should be refused");
        }
    }
}
