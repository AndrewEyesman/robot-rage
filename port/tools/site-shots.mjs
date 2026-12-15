// The site's screenshots, for link previews and the about page (port/web/about.html), into
// port/assets/site (served as /assets/site, never committed: they show the game's art).
//
//   node port/tools/site-shots.mjs
//
//   og.jpg, arena.jpg   Training in the rooftop arena at 1200x630 (the link preview size), from
//                       the arena dev page: needs the dev server (cd port/web && npx vite)
//   workshop.jpg        the garage's workshop: regress.mjs's approved garage-workshop.png
//
// Needs ImageMagick (magick). Copy port/assets/site to the host after.
import { chromium } from 'playwright-core';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = join(ROOT, 'port/assets/site');
const DEV = process.env.PORT_URL ?? 'http://127.0.0.1:8092';
mkdirSync(OUT, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'rr-shots-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

function jpeg(from, to) {
  const r = spawnSync('magick', [from, '-strip', '-quality', '82', to], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`magick ${from}: ${r.stderr || r.error}`);
  console.log(`  ${to}`);
}

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome-stable',
  headless: true,
  args: ['--headless=new', '--mute-audio', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=gl'],
});
try {
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 })).newPage();
  await page.goto(`${DEV}/index.html?parts=r1,h2,ma1,b1,v6&pos=f&pansar=50&name=Crusher`);
  // Ready, then a little driving so the robot isn't square in the middle.
  await page.waitForFunction(() => String(window.__player?.sprite?.(10)?.getProp?.('state')) === '#move', null, { timeout: 30000 }).catch(() => page.waitForTimeout(8000));
  await page.waitForTimeout(1000);
  for (const [key, ms] of [['ArrowUp', 1500], ['ArrowLeft', 400]]) {
    await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    await page.keyboard.up(key);
  }
  await page.waitForTimeout(500);
  const arena = join(tmp, 'arena.png');
  await page.screenshot({ path: arena });
  jpeg(arena, join(OUT, 'og.jpg'));
  jpeg(arena, join(OUT, 'arena.jpg'));
} finally {
  await browser.close();
}

const workshop = join(ROOT, '.cache/regress/approved/garage-workshop.png');
if (existsSync(workshop)) jpeg(workshop, join(OUT, 'workshop.jpg'));
else console.log(`  no ${workshop}: run node port/tools/regress.mjs garage-workshop --approve first`);
