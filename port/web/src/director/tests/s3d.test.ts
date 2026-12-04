// 3D transforms (s3d/vector.ts, nodes.ts) on mirrored and scaled nodes. Every model in
// the game's W3D files sits under a "Scene Root" that mirrors z, and the arena gives
// each robot part its world transform, so the weapons are mirrored nodes. The expected
// matrices were printed by Adobe's player (tools/reference/refeval.sh on a model in
// member "robot1", standalone arena104), column by column as string(transform) prints.

import * as THREE from 'three';
import { ParticleSystem, type ParticleParams } from '../s3d/particles';
import { PARTICLE_DEFAULTS } from '../s3d/resources';
import { Group3D, transform, vector, type Shockwave3dMember, type Transform } from '../s3d';
import { describe, eq, ok, test } from './harness';

const SOURCE = 'Adobe measurement (refeval.sh, 2026-10-24)';

/** Nodes under a world group (the transforms don't need a member's file). */
function world() {
  const root = new Group3D('World', {} as Shockwave3dMember);
  return {
    newModel(name: string) {
      const n = new Group3D(name, {} as Shockwave3dMember);
      root.attach(n, false);
      return n;
    },
  };
}

/** scale(1, 1, -1), rotate(0, 30, 0), position (10, 20, 30): a mirrored part's transform. */
function mirrored(): Transform {
  const t = transform();
  t.scale = vector(1, 1, -1);
  t.rotate(0, 30, 0);
  t.position = vector(10, 20, 30);
  return t;
}

function scaled(): Transform {
  const t = transform();
  t.scale = vector(2, 2, 2);
  t.rotate(0, 30, 0);
  t.position = vector(10, 20, 30);
  return t;
}

function near(t: Transform, expected: number[], what: string) {
  const got = Array.from({ length: 16 }, (_, i) => t.getAt(i + 1));
  if (got.some((g, i) => Math.abs(g - expected[i]) > 1e-4)) {
    throw new Error(`${what}: expected ${expected.map((x) => x.toFixed(5))}, got ${got.map((x) => x.toFixed(5))}`);
  }
}

const vnear = (v: { x: number; y: number; z: number }, e: [number, number, number], what: string) =>
  ok(Math.abs(v.x - e[0]) < 1e-4 && Math.abs(v.y - e[1]) < 1e-4 && Math.abs(v.z - e[2]) < 1e-4, `${what}: expected ${e}, got ${[v.x, v.y, v.z]}`);

const M0 = [0.86603, 0, -0.5, 0, 0, 1, 0, 0, -0.5, 0, -0.86603, 0, 10, 20, 30, 1];

describe('3d transforms', () => {
  test('a mirror reads as a negative z scale, the rest as rotation', SOURCE, () => {
    const a = transform();
    a.scale = vector(-1, 1, 1);
    near(a, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 'matrix');
    vnear(a.scale, [1, 1, -1], 'scale');
    const r = a.rotation;
    vnear(vector(Math.abs(r.x), r.y, Math.abs(r.z)), [180, 0, 180], 'rotation');
    near(mirrored(), M0, 'mirrored()');
    vnear(mirrored().scale, [1, 1, -1], 'scale');
    vnear(mirrored().rotation, [0, 30, 0], 'rotation');
  });

  test('rotate (#self) turns about the unmirrored axes', SOURCE, () => {
    const w = world();
    const m = w.newModel('t1');
    m.transform = mirrored();
    m.rotate(40, 0, 0);
    near(m.transform, [0.86603, 0, -0.5, 0, 0.32139, 0.76604, 0.55667, 0, -0.38302, 0.64279, -0.66341, 0, 10, 20, 30, 1], 'rotate(40, 0, 0)');
    m.transform = mirrored();
    m.rotate(0, 0, 40);
    near(m.transform, [0.66341, 0.64279, -0.38302, 0, -0.55667, 0.76604, 0.32139, 0, -0.5, 0, -0.86603, 0, 10, 20, 30, 1], 'rotate(0, 0, 40)');
  });

  test('rotate(point, axis, angle) pivots about an unscaled, unmirrored point', SOURCE, () => {
    const w = world();
    const m = w.newModel('t1');
    m.transform = mirrored();
    m.rotate(vector(0, 0, 100), vector(1, 0, 0), 40);
    near(m.transform, [0.86603, 0, -0.5, 0, 0.32139, 0.76604, 0.55667, 0, -0.38302, 0.64279, -0.66341, 0, 21.69778, 84.27876, 50.26115, 1], 'mirrored');
    m.transform = scaled();
    m.rotate(vector(0, 0, 100), vector(1, 0, 0), 40);
    near(m.transform, [1.73205, 0, -1, 0, 0.64279, 1.53209, 1.11334, 0, 0.76604, -1.28558, 1.32683, 0, 21.69778, 84.27876, 50.26115, 1], 'scaled');
  });

  test('translate (#self) moves along the unscaled, unmirrored axes', SOURCE, () => {
    const w = world();
    const m = w.newModel('t1');
    m.transform = mirrored();
    m.translate(1, 2, 3);
    vnear(m.transform.position, [12.36602, 22, 32.09808], 'mirrored');
    m.transform = scaled();
    m.translate(1, 2, 3);
    vnear(m.transform.position, [12.36602, 22, 32.09808], 'scaled');
  });

  test('transform.rotation keeps a mirror; transform.scale replaces it', SOURCE, () => {
    const w = world();
    const m = w.newModel('t1');
    m.transform = mirrored();
    m.transform.rotation = vector(0, -90, 0);
    near(m.transform, [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 10, 20, 30, 1], 'rotation');
    m.transform = mirrored();
    m.transform.scale = vector(2, 3, 4);
    near(m.transform, [1.73205, 0, -1, 0, 0, 3, 0, 0, 2, 0, 3.4641, 0, 10, 20, 30, 1], 'scale');
    m.transform = mirrored();
    m.scale(2, 3, 4);
    near(m.transform, [1.73205, 0, -1, 0, 0, 3, 0, 0, -2, 0, -3.4641, 0, 10, 20, 30, 1], 'node scale()');
  });

  test('pointAt keeps the world mirror, its rotation facing the target', SOURCE, () => {
    const w = world();
    const m = w.newModel('t1');
    m.transform = mirrored();
    m.pointAt(vector(100, 20, 30));
    near(m.transform, [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 10, 20, 30, 1], 'mirrored');
    const c = w.newModel('t2');
    m.transform = mirrored();
    m.addChild(c, 'preserveParent');
    c.transform = transform();
    c.transform.position = vector(5, 0, 0);
    c.pointAt(vector(100, 20, 30));
    near(c.transform, [-0.52505, 0, -0.85107, 0, 0, 1, 0, 0, 0.85107, 0, -0.52505, 0, 5, 0, 0, 1], 'under a mirrored parent (local)');
    near(c.getWorldTransform(), [-0.02917, 0, 0.99957, 0, 0, 1, 0, 0, 0.99957, 0, 0.02917, 0, 14.33013, 20, 27.5, 1], 'under a mirrored parent (world)');
    c.transform = transform();
    c.transform.scale = vector(2, 3, 4);
    c.pointAt(vector(100, 20, 30));
    near(c.getWorldTransform(), [0, 0, 2, 0, 0, 3, 0, 0, 4, 0, 0, 0, 10, 20, 30, 1], 'scaled, under a mirrored parent (world)');
  });

  test('relative to a mirrored node: its matrix axes', SOURCE, () => {
    const w = world();
    const a = w.newModel('t1');
    const b = w.newModel('t2');
    a.transform = mirrored();
    b.transform = scaled();
    b.translate(0, 0, 10, a);
    vnear(b.transform.position, [5, 20, 21.33975], 'translate');
    b.transform = scaled();
    b.rotate(40, 0, 0, a);
    near(b.transform, [1.73205, 0, -1, 0, -0.64279, 1.53209, -1.11334, 0, 0.76604, 1.28558, 1.32683, 0, 10, 20, 30, 1], 'rotate');
    eq(String(a.transform.zAxis), String(vector(-0.5, 0, -0.86603)), 'zAxis');
  });
});

// Particles (s3d/particles.ts), measured in Adobe's player drawing with its OpenGL renderer.
describe('3d particles', () => {
  const ADOBE = 'Adobe measurement (OpenGL renderer, 2026-12-03)';
  interface Inside {
    pos: Float32Array;
    alive: Uint8Array;
  }
  const make = (p: Partial<ParticleParams>) =>
    new ParticleSystem({ ...PARTICLE_DEFAULTS, angle: 0, minSpeed: 400, maxSpeed: 400, lifeTime: 2100, mode: 'burst', loop: false, numParticles: 50, ...p }, new THREE.Texture(), new THREE.Vector3());
  const run = (s: ParticleSystem, seconds: number, hz: number, fps: number) => {
    for (let i = 0; i < Math.round(seconds * hz); i++) s.update(1 / hz, fps);
    return s as unknown as Inside;
  };
  const alive = (s: ParticleSystem) => (s as unknown as Inside).alive.reduce((a, b) => a + b, 0);
  const close = (got: number, want: number, within: number, what: string) => ok(Math.abs(got - want) <= within, `${what}: ${got.toFixed(1)}, expected ${want}`);

  test('gravity adds to the speed once per frame of the movie, at any display rate', ADOBE, () => {
    // 2 s at 8.6 frames a second.
    for (const hz of [60, 144]) {
      close(run(make({ gravity: [0, -20, 0] }), 2, hz, 8.6).pos[1], -344, 12, `-20 at ${hz} Hz`);
      close(run(make({ gravity: [0, -5, 0] }), 2, hz, 8.6).pos[1], -89, 5, `-5 at ${hz} Hz`);
    }
  });

  test('drag takes its percentage once per frame of the movie', ADOBE, () => {
    // 400 units a second at 8.6 frames: 15% stops the particles about 275 units out, at 16 frames about 155.
    for (const hz of [60, 144]) {
      close(run(make({ drag: 15 }), 2, hz, 8.6).pos[0], 278, 12, `8.6 fps at ${hz} Hz`);
      close(run(make({ drag: 15 }), 2, hz, 16).pos[0], 153, 8, `16 fps at ${hz} Hz`);
    }
  });

  test('a stream starts empty, and looping again brings it back mid-flight', ADOBE, () => {
    const s = make({ mode: 'stream', lifeTime: 1000, numParticles: 100 });
    run(s, 0.1, 60, 20);
    ok(alive(s) > 0 && alive(s) < 30, `${alive(s)} of 100 after a tenth of its life`);
    run(s, 2, 60, 20);
    eq(alive(s), 0, 'without loop each is emitted once');
    s.set({ loop: true });
    const { pos } = run(s, 0.02, 50, 20);
    const xs = Array.from({ length: 100 }, (_, i) => pos[i * 3]);
    eq(alive(s), 100, 'all back');
    ok(Math.min(...xs) < 80 && Math.max(...xs) > 320, `spread along the stream: ${Math.min(...xs).toFixed(0)} to ${Math.max(...xs).toFixed(0)}`);
  });

  test('setting numParticles or lifeTime fires a burst again, another property does not', ADOBE, () => {
    for (const [change, again] of [[{ numParticles: 50 }, 50], [{ lifeTime: 2099 }, 50], [{ minSpeed: 300 }, 0]] as const) {
      const s = make({});
      run(s, 2.5, 60, 20);
      eq(alive(s), 0, 'burnt out');
      s.set(change);
      run(s, 0.1, 60, 20);
      eq(alive(s), again, JSON.stringify(change));
    }
  });
});
