import test from "node:test";
import assert from "node:assert/strict";
import {
  MIN_ACTIVE_SECONDS_TO_RANK,
  PERIOD_STAT_DEFS,
  counterKeysPresent,
  memberDailySeries,
  memberFirstObservedIndex,
  memberPeriodDeltas,
  memberPeriodStat,
  minActiveSecondsForWindow,
  periodRanking,
  periodSupported,
  periodUnsupportedReason,
  resolveRange,
  validCounters,
  windowDaySpan
} from "../assets/period.js";
import {
  equipmentCareerStats,
  equipmentPeriodStats,
  sumEquipmentEntries,
  readSparseValue,
  validEquipmentArtifact,
  validEquipmentMemberFile
} from "../assets/equipment.js";

// Column helper: build one member's aligned counter arrays from per-day
// cumulative tuples [playerKills, kills, deaths, activeSeconds, score]
// (null = member missing from that day's snapshot).
function member(name, days) {
  const keys = ["playerKills", "kills", "deaths", "activeSeconds", "score"];
  const values = Object.fromEntries(keys.map((key) => [key, []]));
  for (const day of days) {
    keys.forEach((key, i) => values[key].push(day == null ? null : day[i]));
  }
  values.weaponKills = days.map((day) => (day == null ? null : day[1] ?? 0));
  values.weaponHeadshotWeighted = days.map((day) => (day == null ? null : Math.round((day[1] ?? 0) * 0.2)));
  return { name, values };
}

function counters({ dates, members, settled = true }) {
  return {
    version: 1,
    formulaVersion: 2,
    timezone: "America/New_York",
    generatedAt: "2026-07-17T20:00:00.000Z",
    current: { date: dates.at(-1), settled, asOf: "2026-07-17T20:00:00.000Z" },
    dates,
    members
  };
}

const DATES_8 = ["2026-07-10", "2026-07-11", "2026-07-12", "2026-07-13", "2026-07-14", "2026-07-15", "2026-07-16", "2026-07-17"];

function fixture(settled = true) {
  return counters({
    dates: DATES_8,
    settled,
    members: {
      steady: member("Steady", [
        [1000, 1100, 500, 60_000, 900_000],
        [1100, 1210, 540, 66_000, 990_000],
        [1200, 1320, 580, 72_000, 1_080_000],
        [1300, 1430, 620, 78_000, 1_170_000],
        [1400, 1540, 660, 84_000, 1_260_000],
        [1500, 1650, 700, 90_000, 1_350_000],
        [1600, 1760, 740, 96_000, 1_440_000],
        [1700, 1870, 780, 102_000, 1_530_000]
      ]),
      idle: member("Idle", [
        [500, 550, 250, 30_000, 450_000],
        [500, 550, 250, 30_000, 450_000],
        [500, 550, 250, 30_000, 450_000],
        [500, 550, 250, 30_000, 450_000],
        [500, 550, 250, 30_000, 450_000],
        [500, 550, 250, 30_000, 450_000],
        [500, 550, 250, 30_000, 450_000],
        [500, 550, 250, 30_000, 450_000]
      ]),
      gappy: member("Gappy", [
        [200, 220, 100, 12_000, 180_000],
        null,
        null,
        [230, 253, 110, 13_200, 198_000],
        [230, 253, 110, 13_200, 198_000],
        null,
        [260, 286, 120, 14_400, 216_000],
        [290, 319, 130, 15_600, 234_000]
      ]),
      latecomer: member("Latecomer", [
        null,
        null,
        null,
        null,
        null,
        [50, 55, 20, 3_000, 45_000],
        [150, 165, 45, 7_500, 135_000],
        [250, 275, 70, 12_000, 225_000]
      ]),
      reset: member("Reset", [
        [900, 990, 400, 50_000, 800_000],
        [910, 1001, 405, 50_500, 808_000],
        [920, 1012, 410, 51_000, 816_000],
        [100, 110, 50, 6_000, 90_000],
        [110, 121, 55, 6_500, 98_000],
        [120, 132, 60, 7_000, 106_000],
        [130, 143, 65, 7_500, 114_000],
        [140, 154, 70, 8_000, 122_000]
      ])
    }
  });
}

/* ---------- range resolution ---------- */

test("preset ranges snap to snapshots and clamp to tracked history instead of failing", () => {
  const c = fixture();
  for (const [key, expectedStart, expectClamped] of [
    ["3d", "2026-07-14", false],
    ["7d", "2026-07-10", false],
    ["14d", "2026-07-10", true],
    ["30d", "2026-07-10", true]
  ]) {
    const window = resolveRange(c, key);
    assert.equal(window.startDate, expectedStart, key);
    assert.equal(window.endDate, "2026-07-17", key);
    assert.equal(Boolean(window.clamped), expectClamped, `${key} clamped flag`);
  }
  // Truly unavailable only with a single snapshot column.
  const single = counters({ dates: ["2026-07-17"], members: {} });
  assert.equal(resolveRange(single, "14d").reason, "not_enough_history");
});

test("custom ranges starting before tracking clamp with the flag set", () => {
  const window = resolveRange(fixture(), "custom", "2026-06-01..2026-07-16");
  assert.deepEqual([window.startDate, window.endDate, window.clamped], ["2026-07-10", "2026-07-16", true]);
});

test("today requires an unsettled current column and uses the prior column as baseline", () => {
  const unavailable = resolveRange(fixture(true), "today");
  assert.deepEqual([unavailable.unavailable, unavailable.reason], [true, "no_refresh_today"]);
  const window = resolveRange(fixture(false), "today");
  assert.equal(window.startDate, "2026-07-16");
  assert.equal(window.endDate, "2026-07-17");
  assert.equal(window.partialEnd, true);
  assert.equal(window.asOf, "2026-07-17T20:00:00.000Z");
});

test("custom ranges validate ordering and snap both endpoints", () => {
  const c = fixture();
  const window = resolveRange(c, "custom", "2026-07-12..2026-07-16");
  assert.deepEqual([window.startDate, window.endDate], ["2026-07-12", "2026-07-16"]);
  assert.equal(resolveRange(c, "custom", "2026-07-16..2026-07-12").reason, "invalid_custom_range");
  assert.equal(resolveRange(c, "custom", "garbage").reason, "invalid_custom_range");
  const snapped = resolveRange(c, "custom", "2026-07-12..2026-09-01");
  assert.equal(snapped.endDate, "2026-07-17", "future end snaps to the latest snapshot");
});

test("all resolves the global window; members get per-member starts", () => {
  const c = fixture();
  const window = resolveRange(c, "all");
  assert.deepEqual([window.startDate, window.endDate], ["2026-07-10", "2026-07-17"]);
  const late = memberPeriodStat(c, "latecomer", "kills", window);
  assert.equal(late.trackedSince, "2026-07-15", "late joiner ranks from their own first column");
  assert.equal(late.value, 200, "250 − 50 since their own start");
  assert.equal(memberFirstObservedIndex(c, "latecomer"), 5);
});

/* ---------- artifact compatibility ---------- */

// Regression for the 2026-08-08 outage: the bot bumped formulaVersion for a
// headshot change and the site's equality pin rejected the whole artifact,
// hiding the Career/Period toggle and every range chip site-wide. An unknown
// formulaVersion must stay usable; only a stat whose counters actually went
// missing may lose its Period form.
test("an unrecognized formulaVersion keeps the artifact usable", () => {
  const future = { ...fixture(), formulaVersion: 99 };
  assert.equal(validCounters(future), true, "unknown formula versions are accepted, not rejected");
  const window = resolveRange(future, "7d");
  assert.equal(memberPeriodStat(future, "steady", "kills", window).value, 700, "unaffected stats still derive");
});

test("a stat whose counters vanished degrades alone, not site-wide", () => {
  const c = fixture();
  for (const member of Object.values(c.members)) {
    delete member.values.weaponHeadshotWeighted;
    delete member.values.weaponKills;
  }
  assert.equal(validCounters(c), true, "the artifact is still structurally valid");
  assert.equal(periodSupported("headshotPercent", c), false, "the stat that lost its counters drops out");
  assert.equal(periodUnsupportedReason("headshotPercent", c), "counters_missing");
  assert.equal(periodRanking(c, "headshotPercent", resolveRange(c, "7d")).ranked.length, 0);

  assert.equal(periodSupported("infantryKillDeath", c), true, "every other stat is untouched");
  assert.equal(periodSupported("kills", c), true);
  assert.equal(periodUnsupportedReason("playerRank", c), "career_only", "progression stats stay career_only");
});

// An artifact carrying every counter any stat declares, with two growing
// columns so all stats derive a real value. Built from the defs themselves so
// a newly added stat is covered the day it lands.
function completeCounters() {
  const required = [...new Set(Object.values(PERIOD_STAT_DEFS).flatMap((def) => def.requires))];
  const values = Object.fromEntries(required.map((key, index) => [key, [100 + index, 200 + index * 2]]));
  return counters({
    dates: ["2026-07-16", "2026-07-17"],
    members: { complete: { name: "Complete", values } }
  });
}

test("every stat declares the counters its derive reads", () => {
  const c = completeCounters();
  const window = resolveRange(c, "all");
  assert.ok(!window.unavailable, "the fixture window resolves, so the assertions below mean something");
  const present = counterKeysPresent(c);
  for (const [statKey, def] of Object.entries(PERIOD_STAT_DEFS)) {
    assert.ok(def.requires?.length, `${statKey} declares its counters`);
    assert.ok(def.requires.every((key) => present.has(key)), `${statKey} requires only real counters`);
    assert.equal(periodSupported(statKey, c), true, `${statKey} is supported when all its counters exist`);
    assert.notEqual(memberPeriodStat(c, "complete", statKey, window).value, null, `${statKey} derives a value`);

    // Dropping a declared counter must actually cost this stat its value —
    // catches a requires list that drifted away from its derive.
    for (const key of def.requires) {
      const stripped = structuredClone(c);
      delete stripped.members.complete.values[key];
      assert.equal(periodSupported(statKey, stripped), false, `${statKey} needs ${key} to be supported`);
      assert.equal(
        memberPeriodStat(stripped, "complete", statKey, window).value,
        null,
        `${statKey} cannot derive without ${key}`
      );
    }
  }
});

/* ---------- formulas and guards ---------- */

test("period ratios derive from full-window deltas with exact formulas", () => {
  const c = fixture();
  const window = resolveRange(c, "7d");
  const kd = memberPeriodStat(c, "steady", "infantryKillDeath", window);
  assert.equal(kd.value, (1700 - 1000) / (780 - 500), "ΔplayerKills / Δdeaths = 2.5");
  const kpm = memberPeriodStat(c, "steady", "playerKillsPerMinute", window);
  assert.equal(kpm.value, 700 / ((102_000 - 60_000) / 60), "uses activeSeconds");
  const spm = memberPeriodStat(c, "steady", "scorePerMinute", window);
  assert.equal(spm.value, (1_530_000 - 900_000) / 700);
  const hours = memberPeriodStat(c, "steady", "timePlayedHours", window);
  assert.equal(hours.value, 42_000 / 3600);
  const kills = memberPeriodStat(c, "steady", "kills", window);
  assert.equal(kills.value, 700);
});

test("zero-denominator windows are null, never Infinity, and idle members report no gameplay", () => {
  const c = fixture();
  const window = resolveRange(c, "7d");
  const kd = memberPeriodStat(c, "idle", "infantryKillDeath", window);
  assert.equal(kd.value, null, "0 deaths → null");
  const kpm = memberPeriodStat(c, "idle", "playerKillsPerMinute", window);
  assert.equal(kpm.value, null, "0 active time → null");
  const kills = memberPeriodStat(c, "idle", "kills", window);
  assert.equal(kills.value, 0, "a confirmed zero-gameplay count is an observed 0");
  assert.equal(kills.activeSeconds, 0);
});

test("missing member endpoints carry the last observed column with provenance", () => {
  const c = fixture();
  const window = resolveRange(c, "custom", "2026-07-11..2026-07-15");
  const stat = memberPeriodStat(c, "gappy", "kills", window);
  // Start snaps to gappy's 07-10 value (carried), end to 07-14's (carried).
  assert.equal(stat.value, 30);
  assert.deepEqual(stat.provenance, { startCarried: true, endCarried: true });
});

test("negative counter deltas invalidate the member window with a machine-readable reason", () => {
  const c = fixture();
  const window = resolveRange(c, "7d");
  const stat = memberPeriodStat(c, "reset", "kills", window);
  assert.equal(stat.invalid, true);
  assert.equal(stat.reason, "negative_delta");
});

test("a rounding-sized headshot drop does not invalidate the member window", () => {
  const build = (headshots, weaponKills) => {
    const c = counters({
      dates: ["2026-07-10", "2026-07-11"],
      members: { p: member("P", [[1000, 20928, 500, 90000, 5000], [1014, 20942, 510, 93600, 6000]]) }
    });
    c.members.p.values.weaponKills = weaponKills;
    c.members.p.values.weaponHeadshotWeighted = headshots;
    return c;
  };
  const stat = (c, key) => memberPeriodStat(c, "p", key, resolveRange(c, "all"));

  const rounded = build([2613.2454, 2612.6378], [20928, 20942]);
  assert.equal(stat(rounded, "kills").value, 14);
  assert.equal(stat(rounded, "headshotPercent").value, 0);

  // Beyond what rounding can explain, or with weapon kills falling too: a reset.
  assert.equal(stat(build([2613.2454, 2602], [20928, 20942]), "kills").reason, "negative_delta");
  assert.equal(stat(build([2613.2454, 2612.6378], [20928, 20900]), "kills").reason, "negative_delta");
});

test("player rank is career-only", () => {
  assert.equal(periodSupported("playerRank"), false);
  const stat = memberPeriodStat(fixture(), "steady", "playerRank", resolveRange(fixture(), "7d"));
  assert.deepEqual([stat.invalid, stat.reason], [true, "career_only"]);
});

/* ---------- daily series and no-averaging proof ---------- */

test("daily series derives independent daily points with idle gaps and carried-day marking", () => {
  const c = fixture();
  const window = resolveRange(c, "7d");
  const kdDaily = memberDailySeries(c, "idle", "infantryKillDeath", window);
  assert.equal(kdDaily.length, 7);
  assert.ok(kdDaily.every((point) => point.value === null), "idle ratio days are gaps, not zeros");
  const killsDaily = memberDailySeries(c, "idle", "kills", window);
  assert.ok(killsDaily.every((point) => point.value === 0), "idle count days are observed zeros");
  const gappyDaily = memberDailySeries(c, "gappy", "kills", window);
  const carried = gappyDaily.filter((point) => !point.observedEnd);
  assert.ok(carried.length >= 2, "days where the member was missing are marked as carried");
});

test("multi-day ratios come from window deltas, not averaged daily ratios", () => {
  // Two days with very different volumes: day1 10 kills / 1 death (K/D 10),
  // day2 100 kills / 100 deaths (K/D 1). Average of daily K/Ds = 5.5; the
  // correct 2-day K/D is 110/101.
  const c = counters({
    dates: ["2026-07-15", "2026-07-16", "2026-07-17"],
    members: {
      swing: member("Swing", [
        [0, 0, 0, 0, 0],
        [10, 10, 1, 3_600, 10_000],
        [110, 110, 101, 7_200, 20_000]
      ])
    }
  });
  const window = resolveRange(c, "custom", "2026-07-15..2026-07-17");
  const daily = memberDailySeries(c, "swing", "infantryKillDeath", window);
  assert.deepEqual(daily.map((point) => point.value), [10, 1]);
  const full = memberPeriodStat(c, "swing", "infantryKillDeath", window);
  assert.equal(full.value, 110 / 101);
  const naiveAverage = (10 + 1) / 2;
  assert.notEqual(full.value, naiveAverage);
});

/* ---------- qualification and ranking ---------- */

test("the 15-active-minute rule qualifies rates only, at exactly the threshold", () => {
  const build = (activeSeconds) =>
    counters({
      dates: ["2026-07-16", "2026-07-17"],
      members: { p: member("P", [[0, 0, 0, 0, 0], [30, 33, 10, activeSeconds, 40_000]]) }
    });
  const window14 = resolveRange(build(MIN_ACTIVE_SECONDS_TO_RANK - 60), "custom", "2026-07-16..2026-07-17");
  const under = memberPeriodStat(build(MIN_ACTIVE_SECONDS_TO_RANK - 60), "p", "infantryKillDeath", window14);
  assert.equal(under.qualifies, false, "14 minutes is provisional");
  const at = memberPeriodStat(build(MIN_ACTIVE_SECONDS_TO_RANK), "p", "infantryKillDeath", window14);
  assert.equal(at.qualifies, true, "15 minutes qualifies");
  const count = memberPeriodStat(build(MIN_ACTIVE_SECONDS_TO_RANK - 60), "p", "kills", window14);
  assert.equal(count.qualifies, true, "count stats ignore the playtime threshold");
});

test("the active-playtime floor scales with the window's day span (15 min/day)", () => {
  assert.equal(windowDaySpan({ startDate: "2026-07-14", endDate: "2026-07-17" }), 3);
  assert.equal(minActiveSecondsForWindow({ startDate: "2026-07-14", endDate: "2026-07-17" }), 3 * MIN_ACTIVE_SECONDS_TO_RANK);

  // Over a 3-day window, 20 active minutes is provisional but 45 qualifies.
  const build = (activeSeconds) =>
    counters({
      dates: ["2026-07-14", "2026-07-17"],
      members: { p: member("P", [[0, 0, 0, 0, 0], [90, 99, 30, activeSeconds, 120_000]]) }
    });
  const window3d = resolveRange(build(20 * 60), "custom", "2026-07-14..2026-07-17");
  assert.equal(windowDaySpan(window3d), 3);
  assert.equal(memberPeriodStat(build(20 * 60), "p", "infantryKillDeath", window3d).qualifies, false, "20 min over 3 days is provisional");
  assert.equal(memberPeriodStat(build(44 * 60), "p", "infantryKillDeath", window3d).qualifies, false, "44 min falls just short of the 45 min floor");
  assert.equal(memberPeriodStat(build(45 * 60), "p", "infantryKillDeath", window3d).qualifies, true, "45 min meets the scaled floor");
  // Count stats still ignore the floor entirely, at any span.
  assert.equal(memberPeriodStat(build(20 * 60), "p", "kills", window3d).qualifies, true);
});

test("periodRanking splits qualified, provisional, and invalid rows deterministically", () => {
  const c = fixture();
  const window = resolveRange(c, "7d");
  const { ranked, provisional, invalid } = periodRanking(c, "infantryKillDeath", window);
  // Over this 7-day window the floor is 105 active minutes (15/day). Gappy
  // logged only 60 active minutes across the range, so it drops to provisional
  // rather than topping a week-long leaderboard on an hour of play.
  assert.deepEqual(ranked.map((row) => row.discordId), ["latecomer", "steady"]);
  assert.deepEqual(ranked.map((row) => row.rank), [1, 2]);
  assert.deepEqual(provisional.map((row) => row.discordId), ["gappy"]);
  assert.deepEqual(invalid, [{ discordId: "reset", reason: "negative_delta" }]);
  const kills = periodRanking(c, "kills", window);
  assert.ok(kills.ranked.some((row) => row.discordId === "idle"), "idle's observed 0 kills still ranks in count stats");
});

/* ---------- sparse equipment counters ---------- */

test("sparse equipment reads distinguish unknown, unchanged, and observed zero", () => {
  const changes = [1, 4, 3, 9];
  assert.deepEqual(readSparseValue(changes, 0, [0]), { value: 0, known: true, sourceIndex: null, observedZero: true });
  assert.deepEqual(readSparseValue(changes, 1, [0, 1]), { value: 4, known: true, sourceIndex: 1 });
  assert.deepEqual(readSparseValue(changes, 2, [0, 1, 2]), { value: 4, known: true, sourceIndex: 1 });
  assert.deepEqual(readSparseValue(changes, 2, [0, 1]), { value: null, known: false, sourceIndex: null });
});

test("equipment Period stats use endpoint deltas and guard zero denominators", () => {
  const entry = {
    kills: [0, 10, 1, 16],
    headshotKills: [0, 4, 1, 7],
    shotsHit: [0, 30, 1, 50],
    shotsFired: [0, 60, 1, 100],
    timeEquipped: [0, 600, 1, 1_800]
  };
  const stats = equipmentPeriodStats(entry, "weapons", 0, 1, ["2026-08-10", "2026-08-11"], [0, 1]);
  assert.deepEqual(
    { kills: stats.kills, timeSeconds: stats.timeSeconds, accuracy: stats.accuracy, hsPercent: stats.hsPercent, kpm: stats.kpm },
    { kills: 6, timeSeconds: 1_200, accuracy: 50, hsPercent: 50, kpm: 0.3 }
  );

  const idle = { ...entry, shotsHit: [0, 0], shotsFired: [0, 0], timeEquipped: [0, 0] };
  const idleStats = equipmentPeriodStats(idle, "weapons", 0, 1, ["2026-08-10", "2026-08-11"], [0, 1]);
  assert.equal(idleStats.accuracy, null);
  assert.equal(idleStats.kpm, null);
});

// A shotgun counts pellet hits against shells fired, so hits over shots is not
// its accuracy -- the DB-12 comes out at 131% and a two-shell M1014 at 300%.
// Career reads GameTools' own figure instead; a window has no such figure to
// read, so an impossible derivation is reported as no reading at all.
test("weapon accuracy reads the published rate and never exceeds 100%", () => {
  const dates = ["2026-08-10", "2026-08-11"];
  const pellets = {
    kills: [0, 100, 1, 140],
    shotsHit: [0, 2671, 1, 3000],
    shotsFired: [0, 2026, 1, 2300],
    timeEquipped: [0, 600, 1, 900]
  };
  const career = (entry) => equipmentCareerStats(entry, "weapons", 1, [0, 1], dates).accuracy;

  assert.equal(career(pellets), null);
  assert.equal(equipmentPeriodStats(pellets, "weapons", 0, 1, dates, [0, 1]).accuracy, null);
  // The published rate is authoritative and is not recomputed from the shots.
  assert.equal(career({ ...pellets, accuracy: [0, 28.4, 1, 29.1] }), 29.1);
});

// A 14-day range reaching back before weapon telemetry existed used to blank
// the whole board. It now reports the part of the range that was recorded, and
// each stat says where its own figures start.
test("a window reaching before a metric's tracking start reports the covered span", () => {
  const dates = ["2026-07-28", "2026-08-10", "2026-08-11", "2026-08-12"];
  const trackingStarts = {
    weapons: {
      kills: null,
      timeEquipped: "2026-08-10",
      shotsHit: "2026-08-10",
      shotsFired: "2026-08-10",
      headshotKills: "2026-08-10",
      accuracy: "2026-08-11"
    }
  };
  const entry = {
    kills: [0, 100, 1, 140, 3, 200],
    timeEquipped: [1, 600, 3, 4200],
    shotsHit: [1, 200, 3, 400],
    shotsFired: [1, 1000, 3, 3000],
    headshotKills: [1, 10, 3, 25],
    accuracy: [2, 20]
  };
  const stats = equipmentPeriodStats(entry, "weapons", 0, 3, dates, [0, 1, 2, 3], trackingStarts);

  // Kills were recorded across the whole range and keep it.
  assert.equal(stats.kills, 100);
  assert.equal(stats.fields.kills.startDate, "2026-07-28");
  assert.equal(stats.fields.kills.clamped, false);

  // Time only exists from the 10th, so it reports the 10th onward and says so.
  assert.equal(stats.timeSeconds, 3600);
  assert.equal(stats.fields.timeEquipped.startDate, "2026-08-10");
  assert.equal(stats.fields.timeEquipped.clamped, true);

  // KPM is 60 kills over those same 60 minutes — never the 100 kills of the
  // wider span over the 60 minutes of the narrower one.
  assert.equal(stats.kpm, 1);
  assert.equal(stats.accuracy, 10);
  assert.equal(stats.hsPercent, 25);
});

// A member linked mid-range has no observation at its start; their figures
// begin at their own first snapshot rather than vanishing from the board.
test("a member observed only inside the window reports from their first snapshot", () => {
  const dates = ["2026-07-28", "2026-08-10", "2026-08-11", "2026-08-12"];
  const entry = { kills: [2, 40, 3, 90], timeEquipped: [2, 600, 3, 1200], shotsHit: [], shotsFired: [], headshotKills: [] };
  const stats = equipmentPeriodStats(entry, "weapons", 0, 3, dates, [2, 3], { weapons: { kills: null, timeEquipped: "2026-08-10" } });
  assert.equal(stats.kills, 50);
  assert.equal(stats.fields.kills.startDate, "2026-08-11");
  assert.equal(stats.fields.kills.clamped, true);
  assert.equal(stats.timeSeconds, 600);
});

test("summed equipment entries carry each source's last value into every change date", () => {
  const summed = sumEquipmentEntries(
    [{ kills: [0, 5, 3, 9], timeIn: [1, 60] }, { kills: [2, 4] }, { timeIn: [] }],
    ["kills", "timeIn", "assists"]
  );
  assert.deepEqual(summed, { kills: [0, 5, 2, 9, 3, 13], timeIn: [1, 60] });
  assert.equal(equipmentPeriodStats(summed, "vehicles", 0, 3, ["a", "b", "c", "d"], [0, 3], { vehicles: {} }).kills, 8);
});

test("equipment metrics that predate their tracking start remain unknown", () => {
  const entry = {
    kills: [0, 10, 1, 16],
    timeEquipped: [],
    shotsHit: [],
    shotsFired: [],
    headshotKills: []
  };
  const stats = equipmentPeriodStats(entry, "weapons", 0, 1, ["2026-07-10", "2026-08-10"], [0, 1]);
  assert.equal(stats.kills, 6, "kills have history from the first date");
  assert.equal(stats.timeSeconds, null);
  assert.equal(stats.accuracy, null);
  assert.equal(stats.hsPercent, null);
  assert.equal(stats.kpm, null);
  assert.equal(stats.fields.timeEquipped.reason, "tracking_not_started");

  const vehicleStats = equipmentPeriodStats(
    { kills: [], timeIn: [], vehiclesDestroyedWith: [] },
    "vehicles",
    0,
    1,
    ["2026-07-10", "2026-08-09"],
    [0, 1],
    { vehicles: { kills: "2026-08-10", timeIn: "2026-08-10", vehiclesDestroyedWith: "2026-08-10" } }
  );
  assert.equal(vehicleStats.kills, null, "archetype kills begin on the published vehicle tracking date");
});

test("Career equipment reads keep pre-tracking empty fields unknown", () => {
  const entry = {
    kills: [0, 10],
    timeEquipped: [],
    shotsHit: [],
    shotsFired: [],
    headshotKills: []
  };
  const stats = equipmentCareerStats(
    entry,
    "weapons",
    1,
    [0, 1],
    ["2026-08-09", "2026-08-09"],
    { weapons: { kills: null, headshotKills: "2026-08-10", shotsHit: "2026-08-10", shotsFired: "2026-08-10", timeEquipped: "2026-08-10" } }
  );
  assert.equal(stats.kills, 10);
  assert.equal(stats.timeSeconds, null);
  assert.equal(stats.accuracy, null);
  assert.equal(stats.hsPercent, null);
  assert.equal(stats.kpm, null);
  assert.equal(stats.fields.timeEquipped.reason, "tracking_not_started");
});

test("equipment validators keep the member profile and kills index contracts separate", () => {
  const memberFile = {
    version: 1,
    formulaVersion: 1,
    discordId: "42",
    name: "Member",
    generatedAt: "2026-08-10T12:00:00.000Z",
    dates: ["2026-07-10", "2026-08-10"],
    observed: [0, 1],
    fieldTrackingStarts: {
      weapons: { kills: null, headshotKills: "2026-08-10", shotsHit: "2026-08-10", shotsFired: "2026-08-10", timeEquipped: "2026-08-10" },
      vehicles: { kills: "2026-08-10", timeIn: "2026-08-10", vehiclesDestroyedWith: "2026-08-10" }
    },
    weapons: { wp_crb_m4a1: { kills: [0, 10, 1, 20] } },
    vehicles: { arch_ifv: { kills: [0, 2, 1, 4] } }
  };
  const killsIndex = {
    version: 1,
    formulaVersion: 1,
    dates: memberFile.dates,
    members: { "42": { name: "Member", observed: [0, 1], weapons: memberFile.weapons, vehicles: memberFile.vehicles } }
  };

  assert.equal(validEquipmentMemberFile(memberFile), true);
  assert.equal(validEquipmentArtifact(memberFile), false);
  assert.equal(validEquipmentArtifact(killsIndex), true);
  assert.equal(validEquipmentMemberFile(killsIndex), false);
});

test("This Season subtracts the final snapshot before the season began", () => {
  const dates = ["2026-10-10", "2026-10-11", "2026-10-12", "2026-10-13", "2026-10-23"];
  const data = counters({
    dates,
    settled: false,
    members: { a: member("A", [[10, 10, 10, 0, 0], [20, 20, 12, 3600, 100], [30, 30, 15, 7200, 200], [40, 40, 20, 9000, 300], [90, 90, 30, 30000, 900]]) }
  });
  const window = resolveRange(data, "season");
  assert.equal(window.requested, "season");
  assert.equal(window.season.label, "Season 5");
  assert.deepEqual([window.startDate, window.endDate], ["2026-10-12", "2026-10-23"]);
  assert.equal(window.partialEnd, true);
  assert.equal(memberPeriodStat(data, "a", "kills", window).value, 60);
  assert.equal(windowDaySpan(window), 11);
});

test("This Season handles pre-season, missing-baseline and first-day data", () => {
  const before = counters({ dates: ["2025-10-01", "2025-10-12"], members: { a: member("A", [[1, 1, 1, 1, 1], [2, 2, 2, 2, 2]]) } });
  assert.equal(resolveRange(before, "season").reason, "no_season");
  const sameDay = counters({ dates: ["2026-10-11", "2026-10-13"], members: { a: member("A", [[1, 1, 1, 1, 1], [2, 2, 2, 2, 2]]) } });
  assert.deepEqual([resolveRange(sameDay, "season").startDate, resolveRange(sameDay, "season").endDate], ["2026-10-11", "2026-10-13"]);
  const onlyBaseline = counters({ dates: ["2026-10-13"], members: { a: member("A", [[1, 1, 1, 1, 1]]) } });
  assert.equal(resolveRange(onlyBaseline, "season").reason, "season_not_started");
});

test("A finished season ends on its last day and clamps to tracked history", () => {
  const dates = ["2026-07-10", "2026-07-20", "2026-08-30", "2026-10-12", "2026-10-13", "2026-10-23"];
  const data = counters({
    dates,
    settled: false,
    members: { a: member("A", [[0, 0, 0, 0, 0], [10, 10, 5, 3600, 10], [40, 40, 10, 9000, 50], [70, 70, 20, 20000, 90], [75, 75, 21, 21000, 95], [99, 99, 30, 30000, 120]]) }
  });
  const four = resolveRange(data, "season-4");
  assert.deepEqual([four.startDate, four.endDate, four.partialEnd, four.clamped], ["2026-07-20", "2026-10-12", false, false]);
  assert.equal(four.season.label, "Season 4");
  assert.equal(memberPeriodStat(data, "a", "kills", four).value, 60);
  const three = resolveRange(data, "season-3");
  assert.deepEqual([three.startDate, three.endDate, three.clamped], ["2026-07-10", "2026-07-20", true]);
  assert.equal(resolveRange(data, "season-2").reason, "season_not_tracked");
  assert.equal(resolveRange(data, "season-6").reason, "unknown_season");
  assert.equal(resolveRange(data, "season-5").endDate, "2026-10-23");
});

// GameTools counted the Mk 1 Mod 0's kills for days before listing the weapon,
// so its other stats arrive as career totals on the day it is listed (index 3).
test("stats that arrive after a weapon's kills are not counted as earned that day", () => {
  const dates = ["2026-12-07", "2026-12-08", "2026-12-17", "2026-12-20", "2026-12-27"];
  const observed = [0, 1, 2, 3, 4];
  const entry = {
    kills: [1, 36, 2, 304, 3, 314, 4, 334],
    headshotKills: [3, 74, 4, 79],
    shotsHit: [3, 1030, 4, 1095],
    shotsFired: [3, 5560, 4, 5900],
    accuracy: [3, 18.5, 4, 18.6],
    timeEquipped: [3, 19200, 4, 20400],
    spawns: [3, 130, 4, 138]
  };
  const stats = (from, to) => equipmentPeriodStats(entry, "weapons", from, to, dates, observed);

  const spanning = stats(2, 4);
  assert.equal(spanning.kills, 30, "kills keep the whole window");
  assert.equal(spanning.timeSeconds, 1200);
  assert.equal(spanning.hsPercent, 25, "5 headshots over the 20 kills of the same span");
  assert.equal(spanning.fields.timeEquipped.startDate, "2026-12-20");

  const beforeListed = stats(1, 3);
  assert.equal(beforeListed.kills, 278);
  assert.equal(beforeListed.hsPercent, null);
  assert.equal(beforeListed.timeSeconds, null);

  assert.equal(stats(0, 4).timeSeconds, 20400, "a window from before the first kill starts from a true zero");
  assert.equal(stats(0, 2).timeSeconds, null, "and is unknown when it ends before the stats arrive");
});
