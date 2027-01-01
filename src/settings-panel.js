// The Settings panel: every app setting in one place, grouped into sections with search. Values live in
// settings.js; changes save instantly (no Save button) and apply live where possible. main.js supplies the
// launchers for the editors that already exist (chat filter, hidden channels, Twitch connection).

import { getVersion } from "@tauri-apps/api/app";
import { cardStops, sizeForCols } from "./card-size.js";
import { DEFAULTS, getSetting, setSetting, onSettingChange, resetSettings, playChime } from "./settings.js";
import { pushEscape } from "./escape-stack.js";
import { isAndroid, openBackgroundLog } from "./mobile.js";
import { closeCommandPalette } from "./command-palette.js";
import { THEME_PRESETS, THEME_PARTS, presetById, isHex, CUSTOM_PARTS } from "./themes.js";
import { configureCustomize, startPicking, openEditor, changedParts, resetPart, customParts } from "./customize.js";
import { exportThemeCode, importThemeCode, savedLooks, saveLook, deleteLook, useLook, isCurrentLook } from "./theme-share.js";

let popEscape = null;       // this panel's entry on the shared Escape stack
let selectOwner = null;      // the button whose dropdown is open
let popSelectEscape = null; // the open dropdown's entry (Escape closes the dropdown before the panel)

let actions = {}; // { openChatFilter, openHiddenChannels, openTwitchConnection }
export function configureSettingsPanel(a) { actions = { ...actions, ...a }; }

const QUALITY_OPTIONS = [
  { value: "best", label: "Source (best)" },
  { value: "1080p60,1080p,best", label: "1080p" },
  { value: "720p60,720p,best", label: "720p" },
  { value: "480p,best", label: "480p" },
  { value: "360p,best", label: "360p" },
  { value: "audio_only", label: "Audio only" },
];

// sections -> rows. kinds: toggle, segmented, select, text, range, action, preview, info, group, themes
// (the preset picker), accent, color (one themeColors part), changes (customized parts), code (custom CSS),
// import (a theme code), allparts (every customizable part, searchable), looks (saved looks)
// desc: two lines at most. under: a toggle this one depends on, so it sits below
// it and only shows while that's on.
const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => ({ value: h, label: new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric" }) }));
const SECTIONS = [
  { id: "chat", label: "Chat", icon: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', rows: [
    { kind: "preview" },
    { kind: "group", title: "Look" },
    { kind: "segmented", id: "chatFontSize", title: "Text size", desc: "Size of chat messages. Auto is 13px, 15px on large windows.",
      options: [{ value: "auto", label: "Auto" }, ...[12, 13, 14, 16, 18].map((v) => ({ value: v, label: String(v) }))] },
    { kind: "segmented", id: "emoteScale", title: "Emote size", desc: "Emotes scale with the text size, then by this.",
      options: [{ value: 0.8, label: "Small" }, { value: 1, label: "Normal" }, { value: 1.3, label: "Large" }, { value: 1.6, label: "Huge" }] },
    { kind: "segmented", id: "usernameColors", title: "Username colors", desc: "Everyone's chosen color, or a calmer single color.",
      options: [{ value: "color", label: "Colorful" }, { value: "neutral", label: "Neutral" }] },
    { kind: "toggle", id: "showTimestamps", title: "Show timestamps", desc: "The time each message arrived, before the name." },
    { kind: "toggle", id: "zebraLines", title: "Alternating backgrounds", desc: "Subtle stripes between messages, easier to follow in fast chats." },
    { kind: "group", title: "Reading & typing" },
    { kind: "toggle", id: "pauseOnHover", title: "Pause chat on hover", desc: "Freeze scrolling while your mouse is over chat, like Twitch." },
    { kind: "select", id: "chatHistory", title: "Chat history", desc: "How many messages chat keeps.",
      options: [100, 250, 500, 1000].map((v) => ({ value: v, label: `${v} messages` })) },
    { kind: "segmented", id: "deletedMessages", title: "Deleted messages", desc: "Dimmed and struck through, or removed completely.",
      options: [{ value: "dim", label: "Dim" }, { value: "hide", label: "Hide" }] },
    { kind: "toggle", id: "asciiArt", title: "ASCII art", desc: "Fit chat art (Braille and block pictures) so it doesn't scramble." },
    { kind: "toggle", id: "chatSpellcheck", title: "Spell check", desc: "Underline misspelled words while you type. Right-click an underlined word for suggestions." },
    { kind: "toggle", id: "emoteColonTrigger", title: "\":\" opens emote suggestions", desc: "Type :name to see matching emotes. Tab always works." },
    { kind: "group", title: "Chat panel" },
    { kind: "segmented", id: "collapsedChat", title: "Collapsed chat", desc: "Hide chat completely, or keep a thin strip at the side. Hidden, a Show chat button on the video brings it back.",
      options: [{ value: "button", label: "Show chat button" }, { value: "strip", label: "Side strip" }] },
    { kind: "segmented", id: "chatOnPages", title: "Chat on other pages", desc: "Hide chat or keep it beside Home, Browse and Videos while you watch. With nothing playing, chat is always hidden there.",
      options: [{ value: "hide", label: "Hide" }, { value: "keep", label: "Keep showing" }] },
    { kind: "toggle", id: "chatOverlay", title: "Chat overlay", desc: "In theater mode and fullscreen, show chat over the video instead of beside it." },
    { under: "chatOverlay", kind: "toggle", id: "chatOverlayInput", title: "Type in the overlay", desc: "Move the chat box into the overlay, with its emotes. Press Enter to jump into it, Escape to leave it." },
    { under: "chatOverlay", kind: "action", title: "Overlay position", desc: "Puts the overlay back on the right. Drag its handle to move it and its corner to resize it.", button: "Reset",
      run: () => { setSetting("chatOverlayRect", null); return "Reset"; } },
    { kind: "group", title: "Mentions & highlights" },
    { kind: "toggle", id: "highlightMentions", title: "Highlight my name", desc: "Messages that mention you stand out." },
    { kind: "segmented", id: "mentionsButton", title: "Mentions button", desc: "The @ button by the chat header counts the messages that mention you, and lists them.",
      options: [{ value: "always", label: "Always" }, { value: "mentioned", label: "When mentioned" }, { value: "hidden", label: "Hidden" }] },
    { kind: "text", id: "highlightKeywords", title: "Highlight keywords", desc: "Also highlight these words (comma-separated).", placeholder: "e.g. drops, giveaway" },
    { kind: "toggle", id: "highlightSound", title: "Sound on highlight", desc: "A soft chime when a highlighted message arrives." },
    { kind: "toggle", id: "firstChatterGlow", title: "First-time chatter glow", desc: "A soft glow on someone's first message in the channel." },
    { kind: "toggle", id: "highlightedGlow", title: "Highlighted message glow", desc: "The glow on messages highlighted with channel points." },
    { kind: "group", title: "Emotes & names" },
    { kind: "toggle", id: "emotes7tv", title: "7TV emotes", desc: "Applies the next time you open a channel." },
    { kind: "toggle", id: "emotesBttv", title: "BetterTTV emotes", desc: "Applies the next time you open a channel." },
    { kind: "toggle", id: "emotesFfz", title: "FrankerFaceZ emotes", desc: "Applies the next time you open a channel." },
    { kind: "toggle", id: "emoteHoverCard", title: "Emote cards on hover", desc: "Hovering an emote shows a bigger preview, where it's from and who made it." },
    { kind: "toggle", id: "sevenTvPaints", title: "7TV name paints", desc: "Gradient and image colors on usernames. Applies to new messages." },
    { under: "sevenTvPaints", kind: "toggle", id: "sevenTvPaintsAnimate", title: "Animate name paints", desc: "The paints' colors slowly flow. Uses noticeably more CPU in busy chats." },
    { kind: "group", title: "Badges" },
    { kind: "toggle", id: "showBadges", title: "Show badges", desc: "Badges next to names." },
    { under: "showBadges", kind: "toggle", id: "hideBitsBadges", title: "Hide Bits badges", desc: "Cheer / Bits badges." },
    { under: "showBadges", kind: "toggle", id: "hidePredictionBadges", title: "Hide prediction badges", desc: "The blue/pink badges shown during predictions." },
    { kind: "group", title: "Cards & banners" },
    { kind: "toggle", id: "clipCards", title: "Clip cards", desc: "Twitch clip links become cards you can play right in Mosaic." },
    { kind: "segmented", id: "linkPreviews", title: "Link previews", desc: "A preview when you hover a link. The link's site sees your IP address, so only well-known sites are previewed by default. With All sites, anyone who posts a link can see your IP.",
      options: [{ value: "off", label: "Off" }, { value: "known", label: "Well-known sites" }, { value: "all", label: "All sites" }] },
    { kind: "toggle", id: "pinnedBanner", title: "Pinned messages", desc: "Show a channel's pinned message above chat." },
    { kind: "toggle", id: "predictionsPolls", title: "Predictions & polls", desc: "Show them above chat, with betting and voting." },
    { kind: "toggle", id: "hypeGiftBanners", title: "Hype train & gift banners", desc: "Banners for hype trains and big gift-sub drops. Click the hype train banner for details." },
    { kind: "toggle", id: "hypeTrainCelebrate", title: "Hype train level-up celebration", desc: "Confetti over the video when a hype train levels up. Toned down with Reduce motion." },
    { kind: "toggle", id: "hypeTrainSound", title: "Hype train level-up sound", desc: "Play the chime when the train levels up." },
    { kind: "group", title: "Filters" },
    { kind: "action", title: "Chat filter", desc: "Hide messages by word, user or emote.", button: "Edit filter…", run: () => { closeSettingsPanel(); actions.openChatFilter?.(); } },
    { kind: "action", title: "Hidden channels", desc: "Channels you've hidden from Home, Browse and the sidebar.", button: "Manage…", run: () => { closeSettingsPanel(); actions.openHiddenChannels?.(); } },
  ]},
  { id: "player", label: "Player", icon: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m10 9 5 3-5 3z"/>', rows: [
    { kind: "group", title: "Quality & loading" },
    { kind: "select", id: "defaultQuality", title: "Default quality", desc: "The quality streams and VODs start at, or the best a stream offers.", options: QUALITY_OPTIONS },
    { kind: "toggle", id: "lowLatency", title: "Low latency", desc: "Closer to live, but shaky connections stop to load more often. Starts with the next stream." },
    { kind: "toggle", id: "catchUpToLive", title: "Catch up to live", desc: "Play slightly faster (up to 1.2x) when you fall a few seconds behind." },
    { kind: "select", id: "liveRewindSecs", title: "Live rewind", desc: "How far back you can rewind instantly. Starts with the next stream. Each minute of 1080p takes about 45 MB of memory.",
      options: [{ value: 30, label: "30 seconds" }, { value: 60, label: "1 minute" }, { value: 120, label: "2 minutes" }] },
    { kind: "segmented", id: "dvrChat", title: "Chat while rewound", desc: "Rewinding a live stream: keep the live chat so you can still talk (as Twitch does), or see chat from that moment in the stream.",
      options: [{ value: "live", label: "Live chat" }, { value: "replay", label: "Chat replay" }] },
    { kind: "toggle", id: "builtinLoader", title: "Built-in stream loader", desc: "Mosaic loads Twitch streams, videos, clips and downloads by itself. Turn it off to use Streamlink and FFmpeg, which have to be installed. Starts with the next stream." },
    { kind: "action", title: "Built-in stream loader feedback", desc: "Tell me what works and what doesn't. Opens a page on GitHub in your browser.", button: "Send",
      run: () => actions.sendLoaderFeedback?.() },
    { kind: "group", title: "Sound" },
    { kind: "range", id: "defaultVolume", title: "Default volume", desc: "For channels you haven't set a volume on.", min: 0, max: 100, step: 5, unit: "%" },
    { kind: "toggle", id: "rememberVolume", title: "Remember volume per channel", desc: "Each channel starts at the volume you last used for it." },
    { kind: "toggle", id: "audioNormalize", title: "Normalize volume", desc: "Turns loud moments down and quiet talking up." },
    { under: "audioNormalize", kind: "segmented", id: "audioNormalizeStrength", title: "Normalization strength", desc: "Light keeps more of the original dynamics; Strong evens things out the most.",
      options: [{ value: "light", label: "Light" }, { value: "balanced", label: "Balanced" }, { value: "strong", label: "Strong" }] },
    { kind: "group", title: "Mouse & keys" },
    { kind: "segmented", id: "clickToPause", title: "Click the video to pause", desc: "Clicking the picture plays or pauses it. A paused live stream freezes while the broadcast goes on, so it's VODs only by default.",
      options: [{ value: "off", label: "Off" }, { value: "vods", label: "VODs" }, { value: "always", label: "Always" }] },
    { kind: "toggle", id: "dblclickFullscreen", title: "Double-click for fullscreen", desc: "Double-click the picture to go fullscreen, and again to leave. While this is on, a single click to pause reacts a moment later." },
    { kind: "segmented", id: "wheelVolume", title: "Scroll for volume", desc: "The mouse wheel over the player changes the volume. Theater only leaves scrolling the page alone everywhere else.",
      options: [{ value: "off", label: "Off" }, { value: "theater", label: "Theater only" }, { value: "always", label: "Always" }] },
    { kind: "toggle", id: "mediaKeys", title: "Media keys", desc: "Your keyboard's play/pause key works on the player. Windows' media controls do too. On a VOD, the skip keys jump 10 seconds." },
    { kind: "segmented", id: "seekStep", title: "Arrow-key seek", desc: "How far the arrow keys jump. Shift doubles it.",
      options: [5, 10, 30].map((v) => ({ value: v, label: `${v}s` })) },
    { kind: "group", title: "Theater & layout" },
    { kind: "toggle", id: "autoTheater", title: "Auto theater mode", desc: "Collapse the sidebar when a stream starts, for a wider video." },
    { kind: "segmented", id: "theaterTopBar", title: "Top bar in theater mode", desc: "Hide it for the most room, or keep the tabs and search box handy.",
      options: [{ value: "hide", label: "Hide" }, { value: "keep", label: "Keep" }] },
    { kind: "toggle", id: "rememberLayout", title: "Remember my layout", desc: "Keep chat, theater mode and full screen the way you left them. Full screen (F11) comes back if you closed Mosaic in it." },
    { kind: "toggle", id: "vodsUnderPlayer", title: "Past broadcasts under the player", desc: "Scroll down past the video for the channel's latest broadcasts. They're above its About. Twitch channels, outside theater mode." },
    { kind: "group", title: "On the video" },
    { kind: "toggle", id: "streamInfoOverlay", title: "Stream info on hover", desc: "The channel, title and viewers over the video when you hover it." },
    { kind: "segmented", id: "ambientGlow", title: "Ambient glow", desc: "A soft glow in the space around the video that follows the stream's colors.",
      options: [{ value: "off", label: "Off" }, { value: "subtle", label: "Subtle" }, { value: "normal", label: "Normal" }, { value: "strong", label: "Strong" }] },
    { kind: "toggle", id: "richGlow", title: "Animated glows", desc: "Hype train glows pulse, the live dot breathes and Ambient glow looks softer. Uses noticeably more CPU and graphics." },
    { kind: "group", title: "When you leave" },
    { kind: "segmented", id: "leavePlayer", title: "When you leave the player", desc: "When you go to Home, Browse or Videos: watch in a small corner player, just listen, or stop the stream.",
      options: [{ value: "mini", label: "Mini player" }, { value: "keep", label: "Keep playing" }, { value: "stop", label: "Stop" }] },
    { kind: "toggle", id: "autoPipOnBlur", title: "Pop out when you switch apps", desc: "Move the stream to a floating window when Mosaic loses focus." },
    { kind: "segmented", id: "lurkMode", title: "Lurk mode", desc: "While Mosaic is minimized or in the tray, play Twitch streams as audio only. Points, drops and watch streaks keep counting, with far less work for your computer.",
      options: [{ value: "off", label: "Off" }, { value: "audio", label: "Audio only" }, { value: "muted", label: "Muted" }] },
    { kind: "group", title: "Offline & raids" },
    { kind: "segmented", id: "offlineView", title: "Offline channels", desc: "What you see when you open a channel that isn't live.",
      options: [{ value: "videos", label: "Past broadcasts" }, { value: "message", label: "Offline note" }] },
    { kind: "toggle", id: "playWhenLive", title: "Play when the channel goes live", desc: "Start the stream when an offline channel you have open goes live. Checked every 30 seconds." },
    { kind: "segmented", id: "followRaids", title: "Follow raids", desc: "What to do when the channel you're watching raids someone. Automatically shows a 5-second countdown you can cancel.",
      options: [{ value: "auto", label: "Automatically" }, { value: "ask", label: "Ask me" }, { value: "off", label: "Off" }] },
    { kind: "group", title: "Past broadcasts" },
    { kind: "segmented", id: "vodSpeed", title: "Playback speed", desc: "The speed VODs play at. The speed button in the player and the < / > keys change it too.",
      options: [0.75, 1, 1.25, 1.5, 1.75, 2].map((v) => ({ value: v, label: v === 1 ? "1×" : `${v}×` })) },
    { kind: "segmented", id: "skipMutedSegments", title: "Muted sections", desc: "What to do where a VOD's sound was muted for copyright. Ask shows a Skip button on the player. Needs the Twitch login.",
      options: [{ value: "off", label: "Play" }, { value: "ask", label: "Ask" }, { value: "auto", label: "Skip" }] },
    { kind: "toggle", id: "mutedSegments", title: "Muted-segment markers", desc: "Where the VOD's audio was muted for copyright." },
    { kind: "toggle", id: "vodHeatmap", title: "Chat heatmap", desc: "Chat activity drawn above the VOD seek bar." },
    { kind: "toggle", id: "vodTopClips", title: "Top clips", desc: "Markers and a list of the VOD's most-viewed clips." },
    { kind: "toggle", id: "seekThumbnails", title: "Seek thumbnails", desc: "Preview images when you hover the VOD seek bar." },
    { kind: "group", title: "Preloading" },
    { kind: "toggle", id: "preloadFavorites", title: "Preload favorites", desc: "Live favorites load in the background, so they open instantly. Each one uses about as much data as watching it." },
    { under: "preloadFavorites", kind: "segmented", id: "preloadCount", title: "How many to preload", desc: "Live favorites loading at once, besides the one you're watching.",
      options: [{ value: 1, label: "1" }, { value: 2, label: "2" }, { value: 3, label: "3" }, { value: 4, label: "4" }] },
    { under: "preloadFavorites", kind: "action", title: "Channels to preload", desc: "Pick which favorites to preload. With none picked, any live favorite can be.", button: "Choose…", run: () => { closeSettingsPanel(); actions.openPreloadPicker?.(); } },
  ]},
  { id: "notifications", label: "Notifications", icon: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>', rows: [
    { kind: "group", title: "Alerts" },
    { kind: "toggle", id: "notifyGoLive", title: "Go-live notifications", desc: "When a channel you turned the bell on for goes live." },
    { kind: "toggle", id: "notifyCategory", title: "Category notifications", desc: "When a channel switches to a category you asked about." },
    { kind: "toggle", id: "notifyWhispers", title: "Whisper notifications", desc: "When a whisper arrives while Mosaic isn't the focused window." },
    { kind: "toggle", id: "hypeTrainNotify", title: "Hype train notifications", desc: "When a channel you follow starts a hype train." },
    { kind: "group", title: "Subscriptions" },
    { kind: "toggle", id: "notifySubExpiry", title: "Subscription ending reminders", desc: "Before a subscription that won't renew runs out. That's gifted, Prime and canceled ones. Needs the Twitch device login." },
    { under: "notifySubExpiry", kind: "select", id: "subExpiryDays", title: "Remind me", desc: "How far ahead. A second reminder comes on the last day.",
      options: [1, 3, 7, 14].map((v) => ({ value: v, label: v === 1 ? "1 day before" : `${v} days before` })) },
    { kind: "toggle", id: "subEndingNotice", title: "Show it on the channel", desc: "When a sub that won't renew ends within 3 days, the Subscribed button and a line in chat say so." },
    { kind: "group", title: "Sound" },
    { kind: "toggle", id: "notifySound", title: "Notification sound", desc: "Play Mosaic's chime with notifications." },
    { under: "notifySound", kind: "range", id: "notifyVolume", title: "Sound volume", desc: "How loud the chime is, for notifications and the chat highlight sound.",
      min: 0, max: 200, step: 5, unit: "%", preview: () => playChime({ preview: true }) },
    { kind: "group", title: "Quiet hours" },
    { kind: "toggle", id: "quietHours", title: "Quiet hours", desc: "No notifications or chat mention chimes between the times below." },
    { under: "quietHours", kind: "select", id: "quietStart", title: "From", desc: "", options: HOUR_OPTIONS },
    { under: "quietHours", kind: "select", id: "quietEnd", title: "Until", desc: "", options: HOUR_OPTIONS },
  ]},
  { id: "sidebar", label: "Sidebar", icon: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>', rows: [
    { kind: "group", title: "Channels" },
    { kind: "select", id: "liveChannelsSource", title: "Live Channels shows", desc: "The list under the channels you follow. Everything but Top channels needs your account linked.",
      options: [{ value: "recommended", label: "Recommended for you" }, { value: "top", label: "Top channels" }, { value: "categories", label: "Channels in categories you follow" }] },
    { kind: "segmented", id: "liveChannelsCount", title: "Live Channels count", desc: "How many to list before Show More.",
      options: [{ value: -1, label: "None" }, { value: 5, label: "5" }, { value: 10, label: "10" }, { value: 15, label: "15" }, { value: 20, label: "20" }, { value: 0, label: "All" }] },
    { kind: "segmented", id: "sidebarCategories", title: "Categories", desc: "A list of categories under Live Channels. Click one to open it. Needs your account linked.",
      options: [{ value: "recommended", label: "Recommended" }, { value: "followed", label: "Followed" }, { value: "off", label: "Off" }] },
    { kind: "segmented", id: "followedShown", title: "Followed channels shown", desc: "How many followed channels to list before Show More.",
      options: [{ value: 8, label: "8" }, { value: 15, label: "15" }, { value: 25, label: "25" }, { value: 0, label: "All" }] },
    { kind: "toggle", id: "showOfflineFollowed", title: "Show offline channels", desc: "List followed channels that aren't live." },
    { kind: "segmented", id: "favoritesOrder", title: "Favorites order", desc: "Drag a favorite in the sidebar (or press Alt+Up / Alt+Down) to set your own order. MultiView and preloading follow it too.",
      options: [{ value: "live", label: "Live first" }, { value: "custom", label: "My order" }] },
    { kind: "segmented", id: "followedSort", title: "Sort followed channels", desc: "Live channels always come first.",
      options: [{ value: "viewers", label: "By viewers" }, { value: "name", label: "By name" }] },
    { kind: "group", title: "Hovering a channel" },
    { kind: "toggle", id: "hoverPreviews", title: "Hover previews", desc: "A live preview card when you hover a channel." },
    { under: "hoverPreviews", kind: "segmented", id: "hoverPreviewDelay", title: "Preview delay", desc: "How long to hover before the card appears.",
      options: [{ value: 150, label: "Fast" }, { value: 350, label: "Normal" }, { value: 700, label: "Slow" }] },
    { kind: "toggle", id: "offlineHoverVod", title: "Latest video when offline", desc: "Hovering a channel that isn't live shows its newest broadcast. When it was and how long." },
    { kind: "group", title: "Extras" },
    { kind: "toggle", id: "sidebarVideosBtn", title: "Videos button", desc: "Hovering a followed channel shows a button that goes straight to its past broadcasts." },
    { kind: "toggle", id: "hypeGlow", title: "Hype train glow", desc: "Channels with a hype train glow in the list." },
  ]},
  { id: "home", label: "Home & MultiView", icon: '<path d="m3 11 9-8 9 8"/><path d="M5 10v10h14V10"/>', rows: [
    { kind: "group", title: "Home" },
    { kind: "toggle", id: "homeLauncher", title: "MultiView launcher", desc: "Live favorites at the top of Home, ready to watch together. Channels with their bell on count too. Off, Home always starts with the top streams." },
    { kind: "toggle", id: "homeFollowedOnly", title: "Only channels you follow", desc: "Home shows the live channels you follow and nothing else. No top streams, recommended or category rows. Twitch only." },
    { kind: "toggle", id: "homeContinueRow", title: "Continue where you left off", desc: "The row of VODs you were partway through." },
    { kind: "toggle", id: "homeRecommendedRow", title: "Live channels we think you'll like", desc: "Twitch's picks for you once your account is linked, popular streams until then." },
    { kind: "toggle", id: "homeCategoryRows", title: "Category rows", desc: "Who's live in the categories you follow, or that Twitch recommends." },
    { kind: "segmented", id: "browseShortcuts", title: "Categories at the top of Browse", desc: "Twitch's picks for you, the ones you follow, or the same few for everyone. The first two need your account linked.",
      options: [{ value: "recommended", label: "Recommended" }, { value: "followed", label: "Followed" }, { value: "usual", label: "Standard" }] },
    { kind: "toggle", id: "browseFeatured", title: "Large top category in Browse", desc: "The most watched category, bigger, with its top streams beside it." },
    { kind: "toggle", id: "livePreviews", title: "Video on hover", desc: "Hovering a stream or VOD plays it there, muted. On Home, Browse, a channel's Videos and the sidebar's preview card." },
    { kind: "group", title: "MultiView" },
    { kind: "segmented", id: "multiviewLayout", title: "Default layout", desc: "Focus puts one stream big once there are 3 or more. The Home launcher uses its own choice.",
      options: [{ value: "spotlight", label: "Focus" }, { value: "grid", label: "Grid" }] },
    { kind: "segmented", id: "multiviewQuality", title: "Quality", desc: "Auto plays each stream at the quality that fits its size. That's much easier on your graphics card and connection. You can still pick one per stream.",
      options: [{ value: "auto", label: "Auto" }, { value: "best", label: "Source" }] },
    { kind: "toggle", id: "multiviewKeep", title: "Keep playing while you browse", desc: "MultiView's Browse button shrinks your streams into a bar at the bottom, and stream cards get a + that adds to it. They play at low quality while they're small." },
    { kind: "segmented", id: "multiviewSound", title: "Sound when opening", desc: "Which stream you hear when MultiView opens.",
      options: [{ value: "first", label: "First stream" }, { value: "muted", label: "All muted" }] },
  ]},
  { id: "twitch", label: "Twitch account", icon: '<path d="M4 3h16v11l-4 4h-4l-3 3H7v-3H4z"/><path d="M11 7v5M16 7v5"/>', rows: [
    { kind: "action", title: "Link account", desc: "Twitch asks for this once more, for drops, channel points, recommendations, pinned messages, predictions and polls.", button: "Manage…", run: () => { closeSettingsPanel(); actions.openTwitchConnection?.(); } },
    { kind: "toggle", id: "autoClaimDrops", title: "Auto-claim drops", desc: "Claim Twitch Drops as soon as they're ready." },
    { kind: "segmented", id: "dropsAutopilot", title: "Drops autopilot", desc: "When your drops stream ends, find another with the same campaign. Automatically switches after a 10-second countdown you can cancel.",
      options: [{ value: "ask", label: "Ask" }, { value: "auto", label: "Automatically" }, { value: "off", label: "Off" }] },
    { kind: "toggle", id: "autoClaimBonus", title: "Auto-claim channel points bonus", desc: "Claims the bonus chest while you watch. Within about a minute of it appearing." },
  ]},
  { id: "appearance", label: "Appearance", icon: '<circle cx="13.5" cy="6.5" r="1.5"/><circle cx="17.5" cy="10.5" r="1.5"/><circle cx="8.5" cy="7.5" r="1.5"/><circle cx="6.5" cy="12.5" r="1.5"/><path d="M12 2a10 10 0 0 0 0 20c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.4A5.6 5.6 0 0 0 22 9.9C22 5.5 17.5 2 12 2z"/>', rows: [
    { kind: "group", title: "Theme" },
    { kind: "themes", title: "Theme", desc: "A starting look for the whole app. Your color changes below go on top of it." },
    { kind: "accent", title: "Accent color", desc: "Buttons, the seek bar, Drops tags, highlights and glows. Theme uses the theme's own color. Platform uses Twitch purple, and Kick green in Kick mode." },
    { kind: "cardsize", id: "cardSize", title: "Card size", desc: "How big the cards on Home, Browse and Videos are. Each step puts one stream more or fewer on a row." },
    { kind: "looks", title: "Saved looks", desc: "Save your whole look under a name, and click one to switch to it. A look is the theme, colors, customized parts and custom CSS." },
    { kind: "group", title: "Colors" },
    ...THEME_PARTS.map((p) => ({ kind: "color", part: p.key, title: p.title, desc: p.desc })),
    { kind: "action", title: "Reset colors", desc: "Go back to the theme's own colors.", button: "Reset",
      run: () => { setSetting("themeColors", {}); return "Reset"; } },
    { kind: "group", title: "Customize" },
    { kind: "action", title: "Customize parts", desc: "Click anything in Mosaic to change its colors and corners, or hide it.", button: "Start",
      run: () => { closeSettingsPanel(); configureCustomize({ onDone: () => openSettingsPanel("appearance", "Your changes") }); startPicking(); } },
    { kind: "changes", title: "Your changes", desc: "Parts you've customized." },
    { kind: "allparts", title: "All parts", desc: "Everything you can customize, in one list. It includes things that only show up now and then, like hype trains, raids and predictions." },
    { kind: "action", title: "Reset all parts", desc: "Undo every part you've customized.", button: "Reset", danger: true, confirm: true,
      run: () => { setSetting("customParts", {}); return "Reset"; } },
    { kind: "group", title: "Custom CSS" },
    { kind: "toggle", id: "customCssOn", title: "Use custom CSS", desc: "Turn this off to go back to normal at once, without losing what you wrote." },
    { kind: "code", id: "customCss", title: "Custom CSS", desc: "Your own CSS rules, applied on top of everything. Only paste CSS you understand: it can make Mosaic hard to use. If it hides Settings, press Ctrl+Alt+Shift+S to switch it off until you restart." },
    { kind: "group", title: "Share" },
    { kind: "action", title: "Copy theme code", desc: "Your whole look as one code you can keep or send to someone. The theme, colors, customized parts and custom CSS.", button: "Copy",
      run: async () => copyThemeCode() },
    { kind: "import", title: "Use a theme code", desc: "Paste a code someone shared. It replaces your current look. That's the theme, colors, parts and custom CSS." },
  ]},
  { id: "app", label: "App", icon: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18"/>', rows: [
    { kind: "group", title: "Start & close" },
    { kind: "toggle", id: "autostart", title: "Start with your computer", desc: "Open Mosaic when you sign in." },
    { under: "autostart", kind: "toggle", id: "startMinimized", title: "Start minimized", desc: "When Mosaic starts with your computer, go straight to the tray." },
    { kind: "toggle", id: "rememberWindow", title: "Remember window position", desc: "Open where you left the window last time. Its size, position and screen, maximized or not. Off, Mosaic always opens maximized on the main screen." },
    { kind: "toggle", id: "closeToTray", title: "Minimize to tray on close", desc: "Closing the window keeps Mosaic running in the system tray." },
    { kind: "group", title: "Tabs & header" },
    { kind: "segmented", id: "startTab", title: "Open on", desc: "The page Mosaic shows when it starts.",
      options: [{ value: "home", label: "Home" }, { value: "browse", label: "Browse" }, { value: "videos", label: "Videos" }] },
    { kind: "segmented", id: "headerStyle", title: "Header", desc: "Compact moves Settings, Luna benefits and the Twitch/Kick switch into a menu under your profile picture.",
      options: [{ value: "full", label: "Full" }, { value: "compact", label: "Compact" }] },
    { kind: "pick", id: "headerTabs", title: "Tabs that stay out", desc: "The ones you turn off slide out when your mouse is over the tabs.",
      options: [{ value: "browse", label: "Browse" }, { value: "videos", label: "Videos" }, { value: "multiview", label: "MultiView" }, { value: "drops", label: "Drops" }] },
    { kind: "toggle", id: "showBrowseTab", title: "Browse tab", desc: "Categories and live channels across Twitch." },
    { under: "showBrowseTab", kind: "toggle", id: "followingTab", title: "Following tab on Browse", desc: "Everyone you follow and the categories you follow, on one page." },
    { kind: "toggle", id: "showVideosTab", title: "Videos tab", desc: "New past broadcasts from the channels you follow, in one list or by channel." },
    { under: "showVideosTab", kind: "toggle", id: "videosContinue", title: "Continue watching on Videos", desc: "Start the Videos tab with the videos you're partway through, as on Home." },
    { kind: "toggle", id: "showMultiViewTab", title: "MultiView tab", desc: "Watch several streams at once. Still opens from the command palette (Ctrl+K) when hidden." },
    { kind: "toggle", id: "showDropsTab", title: "Drops tab", desc: "Your Twitch Drops progress and campaigns." },
    { kind: "toggle", id: "lunaButton", title: "Amazon Luna button", desc: "The crown with the games and loot you can claim with Prime." },
    { kind: "toggle", id: "notificationsButton", title: "Notifications button", desc: "The bell with your Twitch notifications. Needs your account linked." },
    { kind: "group", title: "Display" },
    { kind: "segmented", id: "uiZoom", title: "Interface zoom", desc: "Scale the whole app, for small or high-resolution screens.",
      options: [0.9, 1, 1.1, 1.25].map((v) => ({ value: v, label: `${Math.round(v * 100)}%` })) },
    { kind: "toggle", id: "reduceMotion", title: "Reduce motion", desc: "Turn off animations and glows." },
    { kind: "group", title: "Updates" },
    { kind: "toggle", id: "autoUpdateCheck", title: "Check for updates automatically", desc: "At startup and every 15 minutes." },
    { kind: "action", title: "Check for updates", desc: "", button: "Check now", run: async () => actions.checkForUpdatesNow?.() },
    { kind: "toggle", id: "showWhatsNew", title: "Show what's new after updates", desc: "A list of what changed, the first time Mosaic starts after an update." },
    { kind: "action", title: "What's new", desc: "What changed in this version and the ones before it.", button: "Open",
      run: () => { closeSettingsPanel(); actions.openWhatsNew?.(); } },
    { kind: "group", title: "Help & stats" },
    { kind: "action", title: "Welcome tour", desc: "A look around Mosaic in short parts.", button: "Open",
      run: () => { closeSettingsPanel(); actions.openWelcome?.(); } },
    { kind: "action", title: "Keyboard shortcuts", desc: "Every key Mosaic answers to. Press ? anywhere to see them.", button: "Show",
      run: () => { closeSettingsPanel(); actions.openShortcuts?.(); } },
    { kind: "action", title: "Watch stats", desc: "How much you've watched, your top channels and your streak.", button: "Open",
      run: () => { closeSettingsPanel(); actions.openWatchStats?.(); } },
    { kind: "group", title: "Backup" },
    { kind: "action", title: "Back up settings", desc: "Save your settings to a file in Downloads. Favorites, hidden channels, filters, bells and notes are in it too.", button: "Back up",
      run: async () => { const path = await actions.exportBackup?.(); return path ? `Saved to ${path}` : "Couldn't save"; } },
    { kind: "action", title: "Restore from a backup", desc: "Load a Mosaic backup file. Mosaic reloads to apply it.", button: "Restore…", run: () => pickBackupFile() },
    { kind: "group", title: "Troubleshooting" },
    { kind: "toggle", id: "videoContextMenu", title: "Browser right-click menu", desc: "Show the browser's own menu when you right-click a video or a text box, with options like loop, save frame, copy and paste." },
    { kind: "toggle", id: "devTools", title: "Developer tools", desc: "Lets Inspect and Ctrl+Shift+I open the developer tools, for troubleshooting. Leave this off unless you need it: anyone who asks you to paste code into them is trying to take over your Twitch account. Turning it off applies the next time Mosaic starts." },
    { kind: "group", title: "Clear data" },
    { kind: "action", title: "Track ID history", desc: "Songs you've identified.", button: "Clear", danger: true, confirm: true,
      run: () => { try { localStorage.removeItem("trackIdHistory"); } catch { /* ignore */ } return "Cleared"; } },
    { kind: "action", title: "VOD heatmap cache", desc: "Saved chat heatmaps, rebuilt the next time you open a VOD.", button: "Clear", danger: true, confirm: true,
      run: () => { try { localStorage.removeItem("vodHeatmapCache"); } catch { /* ignore */ } return "Cleared"; } },
    { kind: "action", title: "Reset all settings", desc: "Every setting in Mosaic, on all pages, goes back to its default. Your saved looks stay, and custom CSS is kept but turned off.", button: "Reset", danger: true, confirm: true,
      run: () => { resetSettings(); return "Reset"; } },
    { kind: "info", id: "version" },
  ]},
];

// On Android, rows for things a phone doesn't have (a tray, starting with the computer, the desktop updater,
// developer tools, pop-out windows, MultiView) are left out
if (isAndroid) {
  const desktopOnly = new Set(["autostart", "rememberLayout", "startMinimized", "closeToTray", "devTools", "videoContextMenu",
    "autoPipOnBlur", "lurkMode", "autoTheater", "leavePlayer", "streamInfoOverlay",
    // the desktop's layout: its chat panel, pages, tabs, window and card grids
    "chatOnPages", "collapsedChat", "vodsUnderPlayer", "offlineView", "theaterTopBar", "rememberWindow", "cardSize",
    "startTab", "showBrowseTab", "showVideosTab", "videosContinue", "showMultiViewTab", "showDropsTab",
    // a phone has no arrow keys or mouse to hover with
    "seekStep", "pauseOnHover", "mediaKeys", "clickToPause", "wheelVolume",
    // the phone's own Low latency is in the player's Options (it works differently there: no streamlink)
    "lowLatency",
    // the phone always plays straight from Twitch (direct_hls.rs), and has no double-click
    "builtinLoader", "dblclickFullscreen", "headerStyle", "headerTabs",
    // the row of categories and the large one on Browse, and MultiView's bar
    "browseShortcuts", "browseFeatured", "multiviewKeep"]);
  // Customize parts works by pointing at parts of the desktop layout (the sidebar, Home, MultiView…), and the chat
  // overlay's handle is the desktop's; the phone draws its own versions of these
  const desktopTitles = new Set(["MultiView", "Customize parts", "Your changes", "All parts", "Reset all parts", "Overlay position", "Built-in stream loader feedback", "Welcome tour", "Keyboard shortcuts"]);
  // a phone's wording: tap rather than click or hover, and no keys or right-clicking
  const phoneDesc = {
    vodSpeed: "Speed VODs play at, remembered between VODs.",
    chatSpellcheck: "Underline misspelled words while you type a message.",
    chatFontSize: "Size of chat messages.",
    followingTab: "The categories you follow, under Top.",
    chatOverlayInput: "The chat box moves into the overlay, with the emote button and emote suggestions.",
    emoteHoverCard: "Tapping an emote shows a bigger preview, where it's from and who made it.",
    linkPreviews: "Tapping a link in chat shows a preview first, with a button to open it. Off, links open straight away. A preview loads from the link's site, which sees your IP address, so by default only well-known sites are previewed.",
    mentionsButton: "Mentions in the chat's ⋮ menu lists the messages that mention you, with a dot when there's a new one.",
    hypeGiftBanners: "Banners for hype trains and big gift-sub drops. Tap the hype train banner for details.",
    skipMutedSegments: "When a VOD reaches a part whose audio was muted for copyright: play it, ask with a Skip button on the player, or skip it. Tapping into one on the seek bar always plays it. Needs the Twitch login.",
    seekThumbnails: "Preview images along the VOD seek bar.",
    autoUpdateCheck: "An Update button shows at the top when there's a new version.",
    notifyWhispers: "When a whisper arrives while you're not in Mosaic.",
    customCss: "Your own CSS rules, applied on top of everything. Only paste CSS you understand: it can make Mosaic hard to use. Use custom CSS above is the quick way back, and if it hides Settings itself, hold two fingers still on the screen for 3 seconds to switch custom CSS off until you restart.",
    "Saved looks": "Your whole look (theme, colors, customized parts and custom CSS) saved under a name. Tap one to switch to it.",
  };
  const phoneTitle = { followingTab: "Followed categories", emoteHoverCard: "Emote cards", mentionsButton: "Mentions" };
  // the phone has no sidebar or Home page (mobile.js): Following and the tabs take their place
  for (let i = SECTIONS.length - 1; i >= 0; i--) if (SECTIONS[i].id === "sidebar" || SECTIONS[i].id === "home") SECTIONS.splice(i, 1);
  for (const sec of SECTIONS) {
    sec.rows = sec.rows.filter((r) => !desktopOnly.has(r.id) && !desktopTitles.has(r.title));
    const followed = sec.rows.findIndex((r) => r.id === "followingTab");
    if (followed >= 0) sec.rows.splice(followed + 1, 0, { kind: "toggle", id: "phoneRecommended", title: "Recommended channels", desc: "Twitch's picks for you, on the Following page. Needs your account linked." });
    for (const r of sec.rows) {
      const key = r.id || r.title;
      if (phoneDesc[key]) r.desc = phoneDesc[key];
      if (phoneTitle[key]) r.title = phoneTitle[key];
      // there's no button to show or hide, only the ⋮ menu's line and dot
      if (key === "mentionsButton") r.options = [{ value: "always", label: "Shown" }, { value: "hidden", label: "Hidden" }];
    }
    // one that sat under a toggle that's left out stands on its own
    for (const r of sec.rows) if (r.under && !sec.rows.some((x) => x.id === r.under)) delete r.under;
    // a heading whose rows were all left out goes too
    sec.rows = sec.rows.filter((r, i, a) => r.kind !== "group" || (a[i + 1] && a[i + 1].kind !== "group"));
    // Frosty's names for them: Appearance is General, Player is Video, App is Other
    if (sec.id === "appearance") { sec.label = "General"; sec.group = "Customize"; }
    if (sec.id === "player") { sec.label = "Video"; sec.group = "Customize"; }
    if (sec.id === "chat") sec.group = "Customize";
    if (sec.id === "notifications") sec.group = "Customize";
    if (sec.id === "app") { sec.label = "Other"; sec.group = "Other"; }
    if (sec.id === "twitch") sec.label = "Account";
    if (sec.id === "app") {
      const at = sec.rows.findIndex((r) => r.kind === "group" && r.title === "Clear data");
      sec.rows.splice(at, 0, { kind: "group", title: "Troubleshooting" }, { kind: "action", title: "Background playback log", desc: "What Android did the last few times a stream went into the background. For troubleshooting Background audio.",
        button: "Show", run: () => { closeSettingsPanel(); openBackgroundLog(); } });
    }
    // the header's Drops button and account menu live here on a phone
    if (sec.id === "twitch") {
      sec.rows.unshift(
        { kind: "action", title: "Drops", desc: "Your drops in progress, what you can claim, and the campaigns running now.", button: "Open",
          run: () => { closeSettingsPanel(); actions.openDrops?.(); } },
      );
      sec.rows.push(
        { kind: "action", title: "Sign out", desc: "Log Mosaic out of your Twitch account on this phone.", button: "Sign out", danger: true, confirm: true,
          run: () => { closeSettingsPanel(); actions.signOut?.(); } },
      );
    }
  }
  // Frosty's order: the account card (drawn by render), then Customize, then Other
  const order = ["twitch", "appearance", "player", "chat", "notifications", "app"];
  SECTIONS.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

// Restore: pick a .json with the webview's own file picker, restore it, then reload so everything applies
function pickBackupFile() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.addEventListener("change", async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const msg = await actions.importBackup?.(await file.text());
      showToast(`${msg} Reloading…`);
      setTimeout(() => location.reload(), 1400);
    } catch (err) {
      showToast(err && err.message ? err.message : "Couldn't restore that file.", true);
    }
  });
  input.click();
  return null;
}

function showToast(text, isError = false) {
  if (!panelEl) return;
  panelEl.querySelector(".settings-toast")?.remove();
  const t = el("div", "settings-toast" + (isError ? " error" : ""), text);
  panelEl.querySelector(".settings-main").appendChild(t);
  setTimeout(() => t.remove(), 4500);
}

const ICON = (d, size = 16) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

let panelEl = null;
let unsubscribe = null;
let current = "chat";
let query = "";

// every setting, for the command palette: [{ title, desc, section, sectionLabel }]
export function getSettingsIndex() {
  const out = [];
  for (const sec of SECTIONS) {
    for (const r of sec.rows) {
      if (r.title && r.kind !== "group") out.push({ title: r.title, matches: (text) => matches(r, text.toLowerCase()), words: KEYWORDS[r.id || r.title] || "", desc: r.desc || "", section: sec.id, sectionLabel: sec.label });
    }
  }
  return out;
}

// section: which section to show. focusTitle: scroll to that setting and briefly highlight it
export function openSettingsPanel(section, focusTitle) {
  // the palette is drawn above this panel: opening Settings from under it (Ctrl+,) closes it first, so the
  // panel on top is always the one Escape closes
  closeCommandPalette();
  if (panelEl) {
    if (section) { current = section; query = ""; render(); }
    if (focusTitle) focusRow(focusTitle);
    return;
  }
  if (section) current = section;
  query = "";
  panelEl = el("div", "settings-backdrop");
  // on a phone (Frosty's layout) Settings opens on its list of sections; a section is its own page
  panelEl.innerHTML =
    '<div class="settings-panel" role="dialog" aria-modal="true" aria-label="Settings">' +
      '<aside class="settings-nav"><div class="settings-nav-title">Settings</div>' +
      '<div class="settings-search"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
      '<input type="text" placeholder="Search settings" spellcheck="false"></div><nav class="settings-nav-list"></nav></aside>' +
      '<main class="settings-main"><div class="settings-main-head"><h2 class="settings-main-title"></h2>' +
      '<button type="button" class="settings-close" title="Close (Esc)" aria-label="Close">' + ICON('<path d="M18 6 6 18M6 6l12 12"/>') + '</button></div>' +
      '<div class="settings-rows"></div></main>' +
    "</div>";
  document.body.appendChild(panelEl);
  if (isAndroid) {
    panelEl.querySelector(".settings-panel").classList.toggle("m-sec", !!section);
    const back = (onClick) => {
      const b = el("button", "settings-back");
      b.type = "button";
      b.setAttribute("aria-label", "Back");
      b.innerHTML = ICON('<path d="M15 18 9 12l6-6"/>');
      b.addEventListener("click", onClick);
      return b;
    };
    panelEl.querySelector(".settings-nav-title").prepend(back(() => closeSettingsPanel()));
    panelEl.querySelector(".settings-main-head").prepend(back(() => showSectionList()));
  }
  panelEl.addEventListener("mousedown", (e) => { if (e.target === panelEl) closeSettingsPanel(); });
  panelEl.querySelector(".settings-close").addEventListener("click", closeSettingsPanel);
  const search = panelEl.querySelector(".settings-search input");
  search.addEventListener("input", () => { query = search.value.trim().toLowerCase(); render(); });
  // Escape (and Android's back button) leaves a section for the list first on a phone, then closes Settings
  popEscape = pushEscape(() => {
    if (isAndroid && panelEl?.querySelector(".settings-panel.m-sec")) { showSectionList(); return; }
    closeSettingsPanel();
  });
  // keep controls in sync with changes made elsewhere (e.g. the player's quality-menu toggles)
  unsubscribe = onSettingChange((id) => refreshValues(id));
  render();
  panelEl.querySelector(".settings-rows").addEventListener("scroll", markCurrentGroup, { passive: true });
  if (focusTitle) focusRow(focusTitle);
  else if (!isAndroid) setTimeout(() => search.focus(), 30); // on a phone, focusing would pop the keyboard up over Settings
}

function focusRow(title) {
  const row = [...panelEl.querySelectorAll(".settings-row, .settings-themes-row")].find((r) => r.querySelector(".settings-row-title")?.textContent === title);
  if (!row) return;
  // one that isn't showing (the toggle it depends on is off): show that toggle instead
  if (row.hidden) { focusRow(findRow(row.dataset.under)?.title); return; }
  row.scrollIntoView?.({ block: "center" });
  row.classList.remove("flash");
  void row.offsetWidth; // restart the animation
  row.classList.add("flash");
}

export function closeSettingsPanel() {
  if (!panelEl) return;
  panelEl.remove();
  panelEl = null;
  popEscape?.();
  popEscape = null;
  unsubscribe?.();
  unsubscribe = null;
  closeSelectMenu();
}

function showSectionList() {
  panelEl?.querySelector(".settings-panel")?.classList.remove("m-sec");
}

// the account card at the top of a phone's settings list, as in Frosty: your picture and name, opening Account
function accountCard() {
  const loginBtn = document.getElementById("login-btn");
  const loggedIn = !!loginBtn?.classList.contains("logged-in");
  const card = el("button", "settings-account-card");
  card.type = "button";
  const pic = el("div", "settings-account-pic");
  const src = loginBtn?.querySelector(".account-avatar")?.getAttribute("src");
  if (loggedIn && src) { const img = el("img"); img.alt = ""; img.src = src; pic.appendChild(img); }
  const text = el("div", "settings-account-text");
  text.append(el("div", "settings-account-name", loggedIn ? (loginBtn.title || "Twitch") : "Log in"),
    el("div", "settings-account-sub", loggedIn ? "Account, drops and sign out" : "Log in with Twitch to chat and see who you follow"));
  card.append(pic, text);
  card.addEventListener("click", () => {
    if (!loggedIn) { closeSettingsPanel(); loginBtn?.click(); return; }
    current = "twitch"; render();
    panelEl.querySelector(".settings-panel").classList.add("m-sec");
  });
  return card;
}

// every word typed has to be somewhere in the setting: its name, description, options, heading, page, or the other
// words people use for it (KEYWORDS)
function matches(row, text = query) {
  if (!text) return true;
  const hay = haystack(row);
  return text.split(/\s+/).every((w) => hay.includes(w));
}
const haystacks = new Map();
function haystack(row) {
  if (!haystacks.size) {
    for (const sec of SECTIONS) {
      let group = "";
      for (const r of sec.rows) {
        if (r.kind === "group") { group = r.title; continue; }
        haystacks.set(r, [r.title, r.desc, group, sec.label, KEYWORDS[r.id || r.title], ...(r.options || []).map((o) => o.label)].filter(Boolean).join(" ").toLowerCase());
      }
    }
  }
  return haystacks.get(row) || "";
}
const KEYWORDS = {
  chatFontSize: "font letters bigger smaller", emoteScale: "emoji size", emotesBttv: "bttv betterttv emoji", emotes7tv: "7tv seventv emoji", emotesFfz: "ffz emoji",
  highlightMentions: "ping mention username", highlightKeywords: "ping mention", showTimestamps: "time clock", chatOverlay: "chat on top of video",
  lowLatency: "delay lag", defaultVolume: "sound audio loud", rememberVolume: "sound audio", audioNormalize: "equalizer normalizer compressor audio loudness",
  autoTheater: "theatre", theaterTopBar: "theatre header", leavePlayer: "miniplayer mini player corner pip", autoPipOnBlur: "pip picture in picture popout window tab",
  lurkMode: "background minimized", defaultQuality: "resolution 1080p 720p video", builtinLoader: "streamlink ffmpeg",
  notifyWhispers: "dm direct message private whispers", notifyGoLive: "bell alert live", autoClaimDrops: "claim", autoClaimBonus: "points claim chest",
  "Theme": "dark mode light mode night skin", "Accent color": "colour highlight purple", uiZoom: "scale font size bigger smaller text", reduceMotion: "animation effects",
  autostart: "autostart startup boot launch windows", closeToTray: "exit quit background tray", autoUpdateCheck: "version upgrade",
  "Keyboard shortcuts": "hotkeys keybinds keys", "Back up settings": "backup export save", "Restore from a backup": "backup import load", "Link account": "login connect",
  "Hidden channels": "block mute unhide", "Chat filter": "block mute words", "Reset all settings": "default restore clear",
};

function render() {
  if (!panelEl) return;
  // nav
  const nav = panelEl.querySelector(".settings-nav-list");
  nav.replaceChildren();
  let group = null;
  if (isAndroid) nav.appendChild(accountCard());
  for (const sec of SECTIONS) {
    // a phone's list: Account is the card above; the rest under Frosty's group names
    if (isAndroid && sec.id === "twitch") continue;
    if (isAndroid && sec.group && sec.group !== group) { group = sec.group; nav.appendChild(el("div", "settings-nav-group", group)); }
    const hits = sec.rows.filter((r) => r.title && r.kind !== "group" && matches(r)).length;
    const b = el("button", "settings-nav-item" + (!query && sec.id === current ? " active" : "") + (query && !hits ? " dim" : ""));
    b.type = "button";
    b.innerHTML = ICON(sec.icon);
    b.appendChild(el("span", null, sec.label));
    if (query && hits) b.appendChild(el("span", "settings-nav-count", String(hits)));
    b.addEventListener("click", () => {
      current = sec.id; query = "";
      panelEl.querySelector(".settings-search input").value = "";
      render();
      if (isAndroid) panelEl.querySelector(".settings-panel").classList.add("m-sec");
      panelEl.querySelector(".settings-rows").scrollTop = 0;
    });
    nav.appendChild(b);
    // the open section's sub-headings, to jump straight to one (a long section like Chat is several screens)
    const groups = sec.rows.filter((r) => r.kind === "group");
    if (!query && sec.id === current && groups.length > 1) {
      const sub = el("div", "settings-nav-sub");
      groups.forEach((g, i) => {
        const gb = el("button", "settings-nav-subitem", g.title);
        gb.type = "button";
        gb.dataset.group = String(i);
        gb.addEventListener("click", () => {
          const head = panelEl.querySelectorAll(".settings-rows > .settings-group")[i];
          const list = panelEl.querySelector(".settings-rows");
          if (head && list) list.scrollTo({ top: head.offsetTop - list.offsetTop - 6, behavior: "smooth" });
        });
        sub.appendChild(gb);
      });
      nav.appendChild(sub);
    }
  }
  // rows: one section, or every match across sections while searching
  const title = panelEl.querySelector(".settings-main-title");
  const rows = panelEl.querySelector(".settings-rows");
  rows.replaceChildren();
  if (query) {
    title.textContent = "Search results";
    let any = false;
    for (const sec of SECTIONS) {
      const hits = sec.rows.filter((r) => r.title && r.kind !== "group" && matches(r));
      if (!hits.length) continue;
      any = true;
      rows.appendChild(el("div", "settings-group", sec.label));
      const card = el("div", "settings-card");
      for (const r of hits) card.appendChild(buildRow(r));
      rows.appendChild(card);
    }
    if (!any) rows.appendChild(el("div", "settings-empty", `No settings match "${query}"`));
  } else {
    const sec = SECTIONS.find((s) => s.id === current) || SECTIONS[0];
    title.textContent = sec.label;
    // each heading's settings share a card
    let card = null;
    for (const r of sec.rows) {
      const row = buildRow(r);
      if (["group", "preview", "info"].includes(r.kind)) { rows.appendChild(row); card = null; continue; }
      if (r.under) { row.classList.add("settings-row-under"); row.dataset.under = r.under; }
      if (!card) { card = el("div", "settings-card"); rows.appendChild(card); }
      card.appendChild(row);
    }
  }
  refreshValues();
  markCurrentGroup();
}

// the sub-heading you're scrolled into, lit in the side list
function markCurrentGroup() {
  if (!panelEl) return;
  const list = panelEl.querySelector(".settings-rows");
  const heads = [...list.querySelectorAll(":scope > .settings-group")];
  // above the first sub-heading (a section's opening rows have none): none lit
  let idx = -1;
  heads.forEach((h, i) => { if (h.offsetTop - list.offsetTop <= list.scrollTop + 40) idx = i; });
  // scrolled to the very end: the last heading, even if it can't reach the top
  if (list.scrollTop + list.clientHeight >= list.scrollHeight - 2 && heads.length) idx = heads.length - 1;
  panelEl.querySelectorAll(".settings-nav-subitem").forEach((b) => b.classList.toggle("active", Number(b.dataset.group) === idx));
}

const isDefault = (id) => JSON.stringify(getSetting(id)) === JSON.stringify(DEFAULTS[id]);

// puts a setting you changed back to its default; there only while it's changed (refreshValues)
function buildReset(r) {
  const b = el("button", "settings-row-reset");
  b.type = "button";
  b.dataset.reset = r.id;
  b.title = "Back to default";
  b.setAttribute("aria-label", `Set ${r.title} back to default`);
  b.innerHTML = ICON('<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>', 14);
  b.addEventListener("click", () => setSetting(r.id, structuredClone(DEFAULTS[r.id])));
  return b;
}

function buildRow(r) {
  if (r.kind === "group") return el("div", "settings-group", r.title);
  if (r.kind === "preview") return buildPreview();
  if (r.kind === "themes") return buildThemePicker(r);
  if (r.kind === "changes") return buildChangesList(r);
  if (r.kind === "allparts") return buildAllParts(r);
  if (r.kind === "looks") return buildLooks(r);
  if (r.kind === "info") {
    const v = el("div", "settings-version", "Mosaic");
    getVersion().then((ver) => { v.textContent = `Mosaic v${ver}`; }).catch(() => {});
    return v;
  }
  const row = el("div", "settings-row");
  const text = el("div", "settings-row-text");
  text.append(el("div", "settings-row-title", r.title));
  if (r.desc) text.append(el("div", "settings-row-desc", r.desc));
  row.appendChild(text);
  const ctl = el("div", "settings-row-control");
  if (r.id in DEFAULTS && r.kind !== "text" && r.kind !== "code") row.appendChild(buildReset(r));
  row.appendChild(ctl);

  if (r.kind === "toggle") {
    const sw = el("button", "settings-switch");
    sw.type = "button";
    sw.setAttribute("role", "switch");
    sw.dataset.setting = r.id;
    sw.appendChild(el("span", "settings-switch-knob"));
    sw.addEventListener("click", () => setSetting(r.id, !getSetting(r.id)));
    ctl.appendChild(sw);
    row.classList.add("clickable");
    text.addEventListener("click", () => sw.click());
  } else if (r.kind === "segmented") {
    const seg = el("div", "settings-segmented");
    seg.dataset.setting = r.id;
    for (const o of r.options) {
      const b = el("button", "settings-seg-btn", o.label);
      b.type = "button";
      b.dataset.value = String(o.value);
      b.addEventListener("click", () => setSetting(r.id, o.value));
      seg.appendChild(b);
    }
    ctl.appendChild(seg);
  } else if (r.kind === "pick") {
    // like segmented, but any number of them can be on: the setting is a list
    const seg = el("div", "settings-segmented settings-pick");
    seg.dataset.pick = r.id;
    for (const o of r.options) {
      const b = el("button", "settings-seg-btn", o.label);
      b.type = "button";
      b.dataset.value = o.value;
      b.addEventListener("click", () => {
        const now = getSetting(r.id) || [];
        setSetting(r.id, r.options.map((x) => x.value).filter((v) => (v === o.value ? !now.includes(v) : now.includes(v))));
      });
      seg.appendChild(b);
    }
    ctl.appendChild(seg);
  } else if (r.kind === "select") {
    const b = el("button", "settings-select");
    b.type = "button";
    b.dataset.setting = r.id;
    b.append(el("span", "settings-select-label"));
    const chev = el("span", "settings-select-chev");
    chev.innerHTML = ICON('<path d="m6 9 6 6 6-6"/>', 14);
    b.append(chev);
    b.addEventListener("click", (e) => { e.stopPropagation(); toggleSelectMenu(b, r); });
    ctl.appendChild(b);
  } else if (r.kind === "text") {
    const input = el("input", "settings-text");
    input.type = "text";
    input.placeholder = r.placeholder || "";
    input.value = String(getSetting(r.id) || "");
    input.dataset.setting = r.id;
    input.addEventListener("input", () => setSetting(r.id, input.value)); // saves as you type
    ctl.appendChild(input);
    row.classList.add("wide-control");
  } else if (r.kind === "range") {
    const wrap = el("div", "settings-range");
    const input = el("input");
    input.type = "range"; input.min = String(r.min); input.max = String(r.max); input.step = String(r.step || 1);
    input.dataset.setting = r.id;
    const val = el("span", "settings-range-value");
    // a row with preview (e.g. the chime volume) plays it while dragging, spaced out so it doesn't stutter
    let previewTimer = null;
    input.addEventListener("input", () => {
      setSetting(r.id, Number(input.value));
      if (r.preview) { clearTimeout(previewTimer); previewTimer = setTimeout(() => r.preview(), 220); }
    });
    wrap.append(input, val);
    ctl.appendChild(wrap);
    wrap.dataset.unit = r.unit || "";
  } else if (r.kind === "cardsize") {
    // right is bigger, so the slider runs over minus the streams per row (card-size.js)
    const wrap = el("div", "settings-range settings-cardsize");
    const input = el("input");
    input.type = "range"; input.step = "1";
    const val = el("span", "settings-range-value");
    const reset = el("button", "settings-color-reset");
    reset.type = "button";
    reset.title = "Back to the normal size";
    reset.innerHTML = ICON('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>', 13);
    wrap._sync = () => {
      const { normal, most, fewest, now } = cardStops();
      input.min = String(-most); input.max = String(-fewest);
      input.value = String(-now);
      val.textContent = `${now} per row`;
      input.setAttribute("aria-valuetext", val.textContent);
      reset.style.visibility = now === normal ? "hidden" : "visible";
    };
    input.addEventListener("input", () => setSetting(r.id, sizeForCols(-Number(input.value))));
    reset.addEventListener("click", () => setSetting(r.id, 100));
    wrap.append(reset, input, val);
    ctl.appendChild(wrap);
  } else if (r.kind === "code") {
    // a code box that saves a moment after you stop typing (applying CSS on every key would flicker)
    row.classList.add("settings-row-code");
    const ta = el("textarea", "settings-code");
    ta.spellcheck = false;
    ta.placeholder = "/* e.g. make the sidebar a little wider */\n#app { --sidebar-width: 280px; }";
    ta.value = String(getSetting(r.id) || "");
    ta.dataset.setting = r.id;
    let t = null;
    ta.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => setSetting(r.id, ta.value), 350); });
    ta.addEventListener("blur", () => { clearTimeout(t); setSetting(r.id, ta.value); });
    // Tab types a tab (two spaces) instead of leaving the box
    ta.addEventListener("keydown", (e) => {
      if (e.key !== "Tab" || e.shiftKey) return;
      e.preventDefault();
      ta.setRangeText("  ", ta.selectionStart, ta.selectionEnd, "end");
      ta.dispatchEvent(new Event("input"));
    });
    row.appendChild(ta);
  } else if (r.kind === "import") {
    row.classList.add("wide-control");
    const wrap = el("div", "settings-import");
    const input = el("input", "settings-text");
    input.type = "text";
    input.placeholder = "MOSAIC-THEME:…";
    input.spellcheck = false;
    const b = el("button", "settings-action", "Use");
    b.type = "button";
    b.addEventListener("click", () => {
      try {
        const summary = importThemeCode(input.value);
        input.value = "";
        showToast(summary);
        render();
      } catch (err) {
        showToast(err?.message || "That isn't a Mosaic theme code.", true);
      }
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") b.click(); });
    wrap.append(input, b);
    ctl.appendChild(wrap);
  } else if (r.kind === "accent") {
    // Platform | Theme, or any color from the swatch (which then shows as chosen)
    const seg = el("div", "settings-segmented settings-accent");
    for (const [value, label] of [["theme", "Theme"], ["platform", "Platform"]]) {
      const b = el("button", "settings-seg-btn", label);
      b.type = "button";
      b.dataset.value = value;
      b.addEventListener("click", () => setSetting("themeAccent", value));
      seg.appendChild(b);
    }
    const pick = colorInput((v) => setSetting("themeAccent", v));
    pick.classList.add("settings-accent-pick");
    pick.title = "Custom color";
    seg.appendChild(pick);
    ctl.appendChild(seg);
  } else if (r.kind === "color") {
    const wrap = el("div", "settings-color");
    wrap.dataset.part = r.part;
    const input = colorInput((v) => setSetting("themeColors", { ...themeColors(), [r.part]: v }));
    const reset = el("button", "settings-color-reset");
    reset.type = "button";
    reset.title = "Use the theme's color";
    reset.innerHTML = ICON('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>', 13);
    reset.addEventListener("click", () => { const c = { ...themeColors() }; delete c[r.part]; setSetting("themeColors", c); });
    wrap.append(el("span", "settings-color-hex"), input, reset);
    ctl.appendChild(wrap);
  } else if (r.kind === "action") {
    const b = el("button", "settings-action" + (r.danger ? " danger" : ""), r.button);
    b.type = "button";
    let armed = false, timer = null;
    b.addEventListener("click", () => {
      // destructive actions ask once: the first click turns the button into "Sure?"
      if (r.confirm && !armed) {
        armed = true;
        b.textContent = "Sure?";
        b.classList.add("armed");
        timer = setTimeout(() => { armed = false; b.textContent = r.button; b.classList.remove("armed"); }, 3000);
        return;
      }
      clearTimeout(timer);
      armed = false;
      b.classList.remove("armed");
      const out = r.run?.();
      const finish = (done) => {
        if (typeof done !== "string") { b.disabled = false; b.textContent = r.button; return; }
        // long results (a saved file's path) go in a toast; short ones on the button
        if (done.length > 24) { showToast(done); b.textContent = r.button; b.disabled = false; return; }
        b.textContent = `${done} ✓`;
        setTimeout(() => { b.textContent = r.button; b.disabled = false; }, 1800);
      };
      if (out && typeof out.then === "function") {
        b.disabled = true;
        b.textContent = "Working…";
        out.then(finish, (err) => { finish(null); showToast(typeof err === "string" ? err : err?.message || "Something went wrong", true); });
      } else if (typeof out === "string") {
        b.disabled = true;
        finish(out);
      }
    });
    ctl.appendChild(b);
  }
  return row;
}

// ---- Appearance (themes.js) ----
const themeColors = () => { const c = getSetting("themeColors"); return c && typeof c === "object" ? c : {}; };
// the color a part shows right now: your override, else the theme's
const partColor = (key) => (isHex(themeColors()[key]) ? themeColors()[key] : presetById(getSetting("theme")).colors[key]);

// a native color picker that saves as you drag (spaced out, so dragging doesn't write the setting every frame)
function colorInput(onPick) {
  const input = el("input", "settings-color-input");
  input.type = "color";
  let t = null;
  input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => onPick(input.value.toLowerCase()), 40); });
  input.addEventListener("change", () => { clearTimeout(t); onPick(input.value.toLowerCase()); });
  return input;
}

// Your changes: each customized part with Edit and Reset (rebuilt by refreshValues when anything changes)
function buildChangesList(r) {
  const wrap = el("div", "settings-themes-row settings-changes");
  const text = el("div", "settings-row-text");
  text.append(el("div", "settings-row-title", r.title), el("div", "settings-row-desc", r.desc));
  wrap.append(text, el("div", "settings-changes-list"));
  fillChanges(wrap.querySelector(".settings-changes-list"));
  return wrap;
}
function fillChanges(list) {
  list.replaceChildren();
  const parts = changedParts();
  if (!parts.length) { list.appendChild(el("div", "settings-changes-empty", "Nothing customized yet. Press Start above and click any part of Mosaic.")); return; }
  for (const p of parts) {
    const item = el("div", "settings-change");
    const name = el("div", "settings-change-name");
    name.append(el("span", null, p.name), el("span", "settings-change-group", p.group));
    const edit = el("button", "settings-action", "Edit");
    edit.type = "button";
    edit.addEventListener("click", () => editPart(p));
    const reset = el("button", "settings-color-reset");
    reset.type = "button";
    reset.title = "Reset this part";
    reset.style.visibility = "visible";
    reset.innerHTML = ICON('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>', 13);
    reset.addEventListener("click", () => resetPart(p.id));
    item.append(name, edit, reset);
    list.appendChild(item);
  }
}

// Saved looks: a chip per look (click to switch, x to delete), then Save current look
function buildLooks(r) {
  const wrap = el("div", "settings-themes-row settings-looks");
  const text = el("div", "settings-row-text");
  text.append(el("div", "settings-row-title", r.title), el("div", "settings-row-desc", r.desc));
  const list = el("div", "settings-looks-list");
  wrap.append(text, list);
  fillLooks(list);
  return wrap;
}
function fillLooks(list) {
  list.replaceChildren();
  for (const l of savedLooks()) {
    const chip = el("div", "settings-look" + (isCurrentLook(l.look) ? " on" : ""));
    const use = el("button", "settings-look-use", l.name);
    use.type = "button";
    use.title = `Switch to ${l.name}`;
    use.addEventListener("click", () => { try { useLook(l.name); showToast(`Switched to ${l.name}.`); } catch (e) { showToast(e.message, true); } });
    const del = el("button", "settings-look-del");
    del.type = "button";
    del.title = `Delete ${l.name}`;
    del.innerHTML = ICON('<path d="M18 6 6 18M6 6l12 12"/>', 12);
    // asks once: the first click arms it
    let armed = false, t = null;
    del.addEventListener("click", () => {
      if (!armed) { armed = true; chip.classList.add("armed"); del.title = "Click again to delete"; t = setTimeout(() => { armed = false; chip.classList.remove("armed"); del.title = `Delete ${l.name}`; }, 2500); return; }
      clearTimeout(t);
      deleteLook(l.name);
    });
    chip.append(use, del);
    list.appendChild(chip);
  }
  const add = el("button", "settings-look-add", savedLooks().length ? "+ Save current look" : "+ Save your current look");
  add.type = "button";
  add.addEventListener("click", () => {
    const form = el("div", "settings-look-form");
    const input = el("input", "settings-text");
    input.type = "text"; input.placeholder = "Name, e.g. Night"; input.maxLength = 40; input.spellcheck = false;
    const save = el("button", "settings-action", "Save");
    save.type = "button";
    const cancel = el("button", "settings-action", "Cancel");
    cancel.type = "button";
    const done = () => form.replaceWith(add);
    const go = () => {
      // the same name replaces that look: say so, so it's not a surprise
      const replacing = savedLooks().some((l) => l.name.toLowerCase() === String(input.value).trim().toLowerCase());
      try { const n = saveLook(input.value); showToast(replacing ? `Updated "${n}" to your current look.` : `Saved "${n}".`); } catch (e) { showToast(e.message, true); return; }
      fillLooks(list);
    };
    save.addEventListener("click", go);
    cancel.addEventListener("click", done);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); if (e.key === "Escape") { e.stopPropagation(); done(); } });
    form.append(input, save, cancel);
    add.replaceWith(form);
    input.focus();
  });
  list.appendChild(add);
}

// open a part's editor from Settings: outlined if it's on screen right now, otherwise in the middle
function editPart(p) {
  closeSettingsPanel();
  configureCustomize({ onDone: () => openSettingsPanel("appearance", "Your changes") });
  const node = [...document.querySelectorAll(p.sel)].find((n) => n.getClientRects().length) || null;
  openEditor(p.id, node);
}

// All parts: every customizable part, by group, with a search. Groups start folded except while searching
let allPartsQuery = "";
function buildAllParts(r) {
  const wrap = el("div", "settings-themes-row settings-allparts");
  const text = el("div", "settings-row-text");
  text.append(el("div", "settings-row-title", r.title), el("div", "settings-row-desc", r.desc));
  const search = el("input", "settings-text settings-allparts-search");
  search.type = "text";
  search.placeholder = `Search ${CUSTOM_PARTS.length} parts`;
  search.spellcheck = false;
  search.value = allPartsQuery;
  const list = el("div", "settings-allparts-list");
  search.addEventListener("input", () => { allPartsQuery = search.value; fillAllParts(list); });
  wrap.append(text, search, list);
  fillAllParts(list);
  return wrap;
}
function fillAllParts(list) {
  const q = allPartsQuery.trim().toLowerCase();
  const open = new Set([...list.querySelectorAll("details[open]")].map((d) => d.dataset.group));
  list.replaceChildren();
  const groups = [...new Set(CUSTOM_PARTS.map((p) => p.group))];
  const changed = customParts();
  let any = false;
  for (const g of groups) {
    const parts = CUSTOM_PARTS.filter((p) => p.group === g && (!q || `${p.name} ${p.group}`.toLowerCase().includes(q)));
    if (!parts.length) continue;
    any = true;
    const det = el("details", "settings-allparts-group");
    det.dataset.group = g;
    if (q || open.has(g)) det.open = true;
    const sum = el("summary", null);
    const n = parts.filter((p) => changed[p.id]).length;
    sum.append(el("span", null, g), el("span", "settings-allparts-count", n ? `${n} changed · ${parts.length}` : String(parts.length)));
    det.appendChild(sum);
    for (const p of parts) {
      const item = el("button", "settings-allparts-item" + (changed[p.id] ? " changed" : ""));
      item.type = "button";
      item.append(el("span", "settings-allparts-name", p.name), el("span", "settings-allparts-edit", "Edit"));
      item.addEventListener("click", () => editPart(p));
      det.appendChild(item);
    }
    list.appendChild(det);
  }
  if (!any) list.appendChild(el("div", "settings-changes-empty", `No parts match "${allPartsQuery.trim()}".`));
}

async function copyThemeCode() {
  const code = exportThemeCode();
  try {
    await navigator.clipboard.writeText(code);
    return "Copied";
  } catch {
    // no clipboard access: show it so it can be copied by hand
    showToast(code);
    return null;
  }
}

function buildThemePicker(r) {
  const wrap = el("div", "settings-themes-row");
  const text = el("div", "settings-row-text");
  text.append(el("div", "settings-row-title", r.title), el("div", "settings-row-desc", r.desc));
  const grid = el("div", "settings-themes");
  for (const p of THEME_PRESETS) {
    const b = el("button", "settings-theme");
    b.type = "button";
    b.dataset.theme = p.id;
    // a tiny mock of the app in the theme's colors: sidebar, a card, a line of text, the accent
    const sw = el("div", "settings-theme-swatch");
    sw.style.background = p.colors.bg;
    sw.innerHTML =
      `<span class="tsw-side" style="background:${p.colors.surface};border-color:${p.colors.border}"></span>` +
      `<span class="tsw-card" style="background:${p.colors.surface2};border-color:${p.colors.border}">` +
        `<i style="background:${p.colors.text}"></i><i style="background:${p.colors.muted}"></i></span>` +
      `<span class="tsw-accent" style="background:${p.accent || "var(--m-accent)"}"></span>`;
    b.append(sw, el("span", "settings-theme-name", p.name));
    b.addEventListener("click", () => setSetting("theme", p.id));
    grid.appendChild(b);
  }
  wrap.append(text, grid);
  return wrap;
}

// live preview for the Chat section: a sample line using the real chat styles
function buildPreview() {
  const wrap = el("div", "settings-chat-preview");
  wrap.innerHTML =
    '<div class="settings-chat-preview-label">Preview</div>' +
    '<div class="settings-chat-preview-body chat-body">' +
      '<div class="chat-line"><span class="chat-ts">9:41 PM</span><span class="chat-username" style="color:#ff7a59">viewer1:</span> ' +
      '<span class="chat-text">that play was insane <span class="settings-fake-emote chat-emote"></span> clip it</span></div>' +
      '<div class="chat-line"><span class="chat-ts">9:41 PM</span><span class="chat-username" style="color:#7aa2ff">modguy:</span> ' +
      '<span class="chat-text">GG <span class="settings-fake-emote chat-emote alt"></span></span></div>' +
    "</div>";
  return wrap;
}

// reflect current values onto every control on screen
// changed: the setting that just changed (undefined = refresh everything)
function refreshValues(changed) {
  if (!panelEl) return;
  panelEl.querySelectorAll("[data-under]").forEach((row) => { row.hidden = !getSetting(row.dataset.under); });
  panelEl.querySelectorAll("[data-reset]").forEach((b) => b.classList.toggle("on", !isDefault(b.dataset.reset)));
  panelEl.querySelectorAll(".settings-switch").forEach((sw) => {
    const on = !!getSetting(sw.dataset.setting);
    sw.classList.toggle("on", on);
    sw.setAttribute("aria-checked", String(on));
  });
  panelEl.querySelectorAll(".settings-pick").forEach((seg) => {
    const on = getSetting(seg.dataset.pick) || [];
    seg.querySelectorAll(".settings-seg-btn").forEach((b) => {
      b.classList.toggle("on", on.includes(b.dataset.value));
      b.setAttribute("aria-pressed", String(on.includes(b.dataset.value)));
    });
  });
  panelEl.querySelectorAll(".settings-segmented:not(.settings-pick)").forEach((seg) => {
    const v = String(getSetting(seg.dataset.setting));
    const btns = [...seg.querySelectorAll(".settings-seg-btn")];
    // a saved value that isn't one of the choices acts as the default, so that's the one shown
    const shown = btns.some((b) => b.dataset.value === v) ? v : String(DEFAULTS[seg.dataset.setting]);
    btns.forEach((b) => b.classList.toggle("on", b.dataset.value === shown));
  });
  panelEl.querySelectorAll(".settings-cardsize").forEach((w) => w._sync());
  panelEl.querySelectorAll(".settings-range:not(.settings-cardsize) input").forEach((input) => {
    const v = getSetting(input.dataset.setting);
    if (document.activeElement !== input) input.value = String(v);
    const label = input.parentElement.querySelector(".settings-range-value");
    if (label) label.textContent = `${v}${input.parentElement.dataset.unit || ""}`;
  });
  panelEl.querySelectorAll(".settings-text").forEach((input) => {
    if (document.activeElement !== input) input.value = String(getSetting(input.dataset.setting) || "");
  });
  panelEl.querySelectorAll(".settings-theme").forEach((b) => b.classList.toggle("on", b.dataset.theme === getSetting("theme")));
  // the parts lists only depend on customParts; rebuilding 200 rows on every color-picker tick made dragging stutter
  if (changed === undefined || ["savedLooks", "theme", "themeAccent", "themeColors", "customParts", "customCss", "customCssOn"].includes(changed)) {
    panelEl.querySelectorAll(".settings-looks-list").forEach((l) => { if (!l.querySelector(".settings-look-form")) fillLooks(l); });
  }
  if (changed === undefined || changed === "customParts") {
    panelEl.querySelectorAll(".settings-changes-list").forEach((l) => fillChanges(l));
    panelEl.querySelectorAll(".settings-allparts-list").forEach((l) => fillAllParts(l));
  }
  panelEl.querySelectorAll(".settings-code").forEach((ta) => {
    if (document.activeElement !== ta) ta.value = String(getSetting(ta.dataset.setting) || "");
  });
  panelEl.querySelectorAll(".settings-accent").forEach((seg) => {
    const a = getSetting("themeAccent");
    seg.querySelectorAll(".settings-seg-btn").forEach((b) => b.classList.toggle("on", b.dataset.value === a));
    const pick = seg.querySelector(".settings-accent-pick");
    pick.classList.toggle("on", isHex(a));
    if (document.activeElement !== pick) pick.value = isHex(a) ? a : (getComputedStyle(document.body).getPropertyValue("--m-accent").trim() || "#9147ff");
  });
  panelEl.querySelectorAll(".settings-color").forEach((w) => {
    const input = w.querySelector("input");
    if (document.activeElement !== input) input.value = partColor(w.dataset.part);
    w.querySelector(".settings-color-hex").textContent = partColor(w.dataset.part).toUpperCase();
    w.classList.toggle("custom", isHex(themeColors()[w.dataset.part]));
  });
  panelEl.querySelectorAll(".settings-select").forEach((b) => {
    const r = findRow(b.dataset.setting);
    const v = getSetting(b.dataset.setting);
    const opt = r && r.options.find((o) => o.value === v);
    b.querySelector(".settings-select-label").textContent = opt ? opt.label : String(v);
  });
}

function findRow(id) {
  for (const s of SECTIONS) for (const r of s.rows) if (r.id === id) return r;
  return null;
}

// themed dropdown for "select" rows
function toggleSelectMenu(btn, r) {
  const wasOwn = selectOwner === btn;
  if (document.querySelector(".settings-select-menu")) closeSelectMenu();
  if (wasOwn) return; // clicking the open dropdown's button closes it; another dropdown's opens that one instead
  selectOwner = btn;
  const menu = el("div", "settings-select-menu");
  const cur = getSetting(r.id);
  for (const o of r.options) {
    const item = el("button", "settings-select-item" + (o.value === cur ? " on" : ""), o.label);
    item.type = "button";
    item.addEventListener("click", () => { setSetting(r.id, o.value); closeSelectMenu(); });
    menu.appendChild(item);
  }
  document.body.appendChild(menu);
  const rect = btn.getBoundingClientRect();
  menu.style.minWidth = `${rect.width}px`;
  const h = menu.offsetHeight;
  menu.style.left = `${Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${rect.bottom + 4 + h > window.innerHeight - 8 ? rect.top - h - 4 : rect.bottom + 4}px`;
  setTimeout(() => document.addEventListener("mousedown", onSelectOutside, true), 0);
  popSelectEscape = pushEscape(() => closeSelectMenu());
}
function onSelectOutside(e) {
  const m = document.querySelector(".settings-select-menu");
  // its own button is left to the click that follows: closing here would let that click reopen it (a flicker)
  if (m && !m.contains(e.target) && !selectOwner?.contains(e.target)) closeSelectMenu();
}
function closeSelectMenu() {
  document.querySelector(".settings-select-menu")?.remove();
  selectOwner = null;
  document.removeEventListener("mousedown", onSelectOutside, true);
  popSelectEscape?.();
  popSelectEscape = null;
}
