/* Aim trainer rules: scenarios, where orbs appear and fly, hits, the clock and
   scoring. No DOM and no WebGL, so `node --test` can run it.

   Ported from the orb scenarios of the BF6 Weapon Analyzer's range prototype
   (practice.js, commit 4f90684). There the equipped gun set the fire rate and
   damage; here every player gets the same fixed values, so scores compare. */

/** The setups that count for the leaderboard; each scenario has a board for each.
    Any other size and speed is a custom run, for practice. */
export const DIFFICULTIES = Object.freeze({
  novice: { name: "Novice", size: "large", speed: "slow" },
  intermediate: { name: "Intermediate", size: "medium", speed: "medium" },
  advanced: { name: "Advanced", size: "small", speed: "fast" }
});

const RAD = Math.PI / 180;
const EYE_HEIGHT = 1.6;
export const COUNTDOWN = 3;
/** Shots are fired at whole steps of these: 0.1 ms, 0.001 degrees, 0.001 degrees.
    So a saved or posted run is exactly the run that was played. */
export const SHOT_STEPS = Object.freeze([1e4, 1e3, 1e3]);
/** Metres from the player. */
const DISTANCE = [10, 45];
/** What holding the button does in the scenarios that use it. */
export const HOLD_FIRE = Object.freeze({ perSecond: 10, damage: 25 });

/* rules = the scenario's version. Raise it whenever a change could alter its
   scores: its leaderboards and players' own records then start over, so old and
   new runs are never compared. A change that reaches every scenario, such as to
   a difficulty or HOLD_FIRE, raises all of them.
   deg = how far to each side orbs appear, rise = how far up, up = orbs at once,
   gap = seconds before a popped orb is replaced, roam = degrees a moving orb
   strays from its place (without it, the orb crosses the whole area),
   depth = metres between which one orb flies nearer and farther. Without it, each
   orb keeps a random distance; for a lone orb that would make a run easy or hard
   by luck.
   hold = hold to fire instead of one shot per click.
   unit = what the score counts. Points are orbs popped x hit rate: without a cost
   for missing, clicking as fast as possible beats aiming. */
export const DRILLS = Object.freeze({
  moving: { name: "Moving Orbs", rules: 3, seconds: 60, deg: 36, rise: 16, up: 5, gap: 0.15, hp: 1, flies: true, roam: 7, brief: "Click five drifting orbs. Misses cost points.", unit: "points" },
  flick: { name: "Orb Flicks", rules: 3, seconds: 60, deg: 36, rise: 16, up: 5, gap: 0.15, hp: 1, brief: "Click five still orbs. Misses cost points.", unit: "points" },
  switching: { name: "Orb Switching", rules: 4, seconds: 60, deg: 34, rise: 15, up: 3, gap: 0.3, hp: 150, flies: true, roam: 10, hold: true, brief: "Three moving orbs. Hold fire to pop one.", unit: "orbs" },
  tracking: { name: "Orb Tracking", rules: 4, seconds: 60, deg: 28, rise: 14, depth: [12, 32], up: 1, hp: Infinity, flies: true, hold: true, brief: "One flying orb. Hold fire and stay on it.", unit: "damage" }
});
export const SIZES = Object.freeze({ large: 1.6, medium: 1, small: 0.65, tiny: 0.4 });
/** The hold scenarios' orbs shrink less: staying on a small orb is much harder than clicking it once. */
const HOLD_SIZES = Object.freeze({ large: 1.6, medium: 1.25, small: 1, tiny: 0.65 });
/** Run lengths for Custom, in seconds. An endless run is over when the player leaves. */
export const LENGTHS = Object.freeze({ "1 min": 60, "5 min": 300, "15 min": 900, endless: Infinity });
export const SPEEDS = Object.freeze({ slow: 0.6, medium: 1, fast: 1.5, extreme: 2.2 });

/** Degrees of turn per mouse count at a Battlefield 6 hipfire sensitivity. Worked
    out from the 360° distances the game's own settings panel prints. */
export const degreesPerCount = (sens) => 0.00173605 * (sens + 4 / 3);

/** Inches of mouse travel for one full turn. */
export const inchesPer360 = (sens, dpi) => 360 / (degreesPerCount(sens) * dpi);

/** Random numbers that come out the same for the same seed. */
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lerp = (a, b, t) => a + (b - a) * t;

/** Unit vector for a view direction in degrees; straight ahead is -z. */
export function direction({ yaw, pitch }) {
  const flat = Math.cos(pitch * RAD);
  return [Math.sin(yaw * RAD) * flat, Math.sin(pitch * RAD), -Math.cos(yaw * RAD) * flat];
}

/**
 * One run of a scenario. The n-th orb of a slot is the same for the same seed,
 * whatever the frame rate and however fast the others fall.
 * onHit(orb, popped) is called for every shot that lands.
 */
export function createRun({ drill, size = "medium", speed = "medium", seconds = DRILLS[drill].seconds, seed, onHit = () => {} }) {
  const def = DRILLS[drill];
  const slots = Array.from({ length: def.up }, () => ({ made: 0, orb: null, at: null, due: 0 }));
  const run = {
    drill, size, speed, seconds, seed, def, t: -COUNTDOWN, done: false, shots: 0, hits: 0, popped: 0, damage: 0, onTarget: 0,
    fired: [], // [time, yaw, pitch] of every shot: all it takes to replay the run
    get score() {
      if (def.unit === "damage") return run.damage;
      return def.unit === "points" ? Math.round(run.popped * run.accuracy) : run.popped;
    },
    get accuracy() {
      return run.shots ? run.hits / run.shots : 0;
    }
  };
  let nextShot = 0;

  function place(slot, index, born) {
    const random = seeded([index + 1, slot.made++].reduce((a, v) => (Math.imul(a ^ v, 16777619) + 97) | 0, seed | 0));
    const range = (a, b) => a + (b - a) * random();
    // Each slot owns an equal slice of the width, so orbs do not pile up, and
    // the next orb lands clear of where the last one was.
    let yaw;
    let pitch;
    for (let tries = 0; tries < 60; tries += 1) {
      yaw = lerp(-def.deg, def.deg, (index + range(0.15, 0.85)) / def.up);
      pitch = range(-3, def.rise);
      if (!slot.at || Math.hypot(yaw - slot.at[0], pitch - slot.at[1]) > 5) break;
    }
    slot.at = [yaw, pitch];
    const [near, far] = def.depth ?? Array(2).fill(range(...DISTANCE));
    const middle = (near + far) / 2;
    // Far orbs are drawn larger, so they stay hittable.
    const radius = (0.12 + 0.008 * middle) * (def.hold ? HOLD_SIZES : SIZES)[size];
    const point = (a, e, distance = middle) => {
      const flat = distance * Math.cos(e * RAD);
      return [
        Math.sin(a * RAD) * flat,
        Math.max(radius + 0.4 - EYE_HEIGHT, distance * Math.sin(e * RAD)),
        -Math.cos(a * RAD) * flat
      ];
    };
    let path = () => point(yaw, pitch);
    if (def.flies) {
      // A sum of slow and quick swings: never repeats, never jerks.
      const waves = Array.from({ length: 9 }, () => [range(0, 6.28), range(0.85, 1.15) * SPEEDS[speed]]);
      const wave = (rate, [phase, pace], t) => Math.sin(rate * pace * t + phase);
      const swing = (t, k) => 0.58 * wave(0.8, waves[k], t) + 0.3 * wave(1.9, waves[k + 1], t) + 0.12 * wave(3.7, waves[k + 2], t);
      const [midYaw, wide, midPitch, high] = def.roam
        ? [yaw, def.roam, pitch, def.roam * 0.6]
        : [0, def.deg, def.rise / 2 - 1, def.rise / 2 + 1];
      path = (age) => point(midYaw + wide * swing(age, 0), midPitch + high * swing(age, 3), middle + ((far - near) / 2) * swing(age, 6));
    }
    slot.orb = { born, radius, hp: def.hp, path, position: path(0), lastHit: -Infinity };
  }

  /** Moves everything to time t. */
  function advance(t) {
    run.t = t;
    if (t < 0) return;
    slots.forEach((slot, index) => {
      if (!slot.orb && slot.due <= t) place(slot, index, slot.due);
      if (slot.orb) slot.orb.position = slot.orb.path(t - slot.orb.born);
    });
  }

  /** The nearest orb a view direction passes through. */
  function under(aim) {
    const d = direction(aim);
    let found = null;
    let nearest = Infinity;
    for (const { orb } of slots) {
      // An orb placed by a frame a hair after the shot was not there yet.
      if (!orb || orb.born > run.t) continue;
      const [x, y, z] = orb.position;
      const along = x * d[0] + y * d[1] + z * d[2];
      const off = x * x + y * y + z * z - along * along;
      if (along > 0 && along < nearest && off <= orb.radius * orb.radius) {
        found = orb;
        nearest = along;
      }
    }
    return found;
  }

  function fire(aim) {
    const shot = [run.t, aim.yaw, aim.pitch].map((value, i) => Math.round(value * SHOT_STEPS[i]) / SHOT_STEPS[i]);
    advance(shot[0]);
    run.shots += 1;
    run.fired.push(shot);
    const orb = under({ yaw: shot[1], pitch: shot[2] });
    if (!orb) return;
    run.hits += 1;
    run.damage += HOLD_FIRE.damage;
    orb.hp -= HOLD_FIRE.damage;
    orb.lastHit = run.t;
    const popped = orb.hp <= 0;
    if (popped) {
      run.popped += 1;
      const slot = slots.find((candidate) => candidate.orb === orb);
      slot.orb = null;
      slot.due = run.t + def.gap;
    }
    onHit(orb, popped);
  }

  return Object.assign(run, {
    orbs: () => slots.map((slot) => slot.orb).filter(Boolean),
    /** One shot for one click. Does nothing in the countdown or in a hold scenario. */
    click(aim) {
      if (!def.hold && run.t >= 0 && !run.done) fire(aim);
    },
    /** Moves the clock by dt real seconds, firing on the way while the button is held. */
    step(dt, aim, held = false) {
      if (run.done) return;
      const start = Math.max(run.t, 0);
      const end = Math.min(run.t + dt, seconds);
      if (def.hold && end >= 0) {
        nextShot = Math.max(nextShot, start);
        while (held && nextShot < end) {
          advance(nextShot);
          fire(aim);
          nextShot += 1 / HOLD_FIRE.perSecond;
        }
      }
      advance(end);
      const live = end - start;
      if (live > 0 && def.hp === Infinity && under(aim)) run.onTarget += live;
      run.done = end >= seconds;
    },
    /** One shot of a recorded run. */
    replay([t, yaw, pitch]) {
      advance(t);
      fire({ yaw, pitch });
    }
  });
}

const MAX_CLICKS_PER_SECOND = 20;

/** Plays recorded shots against the orbs of a seed and returns the run, or null
    when no real run could have fired them. */
export function replayRun({ drill, size, speed, seed, shots }) {
  const def = DRILLS[drill];
  const gap = def.hold ? 1 / HOLD_FIRE.perSecond - 2 / SHOT_STEPS[0] : 0;
  const limit = def.seconds * (def.hold ? HOLD_FIRE.perSecond : MAX_CLICKS_PER_SECOND) + 1;
  if (!Array.isArray(shots) || shots.length > limit) return null;
  const run = createRun({ drill, size, speed, seed });
  let earliest = 0;
  for (const shot of shots) {
    if (!Array.isArray(shot) || shot.length !== 3 || !shot.every(Number.isFinite)) return null;
    if (shot[0] < earliest || shot[0] > def.seconds) return null;
    run.replay(shot);
    earliest = shot[0] + gap;
  }
  return run;
}

/** What is kept of a finished run. The seed lets a run's orbs be rebuilt later. */
export function runRecord(run, at) {
  return {
    drill: run.drill,
    rules: run.def.rules,
    size: run.size,
    speed: run.def.flies ? run.speed : null,
    seconds: run.seconds,
    score: run.score,
    shots: run.shots,
    hits: run.hits,
    seed: run.seed,
    at
  };
}

const LOG_LIMIT = 1000;
const lengthOf = (entry) => entry.seconds ?? DRILLS[entry.drill].seconds;
const sameSetup = (a, b) => a.drill === b.drill && a.rules === b.rules && a.size === b.size && (a.speed ?? null) === (b.speed ?? null) && lengthOf(a) === lengthOf(b);

/** Earlier runs at the same scenario, size, speed and length, under its current rules. Speed only counts where orbs move. */
export function matchingRuns(log, { drill, size, speed, seconds }) {
  const setup = { drill, rules: DRILLS[drill].rules, seconds, size, speed: DRILLS[drill].flies ? speed : null };
  return log.filter((entry) => sameSetup(entry, setup));
}

/** Adds a run and drops the oldest over the limit, but never a setup's best score. */
export function addRun(log, record) {
  const next = [...log, record];
  while (next.length > LOG_LIMIT) {
    const spare = next.findIndex((entry, i) =>
      next.some((other, j) => i !== j && sameSetup(entry, other) && other.score >= entry.score)
    );
    next.splice(Math.max(spare, 0), 1);
  }
  return next;
}
