// Checks of the server's side of the bots (server/bots, docs/bots.md), with no bot
// worker: raw HTTP and WebSocket clients stand in for one.
//
//   1. in-process: the tiers' builds, the paint jobs, BOT_CONFIG_FILE's validation and
//      seeding, a clash with a player's login or robot (an error, the player untouched),
//      retired bots, the bots' names refused to new robots with or without configuration,
//      the provisioning script, bot matches for credits only (agreed rounds, a daily
//      limit per account; friendlies for unranked robots or with the limit at 0) and bots
//      off the highscore, the actions a bot session may use, getbots, #aibot and #botcredits;
//   2. over a real game server: no bot endpoint without configuration; tokens, the
//      reservations of a bot's login, nick, robot and relay address (each refusal's
//      reason), the bot session in the header and as PASS, nicks the game would read as
//      another name, the relay's sender checks, the lobby as a bot uses it (ipcode 0000,
//      its relay address in SMUS_GetIP, an unranked robot's challenge), a broken file or a
//      clash stopping the server, token rotation, fourteen bots from one address under
//      tight per-address limits, and a bot session's fixed lifetime (BOT_SESSION_MS).
//
//   node scripts/test-bots.mjs [unit|server]

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { seedBot } from "../server/bots/account.mjs";
import { BotIdentities } from "../server/bots/identities.mjs";
import { NAMES, PREMIUM_NAMES } from "../server/bots/names.mjs";
import { botPaintMap } from "../server/bots/paint.mjs";
import { PREMIUM, rankIndex, tierBot, TIERS } from "../server/bots/tiers.mjs";
import { buildMessage, parseEnvelope } from "../server/relay.mjs";
import { Store } from "../server/store.mjs";
import { createApi } from "../server/api.mjs";
import { loadLimits } from "../server/limits.mjs";
import { toLingo } from "../server/lingo.mjs";
import { checkSave, EMPTY_ROBOT, maxArmour, parseRobot, structureProblem, SUPER_PACKS } from "../server/economy.mjs";
import { mapProblem, robotDataProblem } from "../server/robotdata.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const only = process.argv[2];
const RESERVED = [...NAMES, ...Object.values(PREMIUM_NAMES)];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const digest = (token) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("hex");
async function waitFor(check, what, timeout = 3000) {
  const end = Date.now() + timeout;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}
const prop = (text, name) => text.match(new RegExp(`#${name}: ("[^"]*"|-?\\d+)`))?.[1]?.replace(/"/g, "");
const STARTING = "[#robotDescription: [#ram: [#r1], #torn: [], #hjul: [#h2], #motor: [#ma1], #batteri: [#b1], #vapen: [], #wpnPos: [], #special: [], #ammunition: []], #inventory: [], #money: 50, #space: 100, #spaceleft: 10, #maxSpeed: 40, #pansar: 50, #info1: 1062]";

/** A throwaway store, and its cleanup. */
function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), "robotrage-bots-"));
  const store = new Store(join(dir, "db.json"));
  return { store, dir, done: () => { clearTimeout(store.saveTimer); rmSync(dir, { recursive: true, force: true }); } };
}

let passed = 0;
async function step(name, fn) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

try {
  if (only !== "server") await unitChecks();
  if (only !== "unit") await serverChecks();
  console.log(`\n${passed} checks passed`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
}

// ---------------------------------------------------------------- in-process

async function unitChecks() {
  console.log("# in-process");

  await step("tiers: fourteen bots; every build passes the server's and the workshop's checks, has no Super Weapons or Nuclear Battery unless premium, its score in its tier's band, and is served without #nogood", async () => {
    const all = [...TIERS.flat(), ...Object.values(PREMIUM).flat()];
    assert.equal(TIERS.length, 6);
    assert.equal(all.length, 14);
    assert.deepEqual(Object.keys(PREMIUM), ["4", "5"]);
    assert.deepEqual([0, 249, 250, 499, 500, 999, 1000, 1999, 2000, 3999, 4000, 99999].map(rankIndex), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    const { store, done } = tempStore();
    const api = createApi(store, () => {}, {});
    const SUPER = new Set([...SUPER_PACKS.p1.contents, ...SUPER_PACKS.p2.contents]);
    const lastLevel = { false: 0, true: 0 };
    for (const { tier, variant, premium, propertyList, score, level } of all) {
      const name = `tier ${tier}${premium ? " premium" : ""} bot ${variant}`;
      assert.equal(robotDataProblem(propertyList), undefined, name);
      const parsed = parseRobot(propertyList);
      assert.equal(structureProblem(parsed.slots), undefined, name);
      assert.ok(parsed.pansar > 0 && parsed.pansar <= maxArmour(parsed.slots), `${name}: armour ${parsed.pansar}`);
      assert.equal(parsed.owned.some((part) => SUPER.has(part)), premium, `${name}: ${parsed.owned}`);
      const check = checkSave({ money: 100_000, parts: [...EMPTY_ROBOT.parts] }, propertyList, "[]");
      assert.ok(check.ok && !check.notes.length, `${name}: ${check.reason ?? check.notes}`);
      assert.equal(rankIndex(score), tier, `${name}: score ${score} in its band`);
      assert.ok(level > lastLevel[premium] && level <= 1, `${name}: levels rise`);
      lastLevel[premium] = level;
      const login = `tier${tier}${premium ? "p" : ""}v${variant}@bot.robotrage`;
      const { robot } = seedBot(store, { login, robotname: `Tier${tier}${premium ? "p" : ""}v${variant}`, tier, variant, premium });
      const card = api({ action: "getrobotall", robotid: robot.robotid }, { address: "127.0.0.1" });
      assert.equal(Number(prop(card, "score")), score);
      assert.ok(card.includes(propertyList) && !card.includes("#nogood"), `${name}: served as stored`);
    }
    done();
  });

  await step("paint: every bot gets its own valid paint map, stored at seeding and served in its robot card", async () => {
    const { store, done } = tempStore();
    const api = createApi(store, () => {}, {});
    const maps = new Set();
    for (const name of RESERVED) {
      const { robot } = seedBot(store, { login: `${name.toLowerCase()}@bot.robotrage`, robotname: name });
      assert.equal(mapProblem(robot.map), undefined, name);
      assert.equal(robot.map.split("\t").length, 2, `${name}: chassis and tower maps`);
      assert.equal(robot.map, botPaintMap(name));
      assert.ok(api({ action: "getrobotall", robotid: robot.robotid }, { address: "127.0.0.1" }).includes(robot.map), `${name}: served`);
      maps.add(robot.map);
    }
    assert.equal(maps.size, RESERVED.length, "distinct paint jobs");
    assert.notEqual(botPaintMap("Tier0v0"), botPaintMap("Tier0v1"), "the fallback follows the name");
    assert.equal(mapProblem(botPaintMap("constructor")), undefined, "a name that is also an object property");
    done();
  });

  await step("config: each bot gets its tier's robot, ranked, with its fixed score and level at every start; invalid entries are refused with their reason", async () => {
    const { store, done } = tempStore();
    const tokens = [0, 1, 2, 3, 4].map(newToken);
    const entries = [
      { login: "ragebot@bot.robotrage", robotName: "RageBot", address: "10.0.0.0", tokenSha256: digest(tokens[0]) },
      { login: "sparebot@bot.robotrage", robotName: "SpareBot", address: "10.0.1.0", tier: 3, tokenSha256: digest(tokens[1]) },
      { login: "otherbot@bot.robotrage", robotName: "OtherBot", address: "10.0.2.0", tier: 3, tokenSha256: digest(tokens[2]) },
      { login: "fourbot@bot.robotrage", robotName: "FourBot", address: "10.0.3.0", tier: 4, tokenSha256: digest(tokens[3]) },
      { login: "shinybot@bot.robotrage", robotName: "ShinyBot", address: "10.0.4.0", tier: 4, premium: true, tokenSha256: digest(tokens[4]) },
    ];
    let identities = new BotIdentities(store, entries);
    assert.equal(identities.enabled, true);
    assert.equal(new BotIdentities(store, []).enabled, false, "no entries: no bot endpoint");
    const robot = (name) => store.robotByName(name);
    assert.equal(robot("RageBot").score, tierBot(0).score, "no tier: tier 0");
    assert.equal(robot("SpareBot").score, tierBot(3, 0).score);
    assert.equal(robot("OtherBot").score, tierBot(3, 1).score, "a tier's second bot: its variant 1");
    assert.equal(robot("OtherBot").propertyList, tierBot(3, 1).propertyList);
    const session = identities.exchange(`Bearer ${tokens[2]}`, "1.2.3.4");
    assert.equal(session.status, 200);
    assert.deepEqual(Object.keys(session.body).sort(), ["address", "expires", "level", "robot", "sid", "tier"]);
    assert.deepEqual(Object.keys(session.body.robot).sort(), ["propertyList", "robotid", "robotname", "score"]);
    assert.deepEqual([session.body.tier, session.body.level, session.body.robot.score, session.body.address], [3, tierBot(3, 1).level, tierBot(3, 1).score, "10.0.2.0"]);
    assert.match(session.body.sid, /^[0-9a-f]{64}$/, "a bot session is 32 random bytes");
    for (let i = 0; i < 40; i++) assert.equal(identities.exchange(`Bearer ${tokens[0]}`, "1.2.3.4").status, 200, "no limit on valid tokens");
    for (const auth of [`Bearer ${newToken()}`, `Bearer ${tokens[0].toUpperCase()}`, "Basic x", undefined]) assert.equal(identities.exchange(auth, "1.2.3.4").status, 401, String(auth));
    assert.equal(robot("ShinyBot").propertyList, PREMIUM[4][0].propertyList);
    assert.equal(robot("FourBot").propertyList, TIERS[4][0].propertyList);
    assert.equal(identities.exchange(`Bearer ${tokens[4]}`, "1.2.3.4").body.level, PREMIUM[4][0].level);
    // A score moved, a preset somehow set, a tier changed: all set again at the next start.
    robot("RageBot").score = 999;
    robot("RageBot").preset = "500";
    entries[0].tier = 1;
    identities = new BotIdentities(store, entries);
    assert.equal(robot("RageBot").score, tierBot(1).score);
    assert.equal(robot("RageBot").propertyList, TIERS[1][0].propertyList);
    assert.equal(robot("RageBot").preset, undefined, "a bot's robot is ranked");
    const refused = (list, reason) => assert.throws(() => new BotIdentities(store, list), reason, String(reason));
    refused({}, /must contain an array/);
    for (const tier of ["3", 6, -1, 1.5, null]) refused([{ ...entries[0], tier }], /tier must be/);
    refused([{ ...entries[0], level: 1 }], /unknown fields/);
    for (const premium of ["true", 1, null]) refused([{ ...entries[4], premium }], /premium must be/);
    refused([{ ...entries[1], premium: true }], /no premium bot in tier 3/);
    refused([{ ...entries[0], login: "ragebot@example.com" }], /invalid bot login/);
    refused([{ ...entries[0], robotName: "Rage_Bot" }], /round-trip/);
    for (const address of ["10.0.0.1", "10.0.256.0", "10.1.0.0", "10.0.01.0"]) refused([{ ...entries[0], address }], /invalid relay address/);
    refused([{ ...entries[0], tokenSha256: "abc" }], /invalid tokenSha256/);
    refused([{ ...entries[0], tokenSha256: ` ${entries[0].tokenSha256}` }], /invalid tokenSha256/);
    refused([entries[0], { ...entries[1], address: entries[0].address }], /entry 2: duplicate address/);
    refused([entries[0], { ...entries[1], robotName: "RAGEBOT" }], /duplicate robotName/);
    refused([entries[0], { ...entries[1], tokenSha256: entries[0].tokenSha256 }], /duplicate tokenSha256/);
    assert.ok(new BotIdentities(store, [{ ...entries[1], premium: false }]));
    done();
  });

  await step("config clashes: a bot whose robot name (any case or spacing) or login a player has, or whose account owns another robot, stops the server with the reason, the store untouched; a retired bot stays a bot, its name reserved, unlisted", async () => {
    const { store, done } = tempStore();
    const call = (bots, fields) => createApi(store, () => {}, { bot: bots })(fields, { address: "127.0.0.1" });
    const entry = { login: "steelmarrow@bot.robotrage", robotName: "Steelmarrow", address: "10.0.10.0", tier: 5, tokenSha256: digest(newToken()) };
    const player = store.createMember("pro@test", "pw");
    const taken = store.createRobot(player.id, " steelMARROW");
    const before = JSON.stringify(store.db);
    assert.throws(() => new BotIdentities(store, [entry]), /^Error: BOT_CONFIG_FILE: steelmarrow@bot\.robotrage \(Steelmarrow\): the bot robot name belongs to another account$/);
    assert.equal(JSON.stringify(store.db), before, "the store untouched");
    store.deleteRobot(taken.robotid);
    store.createMember("someone@bot.robotrage", "pw");
    assert.throws(() => new BotIdentities(store, [{ ...entry, login: "someone@bot.robotrage" }]), /: the bot login belongs to a player$/);
    new BotIdentities(store, [entry]);
    const steel = store.robotByName("Steelmarrow");
    assert.throws(() => new BotIdentities(store, [{ ...entry, robotName: "Steelmarrow2" }]), /: the bot account owns another robot$/);
    // Its entry removed: still a bot (practice, off the highscore, #aibot), its name reserved, no session, not in getbots.
    const retired = new BotIdentities(store, []);
    assert.deepEqual([retired.enabled, retired.isBot(steel.robotid), retired.protectedName("steelmarrow ")], [false, true, true]);
    assert.equal(retired.refused("Steelmarrow", player, "10.55.1.1"), "Bot session required");
    assert.equal(call(retired, { action: "getbots" }), "[#err: 0, #names: []]");
    assert.match(call(retired, { action: "getrobotall", robotid: steel.robotid }), /#aibot: 1, #botcredits: 100\]$/);
    done();
  });

  await step("reserved names: without any bot config createrobot answers a bot's name, in any case or spacing, as a name a player has; a configured bot's other name is taken once seeded", async () => {
    const { store, done } = tempStore();
    const call = (fields, bots) => createApi(store, () => {}, { bot: bots })(fields, { address: "127.0.0.1" });
    const sid = prop(call({ action: "createmember", membername: "human@test", password: "pw" }), "sid");
    const create = (robotname) => call({ action: "createrobot", sessionid: sid, robotname });
    assert.equal(prop(create("Human"), "err"), "0");
    const taken = create("Human");
    assert.equal(prop(taken, "err"), "-104");
    for (const name of RESERVED) {
      for (const variant of [name, name.toUpperCase(), `  ${name.toLowerCase()} `]) assert.equal(create(variant), taken, JSON.stringify(variant));
    }
    assert.equal(store.allRobots().length, 1);
    assert.equal(prop(create("RageBot2"), "err"), "0", "a name that only starts like one");
    new BotIdentities(store, [{ login: "sparebot@bot.robotrage", robotName: "SpareBot", address: "10.0.1.0", tokenSha256: digest(newToken()) }]);
    assert.equal(create(" sparebot "), taken, "a configured name outside the list");
    done();
  });

  await step("provisioning: fourteen bots in bots.json (digests only) and the tokens file; nothing printed or overwritten", async () => {
    const dir = mkdtempSync(join(tmpdir(), "robotrage-bots-"));
    const [configPath, tokensPath] = [join(dir, "game", "bots.json"), join(dir, "worker", "tokens")];
    const run = async (...extra) => {
      const child = spawn(process.execPath, [join(ROOT, "scripts/provision-bots.mjs"), "--config", configPath, "--tokens", tokensPath, ...extra], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const [code] = await once(child, "exit");
      return { code, out };
    };
    const first = await run();
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /^14 bots: /);
    const entries = JSON.parse(readFileSync(configPath, "utf8"));
    const lines = readFileSync(tokensPath, "utf8").trim().split("\n");
    assert.equal(entries.length, 14);
    assert.deepEqual(entries.map((e) => e.robotName), RESERVED, "the provisioned names are the reserved ones");
    assert.deepEqual(entries.map((e) => `${e.tier}${e.premium ? "p" : ""}`), ["0", "0", "1", "1", "2", "2", "3", "3", "4", "4", "5", "5", "4p", "5p"]);
    assert.deepEqual(entries.slice(12).map((e) => [e.robotName, e.address, e.premium]), [["Gaussfang", "10.0.12.0", true], ["Arcblight", "10.0.13.0", true]]);
    assert.deepEqual(entries[0], { login: "ragebot@bot.robotrage", robotName: "RageBot", address: "10.0.0.0", tier: 0, tokenSha256: digest(lines[0]) });
    assert.deepEqual(entries.map((e) => e.tokenSha256), lines.map(digest));
    const configText = readFileSync(configPath, "utf8");
    assert.ok(lines.every((t) => /^[0-9a-f]{64}$/.test(t) && !configText.includes(t) && !first.out.includes(t)), "no token in bots.json or the output");
    const again = await run();
    assert.equal(again.code, 1, "an existing file is kept");
    assert.match(again.out, /refusing to overwrite/);
    assert.deepEqual(readFileSync(tokensPath, "utf8").trim().split("\n"), lines);
    const forced = await run("--force");
    assert.equal(forced.code, 0, forced.out);
    assert.notDeepEqual(readFileSync(tokensPath, "utf8").trim().split("\n"), lines, "--force: new tokens");
    const store = new Store(join(dir, "db.json"));
    new BotIdentities(store, JSON.parse(readFileSync(configPath, "utf8")));
    assert.equal(store.robotByName("Arcblight").propertyList, PREMIUM[5][0].propertyList);
    assert.deepEqual([statSync(configPath).mode & 0o777, statSync(tokensPath).mode & 0o777], [0o444, 0o400]);
    clearTimeout(store.saveTimer);
    rmSync(dir, { recursive: true, force: true });
  });

  /** A store with one bot (its real bot session) and a player, behind createApi. */
  function botWorld({ tier = 0, playerScore, preset, limits = {} } = {}) {
    const t = tempStore();
    const token = newToken();
    const bots = new BotIdentities(t.store, [{ login: "ragebot@bot.robotrage", robotName: "RageBot", address: "10.0.0.0", tier, tokenSha256: digest(token) }]);
    const logs = [];
    const api = createApi(t.store, (...a) => logs.push(a.join(" ")), { limits: loadLimits({ REPORT_WINDOW_SEC: "1", WALKOVER_SEC: "1", ...limits }), bot: bots });
    const call = (fields) => api(fields, { address: "127.0.0.1" });
    const botSession = bots.exchange(`Bearer ${token}`, "127.0.0.1").body;
    const botId = botSession.robot.robotid;
    const sid = prop(call({ action: "createmember", membername: "human@test", password: "pw" }), "sid");
    const id = Number(prop(call({ action: "createrobot", sessionid: sid, robotname: "Human", ...(preset && { preset }) }), "robotid"));
    if (!preset) call({ action: "setrobot", sessionid: sid, robotid: id, proplist: STARTING, economy: 1 });
    const human = t.store.robot(id);
    if (playerScore !== undefined) human.score = playerScore;
    const bot = t.store.robot(botId);
    const start = (over = {}) => call({ action: "setrwgames", sessionid: botSession.sid, gamegescription: toLingo({ server: botId, client: id, servername: "RageBot", clientname: "Human", serverip: "RageBot" }), ...over });
    const botReport = (winner) => call({ action: "setrobotscore", sessionid: botSession.sid, robotid: botId, user1id: botId, user2id: id, winner });
    const report = (winner) => call({ action: "setrobotscore", sessionid: sid, robotid: id, user1id: id, user2id: botId, winner });
    const match = () => Object.values(t.store.db.matches).at(-1);
    return { ...t, api, call, logs, bots, botSession, botId, bot, sid, id, human, start, botReport, report, match };
  }

  await step("results: an unranked robot's bot match, a ranked robot's with a bot in another ranking band, and any with BOT_CREDITS_PER_DAY=0, is practice, a friendly: agreeing, disagreeing and lone reports from either side are answered and ignored; no score, stats, prize or void; bots aren't on the highscore", async () => {
    // An unranked robot (a preset), a ranked player above and below the bot's band, and one in its band with no bot credits.
    const cases = [["unranked robot", { preset: "500" }], ["band above", { playerScore: 600 }], ["band below", { tier: 1, playerScore: 100 }], ["no bot credits, same band", { playerScore: 200, limits: { BOT_CREDITS_PER_DAY: "0" } }]];
    await Promise.all(cases.map(async ([label, options]) => {
      const w = botWorld(options);
      const score = w.human.score ?? 0;
      const money = Number(prop(w.call({ action: "getrobot", sessionid: w.sid, robotid: w.id }), "money"));
      if (options.preset) assert.equal(prop(w.call({ action: "getrobotall", robotid: w.id }), "preset"), "500", "the bot reads the challenger's #preset");
      assert.equal(prop(w.call({ action: "getrobotall", robotid: w.botId }), "preset"), "", "a bot's robot is ranked");
      assert.equal(prop(w.start(), "err"), "0");
      const m = w.match();
      assert.deepEqual([m.unranked, m.friendly, m.bot, m.botCredits, m.samePreset], [true, true, true, undefined, undefined], label);
      assert.ok(w.logs.some((l) => l.includes(label.startsWith("band") ? "(a bot: practice, another ranking band)" : "(a bot: practice)")), label);
      // Agreeing reports for each side and a tie, then disagreeing ones, then a lone claim.
      for (const winner of [w.id, w.botId, 0]) {
        assert.equal(prop(w.botReport(winner), "err"), "0");
        assert.equal(prop(w.report(winner), "err"), "0");
      }
      w.botReport(w.botId);
      w.report(w.id);
      w.botReport(w.botId);
      assert.ok(w.logs.filter((l) => l.includes("result ignored: a friendly with a bot")).length >= 9, label);
      await sleep(1200);
      w.api.playerLeft("Human", "RageBot");
      await sleep(1400);
      assert.deepEqual([m.rounds, m.voids, Object.keys(m.pending).length], [0, undefined, 0], label);
      assert.deepEqual([w.human.stats ?? null, w.bot.stats ?? null, w.human.score ?? 0, w.bot.score], [null, null, score, tierBot(options.tier ?? 0).score], label);
      assert.equal(w.store.db.records?.[w.human.memberId], undefined, `${label}: no void counts`);
      const loaded = w.call({ action: "getrobot", sessionid: w.sid, robotid: w.id });
      assert.equal(Number(prop(loaded, "money")), money, `${label}: no prize`);
      // The highscore: never the bot, though its score is above every player's here.
      if (!options.preset) {
        const hiscore = w.call({ action: "gethiscore", sessionid: w.sid });
        assert.ok(hiscore.includes('"Human"') && !hiscore.includes("RageBot"), hiscore);
      }
      w.done();
    }));
  });

  await step("results: a ranked robot's match with a bot in its own ranking band pays credits only: rounds count when the player and the bot agree, 10 per round won if won >= lost; no score, stats or void counts; disagreeing and lone reports count nothing, against nobody", async () => {
    const cases = [["band 0", { playerScore: 200 }], ["band 2", { tier: 2, playerScore: 600 }]];
    await Promise.all(cases.map(async ([label, options]) => {
      const w = botWorld(options);
      const score = w.human.score;
      const money = Number(prop(w.call({ action: "getrobot", sessionid: w.sid, robotid: w.id }), "money"));
      assert.equal(prop(w.start(), "err"), "0");
      const m = w.match();
      assert.deepEqual([m.unranked, m.friendly, m.bot, m.botCredits], [true, undefined, true, true], label);
      assert.ok(w.logs.some((l) => l.includes("(a bot: credits only)")), label);
      // Agreed: the player, the bot, a tie, the player (either side may report first).
      for (const [i, winner] of [w.id, w.botId, 0, w.id].entries()) {
        const [first, second] = i % 2 ? [w.report, w.botReport] : [w.botReport, w.report];
        assert.equal(prop(first(winner), "err"), "0");
        assert.equal(prop(second(winner), "err"), "0");
      }
      assert.deepEqual([m.rounds, m.tally[w.id], m.tally[w.botId]], [4, { won: 2, lost: 1, draw: 1 }, { won: 1, lost: 2, draw: 1 }], label);
      // Disagreeing reports, then the player's lone claim and the bot vanishing (a worker
      // restart): no walkover in a bot match for the player; void, against nobody.
      w.report(w.id);
      w.botReport(w.botId);
      w.report(w.id);
      w.api.playerLeft("RageBot", "Human");
      await sleep(1200);
      w.call({ action: "getrobot", sessionid: w.sid, robotid: w.id }); // the lone claim expires (settle waits for it)
      await sleep(1400);
      assert.equal(m.rounds, 4, label);
      assert.ok(m.voids?.some((v) => v.kind === "disagreed" && v.blamed.length === 0), label);
      assert.ok(m.voids?.some((v) => v.kind === "unanswered" && v.blamed.length === 0), label);
      assert.ok(!w.logs.some((l) => l.includes("walkover")), label);
      assert.ok(w.logs.some((l) => l.includes("(nobody's: a bot match)")), label);
      assert.equal(w.store.db.records?.[w.human.memberId]?.disagreed ?? 0, 0, `${label}: no void counts`);
      // The prize: 2 rounds won, 2 x 10; nothing else changes.
      const loaded = w.call({ action: "getrobot", sessionid: w.sid, robotid: w.id });
      assert.equal(Number(prop(loaded, "money")), money + 20, `${label}: the prize`);
      assert.deepEqual([w.human.stats ?? null, w.bot.stats ?? null, w.human.score, w.bot.score], [null, null, score, tierBot(options.tier ?? 0).score], label);
      assert.ok(!w.call({ action: "gethiscore", sessionid: w.sid }).includes("RageBot"));
      w.done();
    }));
  });

  await step("results: a player who quits a bot match loses the round (the bot's walkover), which can only lower the prize", async () => {
    const w = botWorld({ playerScore: 0 });
    const money = Number(prop(w.call({ action: "getrobot", sessionid: w.sid, robotid: w.id }), "money"));
    w.start();
    const m = w.match();
    w.botReport(w.id);
    w.report(w.id);
    w.botReport(w.botId);
    w.api.playerLeft("Human", "RageBot");
    await sleep(1600);
    assert.deepEqual([m.rounds, m.closed, m.tally[w.id]], [2, true, { won: 1, lost: 1, draw: 0 }]);
    assert.ok(w.logs.some((l) => l.includes("(walkover: the other side left)")));
    assert.equal(Number(prop(w.call({ action: "getrobot", sessionid: w.sid, robotid: w.id }), "money")), money + 10, "1-1: 10");
    w.done();
  });

  await step("results: bot credits stop at BOT_CREDITS_PER_DAY an account (a second robot shares it), the last prize cut to what's left; a lost match pays nothing; the next UTC day starts again", async () => {
    const w = botWorld({ playerScore: 0, limits: { BOT_CREDITS_PER_DAY: "50" } });
    const second = Number(prop(w.call({ action: "createrobot", sessionid: w.sid, robotname: "Humantwo" }), "robotid"));
    w.call({ action: "setrobot", sessionid: w.sid, robotid: second, proplist: STARTING, economy: 1 });
    const moneyOf = (id) => Number(prop(w.call({ action: "getrobot", sessionid: w.sid, robotid: id }), "money"));
    /** A whole match against the bot by `id`, each round's winner in turn, both sides agreeing. */
    const play = (id, winners) => {
      w.call({ action: "setrwgames", sessionid: w.botSession.sid, gamegescription: toLingo({ server: w.botId, client: id }) });
      for (const winner of winners) {
        w.call({ action: "setrobotscore", sessionid: w.botSession.sid, robotid: w.botId, user1id: w.botId, user2id: id, winner });
        w.call({ action: "setrobotscore", sessionid: w.sid, robotid: id, user1id: id, user2id: w.botId, winner });
      }
      assert.ok(w.match().closed);
    };
    const start = [moneyOf(w.id), moneyOf(second)];
    play(w.id, [w.id, w.id, w.id]);
    assert.equal(moneyOf(w.id), start[0] + 30, "3-0: 30");
    play(w.id, [w.botId, w.botId, w.botId]);
    assert.equal(moneyOf(w.id), start[0] + 30, "0-3: nothing");
    play(second, [w.botId, second, w.botId, second, second]);
    assert.equal(moneyOf(second), start[1] + 20, "the second robot: 3-2, 30 cut to the 20 left");
    assert.ok(w.logs.some((l) => l.includes("bot credits limited") && l.includes("20 of 30")));
    play(w.id, [w.id, w.id, w.id]);
    assert.equal(moneyOf(w.id), start[0] + 30, "the day's limit reached: nothing");
    assert.equal(w.store.db.botCredits[w.human.memberId].paid, 50);
    // The next UTC day.
    w.store.db.botCredits[w.human.memberId].day = "2000-01-01";
    play(w.id, [w.id, w.id, w.id]);
    assert.equal(moneyOf(w.id), start[0] + 60, "a new day: 30 again");
    assert.equal(w.store.db.botCredits[w.human.memberId].paid, 30);
    w.done();
  });

  await step("bot sessions: only the playing actions; a bot's match starts only with its own session; its paint map can't be overwritten", async () => {
    const w = botWorld({ playerScore: 0 });
    const asBot = (fields) => w.call({ sessionid: w.botSession.sid, ...fields });
    for (const action of ["getmyrobots", "getrobot", "getrobotmap", "createrobot", "deleterobot", "setrobot", "setrobotmap", "setrobotmapNew", "gethiscore", "reportabuse", "PingPayMember"]) {
      assert.equal(prop(asBot({ action, robotid: w.botId, robotname: "RageBot", proplist: STARTING }), "err"), "-1", action);
    }
    assert.ok(w.logs.some((l) => l.includes("main.asp getmyrobots refused: a bot session")));
    assert.equal(prop(asBot({ action: "getrobotall", robotid: w.id }), "err"), "0");
    assert.equal(prop(asBot({ action: "getbots" }), "err"), "0");
    const description = (server, client) => toLingo({ server, client });
    // A player's session, no session, or the bot's session for a match it doesn't host: refused.
    assert.equal(prop(w.call({ action: "setrwgames", sessionid: w.sid, gamegescription: description(w.botId, w.id) }), "err"), "-1");
    assert.equal(prop(w.call({ action: "setrwgames", gamegescription: description(w.botId, w.id) }), "err"), "-1");
    assert.equal(prop(asBot({ action: "setrwgames", gamegescription: description(w.id, w.botId) }), "err"), "-1");
    assert.equal(Object.keys(w.store.db.matches).length, 0);
    // A player can't log in as a bot, nor register in its namespace.
    assert.equal(prop(w.call({ action: "loginmember", membername: "ragebot@bot.robotrage", password: "" }), "err"), "-1");
    assert.equal(prop(w.call({ action: "createmember", membername: "fake@Bot.RobotRage", password: "pw" }), "err"), "-1");
    // The garage's session-less paint map save, by id and name: never for a bot's robot.
    const map = w.bot.map;
    assert.equal(prop(w.call({ action: "setrobotmap", robotid: w.botId, robotname: "RageBot", map: "x" }), "err"), "-1");
    assert.equal(w.bot.map, map);
    w.done();
  });

  await step("lobby marks: getbots names the bots; getrobotall's #aibot is on a bot's card only", async () => {
    const w = botWorld();
    const bots = w.call({ action: "getbots" });
    assert.equal(bots, '[#err: 0, #names: ["RageBot"]]');
    assert.match(w.call({ action: "getrobotall", robotid: w.botId }), /#aibot: 1, #botcredits: 100\]$/);
    assert.ok(!w.call({ action: "getrobotall", robotid: w.id }).includes("aibot"));
    // Without bots, no names.
    const { store, done } = tempStore();
    assert.equal(createApi(store, () => {}, {})({ action: "getbots" }, { address: "127.0.0.1" }), "[#err: 0, #names: []]");
    done();
    w.done();
  });
}

// ---------------------------------------------------------------- over a real server

async function serverChecks() {
  console.log("# over a game server (fake bot clients)");
  const PORT = 19000 + Math.floor(Math.random() * 900);
  const HTTP = `http://127.0.0.1:${PORT}`;
  const WS = `ws://127.0.0.1:${PORT}`;
  const ADMIN_TOKEN = "bots-test-token";
  const dataDir = mkdtempSync(join(tmpdir(), "robotrage-bots-"));
  const configPath = join(dataDir, "bots.json");
  const names = ["RageBot", "SpareBot", "Rivetjaw", "Sprocklet", "Clankhorn", "Gritwhirl", "Boltmauler", "Drillvane", "Torquehound", "Ironquill", "Steelmarrow", "Voltgrave", "Gaussfang", "Arcblight"];
  const bots = names.map((robotName, i) => ({
    token: newToken(), login: `${robotName.toLowerCase()}@bot.robotrage`, robotName, address: `10.0.${i}.0`,
    tier: i < 12 ? Math.floor(i / 2) : i - 8, premium: i >= 12,
  }));
  const [rageBot, spareBot] = bots;
  const writeConfig = (path = configPath, entries = bots) => {
    const list = entries.map(({ token, login, robotName, address, tier, premium }) => ({ login, robotName, address, tier, ...(premium && { premium }), tokenSha256: digest(token) }));
    writeFileSync(path, JSON.stringify(list), { mode: 0o600 });
  };
  const children = [];
  const sockets = new Set();
  // `failing`: the server is expected to exit; its stderr goes into the output, not the console.
  const startGame = async (path, { port = PORT, dir = dataDir, env = {}, failing = false } = {}) => {
    let output = "";
    const child = spawn(process.execPath, [join(ROOT, "server/index.mjs")], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(port), DATA_DIR: dir, PUBLIC_DIR: join(dir, "public"), APP_DIR: "", LOG_DIR: "", ICE_SERVERS: "", ADMIN_TOKEN, TRUST_PROXY: "", IRC_REQUIRE_SESSION: "", BOT_CONFIG_FILE: path, BOT_SESSION_MS: "", ...env },
      stdio: ["ignore", "pipe", failing ? "pipe" : "inherit"],
    });
    children.push(child);
    child.stderr?.on("data", (chunk) => (output += chunk));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (process.env.VERBOSE) process.stdout.write(chunk);
    });
    child.output = () => output;
    await waitFor(() => output.includes("Robot Rage server on") || child.exitCode !== null, "the game server", 8000);
    if (child.exitCode !== null) throw new Error(`game server exited: ${output}`);
    return child;
  };
  const stop = async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  };
  try {
    const form = (fields) => Object.entries(fields).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
    const mainAsp = async (fields, http = HTTP) => Buffer.from(await (await fetch(`${http}/api/main.asp`, { method: "POST", body: form(fields) })).arrayBuffer()).toString("latin1");
    const open = (url, headers = {}) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(url, { headers });
        sockets.add(ws);
        ws.once("close", () => sockets.delete(ws));
        ws.once("open", () => resolve(ws));
        ws.once("error", reject);
      });
    /** How the server ends a connection that sends `lines`: { error } before the upgrade, else { code, reason, text }. */
    const refusal = (url, { bearer, lines = [] } = {}) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(url, { headers: bearer ? { Authorization: `Bearer ${bearer}` } : {} });
        sockets.add(ws);
        let text = "";
        ws.on("open", () => lines.length && ws.send(lines.map((line) => `${line}\n\r`).join("")));
        ws.on("message", (data) => { text += data; });
        ws.on("error", (error) => resolve({ error: error.message }));
        ws.on("close", (code, reason) => {
          sockets.delete(ws);
          resolve({ code, reason: String(reason), text });
        });
        setTimeout(() => reject(new Error(`${url} not refused`)), 3000).unref();
      });
    // As a bot worker sends its session: in the Authorization header, not the query.
    const rejectListener = async (name, address, sid, reason, { query = false } = {}) => {
      const params = new URLSearchParams({ user: name, addr: address, ...(query && { sid }) });
      const result = await refusal(`${WS}/ws/p2p/listen?${params}`, { bearer: query ? undefined : sid });
      assert.deepEqual(result.error ?? [result.code, result.reason], typeof reason === "number" ? `Unexpected server response: ${reason}` : [1008, reason], `${name} at ${address}`);
    };
    const rejectIrc = async (nick, address, sid, reason, { bearer = sid } = {}) => {
      const result = await refusal(`${WS}/ws/irc?addr=${address}`, { bearer, lines: [`PASS ${sid}`, `NICK ${nick}`, `USER Shockplay 0 * ${nick}`] });
      assert.match(result.text ?? "", new RegExp(`^ERROR :Closing Link: .*\\(${reason}\\)`, "m"), `${nick} at ${address}: ${JSON.stringify(result)}`);
    };
    const requestSession = (token, { http = HTTP, method = "POST", body, query = "" } = {}) =>
      fetch(`${http}/api/bot/session${query}`, { method, body, headers: token === undefined ? {} : { Authorization: `Bearer ${token}` } });
    const exchange = async (bot, http = HTTP) => {
      const result = await requestSession(bot.token, { http });
      assert.equal(result.status, 200);
      assert.match(result.headers.get("content-type"), /application\/json/);
      const session = await result.json();
      assert.equal(session.address, bot.address);
      assert.equal(session.robot.robotname, bot.robotName);
      assert.equal(session.tier, bot.tier);
      return session;
    };
    /** A bot's lobby connection, as a worker opens it: the session in the header and as PASS, ipcode 0000. */
    const botLobby = async (session, ws = WS) => {
      const nick = `_R${rankIndex(session.robot.score)}${session.robot.robotname}0000`;
      const irc = await lineClient(await open(`${ws}/ws/irc?addr=${session.address}`, { Authorization: `Bearer ${session.sid}` }));
      irc.send(`PASS ${session.sid}`);
      irc.send(`NICK ${nick}`);
      irc.send(`USER Shockplay 0 * ${nick}`);
      await irc.expect((w) => w[1] === "376", `${nick}: 376`);
      return Object.assign(irc, { nick });
    };
    const playerLobby = async (nick, addr, sid) => {
      const irc = await lineClient(await open(`${WS}/ws/irc?addr=${addr}`));
      irc.send(`PASS ${sid}`);
      irc.send(`NICK ${nick}`);
      irc.send(`USER Shockplay 0 * ${nick}`);
      await irc.expect((w) => w[1] === "376", `${nick}: 376`);
      return Object.assign(irc, { nick });
    };
    async function lineClient(ws) {
      const lines = [];
      ws.on("message", (d) => lines.push(...String(d).split(/\r?\n/).filter(Boolean)));
      return {
        ws, lines,
        send: (line) => ws.send(`${line}\n\r`),
        expect: (match, what, timeout) =>
          waitFor(() => {
            const i = lines.findIndex((l) => match(l.split(" "), l));
            return i < 0 ? null : lines.splice(0, i + 1).at(-1).split(" ");
          }, what, timeout),
      };
    }
    const relayClient = (ws) => {
      const frames = [];
      ws.on("message", (d, isBinary) => isBinary && frames.push(parseEnvelope(Buffer.from(d))));
      const closed = new Promise((resolve) => ws.once("close", (code, reason) => resolve([code, String(reason)])));
      return {
        ws, frames, closed,
        send: (sender, recipients, subject, contentString = "") => ws.send(buildMessage({ subject, sender, recipients, contentString })),
        expect: (subject) => waitFor(() => frames.find((f) => f.subject === subject), `relay ${subject}`),
      };
    };
    const playerAccount = async (login, robotname, { preset, http = HTTP } = {}) => {
      const sid = prop(await mainAsp({ action: "createmember", membername: login, password: "pw" }, http), "sid");
      const robotid = Number(prop(await mainAsp({ action: "createrobot", sessionid: sid, robotname, ...(preset && { preset }) }, http), "robotid"));
      assert.ok(sid && robotid, `${robotname} created`);
      return { sid, robotid, robotname };
    };

    let pro;
    let game = await startGame("");
    await step("no BOT_CONFIG_FILE: no bot endpoint (the API's answer to an unknown path), the Authorization header ignored, players as before", async () => {
      const reply = await requestSession(rageBot.token);
      assert.equal(reply.status, 200);
      assert.equal(await reply.text(), "[#err: 0]");
      assert.match(game.output(), /api: unhandled POST bot\/session/);
      const ws = await open(`${WS}/ws/irc?addr=10.66.0.1`, { Authorization: "Bearer nonsense" });
      ws.close();
      pro = await playerAccount("pro@test", "Pro");
      assert.equal(prop(await mainAsp({ action: "getbots" }), "err"), "0");
      assert.ok(!(await mainAsp({ action: "getrobotall", robotid: pro.robotid })).includes("aibot"));
      assert.equal(prop(await mainAsp({ action: "createrobot", sessionid: pro.sid, robotname: " rageBOT " }), "err"), "-104", "a bot's name, without bots");
    });
    await stop(game);
    writeConfig();
    game = await startGame(configPath);

    let original;
    let second;
    await step("session endpoint: POST with a Bearer token and an empty body only; missing, wrong and malformed tokens denied; two credentials bind to different robots and addresses", async () => {
      assert.equal((await requestSession()).status, 401);
      assert.equal((await requestSession(newToken())).status, 401);
      assert.equal((await requestSession(rageBot.token.toUpperCase())).status, 401);
      assert.deepEqual(await (await requestSession(newToken())).json(), { error: "Session refused" });
      assert.equal((await requestSession(rageBot.token, { method: "GET" })).status, 405);
      assert.equal((await requestSession(rageBot.token, { body: "x=1" })).status, 400);
      // An empty body sent chunked, as the Cloudflare tunnel forwards one: taken.
      const chunked = await fetch(`${HTTP}/api/bot/session`, { method: "POST", headers: { Authorization: `Bearer ${spareBot.token}` }, body: new ReadableStream({ start: (c) => c.close() }), duplex: "half" });
      assert.equal(chunked.status, 200);
      assert.equal((await requestSession(rageBot.token, { query: "?a=1" })).status, 400);
      original = await exchange(rageBot);
      second = await exchange(spareBot);
      assert.notEqual(original.robot.robotid, second.robot.robotid);
      assert.ok(original.expires - Date.now() > 5 * 60 * 60_000 && original.expires - Date.now() <= 6 * 60 * 60_000, "a bot session lasts 6 hours");
      assert.equal(original.level, tierBot(0).level);
    });

    await step("auth: another bot's session or a player's, sent as a worker sends it, claims no bot's robot, nick or address (each refusal's reason)", async () => {
      const proSid = prop(await mainAsp({ action: "loginmember", membername: "pro@test", password: "pw" }), "sid");
      await rejectListener("RageBot", rageBot.address, second.sid, "Bot session required");
      await rejectListener("RageBot", spareBot.address, second.sid, "Reserved bot address");
      await rejectListener("SpareBot", rageBot.address, second.sid, "Reserved bot address");
      await rejectListener("SpareBot", "10.0.200.0", second.sid, "Wrong bot address");
      await rejectListener("RageBot", rageBot.address, proSid, "Bot session required", { query: true });
      await rejectIrc("_R0RageBot0000", rageBot.address, second.sid, "Bot session required");
      await rejectIrc("_R0RageBot0000", spareBot.address, second.sid, "Reserved bot address");
      await rejectIrc("_R0SpareBot0000", "10.0.200.0", second.sid, "Wrong bot address");
      await rejectIrc("_R0SpareBot0000", "", second.sid, "Wrong bot address");
      await rejectIrc("_R0RageBot0000", rageBot.address, proSid, "Bot session required", { bearer: null });
      // A bot's nick needs a ranking digit (a ranked robot, presets.mjs), and its own session.
      await rejectIrc("_RbRageBot0000", rageBot.address, original.sid, "Ranked robot");
      await rejectIrc("_R0RageBot0000", rageBot.address, "", "Bot session required", { bearer: null });
      // A bot session in the query string, or a header that isn't a live session: refused before the upgrade.
      await rejectListener("SpareBot", spareBot.address, second.sid, 401, { query: true });
      await rejectListener("SpareBot", spareBot.address, newToken(), 401);
      const both = await refusal(`${WS}/ws/p2p/listen?user=SpareBot&addr=${spareBot.address}&sid=${second.sid}`, { bearer: second.sid });
      assert.equal(both.error, "Unexpected server response: 401", "a session in both places");
      const badAddr = await refusal(`${WS}/ws/irc?addr=10.0.1.0%0D%0Ax`, { bearer: second.sid });
      assert.equal(badAddr.error, "Unexpected server response: 400");
      // The lobby's PASS: the header's bot session and no other; a bot session only with the header.
      await rejectIrc("_R0SpareBot0000", spareBot.address, original.sid, "Use Authorization", { bearer: second.sid });
      await rejectIrc("_R0SpareBot0000", spareBot.address, second.sid, "Use Authorization", { bearer: null });
      await rejectIrc("_R0Pro9CB2", "10.66.0.9", proSid, "Use Authorization", { bearer: second.sid });
      // Another scheme in the Authorization header (a staging site's basic auth): ignored.
      (await open(`${WS}/ws/irc?addr=10.66.0.9`, { Authorization: "Basic eDp5" })).close();
    });

    await step("reservations: bot logins, lobby nicks (with or without the _R prefix) and relay addresses are kept for their bot", async () => {
      assert.equal(prop(await mainAsp({ action: "createmember", membername: "fake@BOT.ROBOTRAGE", password: "pw" }), "err"), "-1");
      assert.equal(prop(await mainAsp({ action: "loginmember", membername: rageBot.login, password: "pw" }), "err"), "-1");
      const sid = prop(await mainAsp({ action: "loginmember", membername: "pro@test", password: "pw" }), "sid");
      assert.ok(sid);
      await rejectIrc("_R0RageBot9CB2", "10.66.0.2", sid, "Bot session required", { bearer: null });
      await rejectIrc("_R2Pro9CB2", rageBot.address, sid, "Reserved bot address", { bearer: null });
      await rejectIrc("RageBot9CB2", "10.66.0.2", "", "Reserved bot nick", { bearer: null });
      await rejectIrc("_R0Pro9CB2!x@y", "10.66.0.2", sid, "Invalid nickname", { bearer: null });
      // A "_" the game would read as another character (any two after it): "RageBot" on screen.
      for (const nick of ["_R0RageBot_zz000", "_R0Rage_3Iot0000", "_R0RageBo_7a0000", "RageBo_6K0000"]) await rejectIrc(nick, "10.66.0.2", sid, "Invalid nickname", { bearer: null });
      // A robot name with a space, as the game writes it (_20), still joins.
      const spaced = await playerAccount("spaced@test", "Ro bo");
      (await playerLobby("_R0Ro_20bo9CB2", "10.66.0.4", spaced.sid)).ws.close();
      // A robot name with a colon (the game's nick keeps it after the first character) still joins.
      const colon = await playerAccount("colon@test", "Ro:bo");
      (await playerLobby("_R0Ro:bo9CB2", "10.66.0.3", colon.sid)).ws.close();
      await rejectListener("RageBot", rageBot.address, sid, "Bot session required", { query: true });
      await rejectListener("Pro", rageBot.address, sid, "Reserved bot address", { query: true });
      // A bot session's other actions: refused like the in-process check.
      assert.equal(prop(await mainAsp({ action: "getmyrobots", sessionid: original.sid }), "err"), "-1");
    });

    await step("lobby and relay as a bot uses them: _R<rank><name>0000 in its room, its relay address in SMUS_GetIP, a player's and an unranked robot's challenge reach it, the relay checks senders", async () => {
      const bot = await botLobby(original);
      assert.equal(bot.nick, "_R0RageBot0000");
      bot.send("JOIN #rw14e");
      await bot.expect((w) => w[1] === "366", "366");
      const listener = relayClient(await open(`${WS}/ws/p2p/listen?addr=${rageBot.address}&user=RageBot`, { Authorization: `Bearer ${original.sid}` }));
      pro.sid = prop(await mainAsp({ action: "loginmember", membername: "pro@test", password: "pw" }), "sid");
      const player = await playerLobby("_R0Pro9CB2", "10.66.1.1", pro.sid);
      player.send("JOIN #rw14e");
      const names = await player.expect((w) => w[1] === "353", "353");
      assert.ok(names.join(" ").includes("_R0RageBot0000"), names.join(" "));
      // The card's SMUS_SendIP; the bot answers and the server writes in its relay address.
      player.send("PRIVMSG _R0RageBot0000 :SMUS_SendIP 0 1");
      await bot.expect((w, l) => l.includes("SMUS_SendIP"), "SMUS_SendIP at the bot");
      bot.send(`PRIVMSG _R0Pro9CB2 :SMUS_GetIP 0 0.0.0.0_${original.robot.robotid.toString(16).toUpperCase()}`);
      await player.expect((w, l) => l.endsWith(`SMUS_GetIP 0 10.0.0.0_${original.robot.robotid.toString(16).toUpperCase()}`), "the bot's relay address");
      // An unranked robot sees the bot and challenges it like anyone.
      const light = await playerAccount("light@test", "Lighty", { preset: "500" });
      await rejectIrc("_R0Lighty9CB2", "10.66.2.1", light.sid, "Unranked robot", { bearer: null });
      const unranked = await playerLobby("_RbLighty9CB2", "10.66.2.1", light.sid);
      unranked.send("JOIN #rw14e");
      assert.ok((await unranked.expect((w) => w[1] === "353", "353")).join(" ").includes("_R0RageBot0000"));
      unranked.send(`PRIVMSG _R0RageBot0000 :Challenge 0 [#id: ${light.robotid}, #server: 0, #ip: "x", #rank: 0]`);
      const challenge = await bot.expect((w, l) => l.includes("Challenge"), "the unranked robot's challenge at the bot");
      assert.ok(challenge.join(" ").startsWith(":_RbLighty9CB2!") && challenge.join(" ").includes('#ip: "10.66.2.1"'), challenge.join(" "));
      assert.equal(prop(await mainAsp({ action: "getrobotall", robotid: light.robotid, sessionid: original.sid }), "preset"), "500");
      // The player's relay connection to the bot: its own name only, and the bot's likewise.
      const peer = relayClient(await open(`${WS}/ws/p2p/connect?addr=${rageBot.address}&sid=${pro.sid}`));
      peer.send("Pro", ["System"], "Logon", "logon");
      await listener.expect("WaitForNetConnection");
      peer.send("Pro", ["RageBot"], "ready");
      await listener.expect("ready");
      peer.send("SpareBot", ["RageBot"], "ready");
      assert.deepEqual(await peer.closed, [1008, "wrong sender"]);
      const peer2 = relayClient(await open(`${WS}/ws/p2p/connect?addr=${rageBot.address}&sid=${pro.sid}`));
      peer2.send("Pro", ["System"], "Logon", "logon");
      await waitFor(() => listener.frames.filter((f) => f.subject === "WaitForNetConnection").length >= 2, "the second logon");
      listener.send("RageBot", ["Pro"], "ready ok");
      await peer2.expect("ready ok");
      listener.send("Pro", ["Pro"], "ready ok");
      assert.deepEqual(await listener.closed, [1008, "wrong sender"]);
      for (const ws of [bot.ws, player.ws, unranked.ws, peer2.ws]) ws.close();
    });

    const previousToken = rageBot.token;
    await stop(game);
    rageBot.token = newToken();
    writeConfig();
    game = await startGame(configPath);
    await step("rotation: a new token keeps both robots; the old token and every old bot session are revoked at the restart", async () => {
      assert.equal((await requestSession(previousToken)).status, 401);
      assert.equal((await exchange(rageBot)).robot.robotid, original.robot.robotid);
      assert.equal((await exchange(spareBot)).robot.robotid, second.robot.robotid);
      await rejectListener("RageBot", rageBot.address, original.sid, 401);
      await rejectListener("SpareBot", spareBot.address, second.sid, 401, {});
      assert.equal(prop(await mainAsp({ action: "setrobotscore", sessionid: second.sid, robotid: second.robot.robotid }), "err"), "18");
    });
    await stop(game);

    await step("a mistake in BOT_CONFIG_FILE, or a clash with the database (a player's robot from before the names were reserved), stops the server with the reason", async () => {
      const path = join(dataDir, "bots-bad.json");
      writeFileSync(path, JSON.stringify([{ ...JSON.parse(readFileSync(configPath, "utf8"))[0], extra: 1 }]));
      await assert.rejects(startGame(path, { failing: true }), /game server exited: [^]*entry 1: unknown fields/);
      const dir = join(dataDir, "clash");
      mkdirSync(dir);
      const old = new Store(join(dir, "db.json"));
      old.createRobot(old.createMember("steel@test", "pw").id, "steelmarrow");
      clearTimeout(old.saveTimer);
      writeFileSync(old.path, JSON.stringify(old.db));
      await assert.rejects(startGame(configPath, { dir, failing: true }), /game server exited: [^]*steelmarrow@bot\.robotrage \(Steelmarrow\): the bot robot name belongs to another account/);
    });

    await step("limits: fourteen bots from one address reach the lobby and the relay under per-address caps far below their use; a player's sockets from it still meet the caps", async () => {
      const port = PORT + 50;
      const dir = join(dataDir, "limits");
      const path = join(dataDir, "bots-limits.json");
      writeConfig(path);
      const server = await startGame(path, { port, dir, env: { WS_PER_ADDRESS: "4", WS_NEW_PER_MIN: "5" } });
      const http = `http://127.0.0.1:${port}`;
      const ws = `ws://127.0.0.1:${port}`;
      const lobbies = [];
      for (const bot of bots) {
        const session = await exchange(bot, http);
        const irc = await botLobby(session, ws);
        irc.send("JOIN #rw14e");
        await irc.expect((w) => w[1] === "366", "366");
        await open(`${ws}/ws/p2p/listen?addr=${session.address}&user=${session.robot.robotname}`, { Authorization: `Bearer ${session.sid}` });
        lobbies.push(irc);
      }
      const last = lobbies.at(-1);
      last.send("NAMES #rw14e");
      const listed = (await last.expect((w) => w[1] === "353", "353")).join(" ");
      for (const bot of bots) assert.ok(listed.includes(`${bot.robotName}0000`), `${bot.robotName} in the room`);
      const extra = [];
      await assert.rejects(async () => {
        for (let i = 0; i < 5; i++) extra.push(await open(`${ws}/ws/irc?addr=10.66.7.${i}`));
      }, /429/);
      assert.equal(extra.length, 4, "a player's fifth socket from the bots' address refused");
      const refused = server.output().match(/ws: \S+ from \S+ refused.*/g) ?? [];
      assert.equal(refused.length, 1, `only the player's fifth socket refused: ${refused.join("; ")}`);
      for (const s of sockets) s.close();
      await stop(server);
    });

    await step("BOT_SESSION_MS: a bot session's sockets close when it ends (1008 Session expired); then it is gone and a new one works", async () => {
      const port = PORT + 51;
      const server = await startGame(configPath, { port, dir: join(dataDir, "expiry"), env: { BOT_SESSION_MS: "1500" } });
      const http = `http://127.0.0.1:${port}`;
      const session = await exchange(rageBot, http);
      assert.ok(session.expires - Date.now() <= 1500);
      const irc = await botLobby(session, `ws://127.0.0.1:${port}`);
      const listener = relayClient(await open(`ws://127.0.0.1:${port}/ws/p2p/listen?addr=${session.address}&user=RageBot`, { Authorization: `Bearer ${session.sid}` }));
      const [ircClose] = await Promise.all([once(irc.ws, "close"), listener.closed]);
      assert.deepEqual([ircClose[0], String(ircClose[1])], [1008, "Session expired"]);
      assert.deepEqual(await listener.closed, [1008, "Session expired"]);
      assert.equal(prop(await mainAsp({ action: "setrobotscore", sessionid: session.sid, robotid: session.robot.robotid }, http), "err"), "18");
      const renewed = await exchange(rageBot, http);
      assert.notEqual(renewed.sid, session.sid);
      await stop(server);
    });
  } finally {
    for (const ws of sockets) ws.terminate();
    for (const child of children) await stop(child);
    rmSync(dataDir, { recursive: true, force: true });
  }
}
