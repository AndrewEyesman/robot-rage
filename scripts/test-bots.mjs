// Checks of the server's side of the bots (server/bots, docs/bots.md). The bots sit in the
// lobby without any connection, and the challenger's own tab plays their matches as the
// host; these checks play the tab's part with raw HTTP and WebSocket clients.
//
//   1. in-process: the tiers' builds, the paint jobs, BOT_CONFIG_FILE's validation (an
//      older file with token digests and relay addresses still loads) and seeding, the
//      bots' lobby nicks, a clash with a player's login or robot (an error, the player
//      untouched), retired bots, the bots' names refused to new robots with or without
//      configuration, the provisioning script, getbots, #aibot and #botcredits, the bot
//      room in the lobby (a room with only bots in it is dropped), and bot matches: the
//      player starts them with the bot as host, they pay credits only, on the player's
//      reports alone, up to the daily limit per account whatever is tried (parallel and
//      short matches, rounds past the end, reports as the bot or for another account's
//      robot or a match the session didn't start, two own robots), and change nothing
//      else; friendlies for unranked robots, another band or the limit at 0;
//   2. over a real game server: no bots without configuration and no bot endpoint either
//      way; the bots in the lobby (NAMES, the JOIN reply, LIST, ISON, private messages to
//      them go nowhere) in BOT_ROOM; their nicks and names refused to players in the lobby
//      and on the relay; a whole bot match as the tab plays it; a nick following its bot's
//      score at the next start; a broken file, a bad BOT_ROOM or a clash stopping the
//      server.
//
//   node scripts/test-bots.mjs [unit|server]

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
import { IrcServer, lobbyNick, robotNameOfNick } from "../server/irc.mjs";
import { Store } from "../server/store.mjs";
import { createApi } from "../server/api.mjs";
import { createResults } from "../server/results.mjs";
import { loadLimits } from "../server/limits.mjs";
import { toLingo } from "../server/lingo.mjs";
import { checkSave, EMPTY_ROBOT, maxArmour, parseRobot, structureProblem, SUPER_PACKS } from "../server/economy.mjs";
import { mapProblem, robotDataProblem } from "../server/robotdata.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const only = process.argv[2];
const RESERVED = [...NAMES, ...Object.values(PREMIUM_NAMES)];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
// The retired bot worker's fields, as a deployed bots.json still has them.
const OLD_FIELDS = { address: "10.0.0.0", tokenSha256: "ab".repeat(32) };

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

  await step("config: each bot gets its tier's robot, ranked, with its fixed score and level at every start; an older file's token digests and relay addresses load and are ignored; invalid entries are refused with their reason", async () => {
    const { store, done } = tempStore();
    const entries = [
      { login: "ragebot@bot.robotrage", robotName: "RageBot", ...OLD_FIELDS },
      { login: "sparebot@bot.robotrage", robotName: "SpareBot", tier: 3 },
      { login: "otherbot@bot.robotrage", robotName: "OtherBot", tier: 3, address: "anything", tokenSha256: "" },
      { login: "fourbot@bot.robotrage", robotName: "FourBot", tier: 4 },
      { login: "shinybot@bot.robotrage", robotName: "ShinyBot", tier: 4, premium: true },
    ];
    let identities = new BotIdentities(store, entries);
    const robot = (name) => store.robotByName(name);
    assert.equal(robot("RageBot").score, tierBot(0).score, "no tier: tier 0");
    assert.equal(robot("SpareBot").score, tierBot(3, 0).score);
    assert.equal(robot("OtherBot").score, tierBot(3, 1).score, "a tier's second bot: its variant 1");
    assert.equal(robot("OtherBot").propertyList, tierBot(3, 1).propertyList);
    assert.equal(robot("ShinyBot").propertyList, PREMIUM[4][0].propertyList);
    assert.equal(robot("FourBot").propertyList, TIERS[4][0].propertyList);
    assert.deepEqual(identities.names(), ["RageBot", "SpareBot", "OtherBot", "FourBot", "ShinyBot"]);
    const levels = [tierBot(0).level, tierBot(3, 0).level, tierBot(3, 1).level, tierBot(4, 0).level, PREMIUM[4][0].level];
    assert.deepEqual(identities.list(), identities.names().map((name, i) => ({ robotid: robot(name).robotid, robotname: name, level: levels[i] })));
    assert.deepEqual(identities.nicks(), ["_R0RageBot0000", "_R3SpareBot0000", "_R3OtherBot0000", "_R4FourBot0000", "_R4ShinyBot0000"]);
    // A score changed while running (a moderator's reset): the nick follows at once.
    robot("SpareBot").score = 0;
    assert.equal(identities.nicks()[1], "_R0SpareBot0000");
    // A score moved, a preset somehow set, a tier changed: all set again at the next start.
    robot("RageBot").score = 999;
    robot("RageBot").preset = "500";
    entries[0].tier = 1;
    identities = new BotIdentities(store, entries);
    assert.equal(robot("RageBot").score, tierBot(1).score);
    assert.equal(robot("RageBot").propertyList, TIERS[1][0].propertyList);
    assert.equal(robot("RageBot").preset, undefined, "a bot's robot is ranked");
    assert.deepEqual(identities.nicks().slice(0, 2), ["_R1RageBot0000", "_R3SpareBot0000"]);
    assert.equal(identities.list()[0].level, tierBot(1).level);
    const refused = (list, reason) => assert.throws(() => new BotIdentities(store, list), reason, String(reason));
    refused({}, /must contain an array/);
    for (const tier of ["3", 6, -1, 1.5, null]) refused([{ ...entries[0], tier }], /tier must be/);
    refused([{ ...entries[0], level: 1 }], /unknown fields/);
    for (const premium of ["true", 1, null]) refused([{ ...entries[4], premium }], /premium must be/);
    refused([{ ...entries[1], premium: true }], /no premium bot in tier 3/);
    refused([{ ...entries[0], login: "ragebot@example.com" }], /invalid bot login/);
    refused([{ ...entries[0], login: " ragebot@bot.robotrage" }], /invalid login/);
    refused([{ ...entries[0], robotName: "Rage_Bot" }], /round-trip/);
    refused([entries[0], { ...entries[1], robotName: "RAGEBOT" }], /entry 2: duplicate robotName/);
    refused([entries[0], { ...entries[1], login: "RageBot@bot.robotrage" }], /entry 2: duplicate login/);
    // Two entries with the old worker's same address or digest: nothing to clash any more.
    assert.ok(new BotIdentities(store, [entries[0], { ...entries[1], ...OLD_FIELDS }]));
    done();
  });

  await step("nicks: a bot's lobby nick is the game's (_R, rank digit, odd characters as _<hex>, ipcode 0000), and reads back as its name", async () => {
    for (const [name, nick] of [["RageBot", "_R0RageBot0000"], ["Bolt Mk 2", "_R0Bolt_20Mk_2020000"], ["9lives", "_R0_39lives0000"], ["Zé{x}", "_R0Z_E9_7Bx_7D0000"], ["a@b<c>", "_R0a_40b_3Cc_3E0000"]]) {
      assert.equal(lobbyNick(name, 0, "0000"), nick, name);
      assert.equal(robotNameOfNick(nick), name, nick);
    }
    const { store, done } = tempStore();
    const bots = new BotIdentities(store, [{ login: "boltmk2@bot.robotrage", robotName: "Bolt Mk 2", tier: 5 }]);
    assert.deepEqual(bots.nicks(), ["_R5Bolt_20Mk_2020000"]);
    done();
  });

  await step("config clashes: a bot whose robot name (any case or spacing) or login a player has, or whose account owns another robot, stops the server with the reason, the store untouched; a retired bot stays a bot, its name reserved, out of getbots and the lobby", async () => {
    const { store, done } = tempStore();
    const call = (bots, fields) => createApi(store, () => {}, { bot: bots })(fields, { address: "127.0.0.1" });
    const entry = { login: "steelmarrow@bot.robotrage", robotName: "Steelmarrow", tier: 5 };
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
    // Its entry removed: still a bot (practice, off the highscore, #aibot), its name reserved, not in getbots or the lobby.
    const retired = new BotIdentities(store, []);
    assert.deepEqual([retired.isBot(steel.robotid), retired.protectedName("steelmarrow "), retired.nicks()], [true, true, []]);
    assert.equal(retired.refused("Steelmarrow", player), "Reserved bot name");
    assert.equal(retired.refused("Pro", player), undefined);
    assert.equal(call(retired, { action: "getbots" }), "[#err: 0, #names: [], #bots: []]");
    assert.match(call(retired, { action: "getrobotall", robotid: steel.robotid }), /#aibot: 1, #botcredits: 50\]$/);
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
    new BotIdentities(store, [{ login: "sparebot@bot.robotrage", robotName: "SpareBot" }]);
    assert.equal(create(" sparebot "), taken, "a configured name outside the list");
    done();
  });

  await step("provisioning: fourteen bots in bots.json (logins, names, tiers; no tokens or addresses), loadable; nothing overwritten without --force", async () => {
    const dir = mkdtempSync(join(tmpdir(), "robotrage-bots-"));
    const configPath = join(dir, "game", "bots.json");
    const run = async (...extra) => {
      const child = spawn(process.execPath, [join(ROOT, "scripts/provision-bots.mjs"), "--config", configPath, ...extra], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const [code] = await once(child, "exit");
      return { code, out };
    };
    const first = await run();
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /^14 bots in /);
    const entries = JSON.parse(readFileSync(configPath, "utf8"));
    assert.deepEqual(entries.map((e) => e.robotName), RESERVED, "the provisioned names are the reserved ones");
    assert.deepEqual(entries.map((e) => `${e.tier}${e.premium ? "p" : ""}`), ["0", "0", "1", "1", "2", "2", "3", "3", "4", "4", "5", "5", "4p", "5p"]);
    assert.deepEqual(entries[0], { login: "ragebot@bot.robotrage", robotName: "RageBot", tier: 0 });
    assert.deepEqual(entries[13], { login: "arcblight@bot.robotrage", robotName: "Arcblight", tier: 5, premium: true });
    const again = await run();
    assert.equal(again.code, 1, "an existing file is kept");
    assert.match(again.out, /refusing to overwrite/);
    const forced = await run("--force");
    assert.equal(forced.code, 0, forced.out);
    const store = new Store(join(dir, "db.json"));
    const bots = new BotIdentities(store, JSON.parse(readFileSync(configPath, "utf8")));
    assert.equal(store.robotByName("Arcblight").propertyList, PREMIUM[5][0].propertyList);
    assert.equal(bots.nicks().length, 14);
    assert.equal(statSync(configPath).mode & 0o777, 0o444);
    clearTimeout(store.saveTimer);
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * A store with bots (RageBot in `tier`, then `extraBots`) and a player ("Human"), behind
   * createApi. The player's tab plays the bot: `start` reports the match with the bot as
   * #server and the player's robot as #client, `report` a round from the player's side.
   */
  function botWorld({ tier = 0, playerScore, preset, limits = {}, extraBots = [] } = {}) {
    const t = tempStore();
    const bots = new BotIdentities(t.store, [{ login: "ragebot@bot.robotrage", robotName: "RageBot", tier }, ...extraBots]);
    const logs = [];
    const api = createApi(t.store, (...a) => logs.push(a.join(" ")), { limits: loadLimits({ REPORT_WINDOW_SEC: "1", WALKOVER_SEC: "1", API_PER_MIN: "0", ACCOUNTS_PER_DAY: "0", ...limits }), bot: bots });
    const call = (fields) => api(fields, { address: "127.0.0.1" });
    const botId = t.store.robotByName("RageBot").robotid;
    /** A new account and its robot (saved once, so it has money), or another robot for an account (`sid`). */
    const player = (login, robotname, { sid, preset, score } = {}) => {
      sid ??= prop(call({ action: "createmember", membername: login, password: "pw" }), "sid");
      const id = Number(prop(call({ action: "createrobot", sessionid: sid, robotname, ...(preset && { preset }) }), "robotid"));
      if (!preset) call({ action: "setrobot", sessionid: sid, robotid: id, proplist: STARTING, economy: 1 });
      const robot = t.store.robot(id);
      if (score !== undefined) robot.score = score;
      return { sid, id, robot };
    };
    const p = player("human@test", "Human", { preset, score: playerScore });
    const start = ({ sid = p.sid, server = botId, client = p.id } = {}) =>
      call({ action: "setrwgames", sessionid: sid, gamegescription: toLingo({ server, client, servername: "RageBot", clientname: "Human", serverip: "RageBot" }) });
    const report = (winner, { sid = p.sid, own = p.id, opponent = botId, robotid = own } = {}) =>
      call({ action: "setrobotscore", sessionid: sid, robotid, user1id: own, user2id: opponent, winner });
    const moneyOf = (id = p.id, sid = p.sid) => Number(prop(call({ action: "getrobot", sessionid: sid, robotid: id }), "money"));
    const match = () => Object.values(t.store.db.matches).at(-1);
    return { ...t, api, call, logs, bots, botId, bot: t.store.robot(botId), player, sid: p.sid, id: p.id, human: p.robot, start, report, moneyOf, match };
  }

  await step("bot matches: an unranked robot's, a ranked robot's with a bot in another ranking band, and any with BOT_CREDITS_PER_DAY=0, are practice, friendlies: the player's reports are answered and ignored; no score, stats or prize; bots aren't on the highscore", async () => {
    const cases = [["unranked robot", { preset: "500" }], ["band above", { playerScore: 600 }], ["band below", { tier: 1, playerScore: 100 }], ["no bot credits, same band", { playerScore: 200, limits: { BOT_CREDITS_PER_DAY: "0" } }]];
    for (const [label, options] of cases) {
      const w = botWorld(options);
      const score = w.human.score ?? 0;
      const money = w.moneyOf();
      assert.equal(prop(w.call({ action: "getrobotall", robotid: w.botId }), "preset"), "", "a bot's robot is ranked");
      assert.equal(prop(w.start(), "err"), "0");
      const m = w.match();
      assert.deepEqual([m.host, m.guest, m.unranked, m.friendly, m.bot, m.botCredits, m.samePreset], [w.botId, w.id, true, true, true, undefined, undefined], label);
      assert.ok(w.logs.some((l) => l.includes(label.startsWith("band") ? "(a bot: practice, another ranking band)" : "(a bot: practice)")), label);
      for (const winner of [w.id, w.id, w.id, w.botId, 0]) assert.equal(prop(w.report(winner), "err"), "0");
      assert.equal(w.logs.filter((l) => l.includes("result ignored: a friendly with a bot")).length, 5, label);
      assert.deepEqual([m.rounds, m.voids, Object.keys(m.pending).length], [0, undefined, 0], label);
      assert.deepEqual([w.human.stats ?? null, w.bot.stats ?? null, w.human.score ?? 0, w.bot.score], [null, null, score, tierBot(options.tier ?? 0).score], label);
      assert.equal(w.moneyOf(), money, `${label}: no prize`);
      if (!options.preset) {
        const hiscore = w.call({ action: "gethiscore", sessionid: w.sid });
        assert.ok(hiscore.includes('"Human"') && !hiscore.includes("RageBot"), hiscore);
      }
      w.done();
    }
  });

  await step("bot matches: a ranked robot's with a bot in its own band pays credits only, each of the player's reports counting at once (a walkover claim too), first to three; 10 a round won if won >= lost; no score, stats, records or voids for anyone", async () => {
    for (const [label, options] of [["band 0", { playerScore: 200 }], ["band 2", { tier: 2, playerScore: 600 }]]) {
      const w = botWorld(options);
      const score = w.human.score;
      const money = w.moneyOf();
      assert.equal(prop(w.start(), "err"), "0");
      const m = w.match();
      assert.deepEqual([m.unranked, m.friendly, m.bot, m.botCredits], [true, undefined, true, true], label);
      assert.ok(w.logs.some((l) => l.includes("(a bot: credits only)")), label);
      assert.equal(prop(w.report(w.id), "err"), "0");
      assert.deepEqual([m.rounds, Object.keys(m.pending).length], [1, 0], `${label}: counted at once, nothing waits`);
      assert.ok(w.logs.some((l) => l.includes("result counted") && l.includes("(a bot match: the player's report)")), label);
      w.report(w.botId);
      w.report(0);
      // The relay never sees a tab's match; a claim after a "leave" counts like any report.
      w.api.playerLeft("RageBot", "Human");
      w.report(w.id);
      assert.deepEqual([m.rounds, m.closed, m.tally[w.id]], [4, undefined, { won: 2, lost: 1, draw: 1 }], label);
      w.report(w.id);
      assert.deepEqual([m.rounds, m.closed, m.tally[w.id], m.tally[w.botId]], [5, true, { won: 3, lost: 1, draw: 1 }, { won: 1, lost: 3, draw: 1 }], `${label}: first to three`);
      // Rounds past the end find no match.
      for (const winner of [w.id, w.id, w.id]) w.report(winner);
      assert.equal(m.rounds, 5);
      assert.ok(w.logs.some((l) => l.includes("result ignored: no started match")), label);
      await sleep(1100);
      w.api.playerLeft("Human", "RageBot");
      assert.equal(w.moneyOf(), money + 30, `${label}: 3 rounds won, 30`);
      assert.equal(w.moneyOf(), money + 30, `${label}: paid once`);
      assert.deepEqual([m.voids, w.store.db.records?.[w.human.memberId], w.store.db.records?.[w.bot.memberId]], [undefined, undefined, undefined], `${label}: no voids or records`);
      assert.deepEqual([w.human.stats ?? null, w.bot.stats ?? null, w.human.score, w.bot.score], [null, null, score, tierBot(options.tier ?? 0).score], label);
      assert.ok(!w.call({ action: "gethiscore", sessionid: w.sid }).includes("RageBot"));
      assert.equal(w.store.db.botCredits[w.human.memberId].paid, 30);
      assert.equal(w.store.db.botCredits[w.bot.memberId], undefined, "the bot's side never earns");
      w.done();
    }
  });

  await step("bot credits stop at BOT_CREDITS_PER_DAY an account however they're played: lost matches pay nothing; parallel matches against two bots with two robots, and many short matches, share one cap; the last prize is cut to what's left; another account has its own; the next UTC day starts again", async () => {
    const w = botWorld({ playerScore: 0, limits: { BOT_CREDITS_PER_DAY: "50" }, extraBots: [{ login: "tinkerdent@bot.robotrage", robotName: "Tinkerdent", tier: 0 }] });
    const tinker = w.store.robotByName("Tinkerdent").robotid;
    const second = w.player(null, "Humantwo", { sid: w.sid, score: 0 });
    const start = [w.moneyOf(w.id), w.moneyOf(second.id)];
    const paid = () => w.moneyOf(w.id) - start[0] + w.moneyOf(second.id) - start[1];
    // Lost matches: 0-3 and 2-3.
    w.start();
    for (const winner of [w.botId, w.botId, w.botId]) w.report(winner);
    w.start();
    for (const winner of [w.id, w.botId, w.id, w.botId, w.botId]) w.report(winner);
    assert.ok(w.match().closed);
    assert.equal(paid(), 0, "lost matches pay nothing");
    // Three matches at once: both robots, both bots, every report interleaved.
    w.start({ server: w.botId, client: w.id });
    w.start({ server: tinker, client: w.id });
    w.start({ server: w.botId, client: second.id });
    for (let i = 0; i < 3; i++) {
      w.report(w.id, { opponent: w.botId });
      w.report(w.id, { opponent: tinker });
      w.report(second.id, { own: second.id, opponent: w.botId });
    }
    const matches = Object.values(w.store.db.matches).slice(-3);
    assert.deepEqual(matches.map((m) => [m.rounds, m.closed]), [[3, true], [3, true], [3, true]], "three matches won 3-0");
    assert.equal(paid(), 50, "90 won, 50 paid");
    assert.ok(w.logs.some((l) => l.includes("bot credits limited")));
    assert.equal(w.store.db.botCredits[w.human.memberId].paid, 50);
    // Many short matches: one round each, a new start closing the last.
    for (let i = 0; i < 4; i++) {
      w.start({ server: i % 2 ? tinker : w.botId });
      w.report(w.id, { opponent: i % 2 ? tinker : w.botId });
    }
    assert.equal(paid(), 50, "the day's limit reached: nothing more");
    // Another account plays for its own limit, and pays nothing to the first.
    const other = w.player("other@test", "Otherguy", { score: 0 });
    const otherMoney = w.moneyOf(other.id, other.sid);
    w.start({ sid: other.sid, client: other.id });
    for (let i = 0; i < 3; i++) w.report(other.id, { sid: other.sid, own: other.id });
    assert.equal(w.moneyOf(other.id, other.sid), otherMoney + 30);
    assert.equal(paid(), 50);
    // The next UTC day: short matches up to the limit again.
    w.store.db.botCredits[w.human.memberId].day = "2000-01-01";
    for (let i = 0; i < 7; i++) {
      w.start();
      w.report(w.id);
    }
    assert.equal(paid(), 100, "seven 1-0 matches: 70 won, 50 paid");
    assert.equal(w.store.db.botCredits[w.human.memberId].paid, 50);
    assert.deepEqual([w.human.stats ?? null, second.robot.stats ?? null, w.bot.stats ?? null], [null, null, null]);
    w.done();
  });

  await step("bot matches can't be started or reported any other way: no bot as the guest, no two bots, only the session owning the guest; nobody reports as a bot, for another account's robot, for a match it didn't start, or a winner outside the match; a bot account has no session", async () => {
    const w = botWorld({ playerScore: 0, extraBots: [{ login: "tinkerdent@bot.robotrage", robotName: "Tinkerdent", tier: 0 }] });
    const tinker = w.store.robotByName("Tinkerdent").robotid;
    const other = w.player("other@test", "Otherguy", { score: 0 });
    const second = w.player(null, "Humantwo", { sid: w.sid, score: 0 });
    const money = [w.moneyOf(), w.moneyOf(other.id, other.sid)];
    const starts = [
      ["the bot as the guest", { server: w.id, client: w.botId }],
      ["two bots", { server: w.botId, client: tinker }],
      ["no session", { sid: "" }],
      ["another account's session", { sid: other.sid }],
      ["the bot's robot as both", { server: w.botId, client: w.botId }],
    ];
    for (const [label, over] of starts) assert.equal(prop(w.start(over), "err"), "-1", label);
    // A player's two own robots never meet, with or without a bot.
    assert.equal(prop(w.start({ server: w.id, client: second.id }), "err"), "0");
    assert.equal(Object.keys(w.store.db.matches).length, 0, "no match started");
    w.start();
    const m = w.match();
    const reports = [
      ["as the bot's robot", w.botId, { own: w.botId, opponent: w.id }],
      ["the bot's robot as user1id", w.botId, { own: w.botId, opponent: w.id, robotid: w.id }],
      ["another account's robot", w.id, { sid: other.sid }],
      ["a winner outside the match", other.id, {}],
      ["no session", w.id, { sid: "" }],
    ];
    for (const [label, winner, over] of reports) assert.notEqual(prop(w.report(winner, over), "err"), "0", label);
    // Another account's own robot against the same bot: it started no match.
    assert.equal(prop(w.report(other.id, { sid: other.sid, own: other.id }), "err"), "0");
    // The same robot against the other bot: no match either.
    w.report(w.id, { opponent: tinker });
    assert.equal(m.rounds, 0);
    assert.equal(Object.keys(w.store.db.matches).length, 1);
    // A bot account's session left in the database (the retired worker's): ended, refused everywhere.
    const botMember = w.store.memberById(w.bot.memberId);
    w.store.db.sessions.leftover = { memberId: botMember.id, name: botMember.name, created: Date.now(), last: Date.now() };
    assert.equal(prop(w.report(w.botId, { sid: "leftover", own: w.botId, opponent: w.id }), "err"), "18");
    assert.equal(w.store.db.sessions.leftover, undefined, "the session ended");
    w.store.db.sessions.leftover = { memberId: botMember.id, name: botMember.name, created: Date.now(), last: Date.now() };
    assert.equal(prop(w.start({ sid: "leftover", server: w.botId, client: w.id }), "err"), "-1");
    assert.equal(prop(w.call({ action: "getrobot", sessionid: "leftover", robotid: w.botId }), "err"), "18");
    assert.equal(m.rounds, 0);
    // A bot can't be logged in to, nor registered in its namespace; its paint map can't be overwritten.
    assert.equal(prop(w.call({ action: "loginmember", membername: "ragebot@bot.robotrage", password: "" }), "err"), "-1");
    assert.equal(prop(w.call({ action: "createmember", membername: "fake@Bot.RobotRage", password: "pw" }), "err"), "-1");
    const map = w.bot.map;
    assert.equal(prop(w.call({ action: "setrobotmap", robotid: w.botId, robotname: "RageBot", map: "x" }), "err"), "-1");
    assert.equal(w.bot.map, map);
    assert.deepEqual([w.moneyOf(), w.moneyOf(other.id, other.sid)], money, "nobody paid");
    w.done();
  });

  await step("getbots: #names as before, and #bots with each configured bot's robot id, name and driver level; getrobotall's #aibot on a bot's card only", async () => {
    const w = botWorld({ extraBots: [{ login: "gaussfang@bot.robotrage", robotName: "Gaussfang", tier: 4, premium: true, ...OLD_FIELDS }] });
    const gauss = w.store.robotByName("Gaussfang").robotid;
    assert.equal(w.call({ action: "getbots" }), `[#err: 0, #names: ["RageBot", "Gaussfang"], #bots: [[#robotid: ${w.botId}, #robotname: "RageBot", #level: 0.2000], [#robotid: ${gauss}, #robotname: "Gaussfang", #level: 0.8500]]]`);
    assert.match(w.call({ action: "getrobotall", robotid: w.botId }), /#aibot: 1, #botcredits: 50\]$/);
    assert.ok(!w.call({ action: "getrobotall", robotid: w.id }).includes("aibot"));
    const { store, done } = tempStore();
    assert.equal(createApi(store, () => {}, {})({ action: "getbots" }, { address: "127.0.0.1" }), "[#err: 0, #names: [], #bots: []]");
    done();
    w.done();
  });

  await step("lobby (in-process): the bots are in their room's NAMES, the JOIN reply, LIST and ISON without a connection; messages to them go nowhere; nobody takes their nick; a room with only bots in it is dropped", async () => {
    const nicks = ["_R0RageBot0000", "_R4Gaussfang0000"];
    const irc = new IrcServer({ log: () => {}, botRoom: "#rw14e", botNicks: () => nicks, limits: loadLimits({ IRC_REGISTER_SEC: "0" }) });
    const client = (nick, address) => {
      const lines = [];
      const session = irc.connect({ send: (l) => lines.push(...l.split("\r\n").filter(Boolean)), close: () => lines.push("CLOSED"), address });
      session.receive(`NICK ${nick}\r\nUSER Shockplay 0 * ${nick}\r\n`);
      const take = () => lines.splice(0);
      take();
      return { send: (line) => session.receive(`${line}\r\n`), take };
    };
    const a = client("_R0Pro9CB2", "10.66.0.1");
    a.send("LIST #r*");
    assert.deepEqual(a.take().filter((l) => / 322 /.test(l)), [":robotrage.local 322 _R0Pro9CB2 #rw14e 2 :"], "the bots' room, before anyone is in it");
    a.send("LIST #rw14e,#rw99");
    assert.deepEqual(a.take().filter((l) => / 322 /.test(l)), [":robotrage.local 322 _R0Pro9CB2 #rw14e 2 :", ":robotrage.local 322 _R0Pro9CB2 #rw99 0 :"], "asked by name: listed once");
    a.send("JOIN #RW14E");
    const joined = a.take();
    assert.ok(joined.includes(":robotrage.local 353 _R0Pro9CB2 = #RW14E :_R0RageBot0000 _R4Gaussfang0000 _R0Pro9CB2"), joined.join("\n"));
    a.send("LIST #r*");
    assert.ok(a.take().includes(":robotrage.local 322 _R0Pro9CB2 #RW14E 3 :"));
    a.send("ISON _R0RageBot0000 _r4gaussfang0000 _R0Nobody0000");
    assert.deepEqual(a.take(), [":robotrage.local 303 _R0Pro9CB2 :_R0RageBot0000 _r4gaussfang0000"]);
    // A private message to a bot: no reply, no 401 (the tab answers for the bot before
    // sending); a challenge, which only a page from before the in-tab bots sends, declined.
    a.send("PRIVMSG _R0RageBot0000 :SMUS_SendIP 0 1");
    a.send("PRIVMSG _R0RageBot0000 :Challenge 0 [#id: 1, #server: 0, #ip: 0, #rank: 0]");
    a.send("PRIVMSG _R0Nobody0000 :x");
    assert.deepEqual(a.take(), [":_R0RageBot0000!Shockplay@0.0.0.0 PRIVMSG _R0Pro9CB2 :SMUS_DeclineChallenge ", ":robotrage.local 401 _R0Pro9CB2 _R0Nobody0000 :No such nick/channel"]);
    // Another connection with a bot's nick (index.mjs refuses it earlier; here too) and the bot stays.
    const b = client("_R0Other9CB2", "0.0.0.0");
    b.send("NICK _R0RageBot0000");
    assert.deepEqual(b.take(), [":robotrage.local 433 _R0Other9CB2 _R0RageBot0000 :Nickname is already in use"]);
    assert.equal(irc.findNick("_R0RageBot0000").bot, true);
    assert.equal(irc.onlineCount(), 4, "the two bots count as users online, as when a worker logged them in");
    a.send("PART #RW14E");
    assert.equal(irc.channels.size, 0, "a room with only bots left is dropped");
    a.send("NAMES #rw14e");
    assert.ok(a.take().includes(":robotrage.local 353 _R0Pro9CB2 = #rw14e :_R0RageBot0000 _R4Gaussfang0000"));
    a.send("LIST #r*");
    assert.deepEqual(a.take().filter((l) => / 322 /.test(l)), [":robotrage.local 322 _R0Pro9CB2 #rw14e 2 :"]);
    // Without bots, the room is like any other.
    const plain = new IrcServer({ log: () => {}, limits: loadLimits({ IRC_REGISTER_SEC: "0" }) });
    const lines = [];
    const session = plain.connect({ send: (l) => lines.push(l), close: () => {}, address: "10.66.0.2" });
    session.receive("NICK _R0Pro9CB2\r\nUSER x 0 * x\r\nLIST #r*\r\nLIST #rw14e\r\n");
    assert.deepEqual(lines.filter((l) => / 322 /.test(l)), [":robotrage.local 322 _R0Pro9CB2 #rw14e 0 :\r\n"]);
  });

  await step("a bot's claim left pending from the worker's days expires against nobody: the player's record gets no unanswered round", async () => {
    const { store, done } = tempStore();
    const BOT = 1, PLAYER = 2;
    const results = createResults(store, () => {}, { robot: (id) => ({ robotid: id, memberId: id === BOT ? 100 : 200 }), isBot: (id) => id === BOT });
    const long = Date.now() - 24 * 3600_000;
    store.db.matches = {
      old: { id: "old", host: BOT, guest: PLAYER, started: long, last: long, unranked: true, bot: true, rounds: 0, tally: { [BOT]: { won: 0, lost: 0, draw: 0 }, [PLAYER]: { won: 0, lost: 0, draw: 0 } }, pending: { [BOT]: { winner: BOT, at: long } }, settled: {} },
    };
    results.resolveAll();
    assert.deepEqual(store.db.matches.old.pending, {}, "the claim expired");
    assert.deepEqual(store.db.matches.old.voids?.[0]?.blamed, []);
    assert.equal(store.db.records?.[200]?.unanswered ?? 0, 0);
    done();
  });
}

// ---------------------------------------------------------------- over a real server

async function serverChecks() {
  console.log("# over a game server (the tab's part played by raw clients)");
  const PORT = 19000 + Math.floor(Math.random() * 900);
  const HTTP = `http://127.0.0.1:${PORT}`;
  const WS = `ws://127.0.0.1:${PORT}`;
  const dataDir = mkdtempSync(join(tmpdir(), "robotrage-bots-"));
  const configPath = join(dataDir, "bots.json");
  // The fourteen provisioned bots, written as the deployed bots.json was (with the retired
  // worker's relay addresses and token digests).
  const bots = RESERVED.map((robotName, i) => ({
    login: `${robotName.toLowerCase()}@bot.robotrage`, robotName, tier: i < 12 ? Math.floor(i / 2) : i - 8, ...(i >= 12 && { premium: true }),
    address: `10.0.${i}.0`, tokenSha256: (i + 10).toString(16).repeat(32),
  }));
  // A tier's first bot is its variant 0, the second its variant 1; the premium ones apart.
  const nickOf = (bot, i) => lobbyNick(bot.robotName, rankIndex(tierBot(bot.tier, i < 12 ? i % 2 : 0, i >= 12).score), "0000");
  const writeConfig = (path = configPath, entries = bots) => writeFileSync(path, JSON.stringify(entries), { mode: 0o600 });
  const children = [];
  const sockets = new Set();
  // `failing`: the server is expected to exit; its stderr goes into the output, not the console.
  const startGame = async (path, { port = PORT, dir = dataDir, env = {}, failing = false } = {}) => {
    let output = "";
    const child = spawn(process.execPath, [join(ROOT, "server/index.mjs")], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(port), DATA_DIR: dir, PUBLIC_DIR: join(dir, "public"), APP_DIR: "", LOG_DIR: "", ICE_SERVERS: "", TRUST_PROXY: "", IRC_REQUIRE_SESSION: "", BOT_CONFIG_FILE: path, BOT_ROOM: "", ...env },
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
    const refusal = (url, { lines = [] } = {}) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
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
    const rejectIrc = async (nick, address, sid, reason, ws = WS) => {
      const result = await refusal(`${ws}/ws/irc?addr=${address}`, { lines: [`PASS ${sid}`, `NICK ${nick}`, `USER Shockplay 0 * ${nick}`] });
      assert.match(result.text ?? "", new RegExp(`^ERROR :Closing Link: .*\\(${reason}\\)`, "m"), `${nick} at ${address}: ${JSON.stringify(result)}`);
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
    const playerLobby = async (nick, addr, sid, ws = WS) => {
      const irc = await lineClient(await open(`${ws}/ws/irc?addr=${addr}`));
      irc.send(`PASS ${sid}`);
      irc.send(`NICK ${nick}`);
      irc.send(`USER Shockplay 0 * ${nick}`);
      await irc.expect((w) => w[1] === "376", `${nick}: 376`);
      return Object.assign(irc, { nick });
    };
    /** The NAMES reply of a JOIN: the nicks in the room. */
    const joinRoom = async (irc, room) => {
      irc.send(`JOIN ${room}`);
      const names = await irc.expect((w) => w[1] === "353", `353 for ${room}`);
      return names.slice(5).join(" ").replace(/^:/, "").split(" ").filter(Boolean);
    };
    const playerAccount = async (login, robotname, { http = HTTP } = {}) => {
      const sid = prop(await mainAsp({ action: "createmember", membername: login, password: "pw" }, http), "sid");
      const robotid = Number(prop(await mainAsp({ action: "createrobot", sessionid: sid, robotname }, http), "robotid"));
      assert.ok(sid && robotid, `${robotname} created`);
      await mainAsp({ action: "setrobot", sessionid: sid, robotid, proplist: STARTING, economy: 1 }, http);
      return { sid, robotid, robotname };
    };

    let game = await startGame("");
    await step("no BOT_CONFIG_FILE: no bots in getbots or the lobby; the bots' names still refused to new robots; no bot endpoint", async () => {
      const reply = await fetch(`${HTTP}/api/bot/session`, { method: "POST", headers: { Authorization: `Bearer ${"ab".repeat(32)}` } });
      assert.equal(await reply.text(), "[#err: 0]", "the API's answer to an unknown path");
      assert.match(game.output(), /api: unhandled POST bot\/session/);
      assert.equal(await mainAsp({ action: "getbots" }), "[#err: 0, #names: [], #bots: []]");
      const pro = await playerAccount("pro@test", "Pro");
      assert.equal(prop(await mainAsp({ action: "createrobot", sessionid: pro.sid, robotname: " rageBOT " }), "err"), "-104", "a bot's name, without bots");
      const irc = await playerLobby("_R0Pro9CB2", "10.66.0.1", pro.sid);
      assert.deepEqual(await joinRoom(irc, "#rw14e"), ["_R0Pro9CB2"]);
      irc.ws.close();
    });
    await stop(game);
    writeConfig();
    game = await startGame(configPath);

    let pro;
    await step("the bots in the lobby: all fourteen in #rw14e from the start (LIST, the JOIN reply, NAMES, ISON) by the worker's nicks, with no connection; messages to them go nowhere; other rooms have none", async () => {
      pro = await playerAccount("pro2@test", "Protwo");
      const nicks = bots.map(nickOf);
      assert.deepEqual(nicks.slice(0, 3), ["_R0RageBot0000", "_R0Tinkerdent0000", "_R1Rivetjaw0000"]);
      assert.deepEqual(nicks.slice(-2), ["_R4Gaussfang0000", "_R5Arcblight0000"]);
      const irc = await playerLobby("_R0Protwo9CB2", "10.66.1.1", pro.sid);
      irc.send("LIST #r*");
      assert.deepEqual(await irc.expect((w) => w[1] === "322", "322"), [":robotrage.local", "322", "_R0Protwo9CB2", "#rw14e", "14", ":"]);
      assert.deepEqual(await joinRoom(irc, "#rw14e"), [...nicks, "_R0Protwo9CB2"]);
      const other = await playerAccount("other@test", "Other");
      const irc2 = await playerLobby("_R0Other9CB2", "10.66.1.2", other.sid);
      assert.deepEqual(await joinRoom(irc2, "#rw14e"), [...nicks, "_R0Protwo9CB2", "_R0Other9CB2"]);
      assert.deepEqual(await joinRoom(irc2, "#rw2"), ["_R0Other9CB2"]);
      irc2.send("LIST #rw14e");
      assert.deepEqual((await irc2.expect((w) => w[1] === "322", "322")).slice(3, 5), ["#rw14e", "16"]);
      // The entry screen's "Robots in lobby and battle": the 14 bots and the two lobbies.
      assert.equal(await (await fetch(`${HTTP}/api/robotcount.php`)).text(), "16");
      irc.send(`ISON ${nicks[0]} ${nicks[13]} _R0Nobody0000`);
      assert.equal((await irc.expect((w) => w[1] === "303", "303")).slice(3).join(" "), `:${nicks[0]} ${nicks[13]}`);
      // The card's SMUS_SendIP and a challenge to a bot: no 401, and only the challenge (from a page older than the in-tab bots) gets an answer, a decline.
      const seen = [];
      irc.ws.on("message", (d) => seen.push(...String(d).split(/\r?\n/).filter(Boolean)));
      irc.send(`PRIVMSG ${nicks[0]} :SMUS_SendIP 0 1`);
      irc.send(`PRIVMSG ${nicks[0]} :Challenge 0 [#id: ${pro.robotid}, #server: 0, #ip: 0, #rank: 0]`);
      irc.send("PING check");
      await irc.expect((w) => w[1] === "PONG", "PONG");
      assert.deepEqual(seen.filter((l) => !/ PONG /.test(l)), [`:${nicks[0]}!Shockplay@0.0.0.0 PRIVMSG _R0Protwo9CB2 :SMUS_DeclineChallenge `]);
      assert.ok(!irc2.lines.some((l) => / 401 |SMUS_SendIP|Challenge/.test(l)), irc2.lines.join("\n"));
      irc.ws.close();
      irc2.ws.close();
    });

    await step("reservations: a bot's nick (exact, another ipcode, without _R) and its robot name on the relay are refused to players; a bot's login can't be used; the Authorization header is ignored", async () => {
      await rejectIrc("_R0RageBot0000", "10.66.2.1", "", "Reserved bot name");
      await rejectIrc("_R0RageBot9CB2", "10.66.2.1", pro.sid, "Reserved bot name");
      await rejectIrc("RageBot9CB2", "10.66.2.1", "", "Reserved bot name");
      await rejectIrc("_R4Gaussfang0000", "0.0.0.0", "", "Reserved bot name");
      // A "_" the game would read as another character (any two after it): "RageBot" on screen.
      for (const nick of ["_R0RageBot_zz000", "_R0Rage_3Iot0000"]) await rejectIrc(nick, "10.66.2.1", pro.sid, "Invalid nickname");
      const listen = await refusal(`${WS}/ws/p2p/listen?addr=10.66.2.2&user=RageBot&sid=${pro.sid}`);
      assert.deepEqual([listen.code, listen.reason], [1008, "Reserved bot name"]);
      const host = await open(`${WS}/ws/p2p/listen?addr=10.66.2.3&user=Protwo&sid=${pro.sid}`, { Authorization: `Bearer ${"cd".repeat(32)}` });
      const { buildMessage } = await import("../server/relay.mjs");
      const peer = await open(`${WS}/ws/p2p/connect?addr=10.66.2.3`);
      const closed = once(peer, "close");
      peer.send(buildMessage({ subject: "Logon", sender: "RageBot", recipients: ["System"], contentString: "logon" }));
      const [code, reason] = await closed;
      assert.deepEqual([code, String(reason)], [1008, "Reserved bot name"]);
      assert.equal(host.readyState, WebSocket.OPEN, "a player's socket with a Bearer header: as without one");
      host.close();
      assert.equal(prop(await mainAsp({ action: "loginmember", membername: "ragebot@bot.robotrage", password: "pw" }), "err"), "-1");
      assert.equal(prop(await mainAsp({ action: "createmember", membername: "fake@BOT.ROBOTRAGE", password: "pw" }), "err"), "-1");
    });

    await step("a bot match as the player's tab plays it: getbots gives the bot's robot and level, the player starts the match with the bot as host and reports its rounds, which count at once; first to three; 30 credits; nothing else changes", async () => {
      const reply = await mainAsp({ action: "getbots" });
      const rage = Number(reply.match(/\[#robotid: (\d+), #robotname: "RageBot", #level: 0\.2000\]/)?.[1]);
      assert.ok(rage, reply);
      assert.match(reply, /^\[#err: 0, #names: \["RageBot", "Tinkerdent", .*"Arcblight"\], #bots: \[\[#robotid: \d+, #robotname: "RageBot", #level: 0\.2000\], \[#robotid: \d+, #robotname: "Tinkerdent", #level: 0\.3000\], /);
      const description = (server, client) => toLingo({ server, client, servername: "RageBot", clientname: "Protwo", serverip: "RageBot" });
      const money = async () => Number(prop(await mainAsp({ action: "getrobot", sessionid: pro.sid, robotid: pro.robotid }), "money"));
      const before = await money();
      assert.equal(prop(await mainAsp({ action: "setrwgames", sessionid: pro.sid, gamegescription: description(pro.robotid, rage) }), "err"), "-1", "never the bot as the guest");
      assert.equal(prop(await mainAsp({ action: "setrwgames", gamegescription: description(rage, pro.robotid) }), "err"), "-1", "only with the player's session");
      assert.equal(prop(await mainAsp({ action: "setrwgames", sessionid: pro.sid, gamegescription: description(rage, pro.robotid) }), "err"), "0");
      const report = (winner) => mainAsp({ action: "setrobotscore", sessionid: pro.sid, robotid: pro.robotid, user1id: pro.robotid, user2id: rage, winner, checksum: 7 });
      for (const winner of [pro.robotid, rage, pro.robotid, pro.robotid, pro.robotid]) assert.equal(prop(await report(winner), "err"), "0");
      assert.equal(game.output().match(/result counted/g)?.length, 4, "three won, one lost; the last report after the end");
      assert.match(game.output(), /\(a bot: credits only\)/);
      assert.equal(await money(), before + 30);
      const card = await mainAsp({ action: "getrobotall", robotid: pro.robotid });
      assert.match(card, /#score: 0,/);
      assert.ok(card.includes("[#Win: 0, #lose: 0, #draw: 0]"), card);
    });

    await stop(game);
    const rageBot = bots[0];
    const moved = [{ ...rageBot, tier: 3 }, ...bots.slice(1)];
    writeConfig(configPath, moved);
    game = await startGame(configPath, { env: { BOT_ROOM: "#Bots" } });
    await step("restart: a bot moved to another tier is in the lobby by its new nick and level; BOT_ROOM puts the bots in another room", async () => {
      const irc = await playerLobby("_R0Protwo9CB2", "10.66.3.1", pro.sid);
      const names = await joinRoom(irc, "#bots");
      assert.ok(names.includes("_R3RageBot0000") && !names.includes("_R0RageBot0000"), names.join(" "));
      assert.equal(names.length, 15);
      assert.deepEqual(await joinRoom(irc, "#rw14e"), ["_R0Protwo9CB2"]);
      assert.match(await mainAsp({ action: "getbots" }), new RegExp(`#robotname: "RageBot", #level: ${tierBot(3).level.toFixed(4)}\\]`));
      irc.ws.close();
    });
    await stop(game);

    await step("a mistake in BOT_CONFIG_FILE, a BOT_ROOM that isn't a channel name, or a clash with the database (a player's robot from before the names were reserved) stops the server with the reason", async () => {
      const path = join(dataDir, "bots-bad.json");
      writeFileSync(path, JSON.stringify([{ ...bots[0], extra: 1 }]));
      await assert.rejects(startGame(path, { failing: true }), /game server exited: [^]*entry 1: unknown fields/);
      for (const room of ["rw14e", "#rw 14e", "#a,b", `#${"x".repeat(50)}`]) {
        await assert.rejects(startGame(configPath, { failing: true, env: { BOT_ROOM: room } }), /game server exited: [^]*BOT_ROOM must be an IRC channel name/, room);
      }
      const dir = join(dataDir, "clash");
      mkdirSync(dir);
      const old = new Store(join(dir, "db.json"));
      old.createRobot(old.createMember("steel@test", "pw").id, "steelmarrow");
      clearTimeout(old.saveTimer);
      writeFileSync(old.path, JSON.stringify(old.db));
      await assert.rejects(startGame(configPath, { dir, failing: true }), /game server exited: [^]*steelmarrow@bot\.robotrage \(Steelmarrow\): the bot robot name belongs to another account/);
    });
  } finally {
    for (const ws of sockets) ws.terminate();
    for (const child of children) await stop(child);
    rmSync(dataDir, { recursive: true, force: true });
  }
}
