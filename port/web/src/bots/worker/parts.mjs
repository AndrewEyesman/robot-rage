// What the bot needs from the game's part table (robotwars script 49, as
// port/web/src/parts.ts has it): weight, engine use and damage per part, the wheels'
// grip and turning (arena104 wheel behaviors 19-23), and what each weapon does to the
// opponent's robot, so the bot only takes on robots whose weapons it can simulate.

/** vikt (weight), kwh (engine use) and skada (damage). Wheels have no weight in the table. */
export const PARTS = {
  r1: { vikt: 2 }, r2: { vikt: 3.5 }, r3: { vikt: 5 },
  t1: { vikt: 1 }, t2: { vikt: 1.7 }, t3: { vikt: 2 },
  ma1: { vikt: 2, kwh: 20 }, mb1: { vikt: 1.8, kwh: 10 }, ma2: { vikt: 3.5, kwh: 30 },
  mb2: { vikt: 3, kwh: 20 }, ma3: { vikt: 4.5, kwh: 40 }, mb3: { vikt: 4, kwh: 30 },
  b1: { vikt: 1 }, b2: { vikt: 1 }, b3: { vikt: 1 },
  v13: { vikt: 3, skada: 2 }, v2: { vikt: 5, skada: 10 }, v15: { vikt: 3, skada: 0 }, v6: { vikt: 4, skada: 2 },
  v7: { vikt: 2, skada: 3 }, v8: { vikt: 3, skada: 7 }, v14: { vikt: 3, skada: 0 }, v10: { vikt: 2, skada: 4 },
  v11: { vikt: 2, skada: 4 }, v12: { vikt: 4, skada: 5 }, v21: { vikt: 3, skada: 300 }, v22: { vikt: 3, skada: 0 },
  v23: { vikt: 1, skada: 0 }, v24: { vikt: 2, skada: 20 }, v25: { vikt: 4, skada: 0 }, v26: { vikt: 4, skada: 10 },
  v1: { vikt: 3, skada: 15 }, v9: { vikt: 4, skada: 2 }, v4: { vikt: 3, skada: 25 }, v16: { vikt: 2, skada: 25 },
  v17: { vikt: 2, skada: 25 }, v3: { vikt: 1, skada: 10 }, p1: {}, v31: { vikt: 3, skada: 100 }, v32: { vikt: 4, skada: 10 },
  v33: { vikt: 1, skada: 10 }, v34: { vikt: 3, skada: 0 }, v35: { vikt: 2, skada: 2 }, v36: { vikt: 3, skada: 0 },
  v37: { vikt: 0, skada: 0 }, p2: {},
  h1: {}, h2: {}, h3: {}, h4: {}, h5: {},
};

/** The wheel behaviors' turnRadius and slip (arena104 scripts 19-23). */
export const WHEELS = {
  h1: { turnRadius: 5.8, slip: 0.95 },
  h2: { turnRadius: 2.5, slip: 0.9 },
  h3: { turnRadius: 1.5, slip: 0.5 },
  h4: { turnRadius: 3.6, slip: 0.93 },
  h5: { turnRadius: 3.4, slip: 0.8 },
};

/**
 * Every weapon script in arena104 (27 of them; the cameras v23 and v37 have none), by
 * what it can do to the other robot, and whether the bot simulates it (sim.mjs for the
 * contact weapons, weapons.mjs for the rest). `contact`: a map sprite that hits by
 * intersecting the other robot; `self`: affects only its own robot; `dropped`: sprites
 * left on the floor; `projectile`: shots; `grab`, `stun`, `area`: the claw, EMP, kamikaze.
 */
export const WEAPONS = {
  v6: { name: "Plow", script: 34, kind: "self", note: "sweeps mines, nails, charges and discs (gPlog), never hits the robot", supported: true },
  v7: { name: "Dagger", script: 35, kind: "contact", note: "passive spike: bounce and 3 damage per hit (gLastHitTime, 400 ms)", supported: true },
  v8: { name: "Power Axe", script: 36, kind: "contact", note: "a press swings; 34 px ahead at the end of the swing: 7 damage", supported: true },
  v10: { name: "Drill", script: 37, kind: "contact", note: "held: spins up; contact bounces, 4 damage when spun up (500 ms)", supported: true },
  v11: { name: "Saw", script: 38, kind: "contact", note: "as the drill, 4 damage", supported: true },
  v12: { name: "Rolling Pin", script: 39, kind: "contact", note: "as the drill, 5 damage", supported: true },
  v22: { name: "Armour Regenerator", script: 233, kind: "self", note: "repairs its own robot's armour", supported: true },
  v23: { name: "Rear-View Camera", script: null, kind: "self", note: "a camera view, no script in the arena", supported: true },
  v25: { name: "Flash Bombs", script: 236, kind: "self", note: "whites out the opponent's screen; no damage, nothing on the map", supported: true },
  v33: { name: "Force Field", script: 245, kind: "self", note: "gShield on its own robot only", supported: true },
  v34: { name: "Cloaking Device", script: 246, kind: "self", note: "fades its own robot's look", supported: true },
  v37: { name: "Spy Cam", script: null, kind: "self", note: "a camera view, no script in the arena", supported: true },
  v1: { name: "Land Mines", script: 29, kind: "dropped", note: "20 mines (28): armed after 300 ms off its layer; 15 damage and a hop", supported: true },
  v13: { name: "Nail Spreader", script: 41, kind: "dropped", note: "25 nails (40): 2 damage, then 2 s of rest", supported: true },
  v14: { name: "Glue Spreader", script: 43, kind: "dropped", note: "10 puddles (42): a robot in one keeps 3/4 of its drift a frame", supported: true },
  v15: { name: "Oil Spreader", script: 45, kind: "dropped", note: "10 puddles (44): slip 0.97 while on one", supported: true },
  v32: { name: "Remote Charges", script: 244, kind: "dropped", note: "10 charges (253), set off on the next press: 10 by distance and a hop", supported: true },
  v2: { name: "Flame Thrower", script: 30, kind: "projectile", note: "20 flames (25), 500 ms apart, 3 px a frame for 2 s along the heading: 10", supported: true },
  v3: { name: "Laser Cannon", script: 31, kind: "projectile", note: "a beam (26) 5 degrees down for 2 s, 10 once: the 3D ray at part bounds", supported: true },
  v4: { name: "Grenade Launcher", script: 32, kind: "projectile", note: "10 grenades, bouncing, off after 35 frames: 25 by 3D distance and a hop", supported: true },
  v16: { name: "Guided Missiles", script: 46, kind: "projectile", note: "4 rockets steered by the robot's heading: 25 by 3D distance", supported: true },
  v17: { name: "Heat-Seeking Missiles", script: 47, kind: "projectile", note: "4 homing rockets: 25 by 3D distance", supported: true },
  v24: { name: "Spear Gun", script: 235, kind: "projectile", note: "5 spears (250) at 10 px a frame: 20; rams like a spike for a fifth", supported: true },
  v26: { name: "Razor Discs", script: 237, kind: "projectile", note: "20 discs (238) at 10 px a frame off walls: 10", supported: true },
  v9: { name: "The Claw", script: 24, kind: "grab", note: "its owner's client catches (fastiklo) and lets go (lossiklo): the held robot #fast, the holder #slow", supported: true },
  v21: { name: "Kamikaze Bomb", script: 232, kind: "area", note: "3 s, then 300 by distance (#kami); the victim's client sends TIE or NOTIE", supported: true },
  v31: { name: "Mini-Robot", script: 243, kind: "projectile", note: "remote car driven by its owner's client: minigo / setmini / miniboom, 100 by distance", supported: true },
  v35: { name: "Mini-Gun", script: 247, kind: "projectile", note: "spun up, a ray every 3 frames at the robot's parts (their bounds): 2", supported: true },
  v36: { name: "EMP Bombs", script: 248, kind: "stun", note: "3 bombs: stuns (100-200 px) or scrambles (200-400 px) the other robot's keys for 10 s", supported: true },
};

/** robotwars monteringsplats: where a weapon is mounted ("f", "b" or "t"). */
export function mountedAt(rd, id) {
  const i = (rd.vapen ?? []).indexOf(id);
  return i >= 0 ? rd.wpnPos?.[i] : undefined;
}

/** The installed weapons in a robot description that the bot can't simulate (any not in WEAPONS). */
export function unsupportedWeapons(rd) {
  return (rd.vapen ?? []).filter((v) => !WEAPONS[v]?.supported);
}
