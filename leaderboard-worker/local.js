/* The leaderboard Worker on this computer, for previews: `node leaderboard-worker/local.js`,
   next to the site preview on port 4173. Scores are kept in memory, and a list of
   members stands in for Discord's sign-in page. Nothing here is deployed. */

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import worker from "./index.js";

/** D1's calls on an in-memory SQLite database. */
export function localEnv(publicData) {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const prepare = (sql) => ({
    bind: (...values) => ({
      all: async () => ({ results: db.prepare(sql).all(...values) }),
      first: async () => db.prepare(sql).get(...values) ?? null,
      run: async () => db.prepare(sql).run(...values)
    })
  });
  return { DB: { prepare }, PUBLIC_DATA: { fetch: publicData }, SESSION_SECRET: "local preview only", DISCORD_CLIENT_ID: "local", DISCORD_GUILD_ID: "kdm" };
}

/** Answers Discord's calls; the sign-in code is simply the account's ID. */
const OUTSIDER = "2";
export function fakeDiscord(url, options) {
  if (String(url).endsWith("/oauth2/token")) return Response.json({ access_token: options.body.get("code") });
  const id = options.headers.Authorization.replace("Bearer ", "");
  if (String(url).endsWith("/guilds/kdm/member")) return id === OUTSIDER ? new Response(null, { status: 404 }) : Response.json({ nick: `nick${id}` });
  return Response.json({ id, username: `user${id}`, global_name: null });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const PORT = 8787;
  const DATA = "https://kdm-bf6-data.kdm-analytics.workers.dev";
  const realFetch = globalThis.fetch;
  const env = localEnv((url) => realFetch(DATA + new URL(url).pathname));
  globalThis.fetch = async (url, options) => (String(url).startsWith("https://discord.com/") ? fakeDiscord(url, options) : realFetch(url, options));

  const signInPage = async (state) => {
    const { releasePrefix } = await (await realFetch(`${DATA}/current.json`)).json();
    const { members } = await (await realFetch(`${DATA}/${releasePrefix}latest.json`)).json();
    const safe = (text) => String(text).replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
    const link = (id, name) => `<li><a href="/callback?${safe(new URLSearchParams({ code: id, state }))}">${safe(name)}</a></li>`;
    return new Response(`<!doctype html><title>Pretend Discord</title><h1>Pretend Discord sign-in</h1><ul>
      ${members.map((member) => link(member.discordId, member.displayName)).join("")}${link("1", "A server member without a BF6 profile")}${link(OUTSIDER, "Someone outside the KDM server")}</ul>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  };

  createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const request = new Request(`http://localhost:${PORT}${incoming.url}`, {
      method: incoming.method, headers: incoming.headers, body: chunks.length ? Buffer.concat(chunks) : undefined
    });
    let response = await worker.fetch(request, env);
    const target = response.headers.get("Location");
    if (target?.startsWith("https://discord.com/")) response = await signInPage(new URL(target).searchParams.get("state"));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  }).listen(PORT, "127.0.0.1", () => console.log(`Leaderboard on http://localhost:${PORT}`));
}
