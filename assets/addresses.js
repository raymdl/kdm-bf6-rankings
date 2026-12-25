/* Each tab has its own folder (players/, compare/, ...) holding a small page with
   that tab's preview for Discord, which goes straight on to the site. The site
   then shows the folder in the address bar, so a copied link carries the preview.
   What is after the # still says exactly what to open. */

import { parseHashRoute } from "./view-state.js?v=20261225-miss-sound";

/** The site's own folder, wherever it is hosted. */
export const ROOT = new URL("../", import.meta.url).href;

/** What each folder opens when nothing follows it. Its page says the same. */
export const TABS = {
  lab: "#/effectiveness/ei",
  players: "#/players",
  compare: "#/compare",
  timemachine: "#/history",
  activity: "#/activity",
  aimassist: "#/aimassist",
  audit: "#/audit"
};

const FOLDERS = new Map(Object.entries(TABS).map(([folder, hash]) => [parseHashRoute(hash).parts[0], folder]));
FOLDERS.set("player", "players");

/** The full address of a # route. The leaderboards stay on the main page. */
export function addressFor(hash) {
  const folder = FOLDERS.get(parseHashRoute(hash).parts[0]);
  return folder ? `${ROOT}${folder}/${hash === TABS[folder] ? "" : hash}` : ROOT + hash;
}

/** The # route of an address, also when the folder alone says it. */
export function hashOf({ href, hash }) {
  return hash || TABS[href.slice(ROOT.length).split("/")[0]] || "";
}
