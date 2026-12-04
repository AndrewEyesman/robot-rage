// Check that weapons are drawn where the game has them: fire each in Training and, at every
// display frame, compare the drawn models with their places after the last two movie frames
// (smooth drawing must stay between them) and new particles with their emitters.
//
//   node port/tools/stray-check.mjs [port app=http://127.0.0.1:8092] [part:pos ...]
//
// E.g. v24:f is the spear gun at the front. Without a list: the spear gun, guided missiles,
// laser and razor discs (docs/port-issues.md #91, #96). Exits non-zero on a stray.
import { chromium } from 'playwright-core';

const [APP = 'http://127.0.0.1:8092', ...list] = process.argv.slice(2);
const weapons = list.length ? list : ['v24:f', 'v16:t', 'v3:t', 'v26:f'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome-stable', headless: true,
  args: ['--headless=new', '--mute-audio', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=gl'],
});

/** In the page: collects strays in window.strays while window.rec is set. */
function watch() {
  const P = __player, w = P.globals.world, scene = w.scene;
  const V = w.group('world').obj.position.constructor; // Vector3
  let cyc = -1, prev = new Map(), cur = new Map();
  window.strays = new Map();
  window.frames3d = 0;
  const name = (m) => m.name + '<' + (m.parent?.name ?? '');
  const probe = (M) => [new V().setFromMatrixPosition(M), new V(0, 0, 20).applyMatrix4(M)];
  const shown = (m) => String(m.visibility) !== '#none' && m.isInWorld();
  const prep = w.prepare.bind(w);
  w.prepare = () => {
    prep();
    if (cyc !== P.frameCycles) { cyc = P.frameCycles; prev = cur; cur = new Map(); }
    for (const m of w.models) cur.set(m, { s: shown(m), p: probe(m.obj.matrixWorld) });
  };
  const seg = (q, a, b) => { const d = b.clone().sub(a), l = d.lengthSq(); const t = l ? Math.max(0, Math.min(1, q.clone().sub(a).dot(d) / l)) : 0; return q.distanceTo(a.clone().addScaledVector(d, t)); };
  const note = (k, d, extra) => { const o = strays.get(k); if (!o) strays.set(k, { n: 1, d: Math.round(d), extra }); else { o.n++; if (d > o.d) { o.d = Math.round(d); o.extra = extra; } } };
  scene.onBeforeRender = () => {
    if (!window.rec) return;
    window.frames3d++;
    for (const m of w.models) {
      const c = cur.get(m); if (!c?.s) continue;
      const pr = prev.get(m); const from = pr?.s ? pr : c;
      if (!m.particles) probe(m.obj.matrixWorld).forEach((q, i) => {
        const d = seg(q, from.p[i], c.p[i]);
        if (d > 60) note(name(m) + (i ? ' end' : ''), d, 'at ' + q.toArray().map(Math.round) + ' should be ' + c.p[i].toArray().map(Math.round));
      });
      const s = m.particles;
      if (s) for (let i = 0; i < s.count; i++) if (s.alive[i] && s.age[i] < 0.05) {
        const q = new V(s.pos[i * 3], s.pos[i * 3 + 1], s.pos[i * 3 + 2]).applyMatrix4(m.obj.matrixWorld);
        const e = s.emitter.clone().applyMatrix4(m.obj.matrixWorld);
        const d = q.distanceTo(e);
        if (d > 150 + s.p.maxSpeed * 0.06) note('particles ' + name(m), d, 'born at ' + q.toArray().map(Math.round) + ' emitter ' + e.toArray().map(Math.round));
        if (e.length() < 5 ) note('particles at centre ' + name(m), 0, '');
      }
    }
  };
}

let failed = 0;
for (const weapon of weapons) {
  const [part, pos] = weapon.split(':');
  const p = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await p.goto(`${APP}/index.html?layout=original&parts=r3,t3,h2,mb3,b3,${part}&pos=${pos}`);
  await p.waitForFunction(() => String(window.__player?.sprite?.(10)?.scriptInstanceList?.find?.((b) => b.InitRobot)?.state) === '#move', null, { timeout: 45000 });
  await sleep(2500);
  await p.evaluate(watch);
  for (const angle of [30, 140]) {
    await p.evaluate((a) => {
      window.rec = 0;
      const r = __player.sprite(10).scriptInstanceList.find((b) => b.InitRobot);
      Object.assign(r, { x: 200, y: 100, angle: a, lastx: 200, lasty: 100, lastangle: a, dx: 0, dy: 0, speed: 0 });
    }, angle);
    await sleep(400);
    await p.evaluate(() => { window.rec = 1; });
    await p.keyboard.press('z', { delay: 200 });
    await sleep(2500);
  }
  const { strays, fired } = await p.evaluate(() => ({ fired: window.frames3d, strays: [...window.strays].map(([k, v]) => `    ${k}: ${v.n} frames, off by ${v.d} (${v.extra})`) }));
  const ok = !strays.length && fired > 50;
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${part}: ${strays.length} strays in ${fired} frames${strays.length ? '\n' + strays.slice(0, 6).join('\n') : ''}`);
  await p.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
