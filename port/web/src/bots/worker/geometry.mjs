// The arena's hidden 2D map for the bot (docs/collision.md): the robots, their contact
// weapons, the collision maps, fences, firepit and pit as sprites, and `sprite a
// intersects b` as the port's runtime does it (port/web/src/director/intersects.ts and
// sprite.ts): mattes from alpha (32-bit with alpha) or from the white connected to the
// edges, locations rounded half away from zero, rotation about the loc.
//
// The sprites come from the extracted arena104 score (frame 10, the match frame), so
// nothing of the game's art is copied into the repository.

import { decodePng } from "./png.mjs";

/** Director keeps sprite locations as whole pixels: half away from zero. */
export const whole = (x) => Math.sign(x) * Math.round(Math.abs(x));

/** A matte: 1 where the member's pixel is opaque under matte ink. */
export function matteOf({ width, height, data }, useAlpha) {
  const bits = new Uint8Array(width * height);
  if (useAlpha) {
    for (let i = 0; i < bits.length; i++) bits[i] = data[i * 4 + 3] > 0 ? 1 : 0;
    return { width, height, bits };
  }
  bits.fill(1);
  const white = (i) => data[i * 4] === 255 && data[i * 4 + 1] === 255 && data[i * 4 + 2] === 255;
  const stack = [];
  const push = (x, y) => {
    const i = y * width + x;
    if (bits[i] && white(i)) {
      bits[i] = 0;
      stack.push(i);
    }
  };
  for (let x = 0; x < width; x++) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    push(0, y);
    push(width - 1, y);
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % width;
    const y = (i - x) / width;
    if (x > 0) push(x - 1, y);
    if (x < width - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < height - 1) push(x, y + 1);
  }
  return { width, height, bits };
}

/**
 * A member as the map uses it: its matte (null: the whole rect collides, any ink but
 * matte), natural size and registration point.
 */
export function memberShape(matte, width, height, reg) {
  return { matte, width, height, reg };
}

/** A sprite on the hidden map. */
export class MapSprite {
  constructor(shape, { loc = [0, 0], size, stretch = false, rotation = 0 } = {}) {
    this.shape = shape;
    this.stretch = stretch;
    // No member (a script's sprite with none on the map): it never intersects.
    this.w = size ? size[0] : (shape?.width ?? 0);
    this.h = size ? size[1] : (shape?.height ?? 0);
    this._h = whole(loc[0]);
    this._v = whole(loc[1]);
    this.rotation = rotation;
  }

  get locH() {
    return this._h;
  }
  set locH(v) {
    this._h = whole(v);
  }
  get locV() {
    return this._v;
  }
  set locV(v) {
    this._v = whole(v);
  }

  setLoc(h, v) {
    this._h = whole(h);
    this._v = whole(v);
  }

  /** A new member (a weapon's front or back art): the sprite takes the member's size unless stretched. */
  setShape(shape) {
    this.shape = shape;
    if (!this.stretch) {
      this.w = shape.width;
      this.h = shape.height;
    }
  }

  get width() {
    return this.stretch ? this.w : this.shape.width;
  }
  get height() {
    return this.stretch ? this.h : this.shape.height;
  }

  /** The unrotated rect: loc less the regPoint (scaled with a stretch). */
  rect() {
    const { width: mw, height: mh, reg } = this.shape;
    const rx = this.stretch && mw ? Math.round((reg[0] * this.w) / mw) : reg[0];
    const ry = this.stretch && mh ? Math.round((reg[1] * this.h) / mh) : reg[1];
    const l = Math.trunc(this._h) - rx;
    const t = Math.trunc(this._v) - ry;
    return [l, t, l + this.width, t + this.height];
  }

  placed() {
    const rad = (this.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rect = this.rect();
    const h = this._h;
    const v = this._v;
    const toStage = (x, y) => [h + (x - h) * cos - (y - v) * sin, v + (x - h) * sin + (y - v) * cos];
    const [l, t, r, b] = rect;
    const pts = [toStage(l, t), toStage(r, t), toStage(r, b), toStage(l, b)];
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return { h, v, cos, sin, rect, matte: this.shape.matte, bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  }
}

function covers(p, x, y) {
  const dx = x - p.h;
  const dy = y - p.v;
  const sx = p.h + dx * p.cos + dy * p.sin;
  const sy = p.v - dx * p.sin + dy * p.cos;
  const [l, t, r, b] = p.rect;
  if (sx < l || sx >= r || sy < t || sy >= b) return false;
  const m = p.matte;
  if (!m) return true;
  const bx = Math.floor(((sx - l) / (r - l)) * m.width);
  const by = Math.floor(((sy - t) / (b - t)) * m.height);
  return bx < m.width && by < m.height && m.bits[by * m.width + bx] === 1;
}

/** Whether a sprite's opaque pixels cover a stage point. */
export function coversPoint(sprite, x, y) {
  return covers(sprite.placed(), x, y);
}

/** `sprite a intersects b`: stage pixel centres where both sprites' mattes are opaque. */
export function intersects(a, b) {
  if (!a?.shape || !b?.shape) return false;
  const pa = a.placed();
  const pb = b.placed();
  const l = Math.max(pa.bounds[0], pb.bounds[0]);
  const t = Math.max(pa.bounds[1], pb.bounds[1]);
  const r = Math.min(pa.bounds[2], pb.bounds[2]);
  const btm = Math.min(pa.bounds[3], pb.bounds[3]);
  if (l >= r || t >= btm) return false;
  for (let y = Math.floor(t) + 0.5; y < btm; y++) {
    for (let x = Math.floor(l) + 0.5; x < r; x++) {
      if (covers(pa, x, y) && covers(pb, x, y)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------- the arena

/** Lingo sprite channels the bot uses, from the match frame (arena104 frame 10). */
export const SPRITES = { firepit: 5, pit: 6, robot1: 10, robot2: 20, walls: [15, 16, 17, 18], fences: [25, 26] };
/**
 * The members weapons and their shots draw on the map: the contact weapons' (behaviors
 * 35-39), the plough's, the spear gun's, the claw's robot, and what createSprite makes.
 * By name the first of a name wins, as in the port ("pit" 54, not 59; "rob1" 52, not 60).
 */
const WEAPON_MEMBERS = ["v11 f", "v11 b", "v12 f", "v12 b", "v1", "mine", "nail", "lim", "oil", "charge", "throwfire", "laser", "spear", "disc", "smash", "pit", "mini", "v17 f", "v6 f", "v6 b", "v24 f", "v24 b", "robclaw", "rob1"];
const MATCH_FRAME = 10;
// The extracted score numbers sprite channels after Director's six special channels.
const CHANNEL_OFFSET = 5;
const INK_MATTE = 8;

/**
 * The arena's map from the extracted assets (`<assetsUrl>/arena104`, as the page serves
 * them): shapes by name and the score's placement of each sprite.
 */
export async function loadArenaMap(assetsUrl, fetchFn = fetch) {
  const dir = `${assetsUrl}/arena104`;
  const res = await fetchFn(`${dir}/index.json`);
  if (!res.ok) throw new Error(`arena104/index.json: ${res.status}`);
  const index = await res.json();
  const members = new Map(index.members.map((m) => [`${m.lib},${m.num}`, m]));
  const byName = (name) => index.members.find((m) => m.lib === 1 && m.type === "Bitmap" && m.name === name);
  const score = (channel) => {
    const s = index.sprites.find((x) => x.frame === MATCH_FRAME && x.channel === channel + CHANNEL_OFFSET);
    if (!s) throw new Error(`arena104: no sprite ${channel} in frame ${MATCH_FRAME}`);
    return { s, m: members.get(`${s.member[0]},${s.member[1]}`) };
  };
  // The members whose mattes are needed, read once each.
  const sprites = [SPRITES.firepit, SPRITES.pit, SPRITES.robot1, SPRITES.robot2, ...SPRITES.walls, ...SPRITES.fences].map((n) => [n, score(n)]);
  const named = WEAPON_MEMBERS.map((name) => [name, byName(name)]).filter(([, m]) => m);
  const needed = new Set([...sprites.filter(([, { s }]) => s.ink === INK_MATTE).map(([, { m }]) => m), ...named.map(([, m]) => m)]);
  const images = new Map();
  await Promise.all([...needed].map(async (m) => {
    const r = await fetchFn(`${dir}/${m.png}`);
    if (!r.ok) throw new Error(`arena104/${m.png}: ${r.status}`);
    images.set(m, await decodePng(new Uint8Array(await r.arrayBuffer()), m.png));
  }));
  const cache = new Map();
  const shapeOf = (m, ink) => {
    const key = `${m.lib},${m.num},${ink === INK_MATTE}`;
    if (!cache.has(key)) {
      const matte = ink === INK_MATTE ? matteOf(images.get(m), m.depth === 32 && m.useAlpha) : null;
      cache.set(key, memberShape(matte, m.width, m.height, m.reg));
    }
    return cache.get(key);
  };
  const placements = {};
  for (const [n, { s, m }] of sprites) placements[n] = { shape: shapeOf(m, s.ink), loc: s.loc, size: s.size, stretch: s.stretch };
  const weapons = {};
  for (const [name, m] of named) weapons[name] = shapeOf(m, INK_MATTE);
  return { placements, weapons };
}

/** A fresh set of map sprites from a loaded map (each match frame starts from the score). */
export function makeSprites(map) {
  const at = (n) => new MapSprite(map.placements[n].shape, map.placements[n]);
  return {
    firepit: at(SPRITES.firepit),
    pit: at(SPRITES.pit),
    robots: { 10: at(SPRITES.robot1), 20: at(SPRITES.robot2) },
    walls: SPRITES.walls.map(at),
    fences: SPRITES.fences.map(at),
    weaponShape: (name) => map.weapons[name] ?? null,
  };
}

/**
 * A stand-in map for tests without the game's files: open floor inside a wall ring
 * with the real arena's open edges,
 * the pit and firepit as solid rects where the score puts them, robots as solid rects
 * of the robot member's size. Not the real arena: only for checking the rules.
 */
export function syntheticArenaMap() {
  const solid = (w, h, reg) => memberShape(null, w, h, reg);
  const ring = (side) => {
    // 488x487 like the real maps, stretched over the same rect; a 12-pixel wall on one side.
    const width = 488;
    const height = 487;
    const bits = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Open edges where the real arena has them: two on the left, one on the right.
        const gapLeft = (y > 44 && y < 175) || (y > 244 && y < 344);
        const gapRight = y > 244 && y < 344;
        const wall = { 0: x < 12 && !gapLeft, 1: x >= width - 12 && !gapRight, 2: y < 12, 3: y >= height - 12 }[side];
        bits[y * width + x] = wall ? 1 : 0;
      }
    }
    return memberShape({ width, height, bits }, width, height, [0, 0]);
  };
  const wallPlace = (side) => ({ shape: ring(side), loc: [822, -180], size: [760, 758], stretch: true });
  const placements = {
    [SPRITES.firepit]: { shape: solid(78, 72, [39, 36]), loc: [960, 439], size: [55, 56], stretch: false },
    [SPRITES.pit]: { shape: solid(29, 29, [14, 14]), loc: [1200, 91], size: [44, 92], stretch: true },
    [SPRITES.robot1]: { shape: solid(33, 26, [17, 13]), loc: [1131, 203], size: [46, 29], stretch: false },
    [SPRITES.robot2]: { shape: solid(33, 26, [17, 13]), loc: [1315, 228], size: [46, 29], stretch: false },
    15: wallPlace(0),
    16: wallPlace(1),
    17: wallPlace(2),
    18: wallPlace(3),
    25: { shape: solid(21, 130, [2, 63]), loc: [1390, 381], size: [1, 169], stretch: true },
    26: { shape: solid(21, 130, [2, 63]), loc: [1382, 381], size: [1, 169], stretch: true },
  };
  const weapons = {
    "v11 f": solid(8, 13, [4, 31]),
    "v11 b": solid(8, 13, [4, -16]),
    "v12 f": solid(16, 14, [8, 32]),
    "v12 b": solid(16, 14, [8, -16]),
    v1: solid(6, 6, [3, 3]),
    mine: solid(6, 6, [3, 3]),
    nail: solid(6, 6, [3, 3]),
    charge: solid(6, 6, [3, 3]),
    disc: solid(6, 6, [3, 3]),
    smash: solid(6, 6, [3, 3]),
    lim: solid(46, 43, [23, 21]),
    oil: solid(64, 64, [32, 32]),
    throwfire: solid(18, 18, [9, 9]),
    laser: solid(50, 50, [25, 25]),
    spear: solid(6, 26, [3, 26]),
    pit: solid(29, 29, [14, 14]),
    mini: solid(11, 6, [5, 3]),
    "v17 f": solid(15, 2, [7, 1]),
    "v6 f": solid(28, 7, [14, 22]),
    "v6 b": solid(28, 7, [14, -14]),
    "v24 f": solid(21, 24, [10, 24]),
    "v24 b": solid(21, 24, [10, 0]),
    robclaw: solid(66, 30, [17, 15]),
    rob1: solid(33, 26, [17, 13]),
  };
  return { placements, weapons, synthetic: true };
}
