// The bot's arena: both robots driven as arena104's "robot behavior" (s003) drives
// them, the contact weapons (behaviors 35-39; the rest are in weapons.mjs), and the
// frame script's robot-on-robot collision and pit checks (s002 checkCollision) and its
// sprite pool (createSprite, removeSprite, RecycleSprites), on the hidden 2D map
// (geometry.mjs). One step() is one frame of the 20 fps match frame: every channel's
// prepareFrame in order (robot 10, its weapons 12-14, robot 20, its weapons 22-24, then
// the shots, mines and puddles in the pool, POOL); the frame script's part is the match's
// (match.mjs), which calls checkCollision() and recycle() where the original does.
//
// As in every client, the local robot (robotNumber 1, the bot's own) takes damage,
// runs its battery down, tips into the pit and declares its own loss; the remote one
// (robotNumber 2, the human's) is driven by its keys and pulled toward the positions
// its "!" messages report (receivedEvent), and its damage comes from those messages.
//
// Names follow the Lingo (handleMove, MakeLoser, keyEvent...); where this differs from
// the original it says so.

import { MapSprite, intersects, makeSprites } from "./geometry.mjs";
import { PARTS, WHEELS, mountedAt } from "./parts.mjs";
import { LPoint } from "./smus.mjs";
import { Part, Passive, RANGED_CLASSES, SHOT_CLASSES } from "./weapons.mjs";

const rad = (deg) => (deg * Math.PI) / 180;
/** Lingo's random(n): 1..n. */
export const lingoRandom = (n, rnd = Math.random) => 1 + Math.floor(rnd() * n);

export const START = {
  10: { x: 1200, y: 1200, angle: 270 },
  20: { x: -1200, y: -1200, angle: 90 },
};

/** A world position on the hidden map (s006 VectorToPoint). */
export const toMap = (x, y) => [1200 + 0.25 * x, 200 + 0.25 * y];
/** A map point in world units (s006 PointToVector). */
export const toWorld = (h, v) => [4 * (h - 1200), 4 * (v - 200)];

/** s006 FindLineIntersection. */
function findLineIntersection(ax, ay, bx, by, cx, cy, dx, dy) {
  const d = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (d === 0) return 0;
  return ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / d;
}

/** s013 calculateMaxSpeed. */
function calculateMaxSpeed(vikt, motor) {
  const k = { ma1: 1.5, ma2: 1.0, ma3: 0.5, mb1: 0.25, mb2: 0.2, mb3: 0.1 }[motor] ?? 0;
  return Math.min(1, Math.max(0, 1.0 - (k * vikt) / 150.0));
}

/** calculateUsedWeight2: every installed part's weight (not wpnPos), plus the armour / 1.5. */
export function usedWeight(rd, pansar) {
  let w = 0;
  for (const [key, list] of Object.entries(rd)) {
    if (key === "wpnPos") continue;
    for (const part of list) w += PARTS[part]?.vikt ?? 0;
  }
  return w + pansar / 1.5;
}

export class RobotSim {
  /**
   * `sp`: 10 (player 1, the host) or 20; `local`: the bot's own robot (robotNumber 1).
   * `rd`: { ram, torn, hjul, motor, batteri, vapen, wpnPos, special, ammunition } as part
   * ids; `pansar`: its armour.
   */
  constructor(arena, sp, { rd, pansar, local }) {
    this.arena = arena;
    this.sp = sp;
    this.sp2 = sp === 10 ? 20 : 10;
    this.robotNumber = local ? 1 : 2;
    this.empOn = false; // an EMP this side applied and hasn't ended (noemp)
    this.rd = rd;
    this.startPansar = pansar;
    this.state = "init";
    this.grav = 0.5;
    this.speed = 0;
    this.bomb = 0;
    this.keyQueue = [];
  }

  get sprite() {
    return this.arena.sprites.robots[this.sp];
  }
  get other() {
    return this.arena.robots[this.sp2];
  }

  InitRobot() {
    const a = this.arena;
    a.sendAllSprites("stopshoot");
    const start = START[this.sp];
    Object.assign(this, { x: start.x, y: start.y, z: -530, dx: 0, dy: 0, dz: 0, speed: 0, krockNum: 0, fart: 0, angle: start.angle, anglex: 0, anglez: 0 });
    a.dt = 2.0;
    this.acceleration = 0.6;
    const wheel = WHEELS[this.rd.hjul?.[0]];
    // No wheel behavior on sp + 1: its slip and turnRadius are VOID, which count as 0.
    this.slip = wheel?.slip ?? 0;
    this.wheelSlip = this.slip;
    this.turnRadius = wheel?.turnRadius ?? 0;
    this.friction = 0.95;
    this.dangle = 0;
    this.torque = 0;
    this.counter = 0;
    this.pFireTime = a.now();
    this.pFire = 0;
    this.keymap = "00000000";
    this.lastKeymap = this.keymap;
    this.energy = 100.0;
    this.pansar = this.startPansar;
    this.vikt = usedWeight(this.rd, this.startPansar);
    const kw = calculateMaxSpeed(this.vikt, this.rd.motor?.[0]);
    this.friction = (0.935 + 0.09 * kw) * this.friction;
    let battpart = 0;
    for (const b of this.rd.batteri ?? []) battpart += { b1: 2.0, b2: 4.0, b3: 8.0 }[b] ?? 0;
    this.battkonst = 5.0 / battpart;
    this.battkonst *= { r1: 0.7, r2: 1.2, r3: 1.7 }[this.rd.ram?.[0]] ?? 1;
    this.motorkonst = 0.001 * (PARTS[this.rd.motor?.[0]]?.kwh ?? 0);
    this.keyQueue = [];
    this.state = "move";
  }

  spendEnergy(amount) {
    this.energy -= amount * this.battkonst;
    if (this.energy < 0) {
      if (this.robotNumber === 1) {
        this.energy = 0;
        this.state = "battery";
        // arenaFixes.batteryTie (the port's default): this robot counts once per round, bit 1.
        if (this.arena.gBatt & 1) return;
        this.arena.gBatt |= 1;
        this.arena.send("nobatt", { checksum: lingoRandom(10000, this.arena.rnd) });
      } else {
        this.energy = lingoRandom(4, this.arena.rnd);
      }
    }
  }

  damage(amount, how) {
    // The other side's arena applies its own robot's damage; this is only what it should come to.
    if (this.robotNumber !== 1) return this.arena.events.remoteDamage?.(this, amount, how);
    if (this.arena.gShield === 1) amount *= 0.8;
    this.pansar -= amount;
    if (this.pansar <= 0) this.pansar = 0;
    if (how !== "kami" && this.bomb === 0) {
      if (this.pansar <= 0) {
        this.pansar = 0;
        this.MakeLoser();
        this.other.state = "over";
        this.arena.sendAllSprites("stopshoot");
      }
    } else {
      this.bomb = 1;
    }
    this.arena.events.damage?.(this, amount, how);
  }

  /** The frame script hands the local robot's keys over this way, delayed by half the ping. */
  keyPressed(map, tdelay) {
    if (["move", "slow", "fast", "hopp", "battery", "mini", "scrambled"].includes(this.state)) {
      if (this.state === "scrambled") map = this.scramble(map);
      this.keyQueue.push({ keymap: map, time: this.arena.now() + (Number(tdelay) || 0) });
    }
  }

  CheckKeyQueue() {
    if (this.keyQueue.length && this.arena.now() > this.keyQueue[0].time) this.keyEvent(this.keyQueue.shift().keymap);
  }

  keyEvent(map) {
    this.lastKeymap = this.keymap;
    // A scrambled copy swaps the opponent's keys as its owner did (arena s003 keyEvent, #112).
    if (this.robotNumber === 2 && this.state === "scrambled") map = this.scramble(map);
    this.keymap = map;
    if (this.state === "stunned") return;
    for (let place = 1; place <= 3; place++) {
      const c = 4 + place;
      if (this.keymap[c - 1] !== this.lastKeymap[c - 1]) this.arena.sendSprite(this.sp + 1 + place, "fire", this.keymap[c - 1] === "1");
    }
  }

  /** The robot's model in the 3D world: [5x, z, 5y] (UpdateRobot). */
  pos3() {
    return [this.x * 5, this.z, this.y * 5];
  }

  /** Thrown up by a blast at `from` (a 3D point): pushed away from it by amount / 20 while in the air. */
  hopp(from, amount) {
    this.grav = 3;
    this.dz = 25;
    const p = this.pos3();
    let r = [p[0] - from[0], p[1] - from[1], p[2] - from[2]];
    const len = Math.hypot(...r);
    r = len > 0 ? r.map((v) => v / len) : [0, 0, 0];
    this.rikt = r;
    this.hoppmove = Number(amount) / 20.0;
    this.z = -520;
  }

  /** Oil: 0.97 of the way to no grip; 0 gives the wheels' own back. */
  slippery(k) {
    this.slip = k + (1.0 - k) * this.wheelSlip;
  }

  rekyl(k) {
    this.dx -= k * Math.cos(rad(this.angle));
    this.dy -= k * Math.sin(rad(this.angle));
  }

  /** Caught by the other robot's claw: held `d` px off it, at the angle `a` it was caught at. */
  fasten(d, a) {
    if (this.state === "mini") this.arena.sendSprite(this.minisp, "leavemini");
    this.fastdist = d;
    this.fastangle = a - this.other.angle;
    this.fastangle2 = this.angle - a;
    this.state = "fast";
  }

  makeslow() {
    this.state = "slow";
  }

  handleFast() {
    const spr = this.sprite;
    const it = this.other.sprite;
    const beta = this.other.angle + this.fastangle;
    spr.locH = it.locH + this.fastdist * Math.cos(rad(beta));
    spr.locV = it.locV + this.fastdist * Math.sin(rad(beta));
    this.angle = beta + this.fastangle2;
    spr.rotation = this.angle;
    [this.x, this.y] = toWorld(spr.locH, spr.locV);
  }

  /** Both robots' places from the claw's owner (fastiklo, lossiklo). */
  setrob(pos, rot) {
    const [x, y, angle] = [Number(pos?.locH), Number(pos?.locV), Number(rot)];
    if (![x, y, angle].every(Number.isFinite)) return;
    Object.assign(this, { x, y, angle });
  }

  // An EMP, as the arena does it (s003 emp, empSync, noemp, empSyncClear;
  // docs/port-issues.md #112): the target's own side decides and tells the other
  // (empstate, empclear), whose copy of the robot follows; against a page that doesn't
  // say #empsync in its "ready" (arena.opEmpSync), each side applies it itself.

  /** #scr scrambles the keys, anything else stuns. Whether the state changed. */
  applyEmp(typ) {
    if (["fall", "stop", "over", "mini"].includes(this.state)) return false;
    this.state = typ === "scr" ? "scrambled" : "stunned";
    this.arena.sendAllSprites("stopshoot");
    return true;
  }

  emp(typ) {
    if (this.robotNumber === 2 && this.arena.opEmpSync) return;
    const tag = typ === "scr" ? "scr" : "dis";
    if (!this.applyEmp(tag)) return;
    this.empOn = true;
    if (this.robotNumber === 1 && this.arena.opEmpSync) this.arena.send("empstate", { typ: tag });
  }

  /** The opponent's side: its robot was scrambled or disabled; this copy follows. */
  empSync(typ) {
    this.applyEmp(typ);
  }

  /** The EMP's end: only its own state goes, and the opponent hears of it even when another state took its place. */
  noemp() {
    if (this.robotNumber === 2 && this.arena.opEmpSync) return;
    if (!this.empOn) return;
    this.empOn = false;
    if (this.state === "stunned" || this.state === "scrambled") this.state = "move";
    if (this.robotNumber === 1 && this.arena.opEmpSync) this.arena.send("empclear", {});
  }

  /** The opponent's side ended its robot's EMP; this copy follows. */
  empSyncClear() {
    if (this.state === "stunned" || this.state === "scrambled") this.state = "move";
  }

  /** Left and right, up and down swapped; no weapons. */
  scramble(map) {
    this.keymap = `${map[1]}${map[0]}${map[3]}${map[2]}0000`;
    return this.keymap;
  }

  startmini(sp) {
    this.state = "mini";
    this.minisp = sp;
  }

  stopmini() {
    if (!["fall", "stop", "over"].includes(this.state)) this.state = "move";
  }

  moveMini() {
    this.arena.sendSprite(this.minisp, "steermini", this.keymap.slice(0, 4), this.speed);
  }

  makenormal() {
    this.arena.dt = 2.0;
    if (!["fall", "stop", "over"].includes(this.state)) this.state = "move";
  }

  release() {
    if (!["fall", "stop", "over"].includes(this.state)) this.state = "move";
  }

  handleMove() {
    const a = this.arena;
    const dt = a.dt;
    const ht = 1;
    const spr = this.sprite;
    const s = a.sprites;
    let krock = 0;
    if (this.state !== "fall" && this.state !== "stop") {
      if (spr.locH < 820 || spr.locH > 1580 || spr.locV < -200 || spr.locV > 600) this.fall();
    }
    const bounce = (axis, sign, crash) => {
      krock = crash;
      if (axis === "x") this.dx = sign * 0.8 * Math.abs(this.dx);
      else this.dy = sign * 0.8 * Math.abs(this.dy);
      this.x = this.lastx;
      this.y = this.lasty;
      this.angle = this.lastangle;
    };
    if (this.dx < 0 && intersects(spr, s.fences[0])) {
      bounce("x", 1, 2);
      this.torque = 0.1 * Math.abs(this.speed) * (2 - 4 * +(this.dy > 0));
      this.speed = -0.5 * this.speed;
    }
    if (this.dx > 0 && intersects(spr, s.fences[1])) {
      bounce("x", -1, 2);
      this.torque = 0.1 * Math.abs(this.speed) * (2 - 4 * +(this.dy < 0));
      this.speed = -0.5 * this.speed;
    }
    if (this.dx < 0 && intersects(spr, s.walls[0])) {
      bounce("x", 1, 1);
      this.torque = 0.1 * Math.abs(this.speed) * (2 - 4 * +(this.dy > 0));
      this.speed = -0.6 * this.speed;
    }
    if (this.dx > 0 && intersects(spr, s.walls[1])) {
      bounce("x", -1, 1);
      this.torque = 0.1 * Math.abs(this.speed) * (2 - 4 * +(this.dy < 0));
      this.speed = -0.6 * this.speed;
    }
    if (this.dy < 0 && intersects(spr, s.walls[2])) {
      bounce("y", 1, 1);
      this.torque = 0.1 * Math.abs(this.speed) * (2 - 4 * +(this.dx < 0));
      this.speed = -0.6 * this.speed;
    }
    if (this.dy > 0 && intersects(spr, s.walls[3])) {
      bounce("y", -1, 1);
      this.torque = 0.1 * Math.abs(this.speed) * (2 - 4 * +(this.dx > 0));
      this.speed = -0.6 * this.speed;
    }
    if (krock) a.events.wall?.(this, krock);
    this.x += this.dx;
    this.y += this.dy;
    this.z += this.dz;
    if (this.z < -530) {
      this.z = -530;
      this.dz = 0.0;
    }
    if (this.state !== "battery" && this.state !== "mini") {
      const k = this.keymap;
      if (k[0] === "1") {
        this.dangle -= (this.turnRadius * dt) / 6;
        if (this.dangle < -this.turnRadius * dt) this.dangle = -this.turnRadius * dt;
        this.angle += ht * this.dangle * (1.0 + Math.abs(this.speed) / 20);
        this.speed = 0.96 * (this.speed + 0.2);
      }
      if (k[1] === "1") {
        this.dangle += (this.turnRadius * dt) / 6;
        if (this.dangle > this.turnRadius * dt) this.dangle = this.turnRadius * dt;
        this.angle += ht * this.dangle * (1.0 + Math.abs(this.speed) / 20);
        this.speed = 0.96 * (this.speed + 0.2);
      }
      this.dangle *= 0.7;
      this.angle += this.torque;
      this.torque *= 0.94;
      if (k[2] === "1") {
        this.speed += this.acceleration * dt;
        this.spendEnergy(this.motorkonst * this.battkonst);
      }
      if (k[3] === "1") {
        this.speed -= this.acceleration * dt;
        this.spendEnergy(this.motorkonst * this.battkonst);
      }
    }
    if (this.angle < 0) this.angle += 360;
    if (this.angle > 360) this.angle -= 360;
    this.dx = this.slip * this.dx + (1 - this.slip) * this.speed * Math.cos(rad(this.angle));
    this.dy = this.slip * this.dy + (1 - this.slip) * this.speed * Math.sin(rad(this.angle));
    this.fart = Math.sqrt(this.dx * this.dx + this.dy * this.dy);
    this.speed *= this.friction;
    spr.setLoc(...toMap(this.x, this.y));
    spr.rotation = this.angle;
    if (intersects(spr, s.firepit)) {
      if (a.now() > this.pFireTime + 550) {
        this.pFire = 1;
        if (Math.abs(spr.locH - s.firepit.locH) + Math.abs(spr.locV - s.firepit.locV) < 40) this.damage(7, "dirt");
        this.pFireTime = a.now();
      }
    } else if (this.pFire === 1) {
      this.pFire = 0;
    }
    // In the air after a blast (hopp): pushed away from it, falling back.
    if (this.z > -530) {
      this.x += this.dx * dt;
      this.y += this.dy * dt;
      this.dx = this.rikt[0] * this.hoppmove;
      this.dy = this.rikt[2] * this.hoppmove;
      this.grav *= 1.1;
      this.dz -= this.grav;
      this.z += this.dz;
      this.anglex *= 0.9;
      this.anglez *= 0.9;
      if (this.z <= -530) {
        this.anglex = 0;
        this.anglez = 0;
        this.dx = 0;
        this.dy = 0;
        this.dz = 0;
        this.z = -530;
      }
    }
  }

  hit(dx0, dy0, angle0, speed0) {
    const other = this.other;
    this.krockNum++;
    this.x = this.lastx;
    this.y = this.lasty;
    this.angle = this.lastangle;
    const k = (other.vikt * 1.0) / (this.vikt + other.vikt);
    this.dx = -0.2 * this.dx + 2 * k * dx0;
    this.dy = -0.2 * this.dy + 2 * k * dy0;
    if (this.krockNum % 5 === 0) {
      const drx = this.sprite.locH - other.sprite.locH;
      const dry = this.sprite.locV - other.sprite.locV;
      // getDist reads the robot's own dx and dy (docs/port-issues.md #80).
      const dr = this.dx * this.dx + this.dy * this.dy;
      if (dr !== 0) {
        this.dx += (0.1 * drx) / Math.sqrt(dr);
        this.dy += (0.1 * dry) / Math.sqrt(dr);
      }
    }
    let d = this.angle - angle0;
    if (d < -180) d += 360;
    if (d > 180) d -= 360;
    const t = findLineIntersection(
      this.x, this.y, this.x + 10 * Math.cos(rad(this.angle)), this.y + 10 * Math.sin(rad(this.angle)),
      other.x, other.y, other.x + 10 * Math.cos(rad(other.angle)), other.y + 10 * Math.sin(rad(other.angle)),
    );
    this.torque = Math.max(-6, Math.min(6, -0.005 * d * t * speed0 * k));
    this.dangle = 0;
    if (Math.abs(speed0) + Math.abs(this.speed) < 7) this.torque = 0;
    this.speed = 0.0 * this.speed;
  }

  tip() {
    const pit = this.arena.sprites.pit;
    this.dx = 0.45 * (pit.locH - this.sprite.locH);
    this.dy = 0.45 * (pit.locV - this.sprite.locV);
    this.dz = 0.0;
    this.state = "tip";
  }

  fall() {
    this.arena.sendAllSprites("release");
    this.state = "fall";
    this.grav = 0.5;
    this.Dir = this.dx > 0 ? 1 : -1;
    this.sprite.locV = -1000;
  }

  HandleTip() {
    const dt = this.arena.dt;
    this.x += this.dx * dt;
    this.y += this.dy * dt;
    this.dx *= 0.8;
    this.dy *= 0.8;
    this.z += this.dz * dt;
    this.anglex += 5.0;
    this.dz -= 1.5;
    if (this.dz < -30) {
      this.dz = 0;
      this.MakeLoser();
      this.state = "stop";
    }
  }

  HandleFall() {
    const dt = this.arena.dt;
    this.state = "fall";
    this.x += this.dx * dt;
    this.y += this.dy * dt;
    this.dx *= 0.95;
    this.dy *= 0.95;
    this.dx += this.Dir / 10.0;
    this.z += this.dz * dt;
    this.anglex += 5.0;
    this.grav *= 1.02;
    this.dz -= this.grav;
    this.sprite.locV = -1000 * this.robotNumber;
    if (this.z < -70000) {
      this.MakeLoser();
      this.state = "stop";
    }
  }

  /**
   * The robot has lost: the local robot declares it (lost, to the opponent). The
   * original also marks a remote robot's loss as this side's win (gMatchResult #won),
   * which then blocks the local robot's own MakeLoser until the opponent's "lost"
   * arrives; here a remote robot's loss waits for that message alone, so a remote robot
   * that diverged off the roof in this simulation can't make the bot unbeatable.
   */
  MakeLoser() {
    const a = this.arena;
    a.sendAllSprites("stopshoot");
    if (a.result !== "nada") return;
    if (this.state !== "hopp") this.state = "broken";
    else this.prestate = "broken";
    if (this.robotNumber === 1) a.localLost(this);
  }

  updateDamage(ds) {
    if (!ds || typeof ds !== "object") return;
    if (Number(ds.pansar) > 250) return;
    this.energy = Number(ds.energy);
    this.pansar = Number(ds.pansar);
  }

  receivedEvent(x0, y0, dx0, dy0, angle0, speed0, lag) {
    let l = (20 * (Number(lag) || 0)) / 1000.0 - 1;
    if (l < 0) l = 0;
    const dstx = x0 + l * dx0;
    const dsty = y0 + l * dy0;
    this.dx = dx0 + 0.04 * (dstx - this.x);
    this.dy = dy0 + 0.04 * (dsty - this.y);
    this.torque = 0;
    if (Math.abs(this.angle - angle0) < 90) this.angle = 0.7 * this.angle + 0.3 * angle0;
    else this.angle = angle0;
    this.speed = 0.9 * this.speed + 0.1 * speed0;
  }

  prepareFrame() {
    this.counter++;
    this.lastx = this.x;
    this.lasty = this.y;
    this.lastangle = this.angle;
    switch (this.state) {
      case "init":
        this.InitRobot();
        this.state = "move";
        break;
      case "move":
      case "battery":
      case "scrambled":
        this.CheckKeyQueue();
        this.handleMove();
        break;
      case "fast":
        this.CheckKeyQueue();
        this.handleFast();
        break;
      case "slow":
        this.arena.dt = 1.2;
        this.CheckKeyQueue();
        this.handleMove();
        break;
      case "mini":
        this.CheckKeyQueue();
        this.moveMini();
        this.handleMove();
        break;
      case "hopp":
        // Nothing sets #hopp (and its Handlehopp is defined nowhere).
        this.handleMove();
        break;
      case "broken":
      case "over":
      case "stunned":
        this.CheckKeyQueue();
        this.keymap = "00000000";
        this.handleMove();
        break;
      case "tip":
        this.HandleTip();
        break;
      case "fall":
        this.HandleFall();
        break;
      default:
        break;
    }
  }
}

// ---------------------------------------------------------------- contact weapons

/** behavior 35 "vapen v7" (and the passive parts' sprite): a spike that rams. */
class Dagger extends Part {
  constructor(...a) {
    super(...a);
    this.state = "init";
  }

  prepareFrame() {
    const a = this.arena;
    const robot = a.sprites.robots[this.robotSp];
    this.sprite.setLoc(robot.locH, robot.locV);
    this.sprite.rotation = robot.rotation + 90;
    const hitrobot = intersects(this.sprite, a.sprites.robots[this.robot2Sp]);
    if (this.state === "init") {
      this.sprite.setShape(a.sprites.weaponShape(mountedAt(a.robots[this.robotSp].rd, this.id) === "f" ? "v11 f" : "v11 b"));
      this.state = "idle";
    }
    if (hitrobot) {
      const me = a.robots[this.robotSp];
      const other = a.robots[this.robot2Sp];
      if (other.state !== "slow") {
        const [dx10, dy10, angle10, speed10] = [me.dx, me.dy, me.angle, me.speed];
        me.hit(other.dx, other.dy, other.angle, other.speed);
        other.hit(dx10, dy10, angle10, speed10);
        if (a.now() > a.gLastHitTime + 400) {
          other.damage(PARTS.v7.skada, "nothing");
          a.gLastHitTime = a.now();
          a.events.weaponHit?.(me, this.id);
        }
      }
    }
  }
}

/** behaviors 37-39 "vapen v10/v11/v12": held, the drill, saw or roller spins up; spun into the robot it bounces both and damages. */
class Spinner extends Part {
  constructor(...a) {
    super(...a);
    this.state = "init";
    this.dangle = undefined;
  }

  fire(down) {
    if (down) {
      this.dangle = 1;
      this.arena.robots[this.robotSp].spendEnergy(1);
      this.state = "spin";
    } else {
      this.state = "idle";
    }
  }

  stopshoot() {
    if (this.state !== "init") this.state = "idle";
  }

  prepareFrame() {
    const a = this.arena;
    const robot = a.sprites.robots[this.robotSp];
    let hitrobot = false;
    let gnista = false;
    this.sprite.setLoc(robot.locH, robot.locV);
    this.sprite.rotation = robot.rotation + 90;
    if (this.state === "init") {
      const f = mountedAt(a.robots[this.robotSp].rd, this.id) === "f";
      const art = this.id === "v12" ? "v12" : "v11";
      this.sprite.setShape(a.sprites.weaponShape(`${art} ${f ? "f" : "b"}`));
      this.state = "idle";
    } else if (this.state === "spin") {
      hitrobot = intersects(this.sprite, a.sprites.robots[this.robot2Sp]);
      if (this.dangle < 20) this.dangle += 2;
      for (const m of [...a.sprites.walls, ...a.sprites.fences]) if (intersects(this.sprite, m)) gnista = true;
    } else if (this.state === "idle") {
      if ((this.dangle ?? 0) > 0) this.dangle -= 1;
    }
    if (hitrobot) {
      const me = a.robots[this.robotSp];
      const other = a.robots[this.robot2Sp];
      if (this.id === "v12") gnista = true;
      if (other.state !== "slow") {
        const [dx10, dy10, angle10, speed10] = [me.dx, me.dy, me.angle, me.speed];
        me.hit(other.dx, other.dy, other.angle, other.speed);
        other.hit(dx10, dy10, angle10, speed10);
        if (this.id !== "v12") gnista = true;
        if (a.now() > a.gLastHitTime + 500 && this.dangle > 10) {
          other.damage(PARTS[this.id].skada, "nothing");
          a.gLastHitTime = a.now();
          a.events.weaponHit?.(me, this.id);
        }
      }
    }
    // The sparks restart the shared hit clock, as the original's sound does.
    if (gnista && a.now() > a.gLastHitTime + 500 && this.dangle > 10) a.gLastHitTime = a.now();
  }
}

/** behavior 36 "vapen v8": a press (or a release) swings the axe; at the end of the swing, 34 px ahead, it hits. */
class Hammer extends Part {
  constructor(...a) {
    super(...a);
    Object.assign(this, { state: "idle", angle: 0, dangle: 2 });
  }

  fire() {
    if (this.state === "idle") {
      this.angle = 0;
      this.dangle = 1;
      this.state = "hit";
    }
  }

  stopshoot() {}

  prepareFrame() {
    const a = this.arena;
    if (this.state === "hit") {
      this.angle += this.dangle;
      this.dangle += 4.2;
      const robot = a.sprites.robots[this.robotSp];
      const ra = a.robots[this.robotSp].angle;
      this.sprite.setLoc(robot.locH + 34 * Math.cos(rad(ra)), robot.locV + 34 * Math.sin(rad(ra)));
      if (this.angle > 140) {
        if (intersects(this.sprite, a.sprites.robots[this.robot2Sp])) {
          a.robots[this.robot2Sp].damage(PARTS.v8.skada, "buckle");
          a.events.weaponHit?.(a.robots[this.robotSp], this.id);
        }
        this.state = "done";
      }
    } else if (this.state === "done") {
      this.state = "moveBack";
    } else if (this.state === "moveBack") {
      this.dangle -= 4.2;
      this.angle -= this.dangle;
      this.sprite.setLoc(-1000, -1000);
      if (this.angle <= 0) this.state = "idle";
    }
  }
}

const WEAPON_CLASSES = { v7: Dagger, v8: Hammer, v10: Spinner, v11: Spinner, v12: Spinner, ...RANGED_CLASSES };

// ---------------------------------------------------------------- the arena

// The frame script's sprite pool, arena104 s002 ARENA_SPRITE_POOL: 100-203 and 221-400
// (the original's 100-130 filled up with floor traps; docs/port-issues.md #111).
const POOL = [...Array.from({ length: 104 }, (_, i) => 100 + i), ...Array.from({ length: 180 }, (_, i) => 221 + i)];
const POOL_LAST = POOL[POOL.length - 1];

export class Arena {
  /**
   * `map`: geometry.mjs loadArenaMap or syntheticArenaMap; `robots`: { 10: {rd, pansar},
   * 20: {rd, pansar} }; `local`: the bot's sprite (10 when it hosts); `now()`: the clock
   * in ms; `send(subject, content)`: a message to the opponent; `rnd`: Math.random.
   */
  constructor({ map, robots, local = 10, now, send = () => {}, rnd = Math.random, events = {} }) {
    this.sprites = makeSprites(map);
    this.mapKey = map;
    this.now = now;
    this.send = send;
    this.rnd = rnd;
    this.events = events;
    this.local = local;
    this.backyard = false;
    // The opponent's page sends empstate and empclear (its "ready" said #empsync: 1).
    this.opEmpSync = false;
    this.dt = 2.0;
    this.gBatt = 0;
    this.gShield = 0;
    this.gLastHitTime = now();
    this.result = "nada";
    this.frame = 0;
    // Every channel with a behavior: the robots (10, 20), their weapons (sp + 2..4), and
    // what createSprite put in the frame script's pool (POOL, first free first).
    this.channels = new Map();
    this.freeSprites = [...POOL];
    this.removeList = [];
    this.gPlog = [];
    this.robots = {};
    for (const sp of [10, 20]) {
      this.robots[sp] = new RobotSim(this, sp, { ...robots[sp], local: sp === local });
      this.channels.set(sp, this.robots[sp]);
    }
    // initWeapons: weapons by place (the cameras v23 and v37 take none), on sprites sp + 2..4.
    this.weapons = { 10: [], 20: [] };
    for (const sp of [10, 20]) {
      let place = 0;
      for (const id of robots[sp].rd.vapen ?? []) {
        if (id === "v37" || id === "v23") continue;
        place++;
        const Cls = WEAPON_CLASSES[id] ?? Passive;
        const w = new Cls(this, sp, place, id);
        this.weapons[sp].push(w);
        this.channels.set(w.sp, w);
      }
    }
  }

  get me() {
    return this.robots[this.local];
  }
  get opponent() {
    return this.robots[this.local === 10 ? 20 : 10];
  }

  /** A weapon's map sprite: the score's 6x6 "v1" until its first frame picks its art. */
  weaponSprite() {
    return new MapSprite(this.sprites.weaponShape("v1"), { loc: [-1000, -1000] });
  }

  weaponAt(sp, place) {
    return this.weapons[sp].find((w) => w.place === place);
  }

  /** A channel's map sprite (robots, weapons, shots). */
  spriteOf(ch) {
    if (ch === 10 || ch === 20) return this.sprites.robots[ch];
    return this.channels.get(ch)?.sprite;
  }

  /** sendSprite(n, #msg, args...): the channel's behavior, if it has the handler. */
  sendSprite(ch, msg, ...args) {
    const b = this.channels.get(Number(ch));
    if (typeof b?.[msg] === "function") return b[msg](...args);
    return undefined;
  }

  /** sendAllSprites(#msg, args...): every channel in order. */
  sendAllSprites(msg, ...args) {
    for (const ch of [...this.channels.keys()].sort((a, b) => a - b)) this.sendSprite(ch, msg, ...args);
  }

  /** s002 createSprite: a free pool channel with the member and "<name> behavior"; `V` the place as a world vector (VectorToPoint). */
  createSprite(name, V, ...args) {
    if (!this.freeSprites.length) return;
    const ch = this.freeSprites.shift();
    const sprite = new MapSprite(this.sprites.weaponShape(name), { loc: [1200 + 0.25 * V[0], 200 + 0.25 * V[2]] });
    const Cls = SHOT_CLASSES[name];
    this.channels.set(ch, Cls ? new Cls(this, ch, sprite, V, ...args) : { sprite, prepareFrame() {} });
  }

  /** s002 removeSprite: the channel goes back to the pool at the end of the frame (recycle). */
  removeSprite(ch) {
    this.removeList.push(ch);
  }

  /** s002 RecycleSprites, at the end of the frame script's prepareFrame. */
  recycle() {
    for (const ch of this.removeList.splice(0)) {
      this.channels.delete(ch);
      this.freeSprites.push(ch);
    }
  }

  /** A Lingo point for a message (the claw's positions). */
  point(h, v) {
    return new LPoint(h, v);
  }

  /** The frame script's makeTie, from a weapon (the kamikaze's victim side). */
  makeTie() {
    this.events.tie?.();
  }

  /** One frame: every channel's prepareFrame in order, including channels made during it. */
  step() {
    this.frame++;
    for (let ch = 1; ch <= POOL_LAST; ch++) this.channels.get(ch)?.prepareFrame();
  }
  /** s002 checkCollision: robot on robot (1 damage each, 400 ms apart), then the local robot and the pit. */
  checkCollision() {
    const s = this.sprites;
    const r10 = this.robots[10];
    const r20 = this.robots[20];
    if (intersects(s.robots[10], s.robots[20]) && r10.state !== "fast" && r20.state !== "fast") {
      const [dx10, dy10, angle10, speed10] = [r10.dx, r10.dy, r10.angle, r10.speed];
      if (this.now() > this.gLastHitTime + 400) {
        this.me.damage(1, "no");
        this.opponent.damage(1, "no");
        this.gLastHitTime = this.now();
        this.events.bump?.();
      }
      r10.hit(r20.dx, r20.dy, r20.angle, r20.speed);
      r20.hit(dx10, dy10, angle10, speed10);
    }
    const me = this.me;
    if (intersects(s.robots[me.sp], s.pit) && me.state === "move") {
      me.tip();
      this.send("tip", { sp: me.sp });
    }
  }

  /** The local robot's MakeLoser (s003): this side lost the round. */
  localLost(robot) {
    this.result = "lost";
    this.send("lost", { checksum: lingoRandom(10000, this.rnd), sp: robot.sp2 });
    this.events.lost?.();
  }
}
