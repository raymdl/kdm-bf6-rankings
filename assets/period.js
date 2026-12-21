import { shiftDate, ratio } from "./counter-math.js?v=20261221-headshot-rounding";
import { isSeasonRangeKey, seasonForRangeKey, seasonTargets } from "./seasons.js?v=20261221-headshot-rounding";

/* KDM BF6 Rankings — pure Period calculation engine over data/counters.json.
   DOM-free and side-effect-free so it runs identically in the browser and in
   `node --test`. All semantics follow BF6_CAREER_PERIOD_STATS_IMPLEMENTATION_PLAN.md:
   Period stats are differences of cumulative counter endpoint columns; ratios
   are always derived from full-window deltas, never averaged from daily
   values; missing member endpoints carry the last observed column forward
   with provenance; negative deltas invalidate the member's window. */

// Per-day active-playtime floor for rate stats to rank. The effective floor
// scales linearly with the window's calendar-day span (see
// minActiveSecondsForWindow), so a 1-day range needs 15 active minutes, a 3-day
// range needs 45, a 30-day range needs 450, etc. This stops a tiny sample from
// topping a long-range leaderboard.
export const MIN_ACTIVE_SECONDS_PER_DAY_TO_RANK = 900;

// Back-compat alias: the base (1-day) floor.
export const MIN_ACTIVE_SECONDS_TO_RANK = MIN_ACTIVE_SECONDS_PER_DAY_TO_RANK;

// The calendar-day span a window covers, from its start to end endpoint dates
// (minimum 1). Uses actual dates rather than column counts so gaps in the daily
// snapshots don't understate the span, and a clamped/short window scales its
// floor down honestly rather than demanding the full preset's playtime.
export function windowDaySpan(window) {
  if (!window || !window.startDate || !window.endDate) {
    return 1;
  }
  const start = Date.parse(`${window.startDate}T00:00:00Z`);
  const end = Date.parse(`${window.endDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return 1;
  }
  return Math.max(1, Math.round((end - start) / 86_400_000));
}

// The active-playtime floor (seconds) a rate stat must meet to rank over this
// window: the per-day floor scaled by the window's day span.
export function minActiveSecondsForWindow(window) {
  return MIN_ACTIVE_SECONDS_PER_DAY_TO_RANK * windowDaySpan(window);
}

export const PERIOD_RANGE_KEYS = ["today", "3d", "7d", "14d", "30d", "season", "all", "custom"]; // plus season-N
export const CUSTOM_RANGE_RE = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;

// Site stat key → how its Period value derives from window counter deltas.
// `rate: true` marks stats subject to the minimum-active-time qualification.
// Anything absent here (playerRank) is Career-only.
//
// `requires` names the counter keys the derive reads. It is not decoration:
// periodSupported() feature-detects against the published artifact's actual
// keys, so when the bot renames or drops a counter, that one stat degrades to
// Career-only instead of the site guessing. Keep it in sync with `derive` —
// note the stat key is not always the counter key (`kills` reads playerKills).
export const PERIOD_STAT_DEFS = {
  infantryKillDeath: { rate: true, requires: ["playerKills", "deaths"], derive: (d) => ratio(d.playerKills, d.deaths) },
  playerKillsPerMinute: {
    rate: true,
    requires: ["playerKills", "activeSeconds"],
    derive: (d) => ratio(d.playerKills, d.activeSeconds / 60)
  },
  scorePerMinute: {
    rate: true,
    requires: ["score", "activeSeconds"],
    derive: (d) => ratio(d.score, d.activeSeconds / 60)
  },
  kills: { rate: false, requires: ["playerKills"], derive: (d) => d.playerKills },
  assists: { rate: false, requires: ["assists"], derive: (d) => d.assists },
  vehicleKills: { rate: false, requires: ["vehicleKills"], derive: (d) => d.vehicleKills },
  roadkills: { rate: false, requires: ["roadkills"], derive: (d) => d.roadkills },
  revives: { rate: false, requires: ["revives"], derive: (d) => d.revives },
  // Weapon-only headshots (formulaVersion 2): the bot publishes a cumulative
  // weighted numerator alongside weapon kills, because GameTools reports
  // per-weapon headshots as a percentage that cannot be averaged across a
  // window. Guard the numerator explicitly — `null * 100` is 0, which would
  // slip past ratio()'s finite check and rank a missing member at 0.00%.
  headshotPercent: {
    rate: true,
    requires: ["weaponHeadshotWeighted", "weaponKills"],
    derive: (d) =>
      Number.isFinite(d.weaponHeadshotWeighted) ? ratio(d.weaponHeadshotWeighted * 100, d.weaponKills) : null
  },
  // Hits over shots across the window. Guard the numerator like HS% above.
  accuracy: {
    rate: true,
    requires: ["shotsHit", "shotsFired"],
    derive: (d) => (Number.isFinite(d.shotsHit) ? ratio(d.shotsHit * 100, d.shotsFired) : null)
  },
  timePlayedHours: {
    rate: false,
    requires: ["activeSeconds"],
    derive: (d) => (Number.isFinite(d.activeSeconds) ? d.activeSeconds / 3600 : null)
  },
  objectiveCaptures: { rate: false, requires: ["objectiveCaptures"], derive: (d) => d.objectiveCaptures },
  multiKills: { rate: false, requires: ["multiKills"], derive: (d) => d.multiKills },
  defibKills: { rate: false, requires: ["defibKills"], derive: (d) => d.defibKills },
  meleeKills: { rate: false, requires: ["meleeKills"], derive: (d) => d.meleeKills },
  // All kills minus player kills; a negative delta means mismatched counters.
  botKills: {
    rate: false,
    requires: ["kills", "playerKills"],
    derive: (d) =>
      Number.isFinite(d.kills) && Number.isFinite(d.playerKills) && d.kills >= d.playerKills ? d.kills - d.playerKills : null
  }
};

// Counter keys actually present in an artifact, unioned across members (a
// member absent from early snapshots can be missing keys another member has).
// Memoized per artifact object — render paths ask this once per stat chip.
const counterKeyCache = new WeakMap();

export function counterKeysPresent(counters) {
  if (!counters || typeof counters !== "object" || !counters.members) {
    return new Set();
  }
  const cached = counterKeyCache.get(counters);
  if (cached) return cached;
  const keys = new Set();
  for (const member of Object.values(counters.members)) {
    for (const key of Object.keys(member?.values ?? {})) keys.add(key);
  }
  counterKeyCache.set(counters, keys);
  return keys;
}

// Whether a stat has a Period form. Two independent reasons it may not:
// the stat is progression-only (playerRank — no def at all), or the published
// artifact no longer carries the counters its derive needs (a bot-side rename
// the site hasn't learned yet). Both degrade to the same Career-only fallback.
// Omit `counters` to ask the shape-only question.
export function periodSupported(statKey, counters = null) {
  return periodUnsupportedReason(statKey, counters) === null;
}

// Why a stat has no Period form: null (it does), "career_only" (progression
// stat, permanent and expected), or "counters_missing" (the artifact dropped
// counters this stat needs — transient, and a signal the site is behind the
// bot). Renderers must distinguish them: telling an operator that Headshot %
// is a progression stat during a counter rename sends them the wrong way.
export function periodUnsupportedReason(statKey, counters = null) {
  const def = PERIOD_STAT_DEFS[statKey];
  if (!def) return "career_only";
  if (!counters) return null;
  const present = counterKeysPresent(counters);
  return def.requires.every((key) => present.has(key)) ? null : "counters_missing";
}


// Formula versions this engine must refuse outright. Deliberately a denylist,
// not an equality pin: the bot owns BF6_COUNTERS_FORMULA_VERSION and bumps it
// whenever counter math changes, and an equality pin turns every routine bump
// into a site-wide outage — rejecting an artifact hides the entire Career/
// Period control bar, not just the stat that changed (this happened on
// 2026-08-08 with the weapon-only headshot bump).
//
// Renames and removals need nothing here: periodSupported() feature-detects
// per stat, so an unknown counter layout costs one stat, not the whole UI. Add
// a version here only for a change this engine cannot detect — same counter
// keys, different meaning — where deriving confidently wrong numbers is worse
// than showing none. Note the site then goes dark until it is taught the new
// math, so pair any entry with the code change that handles it.
export const KNOWN_INCOMPATIBLE_FORMULA_VERSIONS = new Set();

// Structural validity only: is this artifact the shape the engine expects?
// Formula compatibility is a separate, per-stat question — keep it that way.
export function validCounters(counters) {
  return Boolean(
    counters &&
      counters.version === 1 &&
      !KNOWN_INCOMPATIBLE_FORMULA_VERSIONS.has(counters.formulaVersion) &&
      Array.isArray(counters.dates) &&
      counters.dates.length > 0 &&
      counters.members &&
      typeof counters.members === "object"
  );
}


function indexOnOrBefore(dates, target) {
  for (let i = dates.length - 1; i >= 0; i -= 1) {
    if (dates[i] <= target) return i;
  }
  return -1;
}

/* ---------- range resolution ---------- */

// Resolve a range selection against the actual snapshot columns.
// Returns { startIndex, endIndex, startDate, endDate, requested, partialEnd }
// or { unavailable: true, reason } when the selection cannot be satisfied.
// "all" resolves the global window (column 0 → last); per-member start dates
// are applied by memberPeriod()/allTimeStart() below.
export function resolveRange(counters, rangeKey, customRange = null) {
  if (!validCounters(counters)) {
    return { unavailable: true, reason: "no_counters" };
  }
  const dates = counters.dates;
  const endIndex = dates.length - 1;

  if (rangeKey === "today") {
    if (counters.current?.settled !== false || counters.current.date !== dates[endIndex]) {
      return { unavailable: true, reason: "no_refresh_today" };
    }
    if (endIndex === 0) {
      return { unavailable: true, reason: "no_prior_baseline" };
    }
    return window_(dates, endIndex - 1, endIndex, { requested: "today", partialEnd: true, asOf: counters.current.asOf });
  }

  const partialEnd = counters.current?.settled === false && counters.current.date === dates[endIndex];

  if (rangeKey === "all") {
    if (endIndex === 0) {
      return { unavailable: true, reason: "single_snapshot" };
    }
    return window_(dates, 0, endIndex, { requested: "all", partialEnd });
  }

  // A season subtracts the final snapshot before its first day (Season 5:
  // end of Oct 12), like Today subtracts the end of yesterday, and ends on its
  // last day or, while in progress, today.
  if (isSeasonRangeKey(rangeKey)) {
    const { season, reason } = seasonForRangeKey(rangeKey, dates[endIndex]);
    if (!season) {
      return { unavailable: true, reason };
    }
    const targets = seasonTargets(season, dates[endIndex]);
    const target = indexOnOrBefore(dates, targets.startTarget);
    const startIndex = Math.max(0, target);
    const seasonEnd = indexOnOrBefore(dates, targets.endTarget);
    if (seasonEnd <= startIndex) {
      return { unavailable: true, reason: season.lastDate ? "season_not_tracked" : "season_not_started" };
    }
    return window_(dates, startIndex, seasonEnd, {
      requested: rangeKey,
      season,
      partialEnd: partialEnd && seasonEnd === endIndex,
      clamped: target < 0
    });
  }

  // Presets and custom starts that predate the first tracked column clamp to
  // it rather than becoming unavailable — the user asked for Period, so show
  // the tracked portion honestly (`clamped: true`; renderers surface it and
  // per-member `tracked since` annotations cover late joiners). A range is
  // truly unavailable only when fewer than two columns exist at all.
  const preset = /^(\d+)d$/.exec(rangeKey ?? "");
  if (preset) {
    if (endIndex === 0) {
      return { unavailable: true, reason: "not_enough_history" };
    }
    const target = indexOnOrBefore(dates, shiftDate(dates[endIndex], -Number(preset[1])));
    const startIndex = Math.max(0, target);
    return window_(dates, startIndex, endIndex, { requested: rangeKey, partialEnd, clamped: target < 0 });
  }

  if (rangeKey === "custom") {
    const match = CUSTOM_RANGE_RE.exec(customRange ?? "");
    if (!match || match[1] >= match[2]) {
      return { unavailable: true, reason: "invalid_custom_range" };
    }
    const target = indexOnOrBefore(dates, match[1]);
    const startIndex = Math.max(0, target);
    const customEnd = indexOnOrBefore(dates, match[2]);
    if (customEnd <= startIndex) {
      return { unavailable: true, reason: "not_enough_history" };
    }
    return window_(dates, startIndex, customEnd, {
      requested: customRange,
      partialEnd: partialEnd && customEnd === endIndex,
      clamped: target < 0
    });
  }

  return { unavailable: true, reason: "unknown_range" };
}

function window_(dates, startIndex, endIndex, extra) {
  return { startIndex, endIndex, startDate: dates[startIndex], endDate: dates[endIndex], ...extra };
}

/* ---------- member endpoint + delta resolution ---------- */

// Last observed column at or before `index` for one counter, with provenance:
// carried=true means the member was missing from the endpoint's snapshot and
// their previous cumulative value was carried forward (assumed zero gameplay
// since; any activity surfaces in the interval after their next observation).
function endpointValue(series, index) {
  for (let i = Math.min(index, series.length - 1); i >= 0; i -= 1) {
    if (Number.isFinite(series[i])) {
      return { value: series[i], index: i, carried: i !== index };
    }
  }
  return null;
}

// The index of a member's first observed column (their tracking start), or -1.
export function memberFirstObservedIndex(counters, discordId) {
  const values = counters.members?.[discordId]?.values ?? {};
  let first = -1;
  for (const series of Object.values(values)) {
    for (let i = 0; i < series.length; i += 1) {
      if (Number.isFinite(series[i])) {
        if (first < 0 || i < first) first = i;
        break;
      }
    }
  }
  return first;
}

// The headshot counter is not a true count: the bot derives it from GameTools'
// per-weapon percentages, which are rounded to two decimals. Each endpoint can
// be off by 0.005% of weapon kills, so it can slip back slightly on a day with
// few headshots. A larger drop is a real reset.
function isHeadshotRounding(key, drop, values, endIndex) {
  if (key !== "weaponHeadshotWeighted") return false;
  const kills = endpointValue(values.weaponKills ?? [], endIndex);
  return kills !== null && drop <= kills.value * 0.0001;
}

// Counter deltas for one member across a window. Result:
//   { deltas, activeSeconds, startCarried, endCarried, trackedSinceIndex }
// or { invalid: true, reason } — reasons: "no_data", "negative_delta" (with
// `counter` naming the offender; indicates a reset/upstream correction).
// In All-Time windows the member's own first observed column becomes their
// start (per-member start dates); `trackedSinceIndex` reports it.
export function memberPeriodDeltas(counters, discordId, window) {
  if (!window || window.unavailable || !counters.members?.[discordId]) {
    return { invalid: true, reason: "no_data" };
  }
  const values = counters.members[discordId].values ?? {};
  const firstObserved = memberFirstObservedIndex(counters, discordId);
  if (firstObserved < 0 || firstObserved >= window.endIndex) {
    return { invalid: true, reason: "no_data" };
  }
  const startIndex = Math.max(window.startIndex, firstObserved);
  const deltas = {};
  let startCarried = false;
  let endCarried = false;
  let any = false;
  for (const [key, series] of Object.entries(values)) {
    const start = endpointValue(series, startIndex);
    const end = endpointValue(series, window.endIndex);
    if (!start || !end) {
      deltas[key] = null;
      continue;
    }
    if (end.value < start.value && !isHeadshotRounding(key, start.value - end.value, values, window.endIndex)) {
      return { invalid: true, reason: "negative_delta", counter: key };
    }
    deltas[key] = Math.max(0, end.value - start.value);
    startCarried = startCarried || start.carried;
    endCarried = endCarried || end.carried;
    any = true;
  }
  if (!any) {
    return { invalid: true, reason: "no_data" };
  }
  return {
    deltas,
    activeSeconds: Number.isFinite(deltas.activeSeconds) ? deltas.activeSeconds : null,
    startCarried,
    endCarried,
    trackedSinceIndex: startIndex
  };
}

/* ---------- stat derivation ---------- */

// One member's Period value for one stat across a window:
//   { value, activeSeconds, qualifies, provenance: {startCarried, endCarried},
//     trackedSince } — value is null when underivable (zero denominator, no
//     gameplay). Or { invalid, reason } for missing/reset members.
export function memberPeriodStat(counters, discordId, statKey, window) {
  const def = PERIOD_STAT_DEFS[statKey];
  if (!def) {
    return { invalid: true, reason: "career_only" };
  }
  const resolved = memberPeriodDeltas(counters, discordId, window);
  if (resolved.invalid) {
    return resolved;
  }
  const value = def.derive(resolved.deltas);
  return {
    value: Number.isFinite(value) ? value : null,
    activeSeconds: resolved.activeSeconds,
    qualifies: !def.rate || (resolved.activeSeconds ?? 0) >= minActiveSecondsForWindow(window),
    isRate: def.rate,
    provenance: { startCarried: resolved.startCarried, endCarried: resolved.endCarried },
    trackedSince: counters.dates[resolved.trackedSinceIndex] ?? null,
    // The window's counter deltas, so a ratio can show what it was divided from.
    deltas: resolved.deltas
  };
}

// A member's latest value for every counter: the Career inputs behind the
// ratio stats, which the bot derives from these same counters.
export function memberLatestCounters(counters, discordId) {
  const values = counters?.members?.[discordId]?.values ?? {};
  const latest = {};
  for (const [key, series] of Object.entries(values)) {
    const end = Array.isArray(series) ? endpointValue(series, series.length - 1) : null;
    latest[key] = end ? end.value : null;
  }
  return latest;
}

// Day-by-day Period values across a window for trend charts. Each point:
//   { date, value, activeSeconds, observedEnd } — value null when the day is
// underivable for the stat (idle day for a ratio, missing data). Count stats
// report observed zeros as 0. observedEnd=false marks a carried (assumed)
// endpoint so charts can distinguish unknown days from real performance dips.
// Daily points are derived independently from daily deltas; multi-day ratios
// must come from memberPeriodStat over the full window, never from averaging
// these points.
export function memberDailySeries(counters, discordId, statKey, window) {
  const def = PERIOD_STAT_DEFS[statKey];
  if (!def || !window || window.unavailable) {
    return [];
  }
  const points = [];
  for (let index = window.startIndex + 1; index <= window.endIndex; index += 1) {
    const day = { startIndex: index - 1, endIndex: index };
    const resolved = memberPeriodDeltas(counters, discordId, day);
    if (resolved.invalid) {
      points.push({ date: counters.dates[index], value: null, activeSeconds: null, observedEnd: false });
      continue;
    }
    const value = def.derive(resolved.deltas);
    points.push({
      date: counters.dates[index],
      value: Number.isFinite(value) ? value : null,
      activeSeconds: resolved.activeSeconds,
      observedEnd: !resolved.endCarried
    });
  }
  return points;
}

/* ---------- cohort ranking ---------- */

// All members' Period values for a stat, ranked. Qualified rows get rank
// numbers; provisional (under-threshold rate) rows follow unranked; invalid
// windows (resets, no data) are reported separately for diagnostics.
export function periodRanking(counters, statKey, window) {
  if (!validCounters(counters) || !periodSupported(statKey, counters) || !window || window.unavailable) {
    return { ranked: [], provisional: [], invalid: [] };
  }
  const ranked = [];
  const provisional = [];
  const invalid = [];
  for (const discordId of Object.keys(counters.members)) {
    const stat = memberPeriodStat(counters, discordId, statKey, window);
    if (stat.invalid) {
      if (stat.reason !== "no_data") invalid.push({ discordId, reason: stat.reason });
      continue;
    }
    if (stat.value == null) {
      continue;
    }
    (stat.qualifies ? ranked : provisional).push({ discordId, ...stat });
  }
  const byValue = (a, b) => b.value - a.value || String(a.discordId).localeCompare(String(b.discordId));
  ranked.sort(byValue);
  provisional.sort(byValue);
  return {
    ranked: ranked.map((row, index) => ({ ...row, rank: index + 1 })),
    provisional,
    invalid
  };
}
