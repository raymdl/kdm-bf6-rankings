/* Aim trainer sounds, made in code: noise, damped resonators, filters and
   saturation. No recordings are loaded.

   The synthesis is lifted unchanged from the BF6 Weapon Analyzer's range
   prototype (audio.js, commit 4f90684), cut down to the hit and pop sounds. */

const SR = 48000, PI2 = Math.PI * 2, { sin, exp, min, max, abs, tanh, sqrt, PI } = Math;
let s0 = 1; const R = () => { s0 = s0 + 0x6D2B79F5 | 0; let t = Math.imul(s0 ^ s0 >>> 15, 1 | s0); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const seed = s => { s0 = 2166136261; for (const c of s) s0 = Math.imul(s0 ^ c.charCodeAt(0), 16777619); R(); }, r = (a, b) => a + R() * (b - a);
const buf = s => new Float32Array(Math.ceil(s * SR)), noise = n => { const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = R() + R() - R() - R(); return x; };
const add = (to, x, at = 0, g = 1) => { const o = Math.round(at * SR), n = min(x.length, to.length - o); for (let i = max(0, -o); i < n; i++) to[i + o] += x[i] * g; return to; };
const shape = (x, f) => { for (let i = 0; i < x.length; i++) x[i] *= f(i / SR); return x; };
/** State-variable filter; f may be a function of time, so a blast can darken as it dies. */
function filt(x, type, f, q = .7) {
  const y = new Float32Array(x.length), move = typeof f === 'function', k = 1 / q; let a1, a2, a3, u = 0, w = 0;
  for (let i = 0; i < x.length; i++) {
    if (!i || move && !(i & 15)) { const g = Math.tan(PI * min(.45, (move ? f(i / SR) : f) / SR)); a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2; }
    const d = x[i] - w, b = a1 * u + a2 * d, l = w + a2 * u + a3 * d; u = 2 * b - u; w = 2 * l - w; y[i] = type === 'lp' ? l : type === 'bp' ? b * k : x[i] - k * b - l;
  } return y;
}
/** Loudest 100 ms with a K-like weighting: little below 60 Hz, 4 dB more above 1.5 kHz. */
function loud(ch) {
  let best = 0; const w = 4800, h = 480, e = new Float64Array(Math.ceil(ch[0].length / h) + 1); for (const c of ch) { const a = filt(c, 'hp', 60, .5), b = filt(a, 'hp', 1500); for (let i = 0; i < c.length; i++) { const v = a[i] + b[i] * .58; e[i / h | 0] += v * v; } }
  for (let i = 0; i < e.length; i++) { let s = 0; for (let j = i; j < min(e.length, i + w / h); j++) s += e[j]; best = max(best, s); } return 10 * Math.log10(best / w / ch.length + 1e-12) + .9;   // + .9: agrees with the standard K weighting
}
/** Brings a clip to a loudness. What would pass the ceiling is rounded off, which is also what gives a loud sound its density. */
function fit(ch, want, top = .86, at = 0, knee = .5) {
  const kn = top * knee, out = ch.map(c => new Float32Array(c.length)); let g = 1;
  for (let k = 0; k < 6; k++) { ch.forEach((c, j) => { const o = out[j]; for (let i = 0; i < c.length; i++) { const v = c[i] * g, a = abs(v); o[i] = a < kn ? v : (v < 0 ? -1 : 1) * (kn + (top - kn) * tanh((a - kn) / (top - kn))); } }); const d = want - loud(out); if (abs(d) < .1) break; g *= 10 ** (min(9, d * 1.25) / 20); }
  for (const c of out) { const n = c.length, f = min(n >> 2, 960); for (let i = 0; i < f; i++) c[n - 1 - i] *= i / f; } return { ch: out, at };
}
/** Scales a layer so that its loudest 8 ms have an RMS of 1; the mix below can then be read as levels. */
function unit(x) { let best = 0; for (let o = 0; o < min(x.length, 4800); o += 96) { let s = 0; for (let i = o; i < min(x.length, o + 384); i++) s += x[i] * x[i]; best = max(best, s); } const g = 1 / sqrt(best / 384 + 1e-12); for (let i = 0; i < x.length; i++) x[i] *= g; return x; }
/** A dull knock: noise under fc that dies in tau seconds. */
const thud = (to, at, fc, tau, g, lo = 45) => add(to, shape(filt(filt(noise(tau * 6 * SR | 0), 'lp', fc), 'hp', lo), t => min(1, t / .0012) * exp(-t / tau)), at, g * 40 / sqrt(fc));
const mk = (T, at, f, want = -19, top = .55, knee) => { const x = buf(T); f(x, at); return fit([filt(x, 'hp', 55)], want, top, at, knee); };
/** A knock with a colour but no note: a broad band of noise that dies in tau seconds. */
const knock = (x, t, f, q, tau, g) => add(x, unit(shape(filt(filt(noise(tau * 7 * SR | 0), 'bp', f, q), 'hp', f * .35), v => min(1, v / .0003) * exp(-v / tau))), t, g);
/** Struck metal: a few unrelated partials that ring for tau seconds, the high ones shorter. A real strike, so a pitch can be felt but there is no tune in it. */
const ring = (x, t, f, tau, g) => { const n = min(x.length - (t * SR | 0), tau * 6 * SR | 0), y = new Float32Array(n); [[1, 1], [1.47, .7], [2.09, .8], [2.76, .5], [3.83, .45], [5.4, .3]].forEach(([k, a]) => { const w = PI2 * f * k * r(.994, 1.006) / SR, q = tau / k ** .55, p = r(0, PI2); for (let i = 0; i < n; i++) y[i] += a * sin(p + w * i) * exp(-i / SR / q) * min(1, i / 8); }); add(x, unit(y), t, g); };
/** The punch: a low blow from f to f2 Hz, driven hard enough that small speakers carry its overtones, with noise over it so it reads as an impact and not a drum. */
const punch = (x, t, f, f2, tau, g, drive = 2.6) => { const n = tau * 5 * SR | 0, y = new Float32Array(n); let p = 0; for (let i = 0; i < n; i++) { const v = i / SR; p += PI2 * (f2 + (f - f2) * exp(-v / .014)) / SR; y[i] = tanh(sin(p) * drive * exp(-v / tau)) * min(1, v / .0008, (n - i) / n * 3); } add(x, unit(y), t, g); add(x, unit(shape(filt(filt(noise(n), 'lp', v => 500 + 2600 * exp(-v / .018)), 'hp', 90), v => min(1, v / .0006) * exp(-v / tau / .55))), t, g * .7); };
/** Noise with the same energy in every octave, so no part of the ear is left out: weight, body and edge together. tilt > 1 leans it toward the top. */
const even = (n, tilt = 1) => { const y = new Float32Array(n); [70, 150, 320, 680, 1450, 3100, 6500, 12500].forEach((f, i) => add(y, unit(filt(noise(n), 'bp', f, 1)), 0, tilt ** ((i - 4) / 2) * (i > 6 ? .5 : 1))); return y; };
/** One contact with body: even noise, with an extra knock at f that says what was struck. */
const blow = (x, t, tau, g, f) => { add(x, unit(shape(even(tau * 7 * SR | 0, 1.1), v => min(1, v / .0004) * exp(-v / tau))), t, g); knock(x, t, f, 1, tau * .8, g * .6); };
/** A dense, steady body of sound that swells for `rise` seconds, holds, and stops short. */
const wall = (x, t, dur, g, rise, tilt) => { const n = (dur + .08) * SR | 0, m = filt(noise(n), 'lp', 45); add(x, unit(shape(even(n, tilt), v => min(1, .35 + .65 * v / rise) * (v < dur * .6 ? 1 : exp(-(v - dur * .6) / (dur * .22))))).map((v, i) => v * min(1.7, .75 + abs(m[i]) * 8)), t, g); };
const crack = (x, t, lo, tau, g) => add(x, unit(shape(filt(noise(tau * 7 * SR | 0), 'hp', lo), v => min(1, v / .00015) * exp(-v / tau))), t, g);
/** Cuts off what is above hz and takes `onset` seconds to come in, so a sound has no snap. */
const soften = (x, hz, onset, q) => { x.set(filt(filt(x, 'lp', hz, q), 'lp', hz, q)); shape(x, t => t < onset ? sin(t / onset * PI / 2) ** 2 : 1); };
/** name: [clip length s, loudness, what is in it]. hit = a hit that does not pop, pop = a pop, run = a pop that follows another hit too closely for the full sound. */
const SOUNDS = {
  impact: {
    hit: [.16, -23, x => { blow(x, .0005, .013, 1, 560); thud(x, .001, 420, .012, .5, 110); }],
    pop: [.24, -14.5, x => { blow(x, .0005, .016, 1, 900); thud(x, .001, 600, .02, .5, 90); wall(x, .006, .07, .3, .01, 1); soften(x, 2400, .004, .6); }],
    run: [.1, -22, x => { blow(x, .0005, .009, 1.1, 2500); ring(x, .0005, 2350, .009, .25); }]
  },
  steel: {
    hit: [.2, -23, x => { crack(x, .0005, 3200, .002, .6); ring(x, .0005, 1480, .018, 1); punch(x, .001, 260, 180, .012, .5); }],
    pop: [.4, -14.5, x => { crack(x, .0005, 4500, .003, .8); ring(x, .0005, 2130, .06, 1.1); ring(x, .0005, 1180, .022, .6); }],
    run: [.12, -22, x => { crack(x, .0005, 4500, .003, .8); ring(x, .0005, 2130, .013, 1.1); ring(x, .0005, 1180, .01, .6); }]
  },
  crack: {
    hit: [.12, -23, x => { crack(x, .0005, 1900, .005, 1.2); knock(x, .0005, 950, 1.1, .010, .7); }],
    pop: [.2, -14.5, x => { crack(x, .0005, 2600, .004, 1); knock(x, .0005, 1300, 1.1, .007, .7); crack(x, .030, 3600, .007, 1.3); knock(x, .030, 2100, 1.1, .009, .8); }],
    run: [.1, -22, x => { crack(x, .0005, 3500, .006, 1.2); knock(x, .0005, 1900, 1.1, .008, .8); }]
  },
  // A click that hits nothing, the same with every hit sound: low and quiet, so it cannot pass for a pop.
  miss: {
    miss: [.14, -27, x => { thud(x, .001, 420, .012, 1, 90); knock(x, .001, 300, 1, .012, .6); x.set(filt(x, 'lp', 700)); }]
  }
};

// Held fire makes ten hits a second, which grate unless they are quiet, dull and without a snap at
// the start: these are cut off above so many Hz, and take ONSET seconds to come in.
const DARK = { hit: 900, run: 1600 };
const ONSET = 0.01;

// ---- playing them

let context = null;
let output = null;
let volume = 0.55;
let sound = "impact";
let lastHit = { at: -9, voice: null };
const clips = new Map(); // sound name -> { hit, pop, run }, or { miss }: lists of AudioBuffers

/** Renders one set of sounds, a clip per turn of the event loop so no frame waits for more than one. */
async function prepare(name) {
  if (clips.has(name)) return;
  const set = {};
  clips.set(name, set);
  for (const [kind, [length, level, fill]] of Object.entries(SOUNDS[name])) {
    set[kind] = [];
    // Several takes of each, so repeats do not sound mechanical.
    for (let take = 0; take < (kind === "run" ? 5 : 3); take += 1) {
      await new Promise((resolve) => setTimeout(resolve));
      seed(name + kind + take);
      const { ch } = mk(length, 0, (x) => {
        fill(x);
        if (DARK[kind]) soften(x, DARK[kind], ONSET);
      }, level, 0.9);
      const buffer = new AudioBuffer({ length: ch[0].length, numberOfChannels: 1, sampleRate: SR });
      buffer.copyToChannel(ch[0], 0);
      set[kind].push(buffer);
    }
  }
}

export function setSound(name) {
  sound = SOUNDS[name] ? name : "impact";
  prepare("miss");
  return prepare(sound);
}

export function setVolume(value) {
  volume = value;
  if (output) output.gain.value = value;
}

/** Browsers allow sound only after a click, so call this from one. */
export function startAudio() {
  if (!context) {
    context = new AudioContext({ latencyHint: "interactive" });
    output = context.createGain();
    output.gain.value = volume;
    output.connect(context.destination);
  }
  context.resume();
}

/** In quick succession each hit cuts off the one before it; overlapping, they turn to mud. */
export function playHit(popped, at = context?.currentTime) {
  if (!context) return;
  const quick = at - lastHit.at < 0.15;
  const takes = clips.get(sound)?.[popped ? (quick ? "run" : "pop") : "hit"];
  if (!takes?.length) return;
  if (lastHit.voice) {
    lastHit.voice.gain.gain.setTargetAtTime(0, at, 0.012);
    lastHit.voice.source.stop(at + 0.07);
  }
  const source = context.createBufferSource();
  const gain = context.createGain();
  source.buffer = takes[Math.floor(Math.random() * takes.length)];
  source.playbackRate.value = 1 + (Math.random() * 2 - 1) * (quick ? 0.03 : 0.01);
  source.connect(gain).connect(output);
  source.start(at);
  lastHit = { at, voice: { source, gain } };
}

/** Leaves the last pop ringing. */
export function playMiss() {
  const takes = clips.get("miss")?.miss;
  if (!context || !takes?.length) return;
  const source = context.createBufferSource();
  source.buffer = takes[Math.floor(Math.random() * takes.length)];
  source.playbackRate.value = 1 + (Math.random() * 2 - 1) * 0.03;
  source.connect(output);
  source.start();
}

/** A plain soft note, unlike any hit sound. */
function note(hz, seconds, level, at) {
  const source = context.createOscillator();
  const gain = context.createGain();
  source.frequency.value = hz;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
  source.connect(gain).connect(output);
  source.start(at);
  source.stop(at + seconds);
}

/** One of the last seconds of a run. */
export function playTick() {
  if (context) note(880, 0.09, 0.16, context.currentTime);
}

/** The end of a run: two falling notes. */
export function playEnd() {
  if (!context) return;
  note(880, 0.18, 0.2, context.currentTime);
  note(587, 0.45, 0.2, context.currentTime + 0.12);
}

/** Plays a hit, then a pop. */
export async function previewSound() {
  startAudio();
  await prepare(sound);
  playHit(false, context.currentTime + 0.05);
  playHit(true, context.currentTime + 0.45);
}
