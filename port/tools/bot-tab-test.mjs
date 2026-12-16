// Checks a bot match played in the player's own tab (port/web/src/bots/tabbot.ts,
// docs/bots.md) end to end, through the real lobby: a game server with two bots and a
// dev server of its own, a headless Chrome tab logged in as Regress (ranked, the bots'
// ranking band). The tab goes to the bots' room, sees the bot listed, opens its card,
// challenges it and plays: nothing to or from the bot goes over a socket, the bot's
// robot moves with a position every frame and next to no measured delay, the player's
// round won (the bot's robot broken from the check) is reported and paid as credits, and
// leaving the match ends it.
//
//   node port/tools/bot-tab-test.mjs        (starts and stops its own servers; never 8090)
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((done) => {
  const srv = createServer().listen(0, '127.0.0.1', () => {
    const { port } = srv.address();
    srv.close(() => done(port));
  });
});
const SERVER_PORT = await freePort();
const DEV_PORT = await freePort();
const APP = `http://127.0.0.1:${DEV_PORT}`;
const OUT = process.env.REGRESS_OUT || join(ROOT, '.cache/regress/out');
mkdirSync(OUT, { recursive: true });

let failed = 0;
const check = (ok, what) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  return ok;
};

// ------------------------------------------------------------------ fixture

const children = [];
process.on('exit', () => children.forEach((c) => c.kill('SIGTERM')));
process.on('SIGINT', () => process.exit(130));
async function waitFor(url, ms = 60000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await sleep(300);
  }
  throw new Error(`${url} didn't come up`);
}
const dir = mkdtempSync(join(tmpdir(), 'rr-bottab-'));
mkdirSync(join(dir, 'data'));
writeFileSync(join(dir, 'data/db.json'), readFileSync(join(ROOT, 'port/tools/regress-seed.json')));
mkdirSync(join(dir, 'public'));
symlinkSync(join(ROOT, 'public/game'), join(dir, 'public/game'));
copyFileSync(join(ROOT, 'public/index.html'), join(dir, 'public/index.html'));
// Tier 0's two bots (Regress's score, 10, is in their band).
const bots = ['RageBot', 'Tinkerdent'].map((name, i) => ({
  login: `${name.toLowerCase()}@bot.robotrage`, robotName: name, address: `10.0.${i}.0`, tier: 0,
  tokenSha256: createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex'),
}));
writeFileSync(join(dir, 'bots.json'), JSON.stringify(bots));
const serverLog = [];
const server = spawn('node', ['server/index.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(SERVER_PORT), DATA_DIR: join(dir, 'data'), PUBLIC_DIR: join(dir, 'public'), ICE_SERVERS: '', IRC_REQUIRE_SESSION: '1', MAP_REQUIRE_SESSION: '1', BOT_CONFIG_FILE: join(dir, 'bots.json') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => serverLog.push(d.toString()));
server.stderr.on('data', (d) => serverLog.push(d.toString()));
children.push(server);
await waitFor(`http://127.0.0.1:${SERVER_PORT}/game/main.ini`);
children.push(spawn('npx', ['vite', '--port', String(DEV_PORT), '--strictPort'], { cwd: join(ROOT, 'port/web'), env: { ...process.env, RR_SERVER: `http://127.0.0.1:${SERVER_PORT}`, VITE_CACHE_DIR: join(dir, 'vite') }, stdio: 'ignore' }));
await waitFor(`${APP}/game.html`);
console.log(`fixture: game server :${SERVER_PORT} (${dir}), dev server ${APP}`);

// ------------------------------------------------------------------ the tab

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome-stable',
  headless: true,
  args: ['--headless=new', '--mute-audio', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=gl', '--autoplay-policy=no-user-gesture-required'],
});
const ctx = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const consoleLog = [];
const errors = [];
const T0 = Date.now();
page.on('console', (m) => {
  consoleLog.push(`${((Date.now() - T0) / 1000).toFixed(2)} ${m.text().slice(0, 400)}`);
  if (m.type() === 'error' && /script error|TypeError|ReferenceError/.test(m.text())) errors.push(m.text().slice(0, 300));
});
page.on('pageerror', (e) => errors.push(e.message));
// Every socket the page opens.
await page.addInitScript(() => {
  window.__sockets = [];
  const Real = window.WebSocket;
  window.WebSocket = class extends Real {
    constructor(...a) {
      super(...a);
      window.__sockets.push(String(a[0]));
    }
  };
});
// A fresh dev server optimizes its dependencies on the first page and may reload it:
// let it, and load the bot's lazy chunk once, before the check's page.
await page.goto(`${APP}/game.html`);
await page.waitForFunction(() => window.__player, null, { timeout: 30000 });
await page.evaluate(() => import('/src/bots/engine.ts').then((m) => m.loadBotEngine()));
await sleep(2000);
await page.goto(`${APP}/lobby-dev.html?email=regress@home.lan&password=rage2005&robot=Regress&trace`);
await page.waitForFunction(() => window.__player, null, { timeout: 15000 });
await page.evaluate(async () => {
  window.__sym = (await import('/src/lingo/index.ts')).sym;
});
const ev = (expr) => page.evaluate((e) => {
  const p = window.__player;
  const sym = window.__sym;
  void p, sym;
  return eval(e);
}, expr);
async function expect(what, expr, ms = 5000) {
  const until = Date.now() + ms;
  let last;
  while (Date.now() < until) {
    try {
      if ((last = await ev(expr))) return check(true, what);
    } catch (e) {
      last = e.message;
    }
    await sleep(100);
  }
  return check(false, `${what} (${JSON.stringify(last)?.slice(0, 200)})`);
}
async function click(x, y) {
  await page.mouse.move(x, y);
  await sleep(60);
  await page.mouse.down();
  await sleep(100);
  await page.mouse.up();
  await sleep(250);
}
const clickAt = async (expr) => click(...(await ev(expr)));
const LINE_OF = (name) => `(() => { const b = p.sprite(9).bounds; const i = p.member('rvtext').text.split('\\r').findIndex((l) => l.startsWith('${name}\\t')); if (i < 0) throw new Error('no line'); return [b.left + 40, b.top + 13 * i + 6]; })()`;
const CARD_OF = (name) =>
  `String(p.frameScript.pState) === '#waiting' && p.frameScript.pchallengestate === 1 && String(p.globals.gRobotData?.getaProp(sym('robotname'))) === '${name}'`;

try {
  if (!(await expect('Regress reached the lobby', `p.movie.name === 'lobby060_' && p.frame >= 10`, 30000))) throw new Error('no lobby');
  await sleep(1500);
  // The bots' room: country rw14, its first room (e).
  await clickAt(`(() => { const s = p.sprites.find((s) => s?.scriptInstanceList?.some((b) => String(b.pCountry) === 'rw14')); const r = s.bounds; return [(r.left + r.right) / 2, (r.top + r.bottom) / 2]; })()`);
  await sleep(2000);
  await click(40, 107);
  await expect('Regress in the bots\' room', `String(p.globals.gRoom.pRoom) === 'rw14e'`, 5000);
  await expect('both bots are listed, marked [AI]', `['RageBot', 'Tinkerdent'].every((n) => p.member('rvtext').text.split('\\r').some((l) => l.startsWith('[AI] ' + n + '\\t')))`, 15000);
  await clickAt(LINE_OF('[AI] RageBot'));
  await expect("RageBot's card opens, its ping answered", CARD_OF('RageBot'), 15000);
  await expect('the card says the match pays credits', `p.sprites.some((s) => /fight for credits only/.test(s?.member?.text ?? ''))`, 3000);
  await click(560, 435);
  await expect('CHALLENGE: on to the arena as player 2', `p.movie.name === 'arena104' && p.globals.gPlayerNumber === 2`, 30000);
  await expect('the round starts (both robots moving)', `String(p.frameScript?.state) === '#idle' && String(p.sprite(20).getProp('state')) === '#move' && String(p.sprite(10).getProp('state')) === '#move'`, 30000);
  check((await ev(`window.__sockets.filter((u) => u.includes('/ws/p2p/connect')).length`)) === 0, 'no relay connection to the bot (its card ping and match stay in the tab)');
  // Count the bot's "!" messages and watch its robot for two seconds.
  await ev(`(() => { window.__bang = 0; const mu = p.globals.muInstance; const recv = mu.receive.bind(mu); mu.receive = (m) => { if (m.subject === '!') window.__bang++; return recv(m); }; window.__pos0 = [p.sprite(10).getProp('x'), p.sprite(10).getProp('y')]; return 1; })()`);
  await sleep(2000);
  const [bangs, moved, delay] = await ev(`[window.__bang, Math.hypot(p.sprite(10).getProp('x') - window.__pos0[0], p.sprite(10).getProp('y') - window.__pos0[1]), Number(p.globals.gDelay)]`);
  check(bangs >= 30, `the bot's position arrives every frame (${bangs} in 2 s)`);
  check(moved > 5, `the bot's robot drives (${moved.toFixed(0)} px in 2 s)`);
  check(delay < 15, `the arena measures next to no delay (${delay.toFixed(1)} ms; it holds the player's keys back by this)`);
  // The player wins the round: the bot's own robot is broken in the bot's simulation.
  await ev(`import('/src/bots/tabbot.ts').then((m) => { m.currentMatch().match.wreck(); return 1; })`);
  await expect('the player wins the round', `Number(p.globals.gWonGames) === 1`, 15000);
  const counted = async () => serverLog.join('').match(/result counted \d+ round 1 winner (\d+) \(a bot match/)?.[1];
  for (let i = 0; i < 100 && !(await counted()); i++) await sleep(100);
  check((await counted()) === String(await ev(`p.globals.gUserData.getaProp(sym('robotid'))`)), "the player's report of the round counts on the server at once");
  // Leave: the bot's side sees the connection go.
  await ev(`p.globals.muInstance.breakConnection(); 1`);
  await expect('the bot lets go of the match', `import('/src/bots/tabbot.ts').then((m) => !m.currentMatch() || m.currentMatch().linkClosed)`, 5000);
  check(errors.length === 0, `no script errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
} catch (e) {
  check(false, `stopped: ${e.message}`);
} finally {
  writeFileSync(join(OUT, 'bot-tab-console.txt'), consoleLog.join('\n') + '\n\n--- server ---\n' + serverLog.join(''));
  await browser.close();
}
const db = JSON.parse(readFileSync(join(dir, 'data/db.json'), 'utf8'));
console.log(`server log and console: ${join(OUT, 'bot-tab-console.txt')}; credits paid today: ${JSON.stringify(db.botCredits ?? {})}`);
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
