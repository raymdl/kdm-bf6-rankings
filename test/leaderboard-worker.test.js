import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DIFFICULTIES, DRILLS, createRun, matchingRuns, replayRun, runRecord } from "../assets/aim-drills.js";
import worker from "../leaderboard-worker/index.js";
import { unpackShots } from "../leaderboard-worker/shots.js";
import { fakeDiscord, localEnv } from "../leaderboard-worker/local.js";

const SITE = "https://raymdl.github.io";
const VERIFIER = "a page's random verifier";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

/** A Worker with these members on the site, and a clock the test moves. */
function setUp(t, members) {
  t.mock.timers.enable({ apis: ["Date"], now: (setUp.now = (setUp.now ?? Date.now()) + 86_400_000) });
  t.mock.method(globalThis, "fetch", async (url, options) => fakeDiscord(url, options));
  t.mock.method(console, "error", () => {});
  const env = localEnv(async (url) =>
    Response.json(url.endsWith("current.json") ? { releasePrefix: "r/" } : { members: members.map((discordId) => ({ discordId })) }));
  const call = (path, body, token) =>
    worker.fetch(new Request(`https://board.test${path}`, {
      method: body ? "POST" : "GET",
      headers: { Origin: SITE, ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body)
    }), env);
  const read = async (...request) => {
    const response = await call(...request);
    return { status: response.status, ...(await response.json()) };
  };
  const grantFor = async (id) => {
    const login = await call(`/login?${new URLSearchParams({ site: SITE, challenge: CHALLENGE })}`);
    const state = new URL(login.headers.get("Location")).searchParams.get("state");
    const back = await call(`/callback?${new URLSearchParams({ code: id, state })}`);
    const target = back.headers.get("Location");
    assert.ok(target.startsWith(`${SITE}/kdm-bf6-rankings/#/aimassist?login=`));
    return target.split("login=")[1];
  };
  const signIn = async (id) => (await read("/session", { grant: await grantFor(id), verifier: VERIFIER })).token;
  return { env, read, grantFor, signIn };
}

/** Plays a ticket with perfect aim, one shot every `every` seconds. */
function play({ seed }, drill, every = 0.5, { size, speed } = DIFFICULTIES.intermediate) {
  const run = createRun({ drill, size, speed, seed });
  const aim = { yaw: 0, pitch: 0 };
  let next = 0.2;
  while (!run.done) {
    run.step(1 / 120, aim);
    const [orb] = run.orbs();
    if (!orb || run.t < next || run.done) continue;
    const [x, y, z] = orb.position;
    run.click({ yaw: (Math.atan2(x, -z) * 180) / Math.PI, pitch: (Math.atan2(y, Math.hypot(x, z)) * 180) / Math.PI });
    next += every;
  }
  return run;
}

test("a played run posts the score the player saw, and only a better one replaces it", async (t) => {
  const { read, signIn } = setUp(t, ["10", "20"]);
  const token = await signIn("10");
  const scores = [];
  for (const every of [0.5, 0.3, 0.9]) {
    const ticket = await read("/ticket?drill=moving&level=advanced");
    const run = play(ticket, "moving", every, DIFFICULTIES.advanced);
    t.mock.timers.tick(64_000);
    const posted = await read("/scores", { ticket: ticket.ticket, shots: run.fired }, token);
    assert.deepEqual([posted.status, posted.score, posted.rank], [200, run.score, 1]);
    scores.push(run.score);
  }
  const { moving } = await read("/scores");
  assert.deepEqual([moving.novice, moving.intermediate, moving.advanced.length], [[], [], 1]);
  assert.equal(moving.advanced[0].score, Math.max(...scores));
});

test("every posted run is saved, replays to its score, and stays its player's", async (t) => {
  const { env, read, signIn } = setUp(t, ["10", "20"]);
  const token = await signIn("10");
  const settings = { dpi: 800, sens: 25, fov: 999 };
  const sent = [];
  for (const every of [0.4, 0.9]) {
    const { ticket, seed } = await read("/ticket?drill=moving&level=advanced");
    sent.push({ ticket, settings, shots: play({ seed }, "moving", every, DIFFICULTIES.advanced).fired });
    t.mock.timers.tick(64_000);
    await read("/scores", sent.at(-1), token);
  }
  await read("/scores", sent[1], token);
  assert.equal((await read("/scores", sent[1], await signIn("20"))).error, "invalid_run", "not a best, but still somebody else's");
  const { results } = await env.DB.prepare("SELECT * FROM runs ORDER BY at").bind().all();
  assert.deepEqual(results.map((run) => [run.discord_id, run.dpi, run.sens, run.fov]), Array(2).fill(["10", 800, 25, null]));
  for (const run of results) {
    const again = replayRun({ ...DIFFICULTIES[run.level], drill: run.drill, seed: run.seed, shots: await unpackShots(run.fired) });
    assert.deepEqual([again.score, again.shots, again.hits], [run.score, run.shots, run.hits]);
  }
});

test("made-up, early and borrowed runs are refused", async (t) => {
  const { read, signIn } = setUp(t, ["10", "20"]);
  const [ten, twenty] = [await signIn("10"), await signIn("20")];
  const { ticket, seed } = await read("/ticket?drill=flick&level=intermediate");
  const { fired } = play({ seed }, "flick");
  const send = async (shots, token, using = ticket) => (await read("/scores", { ticket: using, shots }, token)).error;

  assert.equal(await send(fired, ten), "invalid_run", "sent before the run could have ended");
  t.mock.timers.tick(64_000);
  assert.equal(await send(fired, undefined), "signed_out");
  assert.equal(await send(fired, `${ten}x`), "signed_out");
  assert.equal(await send(fired, ten, ticket.replace(/^./, "f")), "run_expired", "altered ticket");
  assert.equal(await send(fired.map(([t0]) => [t0, 180, 0]), ten), "invalid_run", "no hits");
  assert.equal(await send(fired.toReversed(), ten), "invalid_run", "out of order");
  assert.equal(await send([[1, 0, "0"]], ten), "invalid_run");
  assert.equal(await send(Array(2000).fill([1, 0, 0]), ten), "invalid_run", "more clicks than a hand can make");
  assert.equal(await send(fired, ten), undefined);
  assert.equal(await send(fired, twenty), "invalid_run", "somebody else's run");
  t.mock.timers.tick(24 * 60 * 60_000);
  assert.equal(await send(fired, ten), "run_expired");
});

test("a sign-in grant only works with the verifier of the tab that asked", async (t) => {
  const { read, grantFor } = setUp(t, ["10"]);
  const grant = await grantFor("10");
  assert.equal((await read("/session", { grant, verifier: "another" })).error, "sign_in_expired");
  assert.equal((await read("/session", { grant, verifier: VERIFIER })).discordId, "10");
  assert.equal((await read(`/login?site=https://evil.test&challenge=${CHALLENGE}`)).error, "bad_request");
});

test("new rules for one scenario restart only its boards and records", async (t) => {
  const { read, signIn } = setUp(t, ["10"]);
  const token = await signIn("10");
  const log = [];
  for (const drill of ["flick", "moving"]) {
    const { ticket, seed } = await read(`/ticket?drill=${drill}&level=intermediate`);
    const run = play({ seed }, drill);
    log.push(runRecord(run, 0));
    t.mock.timers.tick(64_000);
    assert.equal((await read("/scores", { ticket, shots: run.fired }, token)).status, 200);
  }
  const early = await read("/ticket?drill=flick&level=intermediate");
  t.mock.timers.tick(64_000);
  DRILLS.flick.rules += 1;
  t.after(() => { DRILLS.flick.rules -= 1; });
  const { flick, moving } = await read("/scores");
  assert.deepEqual([flick.intermediate.length, moving.intermediate.length], [0, 1]);
  const own = (drill) => matchingRuns(log, { drill, ...DIFFICULTIES.intermediate }).length;
  assert.deepEqual([own("flick"), own("moving")], [0, 1]);
  assert.equal((await read("/scores", { ticket: early.ticket, shots: play(early, "flick").fired }, token)).error, "run_expired");
});

test("a player without a BF6 profile shows under their server nickname, without their Discord ID", async (t) => {
  const { read, signIn } = setUp(t, ["10"]);
  const token = await signIn("99");
  const ticket = await read("/ticket?drill=flick&level=novice");
  t.mock.timers.tick(64_000);
  const { boards } = await read("/scores", { ticket: ticket.ticket, shots: play(ticket, "flick", 0.5, DIFFICULTIES.novice).fired }, token);
  const shown = ({ flick }) => flick.novice.map(({ discordId, name, mine }) => [discordId, name, mine]);
  assert.deepEqual(shown(boards), [[undefined, "nick99", true]]);
  assert.deepEqual(shown(await read("/scores")), [[undefined, "nick99", undefined]]);
});

test("only members of the KDM server can sign in", async (t) => {
  const { grantFor } = setUp(t, ["2"]);
  assert.equal(await grantFor("2"), "not_member");
});

test("a member who leaves the site leaves the board", async (t) => {
  const members = ["10"];
  const { read, signIn } = setUp(t, members);
  const token = await signIn("10");
  const ticket = await read("/ticket?drill=flick&level=intermediate");
  t.mock.timers.tick(64_000);
  await read("/scores", { ticket: ticket.ticket, shots: play(ticket, "flick").fired }, token);
  assert.equal((await read("/scores")).flick.intermediate.length, 1);
  members.pop();
  t.mock.timers.tick(6 * 60_000);
  assert.equal((await read("/scores")).flick.intermediate.length, 0);
});
