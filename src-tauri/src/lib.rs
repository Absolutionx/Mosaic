// Mosaic, Rust backend (a library since the Android port: main.rs runs it on desktop, Tauri's mobile entry
// point on Android).
//
// playback (streamlink -> local HTTP relay -> MSE in the webview) lives in stream_relay.rs,
// including why it's built that way. this file wires up Tauri: app state, command registration,
// and the Helix commands that don't yet warrant their own module

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

mod anon_feed;
mod app_extras;
mod secret_store;
mod clip_range;
#[cfg(test)]
mod fuzz_support;
mod downloads;
mod http;
mod chat;
mod chat_commands;
mod deps_check;
mod direct_hls;
mod eventsub;
mod helix;
mod kick;
mod kick_chat;
mod kick_oauth;
mod login_page;
mod link_preview;
mod mp4_file;
mod native_live;
mod ts_remux;
mod vod_file;
mod notify_prefs;
mod oauth;
mod pubsub;
mod drop_prefs;
mod seventv_cosmetics;
mod whispers;
mod stream_relay;
mod seventv_events;
mod song_id;
mod track_id;
mod user_notes;
// the tray, its window placement memory and the close-to-tray handling exist on desktop only
#[cfg(desktop)]
mod tray;
mod icon_refresh;
#[cfg(all(windows, debug_assertions))]
mod hit_test_probe;
mod twitch_device_auth;
mod vod_progress;
mod watch_heartbeat;

// state for the active chat session: the oneshot sender that signals the running chat task to
// disconnect, the mpsc sender that pushes outgoing PRIVMSGs into it, and the logged-in user's
// credentials (if any) so the UI can tell whether sending is even possible
pub(crate) struct ChatState {
    pub(crate) stop_tx: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    pub(crate) outgoing_tx: Mutex<Option<tokio::sync::mpsc::UnboundedSender<chat::OutgoingMessage>>>,
    pub(crate) auth: Mutex<Option<chat::AuthCredentials>>,
}

impl Default for ChatState {
    fn default() -> Self {
        ChatState {
            stop_tx: Mutex::new(None),
            outgoing_tx: Mutex::new(None),
            auth: Mutex::new(None),
        }
    }
}

// one connection per watched channel; torn down on Stop
pub(crate) struct EventSubState {
    pub(crate) stop_tx: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

impl Default for EventSubState {
    fn default() -> Self {
        EventSubState { stop_tx: Mutex::new(None) }
    }
}

// account-level EventSub connection (whispers): started at login/startup and kept alive regardless of
// what's being watched, so whispers arrive app-wide. Separate from EventSubState, whose connection is
// per-channel and torn down on every channel switch.
pub(crate) struct WhisperEventSubState {
    pub(crate) stop_tx: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

impl Default for WhisperEventSubState {
    fn default() -> Self {
        WhisperEventSubState { stop_tx: Mutex::new(None) }
    }
}

// Runtime flags shared with the window-close handler.
//   close_to_tray: when true, the window's X hides to the tray (app keeps running to receive whispers
//     and live/category notifications) instead of quitting. Set from the frontend setting.
//   quitting: set true when the user chooses Quit (tray menu / real exit) so the close handler lets
//     the window actually close instead of hiding it.
pub(crate) struct AppFlags {
    pub(crate) close_to_tray: std::sync::atomic::AtomicBool,
    pub(crate) quitting: std::sync::atomic::AtomicBool,
}

impl Default for AppFlags {
    fn default() -> Self {
        AppFlags {
            // default ON: minimize to tray (the requested default). the frontend can flip it off.
            close_to_tray: std::sync::atomic::AtomicBool::new(!cfg!(target_os = "linux")),
            quitting: std::sync::atomic::AtomicBool::new(false),
        }
    }
}

// one connection per watched channel's emote set; torn down on Stop/switch, same pattern as EventSubState for a separate service
pub(crate) struct SevenTvEventsState {
    pub(crate) stop_tx: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

impl Default for SevenTvEventsState {
    fn default() -> Self {
        SevenTvEventsState { stop_tx: Mutex::new(None) }
    }
}

// true until the first time the frontend asks. distinguishes a real process launch from an
// in-process webview reload (F5): a reload hits the SAME host, so it sees the flag already cleared,
// while a fresh launch is a new process with a fresh `true`. this is what lets F5 resume the stream
// while a cold start correctly lands on Home. backend-side rather than sessionStorage on purpose: it
// keys off real process identity, so no webview storage-lifetime quirk (WebView2 vs WebKit) can fool it
struct LaunchState {
    fresh: AtomicBool,
}

impl Default for LaunchState {
    fn default() -> Self {
        Self { fresh: AtomicBool::new(true) }
    }
}

// whether THIS call is the first since the process started; clears the flag so every later call (i.e. every reload) returns false
#[tauri::command]
fn take_is_fresh_launch(state: State<LaunchState>) -> bool {
    state.fresh.swap(false, Ordering::SeqCst)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // WebView2 reads these from the environment when the webview starts: extra browser switches (one turns on
    // remote debugging, which hands full control of the page, and so of your Twitch login, to anything on this
    // computer that connects), a script-debugger pipe, and another browser engine or profile folder to run.
    // Any program running as you can set them for you, unnoticed. A release build clears them before any
    // webview exists; a dev build (debug_assertions) keeps them, for testing (dist/mosaic-dev-debug.bat)
    #[cfg(not(debug_assertions))]
    for var in [
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER",
        "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
        "WEBVIEW2_USER_DATA_FOLDER",
        "WEBVIEW2_RELEASE_CHANNEL_PREFERENCE",
        "WEBVIEW2_CHANNEL_SEARCH_KIND",
    ] {
        std::env::remove_var(var);
    }

    // kill the WebView2 white flash on startup (Windows): its surface renders white underneath web
    // content until the first paint, visible for a frame or two when the maximized window appears. the
    // native window backgroundColor doesn't cover this surface, and the WebView2 API path can still
    // flicker; Microsoft documents this env var (read before the webview is created) as the reliable fix.
    // format is AARRGGBB, must be 8 digits or it's treated as transparent. harmless on non-Windows
    std::env::set_var("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "FF0E0E10");

    // must happen before any TLS connection (before the chat WebSocket connects), rustls 0.23+ panics
    // on first use with no CryptoProvider installed. a process-wide, one-time setup call, unrelated to Tauri
    let _ = rustls::crypto::ring::default_provider().install_default();

    let builder = tauri::Builder::default();
    // must be the FIRST plugin registered (per its docs) so it runs before anything spawns windows/tray
    // icons for what would be a second, separate process. on a second launch this callback runs INSIDE
    // the already-running instance (the new process's main() never proceeds, the plugin exits it), so
    // restore_window brings the existing window forward instead of a second one appearing. desktop only:
    // Android runs one copy of an app by itself
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        tray::restore_window(app);
    }));
    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        // process (relaunch after update) and os (platform() gate in the updater banner). cross-platform, so registered unconditionally
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_os::init());
    // Settings > App > Start Mosaic with your computer. launches carry --autostart so "start minimized"
    // can tell them apart from you opening Mosaic yourself (app_extras::launched_at_startup). desktop only
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        Some(vec!["--autostart"]),
    ));

    // the app's own pages only: anything that tries to send a window to another address (an injected link or
    // form, a redirect) is refused. links still open in the browser through the opener plugin, and new
    // windows (target=_blank, middle-click) are already refused by Tauri's default
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("navigation-guard")
            .on_navigation(|_webview, url| app_extras::is_app_url(url))
            .build(),
    );

    // auto-updater (update-banner.js): the Windows installer, the .deb and the Mac app. a copy that came another way
    // (built from source on Linux) has no entry in latest.json and is never offered one. Android has its own
    // (phone-update.js)
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        // every page load (main window, picture-in-picture) gets the developer-tools policy, see app_extras
        .on_page_load(|webview, _payload| app_extras::apply_devtools_policy(webview))
        .setup(|app| {
            #[cfg(desktop)]
            tray::setup_tray(app).map_err(|e| e.to_string())?;

            // a pinned taskbar button can keep the previous version's icon after an update (icon_refresh.rs)
            icon_refresh::refresh_after_update(app.handle());

            // Linux: draw text the way Windows does. full hinting snaps letters to whole pixels and leaves uneven
            // gaps; slight only sharpens them top to bottom. "rgb" is what Windows calls ClearType: without it the
            // text is drawn in greys and looks softer. a screen set up as bgr or turned on its side keeps its order
            #[cfg(target_os = "linux")]
            if let Some(gtk) = gtk::Settings::default() {
                use gtk::prelude::GtkSettingsExt;
                gtk.set_gtk_xft_antialias(1);
                gtk.set_gtk_xft_hinting(1);
                gtk.set_gtk_xft_hintstyle(Some("hintslight"));
                if !matches!(gtk.gtk_xft_rgba().as_deref(), Some("bgr" | "vrgb" | "vbgr")) {
                    gtk.set_gtk_xft_rgba(Some("rgb"));
                }
            }

            // maximize the still-hidden main window before its first paint, so the webview paints at final size
            // and there's no resize when the frontend reveals it. the window is created hidden (visible:false)
            // and shown from JS only after the dark UI has painted; that, not a background color, is what actually
            // prevents the WebView2 white-surface flash that launching maximized otherwise causes (see tauri#14068)
            #[cfg(desktop)]
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.maximize();
                // dev builds: report what opens Snap Layouts over the header icons (hit_test_probe.rs)
                #[cfg(all(windows, debug_assertions))]
                if let Ok(h) = win.hwnd() {
                    hit_test_probe::start(h.0 as isize);
                }
            }

            // WebView2's native right-click menu (spelling suggestions) drawn in the app's style instead
            app_extras::install_skinned_context_menu(app.handle());
            // developer tools off in release builds unless Settings > App > Developer tools turns them on
            app_extras::apply_devtools_policy_all(app.handle());

            // installers left in the temp folder by earlier updates (see app_extras::remove_old_update_files)
            let app_name = app.package_info().name.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(30));
                app_extras::remove_old_update_files(&std::env::temp_dir(), &app_name);
            });

            // watch heartbeat: reports minute-watched so Twitch drops + channel points accrue while
            // watching. needs the device-login token (opt-in); no-ops without it. must be created here
            // since it needs the AppHandle to read that token.
            let heartbeat = std::sync::Arc::new(watch_heartbeat::WatchHeartbeatService::new(
                app.handle().clone(),
            ));
            heartbeat.start();
            app.manage(heartbeat);

            let pubsub = std::sync::Arc::new(pubsub::PubSubService::new(app.handle().clone()));
            app.manage(pubsub);

            let seventv = std::sync::Arc::new(seventv_cosmetics::SevenTvCosmetics::new(app.handle().clone()));
            app.manage(seventv);

            Ok(())
        })
        .manage(downloads::DownloadsState::default())
        .manage(LaunchState::default())
        .manage(ChatState::default())
        .manage(EventSubState::default())
        .manage(WhisperEventSubState::default())
        .manage(AppFlags::default())
        .manage(SevenTvEventsState::default())
        .manage(kick_chat::KickChatState::default())
        .manage(std::sync::Arc::new(stream_relay::StreamRelayState::default()))
        .invoke_handler(tauri::generate_handler![
            take_is_fresh_launch,
            clip_range::create_clip_range,
            track_id::identify_song,
            user_notes::get_user_note,
            user_notes::set_user_note,
            user_notes::get_user_note_ids,
            pubsub::pubsub_set_channel,
            pubsub::pubsub_clear,
            seventv_cosmetics::seventv_cosmetics_set_channel,
            seventv_cosmetics::seventv_cosmetics_clear,
            seventv_cosmetics::get_all_seventv_paints,
            seventv_cosmetics::get_all_seventv_badges,
            whispers::send_whisper,
            whispers::whisper_get_threads,
            whispers::whisper_get_thread,
            whispers::whisper_record,
            whispers::whisper_mark_read,
            whispers::whisper_total_unread,
            drop_prefs::get_hidden_drops,
            drop_prefs::set_drop_hidden,
            watch_heartbeat::heartbeat_set_target,
            watch_heartbeat::heartbeat_clear_target,
            watch_heartbeat::heartbeat_set_playing,
            stream_relay::start_stream,
            kick::get_kick_stream,
            kick::get_kick_channel_chat_info,
            kick::get_kick_live_dvr,
            kick::kick_followed_status,
            kick::kick_top_live_streams,
            kick::kick_live_streams_page,
            kick::kick_top_games,
            kick::kick_streams_for_category,
            kick::kick_streams_for_category_page,
            kick::kick_streams_for_game_names,
            kick::kick_search_categories,
            kick::kick_category_viewer_counts,
            kick::kick_channel_emotes,
            kick::kick_channel_videos,
            kick::kick_vod_playback,
            kick_oauth::kick_oauth_configured,
            kick_oauth::start_kick_oauth_login,
            kick_oauth::restore_kick_session,
            kick_oauth::kick_logout,
            kick_oauth::kick_send_chat_message,
            kick_chat::start_kick_chat,
            kick_chat::stop_kick_chat,
            stream_relay::get_vod_m3u8_url,
            stream_relay::resolve_clip_url,
            stream_relay::get_live_m3u8_url,
            stream_relay::get_live_preview_url,
            native_live::live_source,
            stream_relay::get_vod_preview_url,
            stream_relay::stop_stream,
            stream_relay::preload_set,
            stream_relay::get_available_qualities,
            stream_relay::get_available_vod_qualities,
            chat_commands::start_chat,
            chat_commands::stop_chat,
            oauth::start_oauth_login,
            oauth::start_device_login,
            oauth::poll_device_login,
            oauth::cancel_device_login,
            chat::chat_wake,
            app_extras::set_orientation,
            app_extras::haptic,
            app_extras::set_system_bars,
            app_extras::set_pip,
            app_extras::pip_keep_playing,
            app_extras::set_background_playback,
            app_extras::screen_on,
            app_extras::background_log,
            notify_prefs::get_notify_channels,
            notify_prefs::set_notify_channels,
            notify_prefs::get_notify_category_targets,
            notify_prefs::set_notify_category_targets,
            vod_progress::get_all_vod_progress,
            vod_progress::get_vod_progress,
            vod_progress::save_vod_progress,
            vod_progress::backfill_vod_progress_metadata,
            vod_progress::dismiss_vod_from_continue,
            oauth::restore_session,
            oauth::logout,
            chat_commands::fetch_global_badges,
            chat_commands::fetch_global_emotes,
            chat_commands::fetch_channel_badges,
            chat_commands::fetch_cheermotes,
            link_preview::fetch_link_preview,
            link_preview::fetch_storyboard_json,
            deps_check::check_stream_deps,
            deps_check::install_stream_deps,
            deps_check::check_streamlink_update,
            deps_check::update_streamlink,
            chat_commands::ban_user,
            chat_commands::unban_user,
            chat_commands::delete_chat_message,
            chat_commands::get_chat_settings,
            chat_commands::update_chat_settings,
            chat_commands::automod_process_message,
            chat_commands::get_user_id_for_login,
            chat_commands::start_eventsub,
            chat_commands::stop_eventsub,
            chat_commands::start_account_eventsub,
            chat_commands::stop_account_eventsub,
            chat_commands::set_close_to_tray,
            chat_commands::start_seventv_events,
            chat_commands::stop_seventv_events,
            chat_commands::send_chat_message,
            helix::get_followed_channels,
            helix::get_pinned_chat_messages,
            helix::get_hype_train,
            helix::get_channel_prediction,
            helix::get_followed_games,
            helix::get_recommended_streams,
            helix::get_recommended_games,
            helix::get_streams_for_game_ids,
            helix::get_channel_poll,
            helix::make_prediction,
            helix::vote_on_poll,
            helix::get_prediction_result,
            helix::get_badge_options,
            helix::set_chat_badge,
            helix::follow_channel,
            helix::search_twitch_channels,
            helix::get_channel_clips,
            helix::get_drop_campaigns,
            helix::drop_campaigns_more,
            helix::drops_autopilot_pick,
            helix::channel_points_tick,
            watch_heartbeat::heartbeat_status,
            watch_heartbeat::heartbeat_watching,
            watch_heartbeat::heartbeat_repair,
            watch_heartbeat::heartbeat_replay,
            helix::get_streak_rescue,
            downloads::start_vod_download,
            downloads::save_recent,
            downloads::cancel_vod_download,
            downloads::reveal_download,
            app_extras::launched_at_startup,
            app_extras::set_memory_saver,
            app_extras::set_page_visible,
            app_extras::context_menu_choose,
            app_extras::spell_suggest,
            app_extras::set_devtools_enabled,
            app_extras::open_devtools,
            app_extras::save_backup_file,
            app_extras::set_app_fullscreen,
            app_extras::set_pip_aspect,
            helix::create_clip,
            helix::get_channel_points,
            helix::get_drops_inventory,
            helix::claim_drop,
            helix::get_watch_streak,
            helix::share_watch_streak,
            helix::get_channel_rewards,
            helix::redeem_reward,
            helix::redeem_highlight_message,
            helix::redeem_random_emote,
            helix::get_channel_emotes,
            helix::get_available_emotes,
            helix::get_active_hype_trains,
            helix::get_follow_info,
            helix::get_subscription_info,
            helix::get_my_subscriptions,
            helix::get_onsite_notifications,
            helix::notifications_action,
            helix::get_prime_offers,
            helix::claim_prime_offer,
            helix::get_resub_notification,
            helix::share_resub,
            helix::unlock_chosen_emote,
            helix::unlock_modified_emote,
            twitch_device_auth::twitch_device_start,
            twitch_device_auth::twitch_device_poll,
            twitch_device_auth::twitch_device_connected,
            twitch_device_auth::twitch_device_logout,
            chat_commands::get_chatters,
            helix::get_streams_for_users,
            helix::get_stream_for_login,
            helix::get_user_by_login,
            helix::get_users_info,
            helix::get_top_live_streams,
            helix::get_live_streams_page,
            helix::get_streams_for_game_names,
            helix::get_top_games,
            helix::get_streams_for_game_id,
            helix::get_streams_for_game_page,
            helix::get_channel_about,
            helix::search_categories,
            helix::get_vod_chat_density,
            helix::get_vod_top_clips,
            helix::get_clip_info,
            helix::get_category_viewer_counts,
            helix::get_videos_for_login,
            helix::get_videos_for_users,
            helix::get_vod_muted_segments,
            helix::get_live_vod_info,
            helix::get_vod_chat
        ])
        // closing to the tray, picture-in-picture windows and window placement are desktop things; on Android
        // the system owns the one window
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            desktop_window_event(window, event);
            #[cfg(mobile)]
            let _ = (window, event);
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

// the main window's close / focus / move events on desktop: close to the tray, close picture-in-picture windows
// on a real quit, keep the page drawing when the window is back on screen, and remember its normal size
#[cfg(desktop)]
fn desktop_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "main" { return; }
    match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            use std::sync::atomic::Ordering;
            let flags = window.app_handle().state::<AppFlags>();
            let want_tray = flags.close_to_tray.load(Ordering::Relaxed);
            let quitting = flags.quitting.load(Ordering::Relaxed);

            if want_tray && !quitting {
                // minimize to tray instead of quitting: keep the process alive so whispers and
                // live/category notifications keep arriving. Cancel the real close, hide the
                // window, and tell the frontend to stop playback so it's lightweight/quiet.
                api.prevent_close();
                // where the window is, so restoring puts it back on this monitor even if Windows
                // moves it while hidden (monitors powering off), see tray::restore_window
                tray::remember_placement(window);
                let _ = window.hide();
                let _ = window.emit("hidden-to-tray", ());
                // and the page stops drawing: WebView2 kept rendering it in the tray (the glow, chat,
                // a lurking stream's frames) as if on screen. restore_window turns it back on
                app_extras::set_page_visible(window.app_handle().clone(), false);
                return;
            }

            // real quit path: close every PiP window (labels "pip" and "pip-*") so the app
            // doesn't linger headless with a PiP as its only window
            for (label, w) in window.app_handle().webview_windows() {
                if label == "pip" || label.starts_with("pip-") {
                    let _ = w.close();
                }
            }
        }
        tauri::WindowEvent::Destroyed => {
            // programmatic teardown: same PiP cleanup as the real-quit path above
            for (label, w) in window.app_handle().webview_windows() {
                if label == "pip" || label.starts_with("pip-") {
                    let _ = w.close();
                }
            }
        }
        // a focused window is on screen: its page must be drawing, whichever way it came back
        tauri::WindowEvent::Focused(true) => app_extras::set_page_visible(window.app_handle().clone(), true),
        // keep track of the window's normal (not maximized) size + position, see tray::restore_window
        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => tray::track_normal_bounds(window),
        _ => {}
    }
}

#[cfg(test)]
mod command_manifest_tests {
    // build.rs declares every app command for Tauri's per-window permissions, and a command left out is refused
    // in every window. this keeps that list, the invoke_handler list above and the main window's permission set
    // in step
    fn handler_commands() -> Vec<String> {
        let src = include_str!("lib.rs");
        let start = src.find("tauri::generate_handler![").expect("handler list") + "tauri::generate_handler![".len();
        let end = start + src[start..].find("])").expect("handler list end");
        src[start..end]
            .split(',')
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.rsplit("::").next().unwrap().to_string())
            .collect()
    }

    fn quoted(src: &str, after: &str) -> Vec<String> {
        let start = src.find(after).expect("list start") + after.len();
        let end = start + src[start..].find(']').expect("list end");
        src[start..end].split('"').skip(1).step_by(2).map(str::to_string).collect()
    }

    #[test]
    fn manifest_lists_every_command() {
        let mut handlers = handler_commands();
        let mut manifest = quoted(include_str!("../build.rs"), "APP_COMMANDS: &[&str] = &[");
        let mut granted: Vec<String> = quoted(include_str!("../permissions/main-window.toml"), "permissions = [")
            .into_iter()
            .map(|p| p.trim_start_matches("allow-").replace('-', "_"))
            .collect();
        handlers.sort();
        manifest.sort();
        granted.sort();
        assert_eq!(handlers, manifest, "build.rs APP_COMMANDS must match the invoke_handler list");
        assert_eq!(handlers, granted, "permissions/main-window.toml must allow every command");
    }
}
