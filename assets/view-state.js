import { shiftDate } from "./counter-math.js?v=20261203-accuracy-bot-kills";
import { isSeasonRangeKey, seasonForRangeKey, seasonTargets } from "./seasons.js?v=20261203-accuracy-bot-kills";

export const RANGE_OPTIONS = [
  { key: "today", label: "Today" },
  { key: "3d", label: "3 Days" },
  { key: "7d", label: "7 Days" },
  { key: "14d", label: "14 Days" },
  { key: "30d", label: "30 Days" },
  { key: "all", label: "All Time" }
];

export const DEFAULT_RANGE = "7d";
export const CUSTOM_RANGE_RE = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;
const LEGACY_RANGE_KEYS = { 1: "today", 3: "3d", 7: "7d", 14: "14d", 30: "30d", 90: "30d" };

export function hashRoute(route, params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== "") {
      query.set(key, Array.isArray(value) ? value.join(",") : String(value));
    }
  }
  const suffix = query.toString();
  return `#/${route}${suffix ? `?${suffix}` : ""}`;
}

export function parseHashRoute(hash) {
  const raw = String(hash ?? "").replace(/^#\/?/, "");
  const question = raw.indexOf("?");
  const path = question >= 0 ? raw.slice(0, question) : raw;
  const query = question >= 0 ? raw.slice(question + 1) : "";
  return { parts: path.split("/").filter(Boolean), params: new URLSearchParams(query) };
}

export function normalizedViewRange(params, { periodAvailable = true, defaultRange = DEFAULT_RANGE } = {}) {
  const requestedView = params?.get("view") === "period" ? "period" : "career";
  const raw = params?.get("range") ?? "";
  const normalized = LEGACY_RANGE_KEYS[Number(raw)] ?? raw;
  if (CUSTOM_RANGE_RE.test(normalized)) {
    return {
      view: requestedView === "period" && periodAvailable ? "period" : "career",
      range: "custom",
      custom: normalized
    };
  }
  return {
    view: requestedView === "period" && periodAvailable ? "period" : "career",
    range: RANGE_OPTIONS.some((option) => option.key === normalized) || isSeasonRangeKey(normalized) ? normalized : defaultRange,
    custom: null
  };
}

export function viewRangeParams(viewRange) {
  const range = viewRange.range === "custom" ? viewRange.custom : viewRange.range;
  return {
    view: viewRange.view === "period" ? "period" : null,
    // Omit the range only when it is the current page's default (the player page defaults to All Time).
    range: viewRange.view === "career" && range === (viewRange.defaultRange ?? DEFAULT_RANGE) ? null : range
  };
}

export function equipmentViewState(params) {
  return {
    open: params?.get("equipmentOpen") === "1",
    grouping: params?.get("equipmentGroup") === "az" ? "az" : "class"
  };
}

export function equipmentViewParams({ open = false, grouping = "class" } = {}) {
  return {
    equipmentOpen: open ? 1 : null,
    equipmentGroup: grouping === "az" ? "az" : null
  };
}

export function playerProfileRoute(
  discordId,
  statKey,
  viewRange,
  { estimated = false, equipmentOpen = false, equipmentGrouping = "class", equipment = null, equipmentMetric = null } = {}
) {
  return hashRoute(`player/${encodeURIComponent(discordId)}/${statKey}`, {
    estimated: estimated ? 1 : null,
    // Which weapon/vehicle drives the graph; absent means the soldier stat does.
    equipment: equipment || null,
    // Which equipment stat that graph plots. With an item selected Kills is the
    // default and stays out of the URL; with nothing selected it has to be
    // written, because there "no stat picked" and "Kills picked" are different
    // states and only the URL can tell them apart.
    equipmentMetric: equipmentMetric && (!equipment || equipmentMetric !== "kills") ? equipmentMetric : null,
    ...equipmentViewParams({ open: equipmentOpen, grouping: equipmentGrouping }),
    ...viewRangeParams(viewRange)
  });
}


function positionOnOrBefore(dates, indexes, target) {
  for (let position = indexes.length - 1; position >= 0; position -= 1) {
    if (dates[indexes[position]] <= target) return position;
  }
  return -1;
}

// Career values remain lifetime totals. This window controls only the two
// historical comparison endpoints and the trend/chart slice. Preset labels
// describe elapsed calendar time, so a 7-day range needs endpoints seven days
// apart (normally eight daily snapshots), just like Period.
export function resolveCareerWindow(dates, authoritativeIndexes, rangeKey, customRange = null) {
  if (!Array.isArray(dates) || !Array.isArray(authoritativeIndexes) || authoritativeIndexes.length < 2) {
    return { unavailable: true, reason: "not_enough_history" };
  }
  const indexes = authoritativeIndexes.filter((index) => Number.isInteger(index) && dates[index]);
  if (indexes.length < 2) return { unavailable: true, reason: "not_enough_history" };
  const endPositionDefault = indexes.length - 1;
  let startPosition = 0;
  let endPosition = endPositionDefault;
  let requested = rangeKey;
  let clamped = false;
  let season = null;

  if (rangeKey === "today") {
    startPosition = endPositionDefault - 1;
  } else if (isSeasonRangeKey(rangeKey)) {
    const latestDate = dates[indexes[endPositionDefault]];
    const found = seasonForRangeKey(rangeKey, latestDate);
    if (!found.season) return { unavailable: true, reason: found.reason };
    season = found.season;
    const targets = seasonTargets(season, latestDate);
    const resolved = positionOnOrBefore(dates, indexes, targets.startTarget);
    startPosition = Math.max(0, resolved);
    endPosition = positionOnOrBefore(dates, indexes, targets.endTarget);
    clamped = resolved < 0;
    if (endPosition <= startPosition) return { unavailable: true, reason: season.lastDate ? "season_not_tracked" : "season_not_started" };
  } else if (rangeKey === "all") {
    startPosition = 0;
  } else if (/^(\d+)d$/.test(rangeKey ?? "")) {
    const days = Number(rangeKey.slice(0, -1));
    const target = shiftDate(dates[indexes[endPositionDefault]], -days);
    const resolved = positionOnOrBefore(dates, indexes, target);
    startPosition = Math.max(0, resolved);
    clamped = resolved < 0;
  } else if (rangeKey === "custom") {
    const match = CUSTOM_RANGE_RE.exec(customRange ?? "");
    if (!match || match[1] >= match[2]) return { unavailable: true, reason: "invalid_custom_range" };
    requested = customRange;
    const requestedStart = positionOnOrBefore(dates, indexes, match[1]);
    const requestedEnd = positionOnOrBefore(dates, indexes, match[2]);
    startPosition = Math.max(0, requestedStart);
    endPosition = requestedEnd;
    clamped = requestedStart < 0;
    if (endPosition <= startPosition) return { unavailable: true, reason: "not_enough_history" };
  } else {
    return { unavailable: true, reason: "unknown_range" };
  }

  const selectedIndexes = indexes.slice(startPosition, endPosition + 1);
  return {
    requested,
    startIndex: selectedIndexes[0],
    endIndex: selectedIndexes.at(-1),
    startDate: dates[selectedIndexes[0]],
    endDate: dates[selectedIndexes.at(-1)],
    indexes: selectedIndexes,
    clamped,
    ...(season ? { season } : {})
  };
}

export function validateCustomRange(from, to, minDate, maxDate) {
  if (!from || !to) return { valid: false, message: "Choose both a From and To date." };
  if (from < minDate || from > maxDate || to < minDate || to > maxDate) {
    return { valid: false, message: `Choose dates from ${minDate} through ${maxDate}.` };
  }
  if (from >= to) return { valid: false, message: "From must be earlier than To." };
  return { valid: true, message: "" };
}
