// whether the broadcaster has Drops enabled, via the DropsEnabled Helix tag (drops-banner.js only
// checks the Twitch connection on those channels)

const DROPS_TAG = "dropsenabled";

export function streamHasDropsEnabled(stream) {
  const tags = stream && Array.isArray(stream.tags) ? stream.tags : [];
  return tags.some(
    (t) => typeof t === "string" && t.toLowerCase().replace(/\s+/g, "") === DROPS_TAG
  );
}

// a stream's tags without the drops one, for cards that already show a Drops badge (it said the same thing twice)
export function tagsWithoutDrops(stream) {
  const tags = stream && Array.isArray(stream.tags) ? stream.tags : [];
  return tags.filter((t) => !(typeof t === "string" && t.toLowerCase().replace(/\s+/g, "") === DROPS_TAG));
}
