// The bots' paint jobs: one design per bot name, drawn procedurally into the garage's paint
// maps (the chassis 199 x 244 and the tower 141 x 192 pixels, 8-bit, the Paintshop's palette)
// and encoded as the client's image2text does, so getrobotmap serves them like a player's.

const SIZES = [[199, 244], [141, 192]];
// The Paintshop's "map palette", indices 0-213 (a run's colour byte is index + 42, at most 255).
const PALETTE_HEX =
  "ffffffffff00d65bbad65b9ed65b7ecb32b0cb3273cb3256c0a2c1b77a9bac5173ac5191a32887a3286b844768791e5e5a3c5b511435e8adea8247844f1451761e79a951ac8c708dc532cbd15bd69e28a3dc83e0260a28a932cbb25bd67f28a3caadea8385e0a083e05b7ed65b5ed6755bd64b32cb3236cb3256cba2a3c12f32be7a7bb7977ab72b2fb08b51ac5153ac6d51ac5173ac6228a34228a3284ba32527942124883a1e79581e791b1d6c17195e3c3d5b1415513114511011430d0e36d5f4f3adeae8adceeaadeaca83e0be83c5e083e0dc83a6e05bd6b25bd6d15b9ed632b0cb32cba9a2c1c07a9bb751ac8b5191ac28a37f2887a328a39e286ba3708d8c4768844784821e79581e40791e79761e5e793c5b5a14355114514f0a2826d6f4d583e0a085e083a6e0837ed65b5bd69556cb3232cb4b36cb32a3c1a232be2f7bb77a2fb02b51ac6d53ac5128a3424ba3282ba32828a362279425708d7024882147846440791e1e793a20791e1d6c1b1551141143100e360d0a280a071b06f4f3d5eacaadeae8ade0cf82e0be83c5e083d6d15bbad65b9ed65bcb883273cb32b0cb32cbc532cba93293cb32c1c0a29bb77ab7b57a91ac51aca951a37f28a39e2868844784824784644779581e79761e5e791e5b5a3c514f1435511428260af4d5d5eaadade0e0e0e0a083e08383d65b5bd6955bcb3232cb4b32c1a2a2b77a7ab02b2bac6d51a34228a32828a362289425258d70708b8b8b882121844747791e1e793a1e6c1b1b6666665e17175b3c3c511414513114431010360d0d3434341b0606eeeeeee2e2e2ccccccb7b7b7b2b2b29a9a9a6e6e6e606060333333000000000000000000000000000000000000000000000000000000000000000000000000";
export const PALETTE = Array.from({ length: PALETTE_HEX.length / 6 }, (_, i) => [0, 2, 4].map((k) => parseInt(PALETTE_HEX.substr(i * 6 + k, 2), 16)));

const nearestCache = new Map();
function nearest([r, g, b]) {
  const key = (r << 16) | (g << 8) | b;
  let best = nearestCache.get(key);
  if (best === undefined) {
    let bestDistance = Infinity;
    PALETTE.forEach(([pr, pg, pb], i) => {
      // The palette is mostly tinted; the chroma term keeps greys and blacks off its tints.
      const d = (pr - r) ** 2 + (pg - g) ** 2 + (pb - b) ** 2 + 12 * (Math.max(pr, pg, pb) - Math.min(pr, pg, pb) - (Math.max(r, g, b) - Math.min(r, g, b))) ** 2;
      if (d < bestDistance) [best, bestDistance] = [i, d];
    });
    nearestCache.set(key, best);
  }
  return best;
}

function hash(x, y, seed) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Smooth value noise, 0..1, with features about `scale` pixels wide. */
function noise(x, y, scale, seed) {
  const fx = x / scale, fy = y / scale, x0 = Math.floor(fx), y0 = Math.floor(fy);
  const u = fx - x0, v = fy - y0, s = (t) => t * t * (3 - 2 * t);
  const top = hash(x0, y0, seed) + (hash(x0 + 1, y0, seed) - hash(x0, y0, seed)) * s(u);
  const bottom = hash(x0, y0 + 1, seed) + (hash(x0 + 1, y0 + 1, seed) - hash(x0, y0 + 1, seed)) * s(u);
  return top + (bottom - top) * s(v);
}
const mod = (a, n) => ((a % n) + n) % n;
const mix = (a, b, t) => a.map((c, i) => Math.round(c + (b[i] - c) * t));
const shade = (c, t) => c.map((v) => Math.max(0, Math.min(255, Math.round(v * t))));

// Each design: (x, y, w, h) -> [r, g, b]. The texture is the robot's parts laid out flat.
// Simple on purpose, like a player's hand paint job: a base colour and one or two bold shapes.
const wob = (x, y) => (noise(x, y, 40, 99) - 0.5) * 8;
const DESIGNS = {
  // Red with two white racing stripes.
  RageBot: (x, y, w) => {
    const d = Math.abs(x - w / 2 + wob(y, 1));
    return d > 8 && d < 18 ? [240, 240, 240] : [205, 30, 30];
  },
  // Copper with a thick teal border.
  Tinkerdent: (x, y, w, h) => (Math.min(x, y, w - 1 - x, h - 1 - y) < 12 + wob(x, y) ? [30, 130, 140] : [200, 105, 50]),
  // Steel grey with one wide yellow diagonal band.
  Rivetjaw: (x, y) => (Math.abs(x + y * 0.6 - 150 + wob(x, y)) < 24 ? [235, 190, 20] : [120, 122, 128]),
  // Yellow with three big black dots.
  Sprocklet: (x, y, w, h) => {
    for (const [fx, fy] of [[0.3, 0.2], [0.7, 0.5], [0.3, 0.8]]) if (Math.hypot(x - w * fx, y - h * fy) < 22) return [20, 20, 20];
    return [245, 205, 30];
  },
  // Rust brown, ochre below a diagonal split.
  Clankhorn: (x, y, w, h) => (y + x * 0.4 + wob(x, y) > h * 0.65 ? [205, 155, 60] : [125, 60, 32]),
  // Sand with a big brown X.
  Gritwhirl: (x, y, w, h) => {
    const d = Math.min(Math.abs(y - (h * x) / w), Math.abs(y - h + (h * x) / w)) + wob(x, y);
    return d < 14 ? [120, 90, 50] : [215, 190, 135];
  },
  // Royal blue with one wide white band.
  Boltmauler: (x, y, w, h) => (Math.abs(y - h * 0.45 + wob(x, y)) < 20 ? [240, 240, 240] : [30, 60, 190]),
  // Safety orange, dark grey lower half.
  Drillvane: (x, y, w, h) => (y + wob(x, y) > h * 0.6 ? [55, 55, 60] : [215, 130, 40]),
  // Olive drab with one big white chevron.
  Torquehound: (x, y, w, h) => (Math.abs(y - h * 0.5 - Math.abs(x - w / 2) * 0.7 + wob(x, y)) < 12 ? [235, 235, 225] : [75, 95, 38]),
  // Near-black with one silver stripe.
  Ironquill: (x, y, w) => (Math.abs(x - w * 0.35 + wob(y, 2)) < 9 ? [200, 205, 215] : [32, 32, 38]),
  // Teal with a row of white fangs along the bottom.
  Gaussfang: (x, y, w, h) => (y > h - 50 && y - (h - 50) < 40 - Math.abs(mod(x, 36) - 18) * 2.2 ? [240, 240, 235] : [20, 105, 125]),
  // Gunmetal, lighter upper half over a dark lower half, one bright seam.
  Steelmarrow: (x, y, w, h) => {
    const s = h * 0.5 + wob(x, y);
    return Math.abs(y - s) < 3 ? [190, 196, 204] : y < s ? [125, 132, 140] : [65, 70, 78];
  },
  // Black with electric blue and yellow lightning zigzags.
  Voltgrave: (x, y, w, h) => {
    const zig = Math.abs(mod(y * 0.9, 60) - 30) - 15;
    const bolt = Math.abs(mod(x + zig * 1.6, 64) - 32);
    if (bolt < 3) return [250, 225, 40];
    if (bolt < 8) return [40, 140, 255];
    return [10, 10, 12];
  },
  // Deep purple with one big magenta ring.
  Arcblight: (x, y, w, h) => (Math.abs(Math.hypot(x - w / 2, y - h * 0.45) - w * 0.3 + wob(x, y)) < 9 ? [235, 90, 235] : [55, 18, 90]),
};

/** A design for a name without one of its own: two colours and a pattern from the name's hash. */
function fallback(name) {
  let seed = 7;
  for (const ch of name) seed = (Math.imul(seed, 31) + ch.charCodeAt(0)) >>> 0;
  const hue = (k) => {
    const h = (hash(seed, k, 1) * 6) % 6, f = h % 1, p = 0.25, q = 1 - 0.75 * f, t = 0.25 + 0.75 * f;
    return [[1, t, p], [q, 1, p], [p, 1, t], [p, q, 1], [t, p, 1], [1, p, q]][Math.floor(h)].map((v) => Math.round(v * 235));
  };
  const a = hue(1), b = hue(2), period = 20 + Math.floor(hash(seed, 3, 1) * 30);
  return (x, y) => (mod(x + y, period) < period / 2 ? a : b);
}

function encode(pixels) {
  let text = "";
  for (let i = 0; i < pixels.length; ) {
    let n = 1;
    while (i + n < pixels.length && pixels[i + n] === pixels[i] && n < 213) n++;
    const c = String.fromCharCode(pixels[i] + 42);
    text += n <= 2 ? c.repeat(n) : "(" + c + String.fromCharCode(n + 40);
    i += n;
  }
  return text;
}

/** The maps' pixels (palette indices, row by row) of a bot's robot, chassis then tower. */
export function paintPixels(robotName) {
  const design = DESIGNS[robotName] ?? fallback(robotName);
  return SIZES.map(([w, h]) => {
    const pixels = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels[y * w + x] = nearest(design(x, y, w, h));
    return pixels;
  });
}

/** The paint map text getrobotmap serves: the chassis's map, a TAB, the tower's. */
export function botPaintMap(robotName) {
  return paintPixels(robotName).map(encode).join("\t");
}

export { SIZES as PAINT_SIZES };
