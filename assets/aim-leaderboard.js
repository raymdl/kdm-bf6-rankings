/* The aim trainer's side of the leaderboard Worker (leaderboard-worker/):
   Discord sign-in, run tickets, posting and reading boards. */

import { DRILLS } from "./aim-drills.js?v=20261224-aim-crosshair";

const LOCAL = location.hostname === "localhost";
const API = LOCAL ? "http://localhost:8787" : "https://kdm-aim-leaderboard.kdm-analytics.workers.dev";
const SESSION_KEY = "kdm-aim-session";
const VERIFIER_KEY = "kdm-aim-sign-in";
const PENDING_KEY = "kdm-aim-pending";
/** A little less than the Worker accepts (TICKET_LIFE there). */
const PENDING_LIFE = 23.5 * 60 * 60 * 1000;

const PROBLEMS = {
  not_member: "Only members of the KDM Discord server can post. Join it, or sign in to Discord with the account that is in it.",
  signed_out: "Your sign-in has expired. Sign in again to post.",
  sign_in_expired: "Discord sign-in did not finish. Try again.",
  run_expired: "That run is too old to post. Play another one.",
  invalid_run: "The leaderboard did not accept that run."
};
export const problemText = (error) => PROBLEMS[error.code] ?? "The leaderboard could not be reached.";

async function call(path, { body, token, timeout = 8000 } = {}) {
  const response = await fetch(API + path, {
    method: body ? "POST" : "GET",
    headers: { ...(body && { "Content-Type": "application/json" }), ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(timeout)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(`Leaderboard: HTTP ${response.status}`), { code: data.error });
  return data;
}

function read(storage, key) {
  try {
    return JSON.parse(storage.getItem(key));
  } catch {
    return null;
  }
}
function write(storage, key, value) {
  try {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage, sign-in lasts until the page closes.
  }
}

/* ---------- sign-in ---------- */

let session = read(localStorage, SESSION_KEY);
export const signedInAs = () => session?.discordId ?? null;
export const discordName = () => session?.name;

export function signOut() {
  session = null;
  write(localStorage, SESSION_KEY, null);
}

const base64Url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** Leaves for Discord. It comes back to this page with a grant only this tab can use. */
export async function signIn() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  write(sessionStorage, VERIFIER_KEY, verifier);
  const challenge = base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  location.assign(`${API}/login?${new URLSearchParams({ site: location.origin, challenge })}`);
}

/** Trades the grant Discord sign-in came back with for a session. */
export async function finishSignIn(grant) {
  const verifier = read(sessionStorage, VERIFIER_KEY);
  write(sessionStorage, VERIFIER_KEY, null);
  if (grant === "not_member") throw Object.assign(new Error("Not a KDM server member"), { code: "not_member" });
  if (grant === "failed" || !verifier) throw Object.assign(new Error("Sign-in failed"), { code: "sign_in_expired" });
  session = await call("/session", { body: { grant, verifier } });
  write(localStorage, SESSION_KEY, session);
}

/* ---------- runs ---------- */

/** A seed for one ranked run. Short timeout: a player is waiting on Start. */
export const fetchTicket = async (drill, level) =>
  ({ ...(await call(`/ticket?drill=${drill}&level=${level}`, { timeout: 2500 })), drill, level, at: Date.now() });
export const fetchBoards = () => call("/scores", { token: session?.token });

/** Runs waiting to be posted: the best one per scenario and difficulty. They outlast
    the trip to Discord and a closed tab, but not their ticket or a rules change. */
export const pendingRuns = () => {
  const runs = read(localStorage, PENDING_KEY);
  return Array.isArray(runs) ? runs.filter((run) => run?.rules === DRILLS[run?.drill]?.rules && Date.now() - run.at < PENDING_LIFE) : [];
};
const setPendingRuns = (runs) => write(localStorage, PENDING_KEY, runs.length ? runs : null);
export function keepPending(run) {
  const runs = pendingRuns();
  const same = runs.find((other) => other.drill === run.drill && other.level === run.level);
  if (same?.score > run.score) return;
  setPendingRuns([...runs.filter((other) => other !== same), run]);
}
export const dropPending = ({ ticket }) => setPendingRuns(pendingRuns().filter((run) => run.ticket !== ticket));

export async function postRun({ ticket, shots, settings }) {
  try {
    return await call("/scores", { body: { ticket, shots, settings }, token: session?.token });
  } catch (error) {
    if (error.code === "signed_out") signOut();
    throw error;
  }
}
