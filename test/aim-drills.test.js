import test from "node:test";
import assert from "node:assert/strict";
import { DRILLS, addRun, createRun, matchingRuns, runRecord } from "../assets/aim-drills.js";

const RAD = 180 / Math.PI;
const aimAt = ([x, y, z]) => ({ yaw: Math.atan2(x, -z) * RAD, pitch: Math.atan2(y, Math.hypot(x, z)) * RAD });
const AWAY = { yaw: 180, pitch: 0 };

test("the same seed gives the same orbs at any frame rate", () => {
  for (const drill of Object.keys(DRILLS)) {
    const positions = [60, 144].map((fps) => {
      const run = createRun({ drill, seed: 42 });
      for (let i = 0; i < fps * 8; i += 1) run.step(1 / fps, AWAY);
      return run.orbs().flatMap((orb) => orb.position);
    });
    assert.equal(positions[0].length, DRILLS[drill].up * 3);
    positions[0].forEach((value, i) => assert.ok(Math.abs(value - positions[1][i]) < 1e-6, drill));
  }
});

test("clicks score only while the clock runs, and misses lower the score", () => {
  const run = createRun({ drill: "flick", seed: 1 });
  run.step(1, AWAY);
  run.click(AWAY);
  assert.equal(run.shots, 0, "countdown shots are ignored");
  run.step(2.5, AWAY);
  run.click(AWAY);
  for (let i = 0; i < 3; i += 1) run.click(aimAt(run.orbs()[0].position));
  assert.deepEqual([run.score, run.popped, run.shots, run.hits], [2, 3, 4, 3], "3 orbs x 75%");
  run.step(60, AWAY);
  assert.equal(run.done, true);
  run.click(AWAY);
  assert.equal(run.shots, 4, "nothing counts after the end");
});

test("hold scenarios fire at one fixed rate whatever the frame rate", () => {
  for (const fps of [30, 240]) {
    const run = createRun({ drill: "tracking", seed: 9 });
    for (let i = 0; i < fps * 64 && !run.done; i += 1) {
      const [orb] = run.orbs();
      run.step(1 / fps, orb ? aimAt(orb.position) : AWAY, true);
    }
    assert.ok(Math.abs(run.shots - 600) <= 1, `${run.shots} shots at ${fps} fps`);
    assert.equal(run.score, run.hits * 25);
    // The bot aims at the last frame it saw, so only a high frame rate tracks perfectly.
    if (fps === 240) assert.ok(run.accuracy > 0.99 && run.onTarget > 59, `${run.accuracy}, ${run.onTarget}`);
  }
});

test("a full run log keeps each setup's best score and separates setups", () => {
  const record = (score, size) => ({ ...runRecord(createRun({ drill: "flick", size, seed: 1 }), 0), score });
  let log = [record(90, "medium"), record(120, "large")];
  for (let i = 0; i < 1100; i += 1) log = addRun(log, record(i % 50, "medium"));
  assert.equal(log.length, 1000);
  const best = (size) => Math.max(...matchingRuns(log, { drill: "flick", size, speed: "fast" }).map((run) => run.score));
  assert.deepEqual([best("medium"), best("large")], [90, 120]);
});
