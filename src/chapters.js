// Twitch VOD chapter markers straight from GQL via browser fetch (gql.twitch.tv is in
// the CSP, so no Rust hop needed). public data, no auth

const GQL_URL    = "https://gql.twitch.tv/gql";
// the public Client-ID the twitch.tv site uses for GQL. not a secret, it's the same one
// streamlink/yt-dlp use for public queries
const CLIENT_ID  = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const GQL_QUERY  =
  "query GetVideoChapters($videoID: ID!) {" +
  "  video(id: $videoID) {" +
  "    moments(momentRequestType: VIDEO_CHAPTER_MARKERS) {" +
  "      edges { node { positionMilliseconds description } }" +
  "    }" +
  "  }" +
  "}";

// the chapters of each VOD asked about, kept 10 minutes: the Videos tab draws the same cards again as its search box
// changes and as you switch views, and each card asks for its chapters (one GQL call per VOD). a failed lookup
// isn't kept, so the next draw tries again
const chapterCache = new Map(); // videoId -> { at, promise }
const CHAPTER_TTL_MS = 10 * 60_000;

export function fetchVodChapters(videoId, token = null) {
  const key = String(videoId);
  const hit = chapterCache.get(key);
  if (hit && Date.now() - hit.at < CHAPTER_TTL_MS) return hit.promise;
  const promise = loadVodChapters(videoId, token);
  chapterCache.set(key, { at: Date.now(), promise });
  promise.catch(() => { if (chapterCache.get(key)?.promise === promise) chapterCache.delete(key); });
  if (chapterCache.size > 1000) chapterCache.delete(chapterCache.keys().next().value);
  return promise;
}

async function loadVodChapters(videoId, token = null) {
  const headers = {
    "Client-ID":    CLIENT_ID,
    "Content-Type": "application/json",
  };
  if (token) headers["Authorization"] = `OAuth ${token}`;

  const resp = await fetch(GQL_URL, {
    method:  "POST",
    headers,
    body: JSON.stringify([{
      query:     GQL_QUERY,
      variables: { videoID: videoId },
    }]),
  });

  if (!resp.ok) {
    throw new Error(`GQL chapters ${resp.status}: ${await resp.text()}`);
  }

  const json = await resp.json();

  const data    = json[0]?.data;
  const moments = data?.video?.moments;

  // MomentConnection is Relay-style edges/node pagination
  const edges   = moments?.edges ?? [];
  const nodes   = edges.map(e => e.node).filter(Boolean);

  // some schema versions hand back a flat nodes array instead
  const raw     = nodes.length ? nodes : (moments?.nodes ?? []);

  return raw.map(n => ({
    positionSec: (n.positionMilliseconds ?? 0) / 1000,
    title:       n.description
              || n.details?.game?.displayName
              || "Unknown",
  }));
}

const SEEK_PREVIEWS_QUERY =
  "query GetVideoSeekPreviews($videoID: ID!) {" +
  "  video(id: $videoID) {" +
  "    seekPreviewsURL" +
  "  }" +
  "}";

// returns the storyboard JSON (sprite-sheet layout, not an image). VOD-only, null if
// the VOD has none
export async function fetchVodSeekPreviewsUrl(videoId, token = null) {
  const headers = {
    "Client-ID":    CLIENT_ID,
    "Content-Type": "application/json",
  };
  if (token) headers["Authorization"] = `OAuth ${token}`;

  const resp = await fetch(GQL_URL, {
    method:  "POST",
    headers,
    body: JSON.stringify([{
      query:     SEEK_PREVIEWS_QUERY,
      variables: { videoID: videoId },
    }]),
  });

  if (!resp.ok) {
    throw new Error(`GQL seek-previews ${resp.status}: ${await resp.text()}`);
  }

  const json = await resp.json();
  return json[0]?.data?.video?.seekPreviewsURL ?? null;
}

