// what Twitch picks for you and the categories you follow (helix.rs), for the sidebar and Home. all of it needs the
// linked account (pin-auth.js): null without one. an answer is kept for a while and shared, so the two showing the
// same thing ask once between them
import { invoke } from "@tauri-apps/api/core";
import { onLinkChange } from "./pin-auth.js";

const kept = new Map(); // command -> { at, answer (a promise) }

function ask(command, keepMs) {
  const had = kept.get(command);
  if (had && Date.now() - had.at < keepMs) return had.answer;
  const entry = { at: Date.now(), answer: invoke(command) };
  kept.set(command, entry);
  // nothing in it (starting up, no linked account) or a failure isn't kept: the next one asks again
  const drop = () => { if (kept.get(command) === entry) kept.delete(command); };
  entry.answer.then((rows) => { if (!rows?.length) drop(); }, drop);
  return entry.answer;
}

export const recommendedStreams = () => ask("get_recommended_streams", 45_000);
export const recommendedGames = () => ask("get_recommended_games", 5 * 60_000);
export const followedGames = () => ask("get_followed_games", 5 * 60_000);

// another account, or none
export function forgetPersonal() { kept.clear(); }
onLinkChange(forgetPersonal);
