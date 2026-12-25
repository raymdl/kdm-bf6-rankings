/* Aim trainer leaderboard: Discord sign-in, run tickets, and best scores in D1.

   A score is never taken from the browser. The Worker hands out each run's seed
   in a signed ticket; the browser sends back the shots, and the Worker replays
   them with the page's own rules (assets/aim-drills.js). That rules out made-up
   numbers. It cannot tell a person from a program that aims well. */

import { COUNTDOWN, DIFFICULTIES, DRILLS, replayRun } from "../assets/aim-drills.js";
import { packShots } from "./shots.js";

/** Pages that may call this Worker, and where sign-in returns to. */
const SITES = {
  "https://raymdl.github.io": "https://raymdl.github.io/kdm-bf6-rankings/",
  "http://localhost:4173": "http://localhost:4173/"
};
const DISCORD = "https://discord.com/api/v10";
const MINUTE = 60_000;
/** Also how long somebody who leaves the KDM server can still post. */
const SESSION_LIFE = 7 * 24 * 60 * MINUTE;
/** Long enough to play a while before signing in. The page keeps runs as long (aim-leaderboard.js). */
const TICKET_LIFE = 24 * 60 * MINUTE;
const BODY_LIMIT = 150_000;

class Refused extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

/* ---------- signed tokens ---------- */

const encoder = new TextEncoder();
const toBase64Url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const fromBase64Url = (text) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
const signingKey = (env) => {
  if (!env.SESSION_SECRET) throw new Error("SESSION_SECRET is not set");
  return crypto.subtle.importKey("raw", encoder.encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
};

async function sign(env, kind, life, data) {
  const body = toBase64Url(encoder.encode(JSON.stringify({ ...data, kind, exp: Date.now() + life })));
  return `${body}.${toBase64Url(await crypto.subtle.sign("HMAC", await signingKey(env), encoder.encode(body)))}`;
}

/** The token's data, or null if it is forged, expired or of another kind. */
async function open(env, kind, token) {
  try {
    const [body, signature] = String(token).split(".");
    if (!(await crypto.subtle.verify("HMAC", await signingKey(env), fromBase64Url(signature), encoder.encode(body)))) return null;
    const data = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
    return data.kind === kind && data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

/* ---------- Discord sign-in ----------
   The page keeps a random verifier and sends only its hash. The grant that comes
   back in the address is useless without that verifier. */

const callbackUrl = (request) => new URL("/callback", request.url).href;

async function login(request, env) {
  const params = new URL(request.url).searchParams;
  const origin = params.get("site");
  const challenge = params.get("challenge") ?? "";
  if (!Object.hasOwn(SITES, origin) || !/^[\w-]{43}$/.test(challenge)) throw new Refused(400, "bad_request");
  const target = new URL("https://discord.com/oauth2/authorize");
  target.search = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    response_type: "code",
    scope: "identify guilds.members.read",
    prompt: "none", // skips the approval screen for people who already approved
    redirect_uri: callbackUrl(request),
    state: await sign(env, "state", 10 * MINUTE, { origin, challenge })
  });
  return Response.redirect(target.href, 302);
}

/** The KDM server member behind a sign-in code, or null for anybody else. */
async function discordUser(request, env, code) {
  const userAgent = "DiscordBot (https://github.com/raymdl/kdm-bf6-rankings, 1.0)";
  const exchange = await fetch(`${DISCORD}/oauth2/token`, {
    method: "POST",
    headers: { "User-Agent": userAgent },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: callbackUrl(request),
      client_id: env.DISCORD_CLIENT_ID,
      client_secret: env.DISCORD_CLIENT_SECRET
    })
  });
  if (!exchange.ok) throw new Error(`Discord token exchange: HTTP ${exchange.status}`);
  const { access_token: accessToken } = await exchange.json();
  const read = (path) => fetch(`${DISCORD}/users/@me${path}`, { headers: { "User-Agent": userAgent, Authorization: `Bearer ${accessToken}` } });
  const [user, member] = await Promise.all([read(""), read(`/guilds/${env.DISCORD_GUILD_ID}/member`)]);
  if (member.status === 404) return null;
  if (!user.ok || !member.ok) throw new Error(`Discord user: HTTP ${user.status}, member: HTTP ${member.status}`);
  const { id, global_name: displayName, username } = await user.json();
  const { nick } = await member.json();
  return { id, name: nick || displayName || username };
}

async function callback(request, env) {
  const params = new URL(request.url).searchParams;
  const state = await open(env, "state", params.get("state"));
  if (!state) throw new Refused(400, "sign_in_expired");
  let grant = "failed";
  try {
    if (params.get("code")) {
      const user = await discordUser(request, env, params.get("code"));
      grant = user ? await sign(env, "grant", 2 * MINUTE, { ...user, challenge: state.challenge }) : "not_member";
    }
  } catch (error) {
    console.error(error.message);
  }
  return Response.redirect(`${SITES[state.origin]}#/aimassist?login=${grant}`, 302);
}

async function session(env, { grant, verifier }) {
  const data = await open(env, "grant", grant);
  const challenge = toBase64Url(await crypto.subtle.digest("SHA-256", encoder.encode(String(verifier))));
  if (!data || data.challenge !== challenge) throw new Refused(401, "sign_in_expired");
  return { discordId: data.id, name: data.name, token: await sign(env, "session", SESSION_LIFE, { id: data.id, name: data.name }) };
}

/* ---------- boards ---------- */

let members = { at: 0, ids: new Set() };

/** Discord IDs with a BF6 profile on the public site right now. */
async function memberIds(env) {
  if (Date.now() - members.at > 5 * MINUTE) {
    const read = async (path) => {
      const response = await env.PUBLIC_DATA.fetch(`https://data/${path}`);
      if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
      return response.json();
    };
    const { releasePrefix } = await read("current.json");
    const latest = await read(`${releasePrefix}latest.json`);
    members = { at: Date.now(), ids: new Set(latest.members.map((member) => member.discordId)) };
  }
  return members.ids;
}

/** Scenario -> difficulty -> rows, best first; `mine` marks the asking player's own.
    Players without a BF6 profile show under their Discord name, without their ID,
    which is not public. One whose profile left the site does not show. */
async function boards(env, me) {
  const ids = await memberIds(env);
  const { results } = await env.DB.prepare(
    "SELECT discord_id AS discordId, name, linked, drill, level, rules, score, shots, hits, at FROM scores ORDER BY score DESC, hits DESC, at"
  ).bind().all();
  const lists = {};
  for (const drill of Object.keys(DRILLS)) lists[drill] = Object.fromEntries(Object.keys(DIFFICULTIES).map((level) => [level, []]));
  for (const { drill, level, rules, linked, discordId, ...row } of results) {
    const listed = ids.has(discordId);
    if (rules !== DRILLS[drill]?.rules || (linked && !listed)) continue;
    lists[drill][level]?.push({ ...row, ...(listed && { discordId }), ...(discordId === me && { mine: true }) });
  }
  return lists;
}

async function ticket(env, drill, level) {
  if (!Object.hasOwn(DRILLS, drill) || !Object.hasOwn(DIFFICULTIES, level)) throw new Refused(400, "bad_request");
  const { rules } = DRILLS[drill];
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  const data = { id: crypto.randomUUID(), drill, level, seed, rules, issued: Date.now() };
  return { seed, rules, ticket: await sign(env, "ticket", TICKET_LIFE, data) };
}

const signedIn = (request, env) => open(env, "session", request.headers.get("Authorization")?.replace("Bearer ", ""));

/** Keeps the run for later statistics. The score still counts if this fails. */
async function saveRun(env, player, run, result, { shots, settings }) {
  const within = (value, low, high) => (Number.isFinite(value) && value >= low && value <= high ? value : null);
  try {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO runs (ticket, discord_id, drill, level, rules, seed, score, shots, hits, dpi, sens, fov, fired, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(run.id, player.id, run.drill, run.level, run.rules, run.seed, result.score, result.shots, result.hits,
      within(settings?.dpi, 100, 64000), within(settings?.sens, 1, 100), within(settings?.fov, 70, 120), await packShots(shots), Date.now()).run();
  } catch (error) {
    console.error(`Run not saved: ${error.message}`);
  }
}

async function post(request, env, body) {
  const player = await signedIn(request, env);
  if (!player?.name) throw new Refused(401, "signed_out");
  const run = await open(env, "ticket", body.ticket);
  if (!run || run.rules !== DRILLS[run.drill]?.rules || !Object.hasOwn(DIFFICULTIES, run.level)) throw new Refused(400, "run_expired");
  // A run takes as long as it takes; anything sooner was not played.
  if (Date.now() - run.issued < (DRILLS[run.drill].seconds + COUNTDOWN - 1) * 1000) throw new Refused(400, "invalid_run");
  const { size, speed } = DIFFICULTIES[run.level];
  const result = replayRun({ size, speed, drill: run.drill, seed: run.seed, shots: body.shots });
  if (!result || result.score <= 0) throw new Refused(400, "invalid_run");
  const used = await env.DB.prepare("SELECT discord_id AS discordId FROM runs WHERE ticket = ?1 UNION SELECT discord_id FROM scores WHERE ticket = ?1").bind(run.id).first();
  if (used && used.discordId !== player.id) throw new Refused(409, "invalid_run");
  await saveRun(env, player, run, result, body);
  const linked = Number((await memberIds(env)).has(player.id));
  await env.DB.prepare(
    `INSERT INTO scores (discord_id, name, linked, drill, level, rules, score, shots, hits, seed, ticket, replay, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (discord_id, drill, level, rules) DO UPDATE SET score = excluded.score, shots = excluded.shots, hits = excluded.hits,
       seed = excluded.seed, ticket = excluded.ticket, replay = excluded.replay, at = excluded.at
     WHERE excluded.score > scores.score OR (excluded.score = scores.score AND excluded.hits > scores.hits)`
  ).bind(player.id, player.name, linked, run.drill, run.level, run.rules, result.score, result.shots, result.hits, run.seed, run.id, JSON.stringify(body.shots), Date.now()).run();
  await env.DB.prepare("UPDATE scores SET name = ?, linked = MAX(linked, ?) WHERE discord_id = ?").bind(player.name, linked, player.id).run();
  const lists = await boards(env, player.id);
  return { score: result.score, rank: lists[run.drill][run.level].findIndex((row) => row.mine) + 1, boards: lists };
}

/* ---------- requests ---------- */

async function readBody(request) {
  const text = await request.text();
  if (text.length > BODY_LIMIT) throw new Refused(413, "bad_request");
  try {
    const body = JSON.parse(text);
    if (body && typeof body === "object") return body;
  } catch {
    // falls through
  }
  throw new Refused(400, "bad_request");
}

export default {
  async fetch(request, env) {
    const headers = new Headers({ Vary: "Origin", "Cache-Control": "no-store" });
    const origin = request.headers.get("Origin");
    if (origin && Object.hasOwn(SITES, origin)) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
      headers.set("Access-Control-Max-Age", "3600");
    }
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    try {
      switch (`${request.method} ${url.pathname}`) {
        case "GET /login": return await login(request, env);
        case "GET /callback": return await callback(request, env);
        case "POST /session": return Response.json(await session(env, await readBody(request)), { headers });
        case "GET /ticket": return Response.json(await ticket(env, url.searchParams.get("drill"), url.searchParams.get("level")), { headers });
        case "GET /scores": return Response.json(await boards(env, (await signedIn(request, env))?.id), { headers });
        case "POST /scores": return Response.json(await post(request, env, await readBody(request)), { headers });
        default: throw new Refused(404, "not_found");
      }
    } catch (error) {
      if (!(error instanceof Refused)) console.error(error.stack ?? error);
      return Response.json({ error: error instanceof Refused ? error.message : "server_error" }, { status: error.status ?? 500, headers });
    }
  }
};
