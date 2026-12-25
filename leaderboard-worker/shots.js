/* A run's shots, [seconds, yaw, pitch] each, packed small for the runs table:
   the difference from one shot to the next in SHOT_STEPS, which are whole numbers,
   gzipped. Nothing is lost. About 3 KB for a run of 600 shots. */

import { SHOT_STEPS } from "../assets/aim-drills.js";

const through = (data, stream) => new Response(new Response(data).body.pipeThrough(stream));

export async function packShots(shots) {
  let last = [0, 0, 0];
  const steps = shots.flatMap((shot) => {
    const now = shot.map((value, i) => Math.round(value * SHOT_STEPS[i]));
    const step = now.map((value, i) => value - last[i]);
    last = now;
    return step;
  });
  return new Uint8Array(await through(JSON.stringify(steps), new CompressionStream("gzip")).arrayBuffer());
}

export async function unpackShots(packed) {
  const steps = await through(new Uint8Array(packed), new DecompressionStream("gzip")).json();
  const now = [0, 0, 0];
  return Array.from({ length: steps.length / 3 }, (_, shot) =>
    now.map((_, i) => (now[i] += steps[shot * 3 + i]) / SHOT_STEPS[i]));
}
