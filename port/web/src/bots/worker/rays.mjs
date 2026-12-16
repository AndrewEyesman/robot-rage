// Rays for the laser and the mini-gun (arena104 behaviors 26 and 247), which the port
// casts at the 3D world's models (modelsUnderRay). The bot casts them at boxes: the
// bounds of the target robot's part models, and the hidden map's walls and fences for
// the arena's own (tools/bot-geometry.mjs --check compares the two).

import { coversPoint } from "./geometry.mjs";

/**
 * Where a ray from `o` along `d` enters the box `lo`..`hi` (its distance, in units of
 * `d`), or null. A ray that starts inside a box only meets its back faces, which the
 * port's rays skip (they hit the side a model draws).
 */
export function segmentHitsBox(o, d, lo, hi) {
  let near = -Infinity;
  let far = Infinity;
  for (let i = 0; i < 3; i++) {
    if (d[i] === 0) {
      if (o[i] < lo[i] || o[i] > hi[i]) return null;
      continue;
    }
    let t0 = (lo[i] - o[i]) / d[i];
    let t1 = (hi[i] - o[i]) / d[i];
    if (t0 > t1) [t0, t1] = [t1, t0];
    if (t0 > near) near = t0;
    if (t1 < far) far = t1;
    if (near > far) return null;
  }
  if (near < 0) return null;
  return near;
}

/** Whether a wall or fence of the hidden map lies on the line between two map points (sampled a pixel apart). */
export function wallBetween(sprites, [h0, v0], [h1, v1]) {
  const n = Math.ceil(Math.hypot(h1 - h0, v1 - v0));
  const blockers = [...sprites.walls, ...sprites.fences];
  for (let i = 1; i < n; i++) {
    const h = h0 + ((h1 - h0) * i) / n;
    const v = v0 + ((v1 - v0) * i) / n;
    for (const b of blockers) if (coversPoint(b, h, v)) return true;
  }
  return false;
}
