// The bot's driver: which keys to hold each frame. It sees both robots as the bot's
// own arena simulation does (sim.mjs), the walls, the pit, the roof's open edges and
// the firepit (a grid made once from the map), and plays like this:
//
//   - approach and aim the front dagger at where the opponent will be (a lead on its
//     velocity), ram it;
//   - after a hit or a bump, back off for the 400 ms the hit clock needs, then again;
//   - when the opponent is near the pit, an open edge or the firepit, come at it from
//     the far side, so the ram pushes it in;
//   - ration the battery: below a quarter, thrust only when lined up;
//   - never drive itself in: every choice is played forward a few frames (the robot
//     behavior's own driving equations) and one that ends in the pit, off the roof or in
//     the fire, or runs over what the opponent dropped (mines, nails, charges, glue and
//     oil), is swapped for the safest alternative;
//   - keep out of the line of the opponent's loaded guns (flame thrower, laser, mini-gun,
//     spears, discs): come at it from the side; run from its kamikaze's countdown;
//   - scrambled by an EMP, press the keys that undo the swap;
//   - a drill, saw or rolling pin (its own robot's, server/bots/tiers.mjs): hold its key while the
//     opponent is near, so it is spun up at contact;
//   - a laser (premium bots): a press when the opponent is in its reach, in line and
//     no wall between; a mini-gun at the front: held while the opponent is in line,
//     aiming closer while a gun is ready, and with it keep out of the opponent's reach
//     instead of ramming;
//   - a front spear gun: a spear when the opponent (led for the spear's flight) is in
//     line, the last one kept so the gun still rams; razor discs at the front: thrown
//     from close by and in line, kept at a distance while it has them; a flame thrower:
//     a flame with the opponent close ahead; an armour regenerator: on when hurt.
//
// It's beatable on purpose: it reacts to where the opponent was a few frames ago, its
// aim wanders, and now and then it hesitates. One number sets all of that: `level`,
// 0 (easy) to 1 (hard): its tier's (server/bots/tiers.mjs), or BOT_LEVEL.

import { coversPoint } from "./geometry.mjs";
import { toMap, toWorld } from "./sim.mjs";
import { SHOT_CLASSES } from "./weapons.mjs";

const rad = (deg) => (deg * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

// The hazard grid, in stage pixels on the hidden map.
const CELL = 4;
const X0 = 780;
const Y0 = -240;
const COLS = 214;
const ROWS = 224;
export const WALL = 1;
export const VOID = 2;
export const PIT = 4;
export const FIRE = 8;
const ROBOT_REACH = 21; // half the robot sprite's diagonal (33x26): a robot this close to the pit can touch it

const grids = new WeakMap();

/** The hazard grid of a map (made once per loaded map). */
export function hazardGrid(sprites, mapKey = sprites) {
  if (grids.has(mapKey)) return grids.get(mapKey);
  const cells = new Uint8Array(COLS * ROWS);
  const pitPixels = [];
  const pr = sprites.pit.placed();
  for (let y = pr.bounds[1]; y < pr.bounds[3]; y++) {
    for (let x = pr.bounds[0]; x < pr.bounds[2]; x++) if (coversPoint(sprites.pit, x + 0.5, y + 0.5)) pitPixels.push([x + 0.5, y + 0.5]);
  }
  const fire = sprites.firepit;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const x = X0 + c * CELL + CELL / 2;
      const y = Y0 + r * CELL + CELL / 2;
      let v = 0;
      if (x < 820 || x > 1580 || y < -200 || y > 600) v |= VOID;
      else if ([...sprites.walls, ...sprites.fences].some((m) => coversPoint(m, x, y))) v |= WALL;
      if (Math.abs(x - fire.locH) + Math.abs(y - fire.locV) < 44) v |= FIRE;
      if (x > pr.bounds[0] - ROBOT_REACH && x < pr.bounds[2] + ROBOT_REACH && y > pr.bounds[1] - ROBOT_REACH && y < pr.bounds[3] + ROBOT_REACH) {
        if (pitPixels.some(([px, py]) => (px - x) ** 2 + (py - y) ** 2 < ROBOT_REACH ** 2)) v |= PIT;
      }
      cells[r * COLS + c] = v;
    }
  }
  const grid = {
    at(h, v) {
      const c = Math.floor((h - X0) / CELL);
      const r = Math.floor((v - Y0) / CELL);
      if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return VOID;
      return cells[r * COLS + c];
    },
    pit: [(pr.bounds[0] + pr.bounds[2]) / 2, (pr.bounds[1] + pr.bounds[3]) / 2],
    fire: [fire.locH, fire.locV],
    // The roof's open edges: floor cells next to the void with no wall between.
    gaps: [],
  };
  for (let r = 1; r < ROWS - 1; r++) {
    for (let c = 1; c < COLS - 1; c++) {
      if (cells[r * COLS + c] !== 0) continue;
      const x = X0 + c * CELL + CELL / 2;
      const y = Y0 + r * CELL + CELL / 2;
      if ((x < 832 && cells[r * COLS + c - 1] & VOID) || (x > 1568 && cells[r * COLS + c + 1] & VOID)) grid.gaps.push([x, y]);
    }
  }
  // For finding a way round the walls: walls grown by the robot's half width, and every
  // cell the robot must not enter.
  const blocked = new Uint8Array(COLS * ROWS);
  const grow = 3;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const v = cells[r * COLS + c];
      if (v & (VOID | PIT | FIRE)) blocked[r * COLS + c] = 1;
      if (!(v & WALL)) continue;
      for (let rr = Math.max(0, r - grow); rr <= Math.min(ROWS - 1, r + grow); rr++) {
        for (let cc = Math.max(0, c - grow); cc <= Math.min(COLS - 1, c + grow); cc++) blocked[rr * COLS + cc] = 1;
      }
    }
  }
  grid.blocked = blocked;
  grids.set(mapKey, grid);
  return grid;
}

const cellOf = (h, v) => [Math.floor((h - X0) / CELL), Math.floor((v - Y0) / CELL)];
const centre = (c, r) => [X0 + c * CELL + CELL / 2, Y0 + r * CELL + CELL / 2];
const inside = (c, r) => c >= 0 && r >= 0 && c < COLS && r < ROWS;

/** Whether the straight line between two map points stays clear of grown walls and hazards. */
export function clearLine(grid, h0, v0, h1, v1) {
  const n = Math.ceil(Math.hypot(h1 - h0, v1 - v0) / 2);
  for (let i = 1; i < n; i++) {
    const [c, r] = cellOf(h0 + ((h1 - h0) * i) / n, v0 + ((v1 - v0) * i) / n);
    if (!inside(c, r) || grid.blocked[r * COLS + c]) return false;
  }
  return true;
}

/** Steps to a map point from every cell (8 neighbours), round grown walls and hazards; -1 unreachable. */
export function distanceField(grid, h, v) {
  const dist = new Int32Array(COLS * ROWS).fill(-1);
  let [c0, r0] = cellOf(h, v);
  // A goal against a wall: start from the nearest open cell.
  if (!inside(c0, r0) || grid.blocked[r0 * COLS + c0]) {
    let best = null;
    for (let d = 1; d < 12 && !best; d++) {
      for (let r = r0 - d; r <= r0 + d && !best; r++) {
        for (let c = c0 - d; c <= c0 + d; c++) {
          if (inside(c, r) && !grid.blocked[r * COLS + c]) {
            best = [c, r];
            break;
          }
        }
      }
    }
    if (!best) return dist;
    [c0, r0] = best;
  }
  const queue = new Int32Array(COLS * ROWS);
  let head = 0;
  let tail = 0;
  dist[r0 * COLS + c0] = 0;
  queue[tail++] = r0 * COLS + c0;
  while (head < tail) {
    const i = queue[head++];
    const c = i % COLS;
    const r = (i - c) / COLS;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const cc = c + dc;
        const rr = r + dr;
        if ((!dr && !dc) || !inside(cc, rr)) continue;
        const j = rr * COLS + cc;
        if (dist[j] >= 0 || grid.blocked[j]) continue;
        dist[j] = dist[i] + 1;
        queue[tail++] = j;
      }
    }
  }
  return dist;
}

/** The farthest point down the distance field (up to `steps` cells) still in a straight, clear line from (h, v). */
export function waypoint(grid, dist, h, v, steps = 20) {
  let [c, r] = cellOf(h, v);
  if (!inside(c, r)) return null;
  // Off the field (in a grown wall): the nearest cell on it.
  if (dist[r * COLS + c] < 0) {
    let best = null;
    for (let d = 1; d < 8 && !best; d++) {
      for (let rr = r - d; rr <= r + d; rr++) {
        for (let cc = c - d; cc <= c + d; cc++) {
          if (inside(cc, rr) && dist[rr * COLS + cc] >= 0 && (!best || dist[rr * COLS + cc] < dist[best[1] * COLS + best[0]])) best = [cc, rr];
        }
      }
    }
    if (!best) return null;
    return centre(...best);
  }
  let point = centre(c, r);
  for (let k = 0; k < steps; k++) {
    let next = null;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const cc = c + dc;
        const rr = r + dr;
        if (!inside(cc, rr)) continue;
        const d = dist[rr * COLS + cc];
        if (d >= 0 && d < dist[r * COLS + c] && (!next || d < dist[next[1] * COLS + next[0]])) next = [cc, rr];
      }
    }
    if (!next) break;
    [c, r] = next;
    const p = centre(c, r);
    if (!clearLine(grid, h, v, ...p)) break;
    point = p;
  }
  return point;
}

/**
 * The robot's next `frames` positions (map pixels) holding `keymap`, by handleMove's
 * equations without walls; stops at a wall (it bounces there, which is safe). Returns
 * the worst hazard met and when.
 */
export function rollout(robot, keymap, grid, frames, dt = 2, floorCost = null) {
  let { x, y, dx, dy, angle, speed, dangle, torque } = robot;
  const { turnRadius: tr, slip, friction, acceleration: acc } = robot;
  const keysOn = robot.energy > 0 && robot.state !== "battery";
  let fire = 0;
  let floor = 0;
  for (let f = 1; f <= frames; f++) {
    x += dx;
    y += dy;
    if (keysOn && keymap[0] === "1") {
      dangle = Math.max(dangle - (tr * dt) / 6, -tr * dt);
      angle += dangle * (1 + Math.abs(speed) / 20);
      speed = 0.96 * (speed + 0.2);
    }
    if (keysOn && keymap[1] === "1") {
      dangle = Math.min(dangle + (tr * dt) / 6, tr * dt);
      angle += dangle * (1 + Math.abs(speed) / 20);
      speed = 0.96 * (speed + 0.2);
    }
    dangle *= 0.7;
    angle += torque;
    torque *= 0.94;
    if (keysOn && keymap[2] === "1") speed += acc * dt;
    if (keysOn && keymap[3] === "1") speed -= acc * dt;
    dx = slip * dx + (1 - slip) * speed * Math.cos(rad(angle));
    dy = slip * dy + (1 - slip) * speed * Math.sin(rad(angle));
    speed *= friction;
    const [h, v] = toMap(x, y);
    const cell = grid.at(h, v);
    if (cell & WALL) return { fatal: 0, fire, floor, x, y };
    if (cell & (VOID | PIT)) return { fatal: f, fire, floor, x, y };
    if (cell & FIRE) fire++;
    if (floorCost) floor += floorCost(h, v);
  }
  return { fatal: 0, fire, floor, x, y };
}

/**
 * What the opponent dropped that the robot should keep its wheels off, as [h, v, reach,
 * cost a frame]: armed mines, nails, charges, and glue and oil puddles (oil all but
 * stops a robot). From the bot's own simulation of the opponent's weapons.
 */
function floorHazards(arena) {
  const out = [];
  for (const [ch, c] of arena.channels) {
    if (ch < 100 || !c.sprite) continue;
    const { locH: h, locV: v } = c.sprite;
    // By class, not constructor.name: the page's build minifies class names.
    if (c instanceof SHOT_CLASSES.mine && (c.state === "tick" || c.state === "place")) out.push([h, v, 20, 60]);
    else if (c instanceof SHOT_CLASSES.charge && (c.state === "tick" || c.state === "slide")) out.push([h, v, 24, 25]);
    else if (c instanceof SHOT_CLASSES.nail && c.state === "idle") out.push([h, v, 18, 6]);
    else if (c instanceof SHOT_CLASSES.lim) out.push([h, v, 34, 8]);
    else if (c instanceof SHOT_CLASSES.oil) out.push([h, v, 42, 40]);
  }
  return out;
}

/**
 * The opponent's guns that are loaded, as [reach (px), half-width of the cone (degrees),
 * backward]: flame thrower, laser, mini-gun, spear gun, discs.
 */
function loadedGuns(arena, oppSp) {
  const out = [];
  const now = arena.now();
  for (const w of arena.weapons[oppSp] ?? []) {
    const back = w.robot.rd.wpnPos?.[w.robot.rd.vapen.indexOf(w.id)] === "b";
    if (w.id === "v2" && w.amLeft > 0 && now > w.lastfiretime + 400) out.push([140, 15, false]);
    else if (w.id === "v3" && w.state === "idle") out.push([175, 10, false]);
    else if (w.id === "v35" && w.amLeft > 0) out.push([600, w.pSPeed > 15 ? 12 : 6, back]);
    else if (w.id === "v24" && w.state === "idle" && w.amLeft > 0) out.push([600, 6, back]);
    else if (w.id === "v26" && w.amLeft > 0) out.push([600, 6, back]);
  }
  return out;
}

const SPINNERS = new Set(["v10", "v11", "v12"]);
// The spinner's key goes down this close (world units, 4 a map pixel) and up again beyond the second.
const SPIN_NEAR = 480;
const SPIN_FAR = 640;

// The laser's press: the opponent's centre this far off (map px; its beam, 5 degrees down,
// meets a robot from about 30 px to the roof at about 175) and this close to the heading.
const LASER_NEAR = 45;
const LASER_FAR = 165;
const LASER_CONE = 8;
const LASER_ENERGY = 20; // not below this much battery
// The mini-gun's ray runs level down the barrel to a wall: held with the opponent within the first
// cone and distance, let go outside the second. The distances are for the best level (see `reach`).
const GUN_CONE = [20, 40];
const GUN_FAR = [450, 520];
// The opponent's half width (map px): a shot at distance d is true within atan(this / d) of the line, plus a margin.
const TARGET_HALF = 18;
/** The angle (degrees) a shot at distance `d` (map px) may be off: its target's size there plus `margin`, never above `cone`. */
const aimTol = (d, cone, margin) => Math.min(cone, deg(Math.atan(TARGET_HALF / Math.max(d, 1))) + margin);
// A front gun keeps the opponent between these (map px): closes in beyond the first, backs off within the second;
// within the third a gunner closes in no faster than GUNNER_SPEED (world units a frame), so it doesn't overshoot.
// The first set is for a gunner out of rounds (the laser's reach), then the weapon's own.
const STANDOFF = [120, 70, 220];
const STANDOFF_GUN = [320, 130, 400];
const STANDOFF_DISC = [240, 100, 300];
const STANDOFF_SPEAR = [200, 80, 260];
const GUNNER_SPEED = 10;
// Spears and discs fly 10 map px a frame (40 world units): the aim leads the opponent by its flight.
const SHOT_SPEED = 40;
// A spear: the opponent this far off (map px) and this close to the led line; the gun keeps its last spear to ram with.
const SPEAR_RANGE = [35, 380];
const SPEAR_CONE = 4;
const SPEAR_KEEP = 1;
// A disc: thrown up to this far (map px) and in line, never with a wall close behind the opponent or ahead
// (a miss would come straight back at its thrower).
const DISC_FAR = 300;
const DISC_CONE = 5;
const DISC_WALL_BEHIND = 90;
const DISC_WALL_AHEAD = 60;
// A flame: 3 px a frame from 12 px ahead, steered by the thrower's heading for 2 s; pressed
// this close and in this cone, at least 700 ms apart (each side times its 500 ms itself).
const FLAME_FAR = 110;
const FLAME_CONE = 20;
const FLAME_GAP = 700;
// The regenerator: on below its full armour by this much, with this much battery.
const REGEN_BELOW = 15;
const REGEN_ENERGY = 30;

/** Whether a wall or fence lies on the straight line between two map points (rays pass the pit). */
function lineOfFire(grid, h0, v0, h1, v1) {
  const n = Math.ceil(Math.hypot(h1 - h0, v1 - v0) / 2);
  for (let i = 1; i < n; i++) if (grid.at(h0 + ((h1 - h0) * i) / n, v0 + ((v1 - v0) * i) / n) & WALL) return false;
  return true;
}

/** The distance (map px, to `max`) along an angle from a map point to the first wall; `max` if none. */
function wallDist(grid, h, v, angle, max) {
  const [c, n] = [Math.cos(rad(angle)), Math.sin(rad(angle))];
  for (let r = 4; r < max; r += 4) if (grid.at(h + c * r, v + n * r) & WALL) return r;
  return max;
}

/** The weapon keys (keymap 5-7) a robot's weapons answer to: by place, the cameras taking none (Arena initWeapons). */
function weaponKeys(rd) {
  const keys = {};
  (rd?.vapen ?? []).filter((v) => v !== "v37" && v !== "v23").slice(0, 3).forEach((v, i) => (keys[v] = i));
  return keys;
}

const CANDIDATES = ["00100000", "10100000", "01100000", "10000000", "01000000", "00010000", "10010000", "01010000", "00000000"];

export class BotDriver {
  constructor({ level = 0.5, rnd = Math.random } = {}) {
    this.level = Math.max(0, Math.min(1, level));
    this.rnd = rnd;
    const L = this.level;
    this.reactFrames = Math.round(7 - 5 * L);
    this.aimNoise = 22 - 18 * L;
    this.lead = 0.35 + 0.65 * L;
    this.every = L >= 0.7 ? 1 : 2;
    // The firing ranges shrink a little at the lower levels.
    this.reach = 0.7 + 0.3 * L;
    this.hesitateChance = (1 - L) * 0.006;
    this.pushTactic = L >= 0.25;
    this.reset();
  }

  reset() {
    this.seen = [];
    this.keymap = "00000000";
    this.turning = 0;
    this.backOff = 0;
    this.hesitate = 0;
    this.noise = 0;
    this.noiseFrames = 0;
    this.frame = 0;
    this.mode = "engage";
    this.spinning = false;
    this.gunHeld = false;
    this.laserAt = -Infinity;
    this.spearAt = -Infinity;
    this.discAt = -Infinity;
    this.aiming = false;
    this.aimLead = 0;
    this.gunner = false;
    this.standoff = STANDOFF;
    this.field = null;
    this.fieldFrame = 0;
    this.fieldGoal = [0, 0];
    this.pathGrid = null;
    this.pathKey = "";
  }

  /** A hit or bump just happened: back off while the shared hit clock runs (400 ms). */
  onContact() {
    this.backOff = 8;
  }

  /** The keys to hold this frame. */
  decide(arena) {
    this.frame++;
    const me = arena.me;
    const opp = arena.opponent;
    this.seen.push({ x: opp.x, y: opp.y, dx: opp.dx, dy: opp.dy, angle: opp.angle, state: opp.state, energy: opp.energy });
    if (this.seen.length > 16) this.seen.shift();
    if (!["move", "slow", "scrambled"].includes(me.state) || me.energy <= 0) return (this.keymap = "00000000");
    if (this.frame % this.every !== 0) return this.keymap;
    // Weapon keys 1-3 (keymap 5-7) fire the weapons by place (s003 keyEvent).
    const keys = weaponKeys(me.rd);
    const spinKey = Object.entries(keys).find(([v]) => SPINNERS.has(v))?.[1] ?? -1;
    const grid = hazardGrid(arena.sprites, arena.mapKey);
    this.updatePathGrid(grid, arena);
    const view = this.seen[Math.max(0, this.seen.length - 1 - this.reactFrames)];
    if (--this.noiseFrames <= 0) {
      this.noise = (this.rnd() * 2 - 1) * this.aimNoise;
      this.noiseFrames = 15 + Math.floor(this.rnd() * 20);
    }
    if (this.hesitate > 0) this.hesitate--;
    else if (this.rnd() < this.hesitateChance) this.hesitate = 4 + Math.floor(this.rnd() * 8);
    const sight = this.sight(me, view, grid, arena);
    let want = this.hesitate > 0 ? "00000000" : this.intent(me, view, grid, arena);
    want = this.safe(me, want, grid, arena);
    const press = (key) => (want = `${want.slice(0, 4 + key)}1${want.slice(5 + key)}`);
    if (spinKey >= 0) {
      // Held through hesitating, backing off and the safety swap: a release costs the spin-up.
      const dist = Math.hypot(opp.x - me.x, opp.y - me.y);
      this.spinning = dist < (this.spinning ? SPIN_FAR : SPIN_NEAR);
      if (this.spinning) press(spinKey);
    }
    if (sight.gun) {
      // Held through hesitating too: it fires every third frame once spun up (34 frames).
      const k = this.gunHeld ? 1 : 0;
      this.gunHeld = sight.clear && sight.d < GUN_FAR[k] * this.reach && sight.off < aimTol(sight.d, GUN_CONE[k], k ? 8 : 3);
      if (this.gunHeld) press(keys.v35);
    }
    // The laser fires as its key goes down (then 1.5 s to the next): a press is a frame down.
    if (sight.laser && this.frame - this.laserAt > 30 && this.hesitate === 0 && sight.clear && sight.d > LASER_NEAR && sight.d < LASER_FAR && sight.off < LASER_CONE && me.energy > LASER_ENERGY) {
      press(keys.v3);
      this.laserAt = this.frame;
    }
    // Spears and discs: one a press (a frame down), at the opponent led for their flight.
    if (sight.spear && this.frame - this.spearAt > 6 && this.hesitate === 0 && sight.clear && sight.d > SPEAR_RANGE[0] && sight.d < SPEAR_RANGE[1] * this.reach && sight.offLead < aimTol(sight.d, SPEAR_CONE, 1)) {
      press(keys.v24);
      this.spearAt = this.frame;
    }
    if (sight.disc && this.frame - this.discAt > 3 && this.hesitate === 0 && sight.clear && sight.d < DISC_FAR * this.reach && sight.offLead < aimTol(sight.d, DISC_CONE, 1) && sight.discSafe) {
      press(keys.v26);
      this.discAt = this.frame;
    }
    // A flame as the key goes down; its own simulation's clock says when the next is ready.
    if (sight.flame && this.hesitate === 0 && sight.clear && sight.d < FLAME_FAR && sight.off < FLAME_CONE) press(keys.v2);
    // The regenerator: a press turns it on (another would turn it off); it stops when full.
    if (sight.regen) press(keys.v22);
    this.keymap = want;
    // Scrambled (EMP): left and right, up and down swap on the way in; swapping first undoes it.
    if (me.state === "scrambled") return `${want[1]}${want[0]}${want[3]}${want[2]}${want.slice(4)}`;
    return want;
  }

  /**
   * The opponent (as the driver sees it) from this robot's guns: how far (map px) and how
   * far off the heading, whether a wall is between, and which guns are ready: a front
   * mini-gun with rounds left, a laser not firing. Sets `aiming` (the guns' aim is closer)
   * and `gunner` (a front mini-gun: keep at a distance).
   */
  sight(me, opp, grid, arena) {
    const out = { d: Math.hypot(opp.x - me.x, opp.y - me.y) / 4, off: Math.abs(wrap180(deg(Math.atan2(opp.y - me.y, opp.x - me.x)) - me.angle)) };
    const [mh, mv] = toMap(me.x, me.y);
    const [oh, ov] = toMap(opp.x, opp.y);
    out.clear = lineOfFire(grid, mh, mv, oh, ov);
    this.gunner = false;
    this.standoff = STANDOFF;
    const front = (id) => me.rd.wpnPos?.[me.rd.vapen.indexOf(id)] === "f";
    const now = arena?.now?.();
    for (const w of arena?.weapons?.[me.sp] ?? []) {
      // A front mini-gun keeps it a gunner when the rounds are gone too: the laser's reach takes in the standoff.
      if (w.id === "v35" && front("v35")) {
        [this.gunner, out.gun] = [true, w.amLeft > 0];
        if (out.gun) this.standoff = STANDOFF_GUN;
      }
      if (w.id === "v3" && w.state === "idle" && me.state !== "battery") out.laser = true;
      if (w.id === "v24" && front("v24") && w.state === "idle" && w.amLeft > SPEAR_KEEP) {
        out.spear = true;
        if (!this.gunner) [this.gunner, this.standoff] = [true, STANDOFF_SPEAR];
      }
      // Discs at the front: a gunner while it has them, a rammer after.
      if (w.id === "v26" && front("v26") && w.amLeft > 0) {
        [this.gunner, out.disc] = [true, true];
        if (this.standoff === STANDOFF) this.standoff = STANDOFF_DISC;
      }
      if (w.id === "v2" && w.amLeft > 0 && now > w.lastfiretime + FLAME_GAP) out.flame = true;
      if (w.id === "v22" && w.state === "armoff" && me.pansar < w.pArmour - REGEN_BELOW && me.energy > REGEN_ENERGY) out.regen = true;
    }
    // The laser hits harder than the gun: with both, close in to the laser's reach.
    if (out.laser && this.standoff === STANDOFF_GUN) this.standoff = STANDOFF;
    if (out.disc) {
      // A miss flies on to the wall behind the opponent and bounces back: not with that close, nor with a wall just ahead.
      const heading = me.angle;
      const ahead = wallDist(grid, mh, mv, heading, 400);
      out.discSafe = out.d < 130 || (ahead > DISC_WALL_AHEAD && ahead - out.d > DISC_WALL_BEHIND);
      // Unsafe from here: close in to where it's thrown whatever the walls.
      if (!out.discSafe && this.standoff === STANDOFF_DISC) this.standoff = STANDOFF;
    }
    // Spears and discs: off the line to where the opponent will be when one gets there.
    this.aimLead = out.spear || out.disc ? SHOT_SPEED : 0;
    if (this.aimLead) {
      const t = Math.hypot(opp.x - me.x, opp.y - me.y) / SHOT_SPEED;
      const [lx, ly] = [opp.x + (opp.dx ?? 0) * t, opp.y + (opp.dy ?? 0) * t];
      out.offLead = Math.abs(wrap180(deg(Math.atan2(ly - me.y, lx - me.x)) - me.angle));
    }
    this.aiming =
      out.clear &&
      ((out.gun && out.d < GUN_FAR[1] * this.reach) ||
        (out.laser && out.d < LASER_FAR + 20 && me.energy > LASER_ENERGY) ||
        (out.spear && out.d < SPEAR_RANGE[1] * this.reach + 20) ||
        (out.disc && out.d < DISC_FAR * this.reach + 40) ||
        (out.flame && out.d < FLAME_FAR + 20));
    return out;
  }

  /** What the behaviour wants, before the safety check. */
  intent(me, opp, grid, arena) {
    if (arena) {
      const flee = this.flee(me, arena, grid);
      if (flee) return flee;
    }
    if (this.backOff > 0) {
      this.backOff--;
      this.mode = "backoff";
      return this.backOff > 2 ? "00010000" : "00000000";
    }
    const dist = Math.hypot(opp.x - me.x, opp.y - me.y);
    // Lead: where the opponent will be when this robot gets there (about 18 units a frame
    // flat out); a gun's ray is there at once, a spear or disc after its flight.
    const t = this.aiming ? (this.aimLead ? dist / this.aimLead : 0) : Math.min(25, dist / Math.max(8, Math.abs(me.speed) + 6)) * this.lead;
    let tx = opp.x + opp.dx * t;
    let ty = opp.y + opp.dy * t;
    this.mode = "engage";
    if (this.pushTactic && !this.gunner) {
      const staging = this.pushPoint(me, opp, grid);
      if (staging) {
        [tx, ty] = staging;
        this.mode = "flank";
      }
    }
    // In the line of a loaded gun and not yet at it (40 px): come round to its side.
    if (arena && dist > 160 && !(this.aiming && this.gunner)) {
      const side = this.outOfLine(me, opp, arena);
      if (side) {
        [tx, ty] = side;
        this.mode = "dodge";
      }
    }
    // Round the walls: steer for a point down the way to the target when it's out of line.
    const [mh, mv] = toMap(me.x, me.y);
    const [th, tv] = toMap(tx, ty);
    const pg = this.pathGrid ?? grid;
    if (!clearLine(pg, mh, mv, th, tv)) {
      if (!this.field || this.frame - this.fieldFrame > 10 || Math.hypot(th - this.fieldGoal[0], tv - this.fieldGoal[1]) > 12) {
        this.field = distanceField(pg, th, tv);
        this.fieldFrame = this.frame;
        this.fieldGoal = [th, tv];
      }
      const wp = waypoint(pg, this.field, mh, mv);
      if (wp) {
        [tx, ty] = toWorld(...wp);
        this.mode = this.mode === "flank" ? "flank" : "path";
      }
    }
    const aim = this.aiming && this.mode === "engage";
    const heading = deg(Math.atan2(ty - me.y, tx - me.x)) + (this.mode === "engage" ? this.noise * Math.min(1, dist / 600) * (aim ? 0.5 : 1) : 0);
    const err = wrap180(heading - me.angle);
    const lowBattery = me.energy < 25;
    // Turn with hysteresis: start beyond 9 degrees, stop within 3 (the robot keeps turning a
    // little after); aiming a gun, beyond 4 and within 1.5.
    const [start, stop] = aim ? [4, 1.5] : [9, 3];
    if (this.turning === 0 && Math.abs(err) > start) this.turning = Math.sign(err);
    else if (this.turning !== 0 && (Math.abs(err) < stop || Math.sign(err) !== this.turning)) this.turning = 0;
    const lr = this.turning < 0 ? "10" : this.turning > 0 ? "01" : "00";
    let up = Math.abs(err) < 70;
    let back = false;
    if (this.gunner && this.mode === "engage") {
      // Out of the opponent's reach: closer only from beyond the standoff, backing off inside it.
      const [near, backOff, slow] = this.standoff.map((v, i) => (i < 2 && this.standoff !== STANDOFF ? v * this.reach : v));
      up = up && dist > 4 * near && (dist > 4 * slow || me.speed < GUNNER_SPEED);
      back = dist < 4 * backOff && Math.abs(err) < 90;
    }
    if (lowBattery) up = Math.abs(err) < 20 && (dist > 150 || me.energy > 10);
    if (this.mode === "flank" && Math.hypot(tx - me.x, ty - me.y) < 60) up = false;
    if (this.mode === "path") up = Math.abs(err) < 45;
    if (this.mode === "dodge") up = Math.abs(err) < 60;
    return `${lr}${up ? "1" : "0"}${back && !up ? "1" : "0"}0000`;
  }

  /**
   * The grid the way round is found on: the map's, plus what the opponent dropped (mines,
   * charges, puddles) grown by the robot's reach; made again when that changes.
   */
  updatePathGrid(grid, arena) {
    const dropped = floorHazards(arena).filter(([, , , cost]) => cost >= 8);
    const key = dropped.map((d) => d.join(",")).join(";");
    if (key === this.pathKey) return;
    this.pathKey = key;
    this.field = null;
    if (!dropped.length) {
      this.pathGrid = null;
      return;
    }
    const blocked = grid.blocked.slice();
    for (const [h, v, reach] of dropped) {
      const [c0, r0] = cellOf(h - reach, v - reach);
      const [c1, r1] = cellOf(h + reach, v + reach);
      for (let r = Math.max(0, r0); r <= Math.min(ROWS - 1, r1); r++) for (let c = Math.max(0, c0); c <= Math.min(COLS - 1, c1); c++) blocked[r * COLS + c] = 1;
    }
    this.pathGrid = { ...grid, blocked };
  }

  /** The opponent's kamikaze counting down: keys to drive straight away from it. */
  flee(me, arena, grid) {
    const opp = arena.opponent;
    const bomb = (arena.weapons[opp.sp] ?? []).find((w) => w.id === "v21" && ["initcountdown", "c3", "c2", "c1"].includes(w.state));
    if (!bomb) return null;
    this.mode = "flee";
    const away = deg(Math.atan2(me.y - opp.y, me.x - opp.x));
    const [mh, mv] = toMap(me.x, me.y);
    // Away, or along the wall it's against.
    let heading = away;
    for (const turn of [0, 30, -30, 60, -60, 90, -90]) {
      const a = rad(away + turn);
      if (clearLine(grid, mh, mv, mh + 60 * Math.cos(a), mv + 60 * Math.sin(a))) {
        heading = away + turn;
        break;
      }
    }
    const err = wrap180(heading - me.angle);
    // Reversing gets there sooner when it's behind.
    if (Math.abs(err) > 120) {
      const back = wrap180(heading + 180 - me.angle);
      return `${back < -8 ? "1" : "0"}${back > 8 ? "1" : "0"}010000`;
    }
    return `${err < -8 ? "1" : "0"}${err > 8 ? "1" : "0"}${Math.abs(err) < 60 ? "1" : "0"}00000`;
  }

  /** In a loaded gun's line (`opp` as the bot last saw it): a point off to the side of the opponent to come at it from; null when out of line. */
  outOfLine(me, opp, arena) {
    const guns = loadedGuns(arena, arena.opponent.sp);
    if (!guns.length) return null;
    const bearing = deg(Math.atan2(me.y - opp.y, me.x - opp.x));
    const d = Math.hypot(me.x - opp.x, me.y - opp.y) / 4;
    const exposed = guns.some(([reach, cone, back]) => d < reach && Math.abs(wrap180(bearing - opp.angle - (back ? 180 : 0))) < cone + 8);
    if (!exposed) return null;
    // 90 degrees round from its heading, on the side the bot is already on, about 120 px out.
    const sideSign = wrap180(bearing - opp.angle) >= 0 ? 1 : -1;
    const a = rad(opp.angle + sideSign * 90);
    return [opp.x + 480 * Math.cos(a), opp.y + 480 * Math.sin(a)];
  }

  /**
   * The opponent near a hazard: a point beyond it on the far side, so that ramming from
   * there pushes it in; null when this robot is already behind it (then just ram).
   */
  pushPoint(me, opp, grid) {
    const [oh, ov] = toMap(opp.x, opp.y);
    let best = null;
    const consider = (h, v, reach) => {
      const d = Math.hypot(h - oh, v - ov);
      if (d < reach && (!best || d < best.d)) best = { h, v, d };
    };
    consider(...grid.pit, 70);
    for (const [h, v] of grid.gaps) consider(h, v, 45);
    consider(...grid.fire, 50);
    if (!best || best.d < 1) return null;
    const ux = (best.h - oh) / best.d;
    const uy = (best.v - ov) / best.d;
    const [mh, mv] = toMap(me.x, me.y);
    const bx = mh - oh;
    const by = mv - ov;
    const behind = -(bx * ux + by * uy) / Math.max(1, Math.hypot(bx, by));
    if (behind > 0.75) return null;
    const sh = oh - ux * 40;
    const sv = ov - uy * 40;
    if (grid.at(sh, sv) & (WALL | VOID | PIT | FIRE)) return null;
    return toWorld(sh, sv);
  }

  /** The wanted keys if they keep the robot out of the pit, off the edge and out of the fire for a few frames; else the safest. */
  safe(me, want, grid, arena) {
    const horizon = 14;
    const dropped = arena ? floorHazards(arena) : [];
    const floorCost = dropped.length
      ? (h, v) => {
          let c = 0;
          for (const [x, y, reach, cost] of dropped) if (Math.abs(h - x) < reach && Math.abs(v - y) < reach) c += cost;
          return c;
        }
      : null;
    const score = (keys) => {
      const r = rollout(me, keys, grid, horizon, 2, floorCost);
      return r.fatal ? 1000 + (horizon - r.fatal) * 50 : r.fire * 20 + r.floor;
    };
    const wanted = score(want);
    if (wanted === 0) return want;
    let best = want;
    let bestScore = wanted;
    for (const keys of CANDIDATES) {
      const s = score(keys) + (keys.slice(0, 4) === this.keymap.slice(0, 4) ? 0 : 1);
      if (s < bestScore) {
        best = keys;
        bestScore = s;
      }
    }
    this.mode = "avoid";
    return best;
  }
}
