// The weapons that shoot, drop or grab (arena104's "vapen vN" behaviors) and the sprites
// they make with the frame script's createSprite (mines, nails, puddles, charges,
// flames, laser beams, spears, discs: the "<name> behavior" scripts), for both robots,
// as each client runs them (docs/ai.md, "Weapons"). The contact weapons are in
// sim.mjs.
//
// Each client runs every weapon of both robots from the keys it knows (its own, the
// opponent's from "!"), but only the local robot (robotNumber 1) takes damage: so the
// bot plays the human's shots against its own robot from the human's keys, as the
// human's opponent's client would. What only the owner's client decides (the claw's
// catch, the mini robot's drive) comes over in its own messages (fastiklo, minigo...),
// and what only the victim's decides goes back (the kamikaze's TIE / NOTIE, explode).
//
// Positions: map pixels (sprites), world units (the robots' x, y: 4 a pixel, and the
// scripts' PointToVector vectors) and 3D units (5 a world unit: models, blast distances;
// a robot's model stands at [5x, z, 5y]). Where a shot starts at a part's 3D model, the
// offsets come from mounts.json (tools/bot-geometry.mjs).

import { MapSprite, intersects } from "./geometry.mjs";
import { PARTS, mountedAt } from "./parts.mjs";
import { segmentHitsBox, wallBetween } from "./rays.mjs";
import { buildRd, lookKey, STARTER } from "./builds.mjs";
import MOUNTS from "./mounts.json" with { type: "json" };

const DEG = Math.PI / 180;
const skada = (id) => PARTS[id].skada;

/** s006 PointToVector: a map point as a world vector, `y` its height. */
export const pointToVector = (h, v, y) => [4 * (h - 1200), y, 4 * (v - 200)];
/** s006 VectorToPoint. */
export const vectorToPoint = (V) => [1200 + 0.25 * V[0], 200 + 0.25 * V[2]];
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** robotwars GetAngle: degrees 0..360 of (dx, dy). */
export function getAngle(dx, dy) {
  if (dx === 0) return dy > 0 ? 90 : 270;
  let a = Math.atan(dy / dx) * 57.2957795131;
  if (dx < 0) a += 180;
  if (dx >= 0 && dy < 0) a += 360;
  return a;
}

/** A mounted part's 3D offset ([forward, up, side] at angle 0) placed on a robot: a 3D position. */
export function onRobot(robot, [f, u, s]) {
  const c = Math.cos(robot.angle * DEG);
  const n = Math.sin(robot.angle * DEG);
  return [5 * robot.x + f * c - s * n, robot.z + u, 5 * robot.y + f * n + s * c];
}

/** The measured 3D places on a chassis (r1..r3; the first when unknown) for a part mounted at f or b ('t' weapons: f). */
function mounts(robot, id) {
  const ram = MOUNTS[robot.rd.ram?.[0]] ? robot.rd.ram[0] : "r1";
  return MOUNTS[ram][mountedAt(robot.rd, id) === "b" ? "b" : "f"];
}

// ---------------------------------------------------------------- weapon sprites (channels sp + 2..4)

/** A weapon on its channel: the robot it's on, the other one, its map sprite. */
export class Part {
  constructor(arena, robotSp, place, id) {
    Object.assign(this, { arena, robotSp, robot2Sp: robotSp === 10 ? 20 : 10, place, id });
    this.sp = robotSp + 1 + place;
    this.sprite = arena.weaponSprite();
  }
  get robot() {
    return this.arena.robots[this.robotSp];
  }
  get robot2() {
    return this.arena.robots[this.robot2Sp];
  }
  get robotSprite() {
    return this.arena.sprites.robots[this.robotSp];
  }
  get robotNumber() {
    return this.robot.robotNumber;
  }
  fire() {}
  stopshoot() {}
  prepareFrame() {}
}

/** behavior 34 "vapen v6", the plough: follows the robot, sweeps mines, nails, charges and discs (gPlog). */
class Plow extends Part {
  constructor(...a) {
    super(...a);
    this.state = "init";
    this.arena.gPlog.push({ sp: this.sp, robotSp: this.robotSp });
  }
  prepareFrame() {
    if (this.state === "init") {
      this.sprite.setShape(this.arena.sprites.weaponShape(mountedAt(this.robot.rd, "v6") === "f" ? "v6 f" : "v6 b"));
      this.state = "idle";
    } else {
      const r = this.robotSprite;
      this.sprite.setLoc(r.locH, r.locV);
      this.sprite.rotation = r.rotation + 90;
    }
  }
}

/** behaviors 29, 41, 43, 45, 244: a press drops a mine, nail, glue or oil puddle under the robot (20, 25, 10, 10 of them). */
class Dropper extends Part {
  constructor(arena, robotSp, place, id) {
    super(arena, robotSp, place, id);
    this.amLeft = { v1: 20, v13: 25, v14: 10, v15: 10 }[id];
    this.shot = { v1: "mine", v13: "nail", v14: "lim", v15: "oil" }[id];
  }
  fire(down) {
    if (!down || this.amLeft <= 0) return;
    const r = this.robotSprite;
    this.arena.createSprite(this.shot, pointToVector(r.locH, r.locV, -100), this.robotSp);
    this.amLeft--;
  }
}

/** behavior 244 "vapen v32": a press drops a charge (10), the next sets off every charge of this robot. */
class Charges extends Part {
  constructor(...a) {
    super(...a);
    this.amLeft = 10;
    this.state = "idle";
  }
  fire(down) {
    if (!down) return;
    if (this.state === "idle") {
      if (this.amLeft > 0) {
        const r = this.robotSprite;
        this.arena.createSprite("charge", pointToVector(r.locH, r.locV, -100), this.robotSp);
        this.amLeft--;
        this.state = "ready";
      }
    } else if (this.state === "ready") {
      this.arena.sendAllSprites("charges", this.robotSp);
      this.state = "idle";
    }
  }
}

/** behavior 30 "vapen v2": a press throws a flame (20 of them, 500 ms apart). */
class FlameThrower extends Part {
  constructor(...a) {
    super(...a);
    this.amLeft = 20;
    this.lastfiretime = this.arena.now();
  }
  fire(down) {
    if (!down || this.amLeft <= 0) return;
    const a = this.arena;
    if (a.now() > this.lastfiretime + 500) {
      this.lastfiretime = a.now();
      const r = this.robotSprite;
      a.createSprite("throwfire", pointToVector(r.locH, r.locV, -500), this.robotNumber, this.robotSp, this.robot.angle);
      this.amLeft--;
    }
  }
}

/** behavior 31 "vapen v3": a press fires the laser (2 energy), again 1.5 s later. */
class LaserCannon extends Part {
  constructor(...a) {
    super(...a);
    this.state = "idle";
  }
  fire(down) {
    if (!down || this.robot.state === "battery" || this.state !== "idle") return;
    const r = this.robotSprite;
    this.arena.createSprite("laser", pointToVector(r.locH, r.locV, -90), this.robotNumber, this.robotSp, this.robot.angle);
    this.robot.spendEnergy(2);
    this.pstartTime = this.arena.now();
    this.state = "initshoot";
  }
  prepareFrame() {
    const now = this.arena.now();
    if (this.state === "initshoot" && now > this.pstartTime + 200) this.state = "shoot";
    else if (this.state === "shoot" && now > this.pstartTime + 1500) this.state = "idle";
  }
}

/** The scripts' blast: within `limit` (3D units), skada * min(1, (k - dist) / limit), the robot thrown (hopp) and damaged. */
function blastAt(arena, robot, { id, dist, limit, k, model, how = "splitter" }) {
  // (A place from a message that isn't a number is no blast.)
  if (!(dist < limit)) return false;
  const del = Math.min(1, (k - dist) / limit);
  const amount = skada(id) * del;
  arena.createSprite("smash", model, 0);
  robot.hopp(model, amount);
  robot.damage(amount, how);
  return true;
}

/** behavior 32 "vapen v4": a press lobs a grenade (10); it bounces on the floor and off walls, and goes off after 35 frames. */
class GrenadeLauncher extends Part {
  constructor(...a) {
    super(...a);
    this.state = "init";
    this.amLeft = 10;
    this.sprite.setShape(this.arena.sprites.weaponShape("pit"));
    this.model = [0, -10000, 0];
  }
  explode() {
    if (this.state === "shoot") this.state = "initexplode";
  }
  fire(down) {
    if (!down || this.state !== "idle" || this.amLeft <= 0) return;
    const r = this.robotSprite;
    const rangle = this.robot.angle;
    this.speed = 9.0;
    this.sprite.setLoc(r.locH, r.locV);
    this.x = r.locH - 9 * Math.cos(rangle * DEG);
    this.y = r.locV - 9 * Math.sin(rangle * DEG);
    this.z = -25.0;
    this.dx = 0.02 * this.speed * (this.robot.speed + 30) * Math.cos(rangle * DEG);
    this.dy = 0.02 * this.speed * (this.robot.speed + 30) * Math.sin(rangle * DEG);
    this.dz = 3 * this.speed;
    this.robot.rekyl(13);
    this.counter = 0;
    this.state = "rekyl1";
    this.amLeft--;
  }
  prepareFrame() {
    const a = this.arena;
    switch (this.state) {
      case "init":
        this.model = [0, -10000, 0];
        this.state = "idle";
        break;
      case "rekyl1":
        // The step after wins over moveGranat's own (it can't be due in these first frames).
        this.moveGranat();
        this.state = "rekyl2";
        break;
      case "rekyl2":
        this.moveGranat();
        this.state = "rekyl3";
        break;
      case "rekyl3":
        this.moveGranat();
        this.state = "shoot";
        break;
      case "shoot":
        this.moveGranat();
        break;
      case "initexplode":
        this.pstartTime = a.now();
        if (this.z < -110) {
          this.state = "idle";
        } else {
          this.grow = 1.2;
          if (!a.backyard) {
            blastAt(a, this.robot2, { id: "v4", dist: dist3(this.model, this.robot2.pos3()), limit: 1000, k: 1500, model: this.model });
            a.send("explode", { sp: this.sp });
          }
          blastAt(a, this.robot, { id: "v4", dist: dist3(this.model, this.robot.pos3()), limit: 1000, k: 1500, model: this.model });
          this.state = "explode";
        }
        break;
      case "explode":
        // The blast's model grows and fades: x from 1.2 down 0.01 a frame.
        this.grow -= 0.01;
        if (this.grow < 1.0) this.state = "done";
        break;
      case "done":
        if (a.now() > this.pstartTime + 2000) this.state = "Remove";
        break;
      case "Remove":
        this.state = "init";
        break;
      default:
        break;
    }
  }
  /** s032 moveGranat. */
  moveGranat() {
    const a = this.arena;
    const s = a.sprites;
    this.counter++;
    const tx = this.dx;
    const ty = this.dy;
    if (intersects(this.sprite, s.walls[0])) this.dx = -this.dx;
    if (intersects(this.sprite, s.walls[1])) this.dx = -this.dx;
    if (intersects(this.sprite, s.walls[2])) this.dy = -this.dy;
    if (intersects(this.sprite, s.walls[3])) this.dy = -this.dy;
    if (intersects(this.sprite, s.fences[0])) this.dx = -this.dx;
    if (intersects(this.sprite, s.fences[1])) this.dx = -this.dx;
    if (this.z > 0) {
      if (this.x > 1500 || this.x < 900 || this.y < -100 || this.y > 500) {
        this.dx = tx;
        this.dy = ty;
      }
    }
    this.x += this.dx;
    this.y += this.dy;
    this.z += this.dz;
    this.dx *= 0.99;
    this.dy *= 0.99;
    this.dz -= 2.6;
    let next;
    if (this.z < -80) {
      if (intersects(this.sprite, s.pit) || this.x > 1570 || this.x < 820 || this.y < -150 || this.y > 550) {
        if (this.z < -500) next = "Remove";
      } else {
        this.dz = 0.5 * Math.abs(this.dz);
        this.dx *= 0.5;
        this.dy *= 0.5;
      }
    }
    this.sprite.setLoc(this.x, this.y);
    this.model = [20 * (this.x - 1200), 5 * this.z, 20 * (this.y - 200)];
    if (this.counter === 35) next = "initexplode";
    if (next) this.state = next;
  }
}

/** behaviors 46, 47 "vapen v16/v17": a press fires a rocket (4) from the rack; guided by the robot's heading, or homing. */
class Missiles extends Part {
  constructor(...a) {
    super(...a);
    this.state = "idle";
    this.amLeft = 4;
    this.homing = this.id === "v17";
    this.sprite.setShape(this.arena.sprites.weaponShape("v17 f"));
  }
  explode() {
    if (this.state === "shoot") this.state = "initexplode";
  }
  fire(down) {
    if (!down || this.state !== "idle" || this.amLeft <= 0) return;
    const r = this.robotSprite;
    this.sprite.setLoc(r.locH, r.locV);
    // The rack's four rockets in turn (missilHN, HU, VN, VU), from where they sit on the robot.
    const n = ((this.amLeft + 2) % 4) + 1;
    const start = onRobot(this.robot, mounts(this.robot, this.id).rockets?.[n - 1] ?? [19.2, 280, 0]);
    [this.x, this.y] = vectorToPoint([0.2 * start[0], 0, 0.2 * start[2]]);
    this.z = start[1] / 5;
    this.angle = this.robot.angle;
    this.dx = Math.cos(this.angle * DEG);
    this.dy = Math.sin(this.angle * DEG);
    this.speed = this.robot.fart / 25.0 + 5.0;
    this.acc = 0;
    this.robot.rekyl(3);
    this.arena.createSprite("rocketsmoke", pointToVector(r.locH, r.locV, -90), this.robotNumber);
    this.counter = 0;
    this.state = "shoot";
    this.amLeft--;
  }
  prepareFrame() {
    const a = this.arena;
    switch (this.state) {
      case "shoot":
        this.moveRocket();
        break;
      case "initexplode": {
        // v16 hangs its blast 200 below the rocket and measures from the rocket; v17 both at the rocket.
        const at = this.model;
        const hang = this.homing ? at : [at[0], at[1] - 200, at[2]];
        this.grow = 1.2;
        if (!a.backyard) {
          blastAt(a, this.robot2, { id: this.id, dist: dist3(this.robot2.pos3(), at), limit: 500, k: 750, model: hang });
          a.send("explode", { sp: this.sp });
        }
        blastAt(a, this.robot, { id: this.id, dist: dist3(this.robot.pos3(), at), limit: 500, k: 750, model: hang });
        this.state = "explode";
        break;
      }
      case "explode":
        this.grow -= 0.01;
        if (this.grow < 1.0) this.state = "Remove";
        break;
      case "Remove":
        this.state = "idle";
        break;
      default:
        break;
    }
  }
  moveRocket() {
    const a = this.arena;
    this.counter++;
    if (this.counter < 20) this.acc = 0.5;
    else if (this.counter < 70) this.acc = -0.005;
    this.speed += this.acc;
    if (this.homing) this.speed *= 0.98;
    if (this.speed < 0) this.speed = 0;
    this.x += this.speed * this.dx;
    this.y += this.speed * this.dy;
    this.sprite.setLoc(this.x, this.y);
    this.angle = this.homing ? getAngle(this.dx, this.dy) : this.robotSprite.rotation;
    this.sprite.rotation = this.angle;
    for (const m of [...a.sprites.walls, ...a.sprites.fences]) if (intersects(this.sprite, m)) this.state = "initexplode";
    if (this.homing) {
      const trg = a.sprites.robots[this.robot2Sp];
      if (this.counter < 70) {
        let k = 0.1;
        this.dx += this.x < trg.locH ? k : -k;
        this.dy += this.y > trg.locV ? -k : k;
        k = Math.sqrt(this.dx * this.dx + this.dy * this.dy) || 1;
        this.dx /= k;
        this.dy /= k;
      }
    } else {
      this.dx = Math.cos((this.angle / 180.0) * Math.PI);
      this.dy = Math.sin((this.angle / 180.0) * Math.PI);
    }
    this.model = [20 * (this.x - 1200), 5 * this.z, 20 * (this.y - 200)];
    if (!a.backyard && dist3(this.model, this.robot2.pos3()) < 400) this.state = "initexplode";
    if (this.counter === 90) this.state = "initexplode";
  }
}

/** behavior 24 "vapen v9", the claw: held, it closes; closing on the other robot its owner's client holds it (fastiklo) until let go or 10 s. */
class Claw extends Part {
  constructor(...a) {
    super(...a);
    this.angle = 0;
    this.dangle = 5;
    this.state = "init";
  }
  fire(down) {
    const a = this.arena;
    if (down) {
      if (this.state === "idle") {
        this.pTime = a.now();
        this.state = "press";
      }
      return;
    }
    if (this.state === "fast") {
      this.robot2.release();
      this.robot.makenormal();
      if (this.robotNumber === 1) this.releaseklo();
      a.sprites.robots[this.robotSp].setShape(a.sprites.weaponShape("rob1"));
    }
    this.state = "release";
  }
  /** The claw caught the other robot (here, or the owner's "fastiklo"). */
  hakafast() {
    const a = this.arena;
    const me = a.sprites.robots[this.robotSp];
    const it = a.sprites.robots[this.robot2Sp];
    this.robot2.fasten(40, getAngle(it.locH - me.locH, it.locV - me.locV));
    this.robot.makeslow();
    me.setShape(a.sprites.weaponShape("robclaw"));
    this.state = "fast";
  }
  positions() {
    const [r1, r2] = [this.arena.robots[10], this.arena.robots[20]];
    return { sp: this.sp, r1pos: this.arena.point(r1.x, r1.y), r1rot: r1.angle, r2pos: this.arena.point(r2.x, r2.y), r2rot: r2.angle };
  }
  releaseklo() {
    this.arena.send("lossiklo", this.positions());
  }
  prepareFrame() {
    const a = this.arena;
    const r = this.robotSprite;
    this.sprite.setLoc(r.locH, r.locV);
    this.sprite.rotation = r.rotation + 90;
    const hitrobot = intersects(this.sprite, a.sprites.robots[this.robot2Sp]);
    switch (this.state) {
      case "init":
        this.sprite.setShape(a.sprites.weaponShape(mountedAt(this.robot.rd, "v9") === "f" ? "v12 f" : "v12 b"));
        this.state = "idle";
        break;
      case "press":
        if (this.angle < 45) {
          this.angle += this.dangle;
          if (!a.backyard && hitrobot && this.angle > 20 && this.robot.state !== "slow") {
            this.angle = 45;
            if (this.robotNumber === 1) {
              this.hakafast();
              a.send("fastiklo", this.positions());
            }
          }
        }
        break;
      case "fast":
        if (this.robotNumber === 1 && a.now() > this.pTime + 10000) {
          this.releaseklo();
          this.robot2.release();
          this.robot.makenormal();
          a.sprites.robots[this.robotSp].setShape(a.sprites.weaponShape("rob1"));
          this.state = "release";
        }
        break;
      case "release":
        if (this.angle > 0) this.angle -= this.dangle;
        else this.state = "idle";
        break;
      default:
        break;
    }
  }
}

/** behavior 232 "vapen v21": a press starts 3 s; then a blast as wide as the roof (300 by distance), and the victim's client decides: TIE or NOTIE. */
class Kamikaze extends Part {
  constructor(...a) {
    super(...a);
    this.state = "idle";
  }
  fire(down) {
    // Its one bomb is never used up: idle again, it can go off again.
    if (down && this.state === "idle") this.state = "initcountdown";
  }
  prepareFrame() {
    const a = this.arena;
    const now = a.now();
    switch (this.state) {
      case "initcountdown":
        this.pTime = now;
        this.state = "c3";
        a.events.kamikaze?.(this.robot, now);
        break;
      case "c3":
      case "c2":
        if (now >= this.pTime + 1000) {
          this.pTime = now;
          this.state = this.state === "c3" ? "c2" : "c1";
        }
        break;
      case "c1":
        if (now >= this.pTime + 1000) {
          this.pTime = now;
          this.state = "initexplode";
        }
        break;
      case "initexplode": {
        const at = this.robot.pos3();
        const m = [at[0], at[1] + 200, at[2]];
        a.createSprite("smash", m, 0);
        if (!a.backyard) blastAt(a, this.robot2, { id: "v21", dist: dist3(this.robot2.pos3(), at), limit: 10000, k: 15000, model: m, how: "kami" });
        blastAt(a, this.robot, { id: "v21", dist: dist3(this.robot.pos3(), at), limit: 10000, k: 15000, model: m, how: "kami" });
        this.size = 0;
        this.state = "send";
        break;
      }
      case "send":
        // The bomber's opponent's client: both gone, a tie; else the bomber lost.
        if (this.robotNumber === 2) {
          if (this.robot2.pansar <= 0) {
            a.send("TIE", []);
            a.makeTie();
          } else {
            a.send("NOTIE", { sp: this.robotSp });
          }
        }
        this.state = "explode";
        break;
      case "explode":
        this.size += 20;
        if (this.size > 300) this.state = "idle";
        break;
      default:
        break;
    }
  }
}

/** behavior 235 "vapen v24": five spears, one a press, from the gun's barrels; the gun itself rams like a spike (skada / 5, its own 400 ms). */
class SpearGun extends Part {
  constructor(...a) {
    super(...a);
    // 0 in the original, where the clock is the player's uptime: no hit yet.
    this.gLastHitTime = -Infinity;
    this.state = "init";
    this.amLeft = undefined;
    this.fired = 0;
  }
  fire(down) {
    // No ammunition before its first frame (amLeft VOID).
    if (!down || !(this.amLeft > 0)) return;
    const k = this.fired++;
    const place = mounts(this.robot, "v24");
    this.arena.createSprite("spear", [0, -10000, 0], this.robotSp, { start: place.spears[k] ?? place.spears.at(-1), step: place.spearStep });
    this.amLeft--;
    if (this.amLeft === 0) {
      this.state = "out";
      // The gun hands its own channel to the frame script's free list.
      this.arena.removeSprite(this.sp);
    }
  }
  prepareFrame() {
    const a = this.arena;
    if (this.state === "init") {
      this.sprite.setShape(a.sprites.weaponShape(mountedAt(this.robot.rd, "v24") === "f" ? "v24 f" : "v24 b"));
      this.amLeft = 5;
      this.state = "idle";
    } else if (this.state === "idle") {
      const r = this.robotSprite;
      this.sprite.setLoc(r.locH, r.locV);
      this.sprite.rotation = r.rotation + 90;
      if (intersects(this.sprite, a.sprites.robots[this.robot2Sp]) && this.robot2.state !== "slow") {
        const me = this.robot;
        const other = this.robot2;
        const [dx10, dy10, angle10, speed10] = [me.dx, me.dy, me.angle, me.speed];
        me.hit(other.dx, other.dy, other.angle, other.speed);
        other.hit(dx10, dy10, angle10, speed10);
        if (a.now() > this.gLastHitTime + 400) {
          other.damage(skada("v24") / 5, "nothing");
          this.gLastHitTime = a.now();
          a.events.weaponHit?.(me, this.id, "ram");
        }
      }
    }
  }
}

/** behavior 237 "vapen v26": a press throws a razor disc (20) from the launcher, forward or back as it's mounted. */
class DiscLauncher extends Part {
  constructor(...a) {
    super(...a);
    this.amLeft = 20;
  }
  fire(down) {
    if (!down || this.amLeft <= 0) return;
    this.arena.createSprite("disc", [0, -10000, 0], this.robotSp);
    this.amLeft--;
  }
}

/** behavior 243 "vapen v31", the mini robot: the owner's client drives it (minigo, setmini) and sets it off (miniboom); a blast of 100 within 125 px. */
class MiniRobot extends Part {
  constructor(...a) {
    super(...a);
    this.state = "idle";
    this.amLeft = 4;
    this.sprite.setShape(this.arena.sprites.weaponShape("mini"));
    this.door = 0;
    this.pSteps = 0;
    this.counter = 0;
    this.oldspeed = 0;
    // Its height comes with minigo (the car's model as it leaves the robot).
    this.z = (-530 + 44.5) / 5;
  }
  fire(down) {
    if (!down || this.state !== "idle" || this.amLeft <= 0) return;
    this.amLeft = 0;
    this.angle = this.robot.angle;
    const r = this.robotSprite;
    this.sprite.setLoc(r.locH + 30 * Math.cos((this.angle / 180) * Math.PI), r.locV + 30 * Math.sin((this.angle / 180) * Math.PI));
    this.robot.startmini(this.sp);
    this.state = "initmini";
  }
  minigo(c) {
    Object.assign(this, { x: Number(c.x), y: Number(c.y), z: Number(c.z), angle: Number(c.angle), newX: Number(c.x), newY: Number(c.y), newangle: Number(c.angle), dx: Number(c.dx), dy: Number(c.dy) });
    this.state = "moveremote";
  }
  miniboom(c) {
    this.x = Number(c.x);
    this.y = Number(c.y);
    this.state = "initexplode";
  }
  setmini(c) {
    this.newX = Number(c.x);
    this.newY = Number(c.y);
    this.newangle = Number(c.angle);
  }
  explode() {
    if (this.state === "shoot") this.state = "initexplode";
  }
  leavemini() {
    this.state = "left";
  }
  get model() {
    return [20 * (this.x - 1200), 5 * this.z, 20 * (this.y - 200)];
  }
  prepareFrame() {
    const a = this.arena;
    switch (this.state) {
      case "initmini":
        this.door += 5;
        if (this.door > 90 && this.robotNumber === 1) this.state = "initmove";
        break;
      case "initmove": {
        const r = this.robotSprite;
        this.speed = 0;
        const place = mounts(this.robot, "v31");
        this.x = r.locH;
        this.y = r.locV;
        this.z = (this.robot.z + (place.mini?.[1] ?? 44.5)) / 5;
        this.dangle = 0;
        this.angle = this.robot.angle + (place.miniTurned ? 180 : 0);
        this.dx = Math.cos((this.angle * Math.PI) / 180);
        this.dy = Math.sin((this.angle * Math.PI) / 180);
        if (!a.backyard) a.send("minigo", { sp: this.sp, x: this.x, y: this.y, z: this.z, angle: this.angle, dx: this.dx, dy: this.dy });
        this.state = "moveMini";
        break;
      }
      case "moveMini":
        this.moveMini();
        break;
      case "moveremote":
        this.moveRemote();
        break;
      case "initexplode": {
        if (this.robotNumber === 1 && !a.backyard) a.send("miniboom", { sp: this.sp, x: this.x, y: this.y, z: this.z });
        const m = this.model;
        const at = [m[0], m[1] + 200, m[2]];
        if (!a.backyard) blastAt(a, this.robot2, { id: "v31", dist: dist3(this.robot2.pos3(), at), limit: 5000, k: 7500, model: m });
        blastAt(a, this.robot, { id: "v31", dist: dist3(this.robot.pos3(), at), limit: 5000, k: 7500, model: m });
        this.state = "explode";
        break;
      }
      case "explode":
        this.door -= 5;
        if (this.door < 0) this.state = "Remove";
        break;
      case "Remove":
        this.robot.stopmini();
        a.removeSprite(this.sp);
        this.state = "idle";
        break;
      case "left":
        this.checkexplo();
        break;
      default:
        break;
    }
  }
  /** The owner's view: the mini robot steered by its robot's arrows (steermini), its place sent every 30 frames. */
  moveMini() {
    const a = this.arena;
    this.counter++;
    this.oldspeed = this.speed;
    this.x += this.speed * this.dx;
    this.y += this.speed * this.dy;
    this.angle += this.dangle * (1.0 + Math.abs(this.speed) / 20);
    this.sprite.setLoc(this.x, this.y);
    this.sprite.rotation = this.angle;
    this.dx = Math.cos((this.angle / 180.0) * Math.PI);
    this.dy = Math.sin((this.angle / 180.0) * Math.PI);
    this.dangle *= 0.8;
    this.speed *= 0.9;
    if (this.robotNumber === 1 && ++this.pSteps >= 30) {
      if (!a.backyard) a.send("setmini", { sp: this.sp, x: this.x, y: this.y, angle: this.angle });
      this.pSteps = 0;
    }
    this.checkexplo();
    if (this.x > 1580 || this.x < 820 || intersects(this.sprite, a.sprites.pit)) this.state = "initexplode";
  }
  /** The other client's view: drawn toward the owner's last reported place. */
  moveRemote() {
    const th = (this.angle * Math.PI) / 180;
    // FRAM = -xAxis and SIDA = -zAxis of a turn by `angle` about y.
    const fram = [-Math.cos(th), Math.sin(th)];
    const sida = [-Math.sin(th), -Math.cos(th)];
    let aim = [this.newX - this.x, -(this.newY - this.y)];
    const mag = Math.hypot(...aim);
    this.speed = mag * 0.1;
    if (mag > 0) aim = [aim[0] / mag, aim[1] / mag];
    this.angle += (sida[0] * aim[0] + sida[1] * aim[1]) * 10;
    if (Math.abs(this.speed) < 1) {
      let diff = 45 + this.newangle - this.angle;
      while (diff > 180) diff -= 360;
      while (diff < -180) diff += 360;
      this.angle += 0.2 * diff;
    }
    this.speed *= -(fram[0] * aim[0] + fram[1] * aim[1]);
    this.speed = Math.max(-60, Math.min(80, this.speed));
    this.x += -this.speed * fram[0];
    this.y += -this.speed * -fram[1];
    this.sprite.setLoc(this.x, this.y);
    this.sprite.rotation = this.angle;
  }
  checkexplo() {
    const a = this.arena;
    if (this.robotNumber !== 1) return;
    for (const m of [...a.sprites.walls, ...a.sprites.fences]) if (intersects(this.sprite, m)) this.state = "initexplode";
    if (this.counter > 100 && (intersects(this.sprite, a.sprites.robots[10]) || intersects(this.sprite, a.sprites.robots[20]))) this.state = "initexplode";
    if (!a.backyard && dist3(this.model, this.robot2.pos3()) < 400) this.state = "initexplode";
  }
  steermini(keys, speed0) {
    if (this.state !== "moveMini") return;
    if (keys[0] === "1") this.dangle = Math.max(-15, this.dangle - 1);
    if (keys[1] === "1") this.dangle = Math.min(15, this.dangle + 1);
    if (keys[2] === "1") this.speed = Math.min(80, this.speed + 1);
    if (keys[3] === "1") {
      this.speed -= 1;
      if (this.counter > 100) {
        if (this.speed < -60) this.speed = -60;
        else if (this.speed < 0) this.speed = 0;
      }
      if (speed0 > 5 && this.speed < speed0) this.speed = speed0;
    }
  }
}

/** behavior 247 "vapen v35", the mini-gun: held, it spins up; spun up (25), a shot every 3 frames (200 rounds) down the barrel. */
class MiniGun extends Part {
  constructor(...a) {
    super(...a);
    this.state = undefined;
    this.amLeft = 200;
    this.pSPeed = 0;
    this.pangle = 0;
  }
  fire(down) {
    this.state = down ? "on" : "off";
  }
  stopshoot() {
    if (this.state !== "init") this.state = "off";
  }
  prepareFrame() {
    if (this.state === "on") this.pSPeed = Math.min(25, this.pSPeed + 0.75);
    else if (this.state === "off") {
      this.pSPeed -= 0.75;
      if (this.pSPeed < 0) {
        this.state = "idle";
        this.pSPeed = 0;
      }
    }
    if (this.pSPeed > 0) {
      this.pangle += this.pSPeed;
      if (this.pangle >= 60) {
        if (this.pSPeed === 25 && this.amLeft > 0) this.shoot();
        this.pangle = 0;
      }
    }
  }
  shoot() {
    this.amLeft--;
    const place = mounts(this.robot, "v35");
    // pOffset by the chassis (liten -300, mellan -100, stor 0), along the barrel's z axis; the ray goes down -z.
    const pOffset = { r1: -300, r2: -100, r3: 0 }[this.robot.rd.ram?.[0]] ?? 0;
    const gun = onRobot(this.robot, place.gun);
    const z = turned(this.robot, place.gunZ);
    const from = [gun[0] + pOffset * z[0], gun[1] + pOffset * z[1], gun[2] + pOffset * z[2]];
    if (rayHitsRobot(this.arena, from, [-z[0], -z[1], -z[2]], this.robot2, gunShape(this.robot2.rd))) {
      this.robot2.damage(skada("v35"), "torn");
      this.arena.events.weaponHit?.(this.robot, this.id);
    }
  }
}

/** A direction measured at angle 0 ([x, y, z]) turned with the robot. */
function turned(robot, [x, y, z]) {
  const c = Math.cos(robot.angle * DEG);
  const n = Math.sin(robot.angle * DEG);
  return [x * c - z * n, y, x * n + z * c];
}

/**
 * A bot robot's measured shape (mounts.json "victims", by builds.mjs lookKey; the starter's
 * if its build wasn't measured): each part model's bounds, its prisms (the model's hull in slabs
 * 10 high: [bottom, top, outline]), which models are the robot's direct children, and the
 * chassis's outline 142 up.
 */
const victimShape = (rd) => MOUNTS.victims[lookKey(rd ?? {})] ?? MOUNTS.victims[lookKey(buildRd(STARTER))];
const SHAPE_KEYS = new Set(["slice", "prisms", "children"]);
// What a model the ray meets first does: HIT the robot, BLOCK the ray (a miss), or nothing.
const HIT = 1;
const BLOCK = -1;

/** The laser's ray counts the robot's direct children, its dummy box among them, and passes the rest. */
export const laserShape = (rd) => {
  const shape = victimShape(rd);
  const children = new Set(shape.children);
  return { boxes: shape, prisms: shape.prisms, targets: (name) => (children.has(name) ? HIT : 0) };
};
/**
 * The mini-gun's skips the dummy box and the "-copy" models; the first other model it
 * meets decides: a hit if it's one of the robot's direct children. Its barrel is level and
 * 141-143 up, where the chassis is (its outline at that height) and big wheels.
 */
export const gunShape = (rd) => {
  const shape = victimShape(rd);
  const children = new Set(shape.children);
  const targets = (name) => (name.includes("-") || name.startsWith("dummy") ? 0 : children.has(name) ? HIT : BLOCK);
  return { outline: shape.slice.outline, up: shape.slice.up, boxes: shape, prisms: shape.prisms, targets };
};

/**
 * Whether a ray from `from` (3D) along unit `dir` meets `victim` before the floor (the
 * laser's: the roof's plane, at 3D height -548.6) or a wall or fence of the hidden map.
 * The victim's shape, turned with it: the bounds of its part models, or for a level ray
 * at the outline's height that outline (measured on the bot's own builds, mounts.json
 * "victims"). An approximation of the 3D models' triangles: tools/bot-geometry.mjs
 * --check compares it with the port's rays.
 */
export function rayHitsRobot(arena, from, dir, victim, { boxes, prisms = {}, targets, outline, up, floor = false }) {
  if (!victim.sprite || victim.sprite.locV <= -1000) return false;
  const base = victim.pos3();
  const th = victim.angle * DEG;
  const c = Math.cos(th);
  const n = Math.sin(th);
  // Into the victim's frame: forward, up, side (from its floor point).
  const rel = [from[0] - base[0], from[1] - base[1], from[2] - base[2]];
  const o = [rel[0] * c + rel[2] * n, rel[1], -rel[0] * n + rel[2] * c];
  const d = [dir[0] * c + dir[2] * n, dir[1], -dir[0] * n + dir[2] * c];
  let best = Infinity;
  let first = 0;
  // A level ray at the outline's height: the chassis there is that outline.
  const level = outline && Math.abs(d[1]) < 1e-3 && Math.abs(o[1] - up) < 10;
  if (level) {
    best = rayEntersOutline([o[0], o[2]], [d[0], d[2]], outline) ?? Infinity;
    first = HIT;
  }
  for (const [name, b] of Object.entries(boxes)) {
    const kind = SHAPE_KEYS.has(name) ? 0 : targets(name);
    if (!kind || (level && name.startsWith("Ram "))) continue;
    let t = segmentHitsBox(o, d, [b[0], b[1], b[2]], [b[3], b[4], b[5]]);
    if (t !== null && prisms[name]) t = rayEntersPrisms(o, d, prisms[name]);
    if (t !== null && t < best) [best, first] = [t, kind];
  }
  if (best === Infinity || first !== HIT) return false;
  if (floor && dir[1] < 0 && (from[1] + 548.6) / -dir[1] < best) return false;
  const hitAt = [from[0] + dir[0] * best, from[2] + dir[2] * best];
  return !wallBetween(arena.sprites, [1200 + from[0] / 20, 200 + from[2] / 20], [1200 + hitAt[0] / 20, 200 + hitAt[1] / 20]);
}

/** Where a 2D ray enters a convex outline (its distance), or null (it misses, or starts inside). */
function rayEntersOutline(o, d, poly) {
  const near = clipToOutline(o, d, poly, -Infinity, Infinity);
  return near !== null && near >= 0 ? near : null;
}

/** Where a ray (3D, from outside the model's bounds) first enters a model's prisms, or null. */
function rayEntersPrisms(o, d, slabs) {
  let best = null;
  for (const [y0, y1, poly] of slabs) {
    let near = 0;
    let far = Infinity;
    if (Math.abs(d[1]) < 1e-9) {
      if (o[1] < y0 || o[1] > y1) continue;
    } else {
      const ta = (y0 - o[1]) / d[1];
      const tb = (y1 - o[1]) / d[1];
      near = Math.max(0, Math.min(ta, tb));
      far = Math.max(ta, tb);
      if (near > far) continue;
    }
    const t = clipToOutline([o[0], o[2]], [d[0], d[2]], poly, near, far);
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}

/** The part of a 2D ray between `near` and `far` inside a convex outline: where it starts, or null. */
function clipToOutline(o, d, poly, near, far) {
  const mx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const my = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    // The edge's outward normal for a counterclockwise outline is (ey, -ex); either way, by the inside point's side.
    let nx = by - ay;
    let ny = -(bx - ax);
    const cx = mx - ax;
    const cy = my - ay;
    if (nx * cx + ny * cy > 0) [nx, ny] = [-nx, -ny];
    const denom = nx * d[0] + ny * d[1];
    const dist = nx * (o[0] - ax) + ny * (o[1] - ay);
    if (denom === 0) {
      if (dist > 0) return null;
      continue;
    }
    const t = -dist / denom;
    if (denom < 0) near = Math.max(near, t);
    else far = Math.min(far, t);
    if (near > far) return null;
  }
  return near;
}

/** behavior 248 "vapen v36": a press sets off an EMP (3): its sphere grows 400 3D units a frame; caught 100-200 px away the other robot is stunned, 200-400 px scrambled, for 10 s. */
class Emp extends Part {
  constructor(...a) {
    super(...a);
    this.amLeft = 3;
    this.state = "done";
    this.size = 0;
  }
  fire(down) {
    if (!down || this.amLeft <= 0 || this.state !== "done") return;
    this.state = "init";
    this.amLeft--;
  }
  prepareFrame() {
    const a = this.arena;
    switch (this.state) {
      case "init":
        this.size = 1;
        this.state = "explo";
        this.pHit = 0;
        break;
      case "explo":
        if (!a.backyard) {
          if (this.pHit === 0) {
            if (dist3(this.robot.pos3(), this.robot2.pos3()) < this.size * 200 && this.size < 40) {
              this.pHit = 1;
              // Up close it disables too, as the arena does (arenaFixes.empClose).
              if (this.size > 20) this.robot2.emp("scr");
              else this.robot2.emp("dis");
              this.pstartTime = a.now();
            }
          } else if (a.now() > 10000 + this.pstartTime) {
            this.robot2.noemp();
            this.state = "fadeOut";
            this.pblend = 50;
          }
        }
        break;
      case "fadeOut":
        this.pblend -= 2;
        if (this.pblend < 0) this.state = "Remove";
        break;
      case "Remove":
        this.state = "done";
        break;
      default:
        break;
    }
    if (this.size > 0) {
      this.size += 2;
      if (this.size > 300) {
        this.size = 0;
        if (this.pHit === 0) this.state = "done";
      }
    }
  }
}

/**
 * behavior 233 "vapen v22", the armour regenerator: a press turns it on while the robot's
 * armour is below the local player's starting armour (for either robot, as in the
 * original); then 0.1 armour a frame (the match frame, 10) for 0.05 energy, until full.
 * Only the local robot's armour counts: the other's comes in its `!` messages.
 */
class Regenerator extends Part {
  constructor(...a) {
    super(...a);
    this.pArmour = this.arena.me.startPansar;
    this.state = "armoff";
  }
  fire(down) {
    if (!down || this.robot.state === "battery") return;
    if (this.state === "armoff" && this.robot.pansar < this.pArmour) this.state = "armon";
    else if (this.robot.pansar < this.pArmour && this.state === "armon") this.state = "armoff";
  }
  prepareFrame() {
    const robot = this.robot;
    if (robot.state === "battery") this.state = "armoff";
    if (this.state !== "armon") return;
    if (robot.pansar < this.pArmour) {
      robot.pansar += 0.1;
      robot.spendEnergy(0.05);
    } else {
      robot.pansar = this.pArmour;
      this.state = "armoff";
    }
  }
}

/** Parts with a script that never touches the other robot (shield, cloak, flash). */
export class Passive extends Part {}

export const RANGED_CLASSES = {
  v1: Dropper, v13: Dropper, v14: Dropper, v15: Dropper, v32: Charges, v6: Plow,
  v2: FlameThrower, v3: LaserCannon, v4: GrenadeLauncher, v9: Claw, v16: Missiles, v17: Missiles,
  v21: Kamikaze, v22: Regenerator, v24: SpearGun, v26: DiscLauncher, v31: MiniRobot, v35: MiniGun, v36: Emp,
};

// ---------------------------------------------------------------- createSprite's sprites (the pool's channels)

/** A sprite the frame script's createSprite made: its channel, map sprite, and when it started. */
class Shot {
  constructor(arena, sp, sprite) {
    Object.assign(this, { arena, sp, sprite });
    this.pstartTime = arena.now();
  }
  intersects(sp) {
    return intersects(this.sprite, this.arena.spriteOf(sp));
  }
  prepareFrame() {}
}

/** Something on the floor a plough shoves (mines, nails, charges): sliding, it stops at walls and falls off the roof or into the pit. */
class Sweepable extends Shot {
  /** Pushed by a plough in gPlog: true (the rest of the frame waits). */
  plowed() {
    const a = this.arena;
    for (const q of a.gPlog) {
      const qs = a.spriteOf(q.sp);
      if (qs && intersects(qs, this.sprite)) {
        const angle = getAngle(qs.locH - this.sprite.locH, qs.locV - this.sprite.locV);
        this.x = this.sprite.locH;
        this.y = this.sprite.locV;
        const k = 0.4 * a.robots[q.robotSp].fart + 1.2;
        this.dx = -k * Math.cos(angle * DEG);
        this.dy = -k * Math.sin(angle * DEG);
        this.state = "slide";
        return true;
      }
    }
    return false;
  }
  slide(rest) {
    const a = this.arena;
    const [lastx, lasty] = [this.x, this.y];
    this.x += this.dx;
    this.y += this.dy;
    // Against the sprite where it was: its loc moves at the end.
    for (const w of a.sprites.walls) {
      if (intersects(this.sprite, w)) {
        this.x = lastx;
        this.y = lasty;
      }
    }
    if (this.x > 1580 || this.x < 820 || intersects(this.sprite, a.sprites.pit)) this.state = "fall";
    for (const k of ["dx", "dy"]) {
      if (this[k] > 0.3) this[k] -= 0.3;
      else if (this[k] < -0.3) this[k] += 0.3;
    }
    if (Math.abs(this.dx) + Math.abs(this.dy) < 0.8) this.state = rest;
    this.model = [20 * (this.x - 1200), -500, 20 * (this.y - 200)];
    this.sprite.setLoc(this.x, this.y);
  }
}

/** behavior 28 "mine behavior": armed once its layer is off it (300 ms); a robot on it is thrown (hopp, no push) and takes 15. */
class Mine extends Sweepable {
  constructor(arena, sp, sprite, V, rsp) {
    super(arena, sp, sprite);
    this.robotSprite = rsp;
    this.z = -530;
    this.dz = 0;
    this.model = [5 * V[0], 5 * V[1], 5 * V[2]];
    this.state = "place";
  }
  prepareFrame() {
    const a = this.arena;
    switch (this.state) {
      case "place":
        if (a.now() - this.pstartTime > 300 && !this.intersects(this.robotSprite)) this.state = "tick";
        break;
      case "tick":
        if (this.plowed()) return;
        for (const sp of [10, 20]) {
          if (this.intersects(sp)) {
            a.robots[sp].hopp(this.model, 0);
            a.robots[sp].damage(skada("v1"), "splitter");
            this.pstartTime = a.now();
            this.state = "explode";
          }
        }
        break;
      case "slide":
        this.slide("tick");
        break;
      case "fall":
        this.dz += 1;
        this.z -= this.dz;
        this.model[1] = this.z;
        if (this.z < -2000) this.state = "Remove";
        break;
      case "explode":
        if (a.now() > this.pstartTime + 5000) this.state = "Remove";
        break;
      case "Remove":
        a.removeSprite(this.sp);
        this.state = "doneMine";
        break;
      default:
        break;
    }
  }
}

/** behavior 40 "nail behavior": once its owner is off it, a robot on it takes 2, then it rests 2 s. */
class Nail extends Sweepable {
  constructor(arena, sp, sprite, V, rsp) {
    super(arena, sp, sprite);
    this.robotSprite = rsp;
    this.state = "place";
  }
  prepareFrame() {
    const a = this.arena;
    switch (this.state) {
      case "place":
        if (a.now() - this.pstartTime > 300 && !this.intersects(this.robotSprite)) this.state = "idle";
        break;
      case "idle":
        if (this.plowed()) return;
        for (const sp of [10, 20]) {
          if (this.intersects(sp)) {
            a.robots[sp].damage(skada("v13"), "nothing");
            this.pstartTime = a.now();
            this.state = "hit";
          }
        }
        break;
      case "hit":
        if (a.now() > this.pstartTime + 2000) this.state = "idle";
        break;
      case "slide":
        this.slide("idle");
        break;
      // #fall: the original's locals make it stay there for good (never removed).
      default:
        break;
    }
  }
}

/** behavior 42 "lim behavior": a glue puddle; grown (16 frames), a robot in it keeps only 3/4 of its drift each frame. Stays all round. */
class Glue extends Shot {
  constructor(arena, sp, sprite) {
    super(arena, sp, sprite);
    this.state = "place";
    this.grow = 16;
  }
  prepareFrame() {
    const a = this.arena;
    if (this.state === "place") {
      this.n = 1;
      this.state = "grow";
    } else if (this.state === "grow") {
      if (++this.n > this.grow) this.state = "idle";
    } else if (this.state === "idle") {
      for (const sp of [10, 20]) {
        if (this.intersects(sp)) {
          a.robots[sp].dx *= 0.75;
          a.robots[sp].dy *= 0.75;
        }
      }
    }
  }
}

/** behavior 44 "oil behavior": an oil puddle; grown (18 frames), it makes a robot on it slip (0.97) until it's off. Stays all round. */
class Oil extends Shot {
  constructor(arena, sp, sprite) {
    super(arena, sp, sprite);
    this.state = "place";
  }
  prepareFrame() {
    const a = this.arena;
    switch (this.state) {
      case "place":
        this.n = 1;
        this.state = "grow";
        break;
      case "grow":
        if (++this.n > 18) this.state = "idle";
        break;
      case "idle":
        for (const sp of [10, 20]) {
          if (this.intersects(sp)) {
            a.robots[sp].slippery(0.97);
            this.pstartTime = a.now();
            this.state = "hit";
          }
        }
        break;
      case "hit": {
        let q = 0;
        // Every robot not on this puddle gets its grip back (even one on another puddle).
        for (const sp of [10, 20]) {
          if (!this.intersects(sp)) a.robots[sp].slippery(0.0);
          else q = 1;
        }
        if (!q) this.state = "idle";
        break;
      }
      default:
        break;
    }
  }
}

/** behavior 253 "charge behavior": a remote charge on the floor; set off (charges), a blast of 10 by distance on both robots. */
class Charge extends Sweepable {
  constructor(arena, sp, sprite, V, rsp) {
    super(arena, sp, sprite);
    this.robotSp = rsp;
    this.robot2Sp = rsp === 10 ? 20 : 10;
    this.z = -530;
    this.dz = 0;
    this.model = [5 * V[0], 5 * V[1], 5 * V[2]];
    this.state = "tick";
  }
  charges(rob) {
    if (!["nada", "Remove", "explode2"].includes(this.state) && rob === this.robotSp) {
      this.state = "explode";
      this.pstartTime = this.arena.now();
    }
  }
  prepareFrame() {
    const a = this.arena;
    switch (this.state) {
      case "tick":
        if (this.plowed()) return;
        break;
      case "slide":
        this.slide("tick");
        break;
      case "fall":
        this.dz += 1;
        this.z -= this.dz;
        this.model[1] = this.z;
        if (this.z < -2000) this.state = "Remove";
        break;
      case "explode": {
        const m = this.model;
        const [r, r2] = [a.robots[this.robotSp], a.robots[this.robot2Sp]];
        if (!a.backyard) {
          blastAt(a, r2, { id: "v32", dist: dist3(m, r2.pos3()), limit: 1000, k: 1500, model: m });
          // A channel of the frame script's pool: nothing on the other side answers it.
          a.send("explode", { sp: this.sp });
        }
        blastAt(a, r, { id: "v32", dist: dist3(m, r.pos3()), limit: 1000, k: 1500, model: m });
        this.state = "explode2";
        break;
      }
      case "explode2":
        if (a.now() > this.pstartTime + 5000) this.state = "Remove";
        break;
      case "Remove":
        a.removeSprite(this.sp);
        this.state = "nada";
        break;
      default:
        break;
    }
  }
}

/** behavior 25 "throwfire behavior": a flame from 12 px ahead, 3 px a frame along the thrower's heading, for 2 s; 10 to the other robot, once. */
class Throwfire extends Shot {
  constructor(arena, sp, sprite, V, rnum, rsp, angle0) {
    super(arena, sp, sprite);
    this.robotSp = rsp;
    this.robot2Sp = rsp === 10 ? 20 : 10;
    [this.x, this.y] = vectorToPoint(V);
    this.angle = angle0;
    this.x += 12 * Math.cos(this.angle * DEG);
    this.y += 12 * Math.sin(this.angle * DEG);
    this.state = "explode";
  }
  prepareFrame() {
    const a = this.arena;
    if (this.state === "explode") {
      this.angle = a.sprites.robots[this.robotSp].rotation;
      this.x += 3 * Math.cos(this.angle * DEG);
      this.y += 3 * Math.sin(this.angle * DEG);
      this.sprite.setLoc(this.x, this.y);
      if (this.intersects(this.robot2Sp)) {
        this.x = -10000;
        a.robots[this.robot2Sp].damage(skada("v2"), "dirt");
        a.events.weaponHit?.(a.robots[this.robotSp], "v2");
      }
      if (a.now() > this.pstartTime + 2000) this.state = "Remove";
    } else if (this.state === "Remove") {
      a.removeSprite(this.sp);
      this.state = "doneMine";
    }
  }
}

/**
 * behavior 26 "laser behavior": for 1.2 s the beam goes from the cannon 5 degrees down
 * along the shooter's heading; the first frame it meets the other robot (before the
 * roof), 10 to it. The port casts the ray at the 3D models; here at their bounds
 * (rayHitsRobot).
 */
class LaserBeam extends Shot {
  constructor(arena, sp, sprite, V, rnum, rsp) {
    super(arena, sp, sprite);
    this.robotSp = rsp;
    this.robot2Sp = rsp === 10 ? 20 : 10;
    this.pHit = 0;
    this.state = "explode";
  }
  prepareFrame() {
    const a = this.arena;
    const now = a.now();
    if (this.state === "explode") {
      // The beam shows for 1.2 s, but the ray is cast until the sprite goes at 2 s.
      if (this.pHit === 0) {
        const robot = a.robots[this.robotSp];
        const rot = a.sprites.robots[this.robotSp].rotation * DEG;
        const from = onRobot(robot, mounts(robot, "v3").laser ?? [224.5, 262.9, 0]);
        const dir = [Math.cos(5 * DEG) * Math.cos(rot), -Math.sin(5 * DEG), Math.cos(5 * DEG) * Math.sin(rot)];
        if (rayHitsRobot(a, from, dir, a.robots[this.robot2Sp], { ...laserShape(a.robots[this.robot2Sp].rd), floor: true })) {
          a.robots[this.robot2Sp].damage(skada("v3"), "torn");
          a.events.weaponHit?.(robot, "v3");
          this.pHit = 1;
        }
      }
      if (now > this.pstartTime + 2000) this.state = "Remove";
    } else if (this.state === "Remove") {
      a.removeSprite(this.sp);
      this.state = "doneMine";
    }
  }
}

/** behavior 250 "spear behavior": a spear from its barrel, 10 px a frame straight on; 20 to the other robot; walls stop it. */
class Spear extends Shot {
  constructor(arena, sp, sprite, V, rsp, { start, step }) {
    super(arena, sp, sprite);
    this.robotSprite = rsp;
    this.robot2Sp = rsp === 10 ? 20 : 10;
    const robot = arena.robots[rsp];
    // The spear model leaves the gun where it sits on the robot now, pointing as the robot does.
    this.m = onRobot(robot, start);
    this.step = turned(robot, step);
    this.sprite.rotation = arena.sprites.robots[rsp].rotation - 90;
    this.state = "move";
  }
  place() {
    this.sprite.setLoc(1200 + this.m[0] / 20, 200 + this.m[2] / 20);
  }
  prepareFrame() {
    const a = this.arena;
    if (this.state === "move") {
      this.m = [this.m[0] + this.step[0], this.m[1] + this.step[1], this.m[2] + this.step[2]];
      this.place();
      if (this.intersects(this.robot2Sp)) {
        a.robots[this.robot2Sp].damage(skada("v24"), "splitter");
        a.events.weaponHit?.(a.robots[this.robotSprite], "v24");
        this.state = "Remove";
      }
      if (Math.round(Math.hypot(this.sprite.locH - 1200, this.sprite.locV - 400)) > 1000) this.state = "Remove";
      for (const w of [a.sprites.walls[0], a.sprites.walls[1], a.sprites.fences[0], a.sprites.fences[1], a.sprites.walls[2], a.sprites.walls[3]]) {
        if (intersects(this.sprite, w)) {
          this.moveit(w);
          this.state = "Remove";
          break;
        }
      }
    } else if (this.state === "Remove") {
      a.removeSprite(this.sp);
      this.state = "done";
    }
  }
  /** Backs off half a step (the original's loop runs once). */
  moveit(other) {
    const unit = Math.hypot(...this.step) || 1;
    let steps = 0;
    if (intersects(this.sprite, other)) {
      steps = 0.5;
      this.m = this.m.map((v, i) => v - this.step[i] / unit);
      this.place();
    }
    this.m = this.m.map((v, i) => v + (steps * this.step[i]) / unit);
    this.place();
  }
}

/** behavior 238 "disc behavior": a razor disc, 10 px a frame, off walls and ploughs; 10 to whichever robot it meets (its thrower too, after 2 frames). */
class Disc extends Shot {
  constructor(arena, sp, sprite, V, rsp) {
    super(arena, sp, sprite);
    this.robotSp = rsp;
    this.robot2Sp = rsp === 10 ? 20 : 10;
    this.dx = 0;
    this.dy = 0;
    this.pCounter = 0;
    this.pSTill = undefined;
    this.state = "fire";
  }
  prepareFrame() {
    const a = this.arena;
    switch (this.state) {
      case "fire": {
        const robot = a.robots[this.robotSp];
        const place = mounts(robot, "v26");
        const z = turned(robot, place.discZ);
        this.dx = -10 * z[0];
        this.dy = -10 * z[2];
        this.state = "move";
        const at = onRobot(robot, place.disc);
        [this.x, this.y] = [1200 + at[0] / 20, 200 + at[2] / 20];
        this.pCounter = 0;
        this.lastx = this.x;
        this.lasty = this.y;
        break;
      }
      case "move": {
        this.pCounter++;
        let skala = Math.hypot(this.x - this.lastx, this.y - this.lasty) * 0.1;
        if (skala === 0) {
          if (this.pCounter > 10) {
            this.pSTill = (this.pSTill ?? 0) + 1;
            if (this.pSTill > 1) this.state = "explode";
          } else skala = 0.001;
        }
        if (skala > 0) this.pSTill = 0;
        this.lastx = this.x;
        this.lasty = this.y;
        this.x += this.dx;
        this.y += this.dy;
        this.sprite.setLoc(this.x, this.y);
        if (this.pCounter > 2) {
          for (const sp of [this.robotSp, this.robot2Sp]) {
            if (this.intersects(sp)) {
              a.robots[sp].damage(skada("v26"), "splitter");
              if (sp === this.robot2Sp) a.events.weaponHit?.(a.robots[this.robotSp], "v26");
              this.pstartTime = a.now();
              this.state = "explode";
            }
          }
        }
        const s = a.sprites;
        if ([s.fences[0], s.fences[1], s.walls[0], s.walls[1]].some((w) => intersects(this.sprite, w))) {
          this.x = this.lastx;
          this.y = this.lasty;
          this.dx = -this.dx;
          this.pCounter = 11;
        }
        if ([s.walls[2], s.walls[3]].some((w) => intersects(this.sprite, w))) {
          this.x = this.lastx;
          this.y = this.lasty;
          this.dy = -this.dy;
          this.pCounter = 11;
        }
        if (Math.round(Math.hypot(this.sprite.locH - 1200, this.sprite.locV - 400)) > 1000) this.state = "Remove";
        for (const q of a.gPlog) {
          const qs = a.spriteOf(q.sp);
          if (qs && intersects(qs, this.sprite)) {
            const norm = qs.rotation + 360;
            const vink = getAngle(this.dx, this.dy);
            const nyvink = norm + (norm - vink);
            this.dx = 10 * Math.cos(nyvink * DEG);
            this.dy = 10 * Math.sin(nyvink * DEG);
            return;
          }
        }
        break;
      }
      case "explode":
        this.state = "explode2";
        break;
      case "explode2":
        if (a.now() > this.pstartTime + 5000) this.state = "Remove";
        break;
      case "Remove":
        this.state = "done";
        a.removeSprite(this.sp);
        break;
      default:
        break;
    }
  }
}

/** behaviors 11 "smash" and 27 "rocketsmoke": a blast's flash or a rocket's trail; they hold a channel for 1.2 s. */
class Flash extends Shot {
  constructor(arena, sp, sprite) {
    super(arena, sp, sprite);
    this.state = "on";
  }
  prepareFrame() {
    if (this.state === "on" && this.arena.now() > this.pstartTime + 1200) this.state = "Remove";
    else if (this.state === "Remove") {
      this.arena.removeSprite(this.sp);
      this.state = "done";
    }
  }
}

export const SHOT_CLASSES = { mine: Mine, nail: Nail, lim: Glue, oil: Oil, charge: Charge, throwfire: Throwfire, laser: LaserBeam, spear: Spear, disc: Disc, smash: Flash, rocketsmoke: Flash };
