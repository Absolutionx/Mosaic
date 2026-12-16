// What's new (whats-new.js): one entry per released version, newest first. Add the entry when bumping the
// version; the window shows after an update and lists what changed since the version you had before.
//   kind: "new" | "improved" | "fixed"   title: a few words   desc: one or two plain sentences
//   top: true puts an item first, ahead of the usual New / Improved / Fixed grouping
export const CHANGELOG = [
  {
    version: "1.13.0",
    items: [
      { kind: "new", top: true, title: "Filter Browse by language", desc: "A new Language button in Browse shows only streams in the languages you pick. Choose one or several, and \"All languages\" clears it. Mosaic remembers your choice. (Twitch)" },
      { kind: "improved", title: "Tidier category header", desc: "The Back button, category name, Language and Sort now line up in one matching row." },
      { kind: "fixed", title: "MultiView mute button", desc: "Muting the stream that has the sound now works, and a stream you muted stays muted when you click back to it." },
      { kind: "fixed", title: "Full screen and the window buttons", desc: "Maximizing during F11 full screen, or restoring Mosaic after minimizing it, could leave the window stuck without its minimize and close buttons, or flashing. Fixed." },
      { kind: "fixed", title: "Collapsed sidebar", desc: "Every channel picture in the collapsed sidebar now lines up in one column." },
    ],
  },
  {
    version: "1.12.0",
    items: [
      { kind: "new", top: true, title: "Full screen with F11", desc: "F11 now fills the screen with the whole app, like a browser: the stream, chat and sidebar together. F still makes just the player fullscreen. Press F11 again to leave." },
      { kind: "new", title: "Sleep timer", desc: "In the player's settings menu, stop playback after 15, 30, 60 or 90 minutes, or when the VOD ends. The volume fades out gently first. It's off every time Mosaic starts." },
      { kind: "new", title: "Keyboard shortcuts list", desc: "Press ? to see every keyboard shortcut. It's also in the command palette (Ctrl+K) and Settings > App." },
      { kind: "new", title: "Remember my layout", desc: "A new option in Settings > Player keeps the chat panel, full screen and theater mode as you left them. It's off unless you turn it on." },
      { kind: "improved", title: "Updated foundations", desc: "Mosaic is now built on the latest version of Tauri, the framework behind the app, which also clears a security advisory in one of its parts." },
    ],
  },
  {
    version: "1.11.1",
    items: [
      { kind: "fixed", top: true, title: "Scrolling to About", desc: "With the ambient glow on, the page under the stream wouldn't scroll, so the new About section couldn't be reached. It scrolls now." },
      { kind: "improved", title: "Player width", desc: "The scrollbar beside the player is gone, and when the space is only slightly wider than the video, it now fills the whole width instead of leaving thin black bars at its sides." },
    ],
  },
  {
    version: "1.11.0",
    items: [
      { kind: "new", top: true, title: "About, under the stream", desc: "Scroll down past the player for the channel's About, as on twitch.tv: its bio, follower count, social links and panels. Kick channels show their bio and links." },
      { kind: "new", title: "A welcome for new installs", desc: "Mosaic's first start now walks you through setting up playback, signing in and picking a look, then a short tour of the app. Replay it any time from Settings > App > Welcome tour." },
      { kind: "improved", title: "Installing Streamlink and FFmpeg", desc: "The install now shows how far along it is, with download and install percentages. If Windows asks for permission and the prompt is missed or closed, it says so plainly." },
      { kind: "fixed", title: "A half-removed Streamlink", desc: "When Streamlink had been partly uninstalled, installing it again failed with an error. Mosaic now repairs it instead." },
      { kind: "improved", title: "Stream title on hover", desc: "The title over the video now runs wide like Twitch's, so a long one takes two lines instead of a tall column, and stays light on light themes." },
    ],
  },
  {
    version: "1.10.0",
    items: [
      { kind: "new", top: true, title: "More streams in a category", desc: "A category used to show only its top streams. A Load more button at the bottom now brings in the rest, page by page, until you've seen every live channel in it." },
      { kind: "new", title: "Sort a category", desc: "A Sort by menu at the top of a category orders its streams: Recommended, by viewers high to low or low to high, or Recently Started." },
      { kind: "fixed", title: "Resizing the PiP window", desc: "Resizing the picture-in-picture window could leave black bars around the video or make it flicker. It now keeps the video's shape while you drag any edge or corner." },
      { kind: "fixed", title: "Dropdowns closing on their own", desc: "Dropdown menus, like the Browse page's sort menu, closed almost as soon as they opened whenever chat was scrolling. They stay open now." },
      { kind: "improved", title: "Collapsed sidebar", desc: "With the sidebar collapsed, a hype train's glow now rings the streamer's avatar, and hovering an avatar shows a soft circle instead of a square." },
      { kind: "improved", title: "Security update", desc: "Updated the tool Mosaic is built with, following fixes for known problems." },
    ],
  },
  {
    version: "1.9.1",
    items: [
      { kind: "fixed", top: true, title: "Sidebar button in theater mode", desc: "The sidebar's collapse button showed over the top-left corner of the video in theater mode and fullscreen. It's hidden there now, along with the sidebar." },
      { kind: "improved", title: "Security update", desc: "Updated the library Mosaic uses to read JSON, following fixes for known problems." },
    ],
  },
  {
    version: "1.9.0",
    items: [
      { kind: "new", top: true, title: "Collapsible sidebar", desc: "The arrow at the top of the sidebar shrinks it to a strip of live channels' avatars, giving the player more room. Hover one to see who it is. Mosaic remembers your choice." },
      { kind: "new", title: "Plays when the channel goes live", desc: "Sitting on an offline channel's page, reading its chat? The stream starts on its own once it goes live, and your chat stays. Settings > Player > Play when the channel goes live." },
      { kind: "improved", title: "Long chat messages", desc: "A message that wraps now gets the whole width of the chat box, with your badges and the buttons on a row under it, instead of a narrow column between them." },
      { kind: "fixed", title: "Streams on a VPN", desc: "When the connection to Twitch drops while a stream is starting (it happens on some VPNs), Mosaic now tries again on its own instead of showing an error." },
    ],
  },
  {
    version: "1.8.8",
    items: [
      { kind: "improved", top: true, title: "Watch streak saves you can see", desc: "When a watch streak is saved, the notifications bell now lists it (\"is saved\"), since Twitch posts nothing for it, and a broken streak's notice gets a Saved tag once it's been saved anywhere, on twitch.tv too." },
      { kind: "fixed", title: "Streak saved message", desc: "The message that a streak is saved showed behind the clip player's dimmed backdrop. It's now on top, and the clip player itself says to keep the clip playing, then that the streak is saved." },
      { kind: "fixed", title: "Streak length", desc: "Streak messages left out the streak's length (\"your 31-stream streak\")." },
      { kind: "improved", title: "Security updates", desc: "Updated three libraries Mosaic uses for web requests, following fixes for known problems." },
    ],
  },
  {
    version: "1.8.7",
    items: [
      { kind: "new", top: true, title: "Clip a chosen part", desc: "The clip panel has a new Choose a part mode: pick 5 to 60 seconds anywhere in a VOD, or anywhere in a live stream you can rewind, preview it right in the panel, give it a title and clip it. Alt+X opens it on a VOD too. It uses the Twitch connection (Settings › Twitch account)." },
      { kind: "improved", title: "Dragging favorites", desc: "A favorite you drag now lifts off the list, the others slide out of its way, and an outline shows where it will land." },
    ],
  },
  {
    version: "1.8.6",
    items: [
      { kind: "new", top: true, title: "Reorder your favorites", desc: "Drag a favorite in the sidebar to put them in your own order, or press Alt+Up / Alt+Down on one. MultiView and preloading follow your order too. Settings › Sidebar › Favorites order switches back to live channels first." },
      { kind: "improved", title: "Something to watch without logging in", desc: "Home, Browse and the sidebar's Live Channels now fill in when you're not logged in to Twitch, the way twitch.tv does, instead of an empty window. Logging out no longer leaves the last account's streams in the sidebar." },
      { kind: "improved", title: "Lighter glows", desc: "Ambient glow and hype train glows now use about a quarter of the CPU and far less graphics work while you watch: hype trains glow steadily, and the ambient glow is drawn more efficiently. Settings › Player › Animated glows brings back the pulsing, extra-soft version." },
      { kind: "improved", title: "Quicker startup", desc: "Emotes and badges load once instead of up to three times, and Home and the sidebar wait the moment it takes to sign you back in, so they load once, with your account, and the sidebar no longer flashes \"Log in\" first." },
      { kind: "improved", title: "Lighter when minimized", desc: "Minimized, Mosaic stops drawing its window, as it already does in the tray. Sound keeps playing." },
      { kind: "improved", title: "Less memory after Browse", desc: "A minute and a half after you leave Browse, its pictures are let go, and come back when you return." },
      { kind: "improved", title: "Hidden animations pause", desc: "Animations in the sidebar stop while theater mode hides it, and in the chat panel while chat overlay hides it." },
      { kind: "improved", title: "Safer from other programs", desc: "Mosaic now ignores Windows settings that another program could use to turn on remote debugging and take control of it, including your Twitch login." },
    ],
  },
  {
    version: "1.8.5",
    items: [
      { kind: "fixed", top: true, title: "Saving watch streaks", desc: "Watching the clip or VOD a broken watch streak offers, in Mosaic, now saves the streak (tested with a clip). Mosaic reports clips and VODs the way twitch.tv's player does, including how far you've watched a VOD, so twitch.tv also remembers where you left off." },
      { kind: "new", title: "Streak saved", desc: "After you open a broken streak's notice, Mosaic tells you when Twitch counts the streak as saved. Twitch itself doesn't say." },
    ],
  },
  {
    version: "1.8.4",
    items: [
      { kind: "improved", top: true, title: "Lighter in the tray", desc: "In the tray (closed to it, or started minimized), Mosaic stops drawing its window entirely. It used to keep rendering it as if it were on screen, so lurking in the tray now uses next to no CPU or graphics, and with nothing playing, Mosaic gives back memory it doesn't need." },
      { kind: "improved", title: "A nicer sign-in page", desc: "The page your browser shows after you log in to Twitch or Kick matches Mosaic's look, and says clearly whether it worked." },
      { kind: "fixed", title: "Pasting a link to watch", desc: "Pasting a twitch.tv or kick.com link into the Watch box or MultiView's Add a channel opened a broken \"offline\" stream. Links now open that channel (or the VOD), and anything that can't be a channel says so instead. A link saved in Recent this way is cleared out." },
      { kind: "fixed", title: "Drops Refresh", desc: "Clicking Refresh more than once could empty your drops in progress and show an error from Twitch. Refresh now waits for the last one, and if Twitch doesn't answer it keeps showing your progress." },
      { kind: "improved", title: "Safer login storage", desc: "If Windows' Credential Manager can't take a login, the file Mosaic keeps it in instead is now encrypted for your Windows account." },
      { kind: "improved", title: "Security updates", desc: "Updated the certificate checks Mosaic uses for secure connections, following a fix for distrusted certificate authorities." },
    ],
  },
  {
    version: "1.8.3",
    items: [
      { kind: "fixed", top: true, title: "Chat from the last channel", desc: "Right after switching channels, a few messages from the channel you left could show up in the new channel's chat. They no longer do, in the main chat or MultiView's, on Twitch or Kick." },
      { kind: "fixed", title: "First install", desc: "Clicking a stream or VOD before streamlink was installed did nothing at all. It now says streamlink isn't installed and to click Install in the banner." },
      { kind: "fixed", title: "Install button", desc: "Installing streamlink could fail with \"No available upgrade found\" on a PC that had more than one copy. Mosaic also finds streamlink and ffmpeg in their usual folders now, so it no longer asks you to install something that's already there." },
      { kind: "improved", title: "Installing streamlink and ffmpeg", desc: "Mosaic says the install can take a few minutes and that Windows may ask for permission, and shows why if it fails instead of only offering Retry." },
      { kind: "fixed", title: "VODs that can't start", desc: "A VOD from Home that couldn't play opened an empty videos page and left its chat replay running. It now goes back to where you were and says why." },
      { kind: "fixed", title: "Whispers", desc: "Going back while a conversation was still loading caused an error, and a long incoming whisper stopped the conversation from scrolling to the newest message." },
      { kind: "fixed", title: "Browse", desc: "Opening a category and then going back, or opening another one, before it loaded could show the first category's streams anyway." },
      { kind: "fixed", title: "Sidebar after logging out", desc: "Logging out, or switching to Kick, while the follow list was refreshing could bring your Twitch follows back." },
      { kind: "fixed", title: "Home when switching Twitch and Kick", desc: "An older refresh could land after you switched and put the other platform's streams back on Home." },
      { kind: "fixed", title: "Channel info bar", desc: "Switching channels during a refresh could put the previous channel's name and viewer count back on the bar for up to a minute." },
      { kind: "improved", title: "Fewer wasted requests", desc: "Every channel switch sent seven requests Twitch always refused (hype train and prediction updates only the streamer can get). Hype trains and predictions still show, as before." },
    ],
  },
  {
    version: "1.8.2",
    items: [
      { kind: "fixed", top: true, title: "Closing to the tray stops everything", desc: "Closing Mosaic to the tray while a stream or VOD was still loading could start it playing in the background. MultiView now closes too, instead of playing on in the tray." },
      { kind: "improved", title: "Drops hub finds more campaigns", desc: "Twitch stopped letting apps page through its drops-enabled streams, so the Available list only found a handful of campaigns, slowly. It now checks Twitch's top categories too, in one quick pass, and the same campaign no longer shows up twice. Twitch only tells apps one campaign per channel, so some campaigns can still be missing." },
      { kind: "improved", title: "Watch streak bonus in the Ledger", desc: "The streak bonus Twitch pays early in a stream now shows as \"Watch streak bonus\" instead of extra points. Sharing your streak no longer promises points: Twitch pays the bonus either way." },
      { kind: "improved", title: "Saving streaks with clips and VODs", desc: "A clip or past broadcast you watch to save a watch streak now also loads with your Twitch account, the way twitch.tv's player does." },
      { kind: "improved", title: "Drop cards", desc: "A campaign's game name is shown in full, with the Earning tag on the line below it." },
      { kind: "improved", title: "Calmer bonus flash", desc: "The points button's \"+Bonus\" flash is a soft white glow instead of green." },
      { kind: "improved", title: "Safer theme codes", desc: "A shared theme code can't load images or fonts from someone else's server any more, which could tell them your IP address. Images built into the code still work." },
      { kind: "improved", title: "Safer backups", desc: "Restoring a backup someone else sent you can't turn on the developer tools, and its custom CSS can't load anything from someone else's server, the same as theme codes." },
      { kind: "improved", title: "Backups include your clips", desc: "Settings backups now also keep the list of clips you've made." },
      { kind: "fixed", title: "Failed quality switch", desc: "If switching quality failed, the stream you were watching froze. It now keeps playing at the quality you had, and says the switch didn't work." },
      { kind: "fixed", title: "Mini player behind chat", desc: "With Ambient glow on, the little player that floats over Home and Browse was hidden behind chat." },
      { kind: "fixed", title: "Picking quickly", desc: "Clicking a VOD and then a live channel right away could end with the VOD taking over." },
      { kind: "fixed", title: "MultiView", desc: "Opening MultiView during a VOD or a Kick stream brings that back when MultiView closes, instead of a broken tile. The main stream fully stops while MultiView is open, its chat connects even when MultiView starts muted, and a stream popped out of MultiView recovers after a hiccup." },
      { kind: "fixed", title: "Typing < and > during a VOD", desc: "The VOD speed keys swallowed < and > in whispers, notes and search boxes." },
      { kind: "fixed", title: "Staying logged in", desc: "Starting Mosaic without internet, or while Twitch's login service had a hiccup, logged you out of Twitch." },
      { kind: "fixed", title: "Log in button", desc: "Closing the Twitch login tab no longer leaves the button stuck on \"Logging in\" until Mosaic restarts." },
      { kind: "fixed", title: "Fullscreen and the tray", desc: "Reopening Mosaic from the tray after closing it in fullscreen brings it back fullscreen, the way you left it." },
      { kind: "fixed", title: "VOD downloads", desc: "Two downloads of the same VOD at once no longer clash, and a VOD named like a Windows device (\"CON\", \"NUL\") can be saved." },
      { kind: "fixed", title: "Restoring a backup", desc: "Settings or the Ledger could be saved over a backup you were restoring in the moment before Mosaic reloads." },
    ],
  },
  {
    version: "1.8.1",
    items: [
      { kind: "fixed", top: true, title: "Clips and VODs save watch streaks", desc: "Watching a clip or past broadcast in Mosaic now counts with Twitch, like it does on twitch.tv, so it can save a watch streak that's about to break. Before, only live streams counted." },
      { kind: "fixed", title: "Watch streak notifications", desc: "Clicking a \"your watch streak broke\" notification now plays a clip or past broadcast from the stream you missed, right in Mosaic and picked the way twitch.tv picks it, instead of opening the streamer's offline channel. Clips and channel links in other notifications open in Mosaic too." },
    ],
  },
  {
    version: "1.8.0",
    items: [
      { kind: "new", top: true, title: "While you lurked", desc: "Come back from lurk mode and a slim bar at the top of the video sums up what happened: how long you were away, the points you earned, bonus chests and drop progress. Click it for the details and a way into the Ledger." },
      { kind: "improved", title: "Lurking through raids", desc: "If the stream raids while you're lurking, the new channel keeps playing as audio only too. A raid or drops autopilot question that comes up while you're away now waits for you instead of disappearing after a minute." },
      { kind: "improved", title: "Savings goal stays current", desc: "The goal in the Ledger now follows your balance as you earn, keeps up if the streamer changes the reward, and shows a Redeem button once you can afford it." },
      { kind: "improved", title: "Tray icon", desc: "One click on Mosaic's tray icon now opens it. Right-click still shows the menu." },
      { kind: "fixed", title: "Shared watch streaks", desc: "Sharing a watch streak showed up in the Ledger as points spent outside Mosaic. It's now recorded once, when the bonus arrives, and old entries are cleaned up." },
      { kind: "fixed", title: "Watch time while lurking", desc: "Watch stats only counted about half the time you spent lurking." },
      { kind: "fixed", title: "Ledger in MultiView", desc: "Points earned by watching in MultiView were listed as extra points instead of watching." },
      { kind: "fixed", title: "Calmer Ledger", desc: "The Ledger no longer jumps back to the top or closes the reward picker when new points come in. \"Earned while Mosaic was closed\" now says \"while you were away\", since you may just have been on another channel." },
      { kind: "improved", title: "Mentions while lurking", desc: "Chat pauses while you lurk, but a message that mentions you (Highlight my name) still shows and still chimes." },
      { kind: "fixed", title: "Paused stays paused", desc: "Minimizing a stream you'd paused, with lurk mode on, no longer starts it playing again as audio." },
      { kind: "fixed", title: "Ledger days", desc: "The Ledger's days stay right through daylight saving changes (the next is November 1), and watching past midnight counts toward the new day." },
      { kind: "fixed", title: "Lighter in the background", desc: "Preload favorites pauses while you lurk, and the ambient glow and Home's feed now rest while Mosaic is minimized, not only when it's in the tray." },
      { kind: "fixed", title: "MultiView layout", desc: "After closing and reopening MultiView, its tiles now resize with the window again." },
      { kind: "fixed", title: "Keyboard shortcuts", desc: "T, F and M no longer fire along with Ctrl or Alt shortcuts or while a menu has focus. In MultiView, T and Escape now only affect MultiView, not the player behind it." },
      { kind: "fixed", title: "Readable names everywhere", desc: "Dark name colors are now brightened in pinned messages, Mod Chat and reply threads too, like they already were in chat, and Neutral username colors covers them as well." },
      { kind: "fixed", title: "Quiet hours", desc: "Quiet hours now also silences the chat mention chime." },
      { kind: "fixed", title: "No more endless waits", desc: "Any Twitch or Kick request that gets no answer now gives up after 30 seconds, so the points check, chat commands and live alerts can't get stuck, for example after the computer wakes from sleep." },
    ],
  },
  {
    version: "1.7.0",
    items: [
      { kind: "new", top: true, title: "Drops autopilot", desc: "When the stream you're earning drops on ends, Mosaic finds another live stream of that game with the same campaign and offers to switch. Set it to switch automatically after a 10-second countdown, or turn it off, in Settings > Twitch account." },
      { kind: "new", title: "Points ledger", desc: "A new Ledger tab in Points & Drops shows where your channel points came from and went: watching, bonus chests, raids, predictions and what you redeemed, day by day. Pick a reward to save for and see how long it'll take, and see which channels earn you the most per hour. It records from now on, kept on this computer." },
      { kind: "new", title: "Lurk mode", desc: "Turn it on in Settings > Player and, while Mosaic is minimized or in the tray, a Twitch stream keeps going as audio only (or muted) so points, drops and watch streaks keep counting. Mosaic stops drawing anything meanwhile, using about 70% less memory, and chat pauses. Open Mosaic and the picture comes back." },
      { kind: "improved", title: "A new Points & Drops panel", desc: "Your balance and rewards sit on the left, sorted by what you can afford, with your drops campaigns as cards beside them. Rewards that need a message open a roomier box to type in." },
      { kind: "improved", title: "Watch stats moved", desc: "Watch stats now has its own tab in the Points & Drops panel, next to Rewards and the Ledger, instead of the chat settings menu. It works without a Twitch connection." },
      { kind: "new", title: "Saved looks", desc: "Save your theme, colors, customized parts and Custom CSS as a named look in Settings > Appearance, then switch between looks with one click." },
      { kind: "improved", title: "Themed pop-out windows", desc: "Picture-in-picture and MultiView pop-outs now use your theme too, light themes included, and change along with it." },
      { kind: "new", title: "Safe mode", desc: "If a customization makes Mosaic hard to use, press Ctrl+Alt+Shift+S to switch custom CSS and customized parts off. Press it again to bring them back." },
      { kind: "fixed", title: "Slow connections", desc: "Twitch requests that hang now give up after 20 seconds, so the Points & Drops panel and the Drops hub no longer get stuck loading. If one part fails, the rest still shows." },
      { kind: "fixed", title: "Lighter when minimized", desc: "Mosaic's memory saver now kicks in when it's minimized with nothing playing, not only when it's in the tray." },
      { kind: "fixed", title: "Smoother settings", desc: "Changing a setting no longer briefly freezes the Settings panel, and chat on light themes does less work per message." },
    ],
  },
  {
    version: "1.6.0",
    items: [
      { kind: "fixed", top: true, title: "Drops keep counting", desc: "Drop progress could stop after a while until you logged in again, without any warning. Mosaic now notices when Twitch stops counting, recovers on its own, and shows the Drops bar if it can't." },
      { kind: "fixed", top: true, title: "Available drops are back", desc: "Twitch stopped sharing its full campaign list with Mosaic, so the Drops hub showed none. Mosaic now finds campaigns from the streams that have drops on, loading more as you scroll, with their rewards and the Account not linked note." },
      { kind: "new", title: "Themes", desc: "Pick a look in Settings > Appearance: Mosaic, Midnight, OLED Black, Graphite, Forest, Rosé and Ocean, plus the light Daylight and Paper. Each one changes the accent too, from the seek bar to Drops tags and hype train glows, and you can set your own colors on top." },
      { kind: "new", title: "Customize anything", desc: "Press Start under Settings > Appearance > Customize parts, then click any part of Mosaic to change its colors, glow, corners or size, or hide it. Over 200 parts, including hype trains, predictions and chat events, are also in the searchable All parts list." },
      { kind: "new", title: "Custom CSS", desc: "Write your own CSS for anything the picker doesn't cover, with a switch to turn it off at once." },
      { kind: "new", title: "Share themes", desc: "Copy your whole look as a theme code to send to a friend, or paste one someone shared." },
      { kind: "improved", title: "Readable names on light themes", desc: "On a light theme, chat names too pale to read on white are darkened automatically." },
      { kind: "fixed", title: "Cursor over a loading stream", desc: "The mouse pointer no longer disappears over the video while a stream is still loading." },
    ],
  },
  {
    version: "1.5.9",
    items: [
      { kind: "fixed", top: true, title: "Taskbar icon", desc: "If your taskbar kept showing Mosaic's old icon after updating, Windows now switches it to the new one." },
      { kind: "new", title: "Preload favorites", desc: "Mosaic can keep your live favorites loading in the background so they start instantly when you open them. Turn it on in Settings > Player > Preload favorites, and choose how many and which ones. Each preloaded channel uses about as much data as watching it." },
      { kind: "new", title: "Search your drops", desc: "The Drops hub has a search box that finds games, campaigns and rewards." },
      { kind: "improved", title: "Drops you're earning come first", desc: "The campaign the stream you're watching is earning moves to the top of In progress, marked Earning now. Campaigns that have ended no longer show unless a reward is still waiting to be claimed." },
      { kind: "new", title: "Know when drops aren't counting", desc: "If drops stop counting, Mosaic first tries to fix it on its own. If it can't, a bar above the video tells you why and lets you reconnect Twitch in one click." },
      { kind: "fixed", title: "Staying connected to Twitch", desc: "Your Twitch connection could be removed when Twitch refused to renew it, even though it still worked, which quietly stopped drops and channel points. Mosaic now keeps it until Twitch actually stops accepting it." },
      { kind: "improved", title: "A new icon", desc: "Mosaic has a new icon, sharp at every taskbar size and without the dark tile around it." },
      { kind: "fixed", title: "Notification bell", desc: "Clicking a channel's bell again now closes its menu instead of reopening it." },
    ],
  },
  {
    version: "1.5.8",
    items: [
      { kind: "new", title: "Preload favorites", desc: "Mosaic can keep your live favorites loading in the background so they start instantly when you open them. Turn it on in Settings > Player > Preload favorites, and choose how many and which ones. Each preloaded channel uses about as much data as watching it." },
      { kind: "new", title: "Search your drops", desc: "The Drops hub has a search box that finds games, campaigns and rewards." },
      { kind: "improved", title: "Drops you're earning come first", desc: "The campaign the stream you're watching is earning moves to the top of In progress, marked Earning now. Campaigns that have ended no longer show unless a reward is still waiting to be claimed." },
      { kind: "new", title: "Know when drops aren't counting", desc: "If drops stop counting, Mosaic first tries to fix it on its own. If it can't, a bar above the video tells you why and lets you reconnect Twitch in one click." },
      { kind: "fixed", title: "Staying connected to Twitch", desc: "Your Twitch connection could be removed when Twitch refused to renew it, even though it still worked, which quietly stopped drops and channel points. Mosaic now keeps it until Twitch actually stops accepting it." },
      { kind: "improved", title: "A new icon", desc: "Mosaic has a new icon, sharp at every taskbar size and without the dark tile around it." },
      { kind: "fixed", title: "Notification bell", desc: "Clicking a channel's bell again now closes its menu instead of reopening it." },
    ],
  },
  {
    version: "1.5.7",
    items: [
      { kind: "fixed", title: "Spelling", desc: "Fixed spelling in a few places across the app." },
    ],
  },
  {
    version: "1.5.6",
    items: [
      { kind: "improved", title: "Safer Twitch login", desc: "Your Twitch login now stays inside Mosaic's core instead of being handed to the app's interface, so nothing running in the interface can read it. Each window can also only do what it needs: the picture-in-picture window can play video and nothing else." },
      { kind: "new", title: "Developer tools setting", desc: "Inspect and Ctrl+Shift+I are now off by default. Turn them on in Settings > App > Developer tools if you need them, and never paste code someone sent you into them." },
      { kind: "fixed", title: "Staying logged in to Kick", desc: "Sending Kick chat right as your login renewed could sign you out, and so could a brief network drop. Mosaic now renews one at a time and only signs you out when Kick actually rejects the login. If Kick ever refuses Mosaic itself, you'll see a clear message instead of a vague failure." },
      { kind: "improved", title: "Hardening", desc: "Stricter handling of 7TV name paints, prediction overlays and link previews, and the Twitch login now also guards the IPv6 address it listens on." },
      { kind: "improved", title: "Cleaner picture-in-picture", desc: "Right-clicking the picture-in-picture window no longer shows the browser's Back / Refresh / Print menu." },
    ],
  },
  {
    version: "1.5.5",
    items: [
      { kind: "fixed", title: "Drop progress", desc: "Twitch changed how it counts drop minutes, so watching in Mosaic stopped advancing drops even though channel points kept coming. Mosaic now reports watching the way Twitch's own player does, and drop progress counts again." },
      { kind: "improved", title: "Spell check menu colors", desc: "Spelling suggestions in the right-click menu now use the same colors as the rest of the menu." },
    ],
  },
  {
    version: "1.5.4",
    items: [
      { kind: "fixed", title: "Channel points and drops", desc: "Twitch changed how watch time is reported, so watching in Mosaic stopped earning channel points and drop progress. Mosaic now reports it the way twitch.tv does, and both accrue again." },
      { kind: "improved", title: "Spell check menu", desc: "Right-clicking in the chat box now opens a menu that matches the rest of Mosaic instead of the plain Windows one. Spelling suggestions sit at the top; pick one to fix the word (Ctrl+Z undoes it)." },
    ],
  },
  {
    version: "1.5.3",
    items: [
      { kind: "new", title: "Streamlink updates", desc: "Streamlink is what blocks Twitch ads, so Mosaic now checks for a newer one each time it starts and updates it with one click: it downloads the official installer, checks it against its published checksum and installs it. A stream that's playing restarts when it's done. When Mosaic has an update too, one \"Update both\" button installs the two together." },
      { kind: "new", title: "Spell check in chat", desc: "Misspelled words get underlined while you type a message; right-click one for suggestions. Turn it off in Settings > Chat." },
      { kind: "improved", title: "Faster chat and Browse", desc: "Busy chats render about twice as fast, the emote picker opens and searches several times faster, and Browse no longer stutters as you scroll further down." },
      { kind: "improved", title: "Less CPU while idle", desc: "Hype train glows now pulse on the graphics card. Animated 7TV name paints are now off by default, because they kept redrawing chat; turn them back on in Settings › Chat › Animate name paints." },
      { kind: "improved", title: "Less memory", desc: "While Mosaic waits in the tray or minimized with nothing playing, it hands memory back to Windows. New Settings › Player › Live rewind sets how much live video is kept for rewinding (2 minutes of 1080p is about 90 MB); Kick streams now follow it too instead of keeping unlimited video." },
      { kind: "improved", title: "Fewer requests", desc: "The channel list checks who's live with half as many Twitch requests, skips Recommended while Mosaic is hidden, and long lists load images only as they scroll into view." },
      { kind: "improved", title: "Calmer play button", desc: "The play button in the middle of a paused stream or VOD no longer turns purple when you hover it." },
      { kind: "fixed", title: "Ready for newer streamlink", desc: "Newer streamlink always blocks Twitch ads by itself and is retiring the old ad-blocking option; Mosaic now only passes that option to versions that still need it, so a future streamlink can't stop streams from starting." },
      { kind: "fixed", title: "Enabling pinned messages", desc: "Twitch stopped accepting the sign-in Mosaic used for pinned messages, sub emotes and channel points, so turning them on failed with \"invalid client\". Mosaic now signs in the way Twitch still allows; if you already had them on, nothing changes." },
      { kind: "fixed", title: "Your emotes in the picker", desc: "Twitch changed how it lists the emotes you can use, so sub emotes from other channels stopped showing in the emote picker. They're back." },
    ],
  },
  {
    version: "1.5.2",
    items: [
      { kind: "improved", title: "Safer sign-ins", desc: "On Windows, your Twitch and Kick logins are now kept in Windows Credential Manager instead of plain files. Existing logins move over by themselves." },
      { kind: "improved", title: "Faster VODs and previews", desc: "VODs, Kick streams, clips and hover previews start playing as video arrives instead of waiting for each piece to finish downloading, so starts and seeks are quicker." },
      { kind: "improved", title: "Lighter in the background", desc: "While Mosaic is minimized or in the tray, chat stops checking for pinned messages, hype trains and sub anniversaries, and catches up the moment you're back." },
      { kind: "improved", title: "Readable chat names", desc: "Chatters whose name color was too dark to read comfortably on the chat background are lightened a little more, and the chat status line is easier to read." },
      { kind: "fixed", title: "Kick chat messages", desc: "Kick moved its chat to a new server, so Kick chat showed no messages. Mosaic now connects the way kick.com does." },
      { kind: "fixed", title: "Login problems explained", desc: "If the Twitch or Kick login can't start or doesn't finish (another program using its port, say), Mosaic now says why instead of doing nothing." },
      { kind: "fixed", title: "Security hardening", desc: "Updated the app's secure-connection libraries; link previews can't reach your own network or be slowed down by a hostile page; the login and video servers on your computer reject anything that isn't Mosaic; picture-in-picture windows get only the permissions they need." },
    ],
  },
  {
    version: "1.5.1",
    items: [
      { kind: "new", title: "Video on hover", desc: "Rest the mouse on a live stream, on Home, in Browse or in the sidebar's preview card, and it plays right there, muted. VODs too, from where you left off. Settings › Home & MultiView › Video on hover." },
      { kind: "improved", title: "Emotes in pinned messages", desc: "Pinned messages show their emotes, Twitch sub emotes from other channels included, and no longer wait for the channel's emotes to load first." },
      { kind: "fixed", title: "Emote picker tabs", desc: "The last tab (emoji) was cut off. All the tabs fit now, and in a narrow chat the row scrolls." },
    ],
  },
  {
    version: "1.5.0",
    items: [
      { kind: "new", title: "Amazon Luna benefits", desc: "A crown in the header with the games and in-game loot you can claim with Prime this month, as on twitch.tv. Loot codes are claimed right in Mosaic." },
      { kind: "new", title: "Notifications", desc: "A bell in the header with your Twitch notifications, as on twitch.tv: emote unlocks, gift subs, stream streaks, new VODs and more. Channels and VODs open right in Mosaic." },
      { kind: "new", title: "What's new", desc: "This window, after each update. Open it again any time from Settings › App." },
      { kind: "new", title: "Subscribed · 2 days left", desc: "When a sub that won't renew ends within 3 days, the Subscribe button says how long is left, and chat tells you once. Settings › Notifications › Show it on the channel." },
      { kind: "improved", title: "A tidier header", desc: "The platform switch and your account are icons now, and the account button shows your Twitch profile picture. Hover them for what they say." },
      { kind: "improved", title: "Emote picker", desc: "Restyled to match the rest of the app." },
      { kind: "improved", title: "Sharing a sub anniversary", desc: "Share now opens a card like Twitch's: who and how many months, your streak as an option, and a message box." },
    ],
  },
  {
    version: "1.4.9",
    items: [
      { kind: "new", title: "Close predictions and polls", desc: "Running predictions and polls now have a close button, not just minimize. A prediction you put points on comes back with its result." },
    ],
  },
  {
    version: "1.4.8",
    items: [
      { kind: "new", title: "Muted sections in VODs", desc: "Choose what happens at parts muted for copyright: play them, ask with a Skip button, or skip them. Settings › Player › VODs, or the player's settings menu." },
    ],
  },
  {
    version: "1.4.7",
    items: [
      { kind: "improved", title: "Safer Twitch login", desc: "Login now checks it was started by Mosaic, and the login token is removed from your browser's history." },
      { kind: "improved", title: "Up and Down in a long message", desc: "In a message that wraps onto several lines, Up and Down move the cursor between lines. They bring back sent messages from the first or last line." },
      { kind: "improved", title: "Much less disk writing", desc: "VOD and Kick video is no longer written to the app's cache as it plays, old update installers are cleaned up, and watch time is saved once a minute." },
      { kind: "fixed", title: "Emotes turning into @mentions", desc: "Completing an emote could insert an @mention of someone with the same name." },
    ],
  },
  {
    version: "1.4.6",
    items: [
      { kind: "new", title: "You and this channel", desc: "The Subscribe button opens your sub (months, streak, tier or Prime, gift), how long you've followed, messages you've sent, your watch time and points." },
      { kind: "new", title: "Subscription ending reminders", desc: "A notification before a sub that won't renew runs out. Settings › Notifications." },
      { kind: "improved", title: "Smoother fullscreen", desc: "Entering and leaving fullscreen no longer jumps or flashes." },
      { kind: "improved", title: "@ name suggestions", desc: "The suggestion list matches the rest of the app." },
      { kind: "fixed", title: "Messages that mentioned you", desc: "Messages mentioning you were sometimes not shown at all." },
      { kind: "fixed", title: "Chat box after pressing Up", desc: "Bringing back a long sent message no longer cuts off its last line." },
      { kind: "fixed", title: "Signing out, Escape and notes", desc: "Signing out clears everything from the old account, Escape closes the open menu first, and a user note is saved when the card closes." },
      { kind: "improved", title: "Security", desc: "The local video server only answers Mosaic, and link previews never open addresses on your own network." },
    ],
  },
];
