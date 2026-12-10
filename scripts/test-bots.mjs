// Checks of the server's side of the bots (server/bots, docs/bots.md), with no bot
// worker: raw HTTP and WebSocket clients stand in for one.
//
//   1. in-process: the tiers' builds and budgets, the paint jobs, BOT_CONFIG_FILE's
//      validation and seeding, a bot whose login or name a player owns (skipped, the player
//      untouched), the bots' names refused to new robots with or without configuration,
//      the session exchange's limits, the provisioning script,
//      the ranking rules (half, the bot's fixed score, across bands unranked, an unranked
//      robot's match a friendly), the actions a bot session may use, getbots and #aibot,
//      and the Docker image holding every module the server imports;
//   2. over a real game server: no bot endpoint without configuration; tokens, the
//      reservations of a bot's login, nick, robot and relay address (each refusal's
//      reason), the relay's sender checks, the lobby as a bot uses it (ipcode 0000, its
//      relay address in SMUS_GetIP, an unranked robot's challenge), a player's robot from
//      before the bots' names were reserved (the server starts without that bot), a broken file stopping it, token rotation,
//      fourteen bots from one address under tight per-address limits, and a bot
//      session's fixed lifetime (BOT_SESSION_MS).
//
//   node scripts/test-bots.mjs [unit|server]

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { seedBot } from "../server/bots/account.mjs";
import { BotIdentities } from "../server/bots/identities.mjs";
import { NAMES, PREMIUM_NAMES } from "../server/bots/names.mjs";
import { botPaintMap } from "../server/bots/paint.mjs";
import { ALL_BOTS, ALL_TIERS, budget, creditsPerPoint, moneyLeft, PREMIUM, RANGED, rankIndex, tierBot, TIERS } from "../server/bots/tiers.mjs";
import { buildMessage, parseEnvelope } from "../server/relay.mjs";
import { Store } from "../server/store.mjs";
import { createApi } from "../server/api.mjs";
import { loadLimits } from "../server/limits.mjs";
import { toLingo } from "../server/lingo.mjs";
import { checkSave, EMPTY_ROBOT, maxArmour, parseRobot, spaceProblem, structureProblem, SUPER_PACKS } from "../server/economy.mjs";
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

  await step("tiers: the budget a score buys; every build passes the server's and the workshop's checks, is affordable at its score, has no Super Weapons or Nuclear Battery unless premium, and is served without #nogood", async () => {
    // Per match at 60% of rounds won: 30 x 0.68256 credits against 10 x 0.2 x 4.0656 points.
    assert.ok(Math.abs(creditsPerPoint(0.6) - 2.5183) < 1e-4, `${creditsPerPoint(0.6)}`);
    assert.deepEqual([100, 350, 700, 1400, 2800, 4800].map(budget), [301, 931, 1812, 3575, 7101, 12137]);
    assert.equal(TIERS.length, 6);
    assert.equal(ALL_BOTS.length, 14);
    assert.deepEqual(Object.keys(PREMIUM), ["4", "5"]);
    assert.deepEqual([0, 249, 250, 499, 500, 999, 1000, 1999, 2000, 3999, 4000, 99999].map(rankIndex), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    const { store, done } = tempStore();
    const api = createApi(store, () => {}, {});
    const SUPER = new Set([...SUPER_PACKS.p1.contents, ...SUPER_PACKS.p2.contents]);
    const lastLevel = { false: 0, true: 0 };
    for (const { tier, premium, levels, bots } of ALL_TIERS) {
      for (const { variant, propertyList, money, build, score } of bots) {
        const name = `tier ${tier}${premium ? " premium" : ""} bot ${variant}`;
        assert.equal(robotDataProblem(propertyList), undefined, name);
        const parsed = parseRobot(propertyList);
        assert.equal(structureProblem(parsed.slots), undefined, name);
        assert.equal(spaceProblem(parsed.slots), undefined, name);
        assert.ok(parsed.pansar > 0 && parsed.pansar <= maxArmour(parsed.slots), `${name}: armour ${parsed.pansar}`);
        assert.equal(parsed.owned.some((part) => SUPER.has(part)), premium, `${name}: ${parsed.owned}`);
        if (tier >= 3) assert.ok(parsed.owned.some((part) => RANGED.has(part)), `${name}: a ranged weapon`);
        assert.equal(rankIndex(score), tier, `${name}: score ${score} in its band`);
        assert.ok(levels[variant] > lastLevel[premium] && levels[variant] <= 1, `${name}: levels rise`);
        lastLevel[premium] = levels[variant];
        const check = checkSave({ money: budget(score), parts: [...EMPTY_ROBOT.parts] }, propertyList, "[]");
        assert.ok(check.ok && check.money === money && !check.notes.length, `${name} at ${score}: ${check.reason ?? check.notes}`);
        assert.equal(money, moneyLeft(build, budget(score)));
        const login = `tier${tier}${premium ? "p" : ""}v${variant}@bot.robotrage`;
        const { robot } = seedBot(store, { login, robotname: `Tier${tier}${premium ? "p" : ""}v${variant}`, tier, variant, premium });
        const card = api({ action: "getrobotall", robotid: robot.robotid }, { address: "127.0.0.1" });
        assert.equal(Number(prop(card, "score")), score);
        assert.ok(card.includes(propertyList) && !card.includes("#nogood"), `${name}: served as stored`);
      }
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
    done();
  });

  await step("config: each bot gets its tier's robot, ranked, with its fixed score and level at every start; invalid entries are refused with their reason", async () => {
    const { store, done } = tempStore();
    const tokens = [0, 1, 2, 3, 4].map(newToken);
    const entries = [
      { login: "ragebot@bot.robotrage", robotName: "RageBot", address: "10.0.0.0", tokenSha256: digest(tokens[0]) },
      { login: "sparebot@bot.robotrage", robotName: "SpareBot", address: "10.0.1.0", tier: 3, tokenSha256: digest(tokens[1]) },
      { login: "otherbot@bot.robotrage", robotName: "OtherBot", address: "10.0.2.0", tier: 3, room: "#rw14w", tokenSha256: digest(tokens[2]) },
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
    assert.deepEqual(Object.keys(session.body).sort(), ["address", "expires", "level", "robot", "room", "sid", "tier"]);
    assert.deepEqual(Object.keys(session.body.robot).sort(), ["propertyList", "robotid", "robotname", "score"]);
    assert.deepEqual([session.body.tier, session.body.level, session.body.room, session.body.robot.score, session.body.address], [3, tierBot(3, 1).level, "#rw14w", tierBot(3, 1).score, "10.0.2.0"]);
    assert.match(session.body.sid, /^[0-9a-f]{64}$/, "a bot session is 32 random bytes");
    assert.equal(identities.exchange(`Bearer ${tokens[0]}`, "1.2.3.4").body.room, undefined, "no room configured: none sent");
    assert.equal(robot("ShinyBot").propertyList, PREMIUM[4].propertyList);
    assert.equal(robot("FourBot").propertyList, TIERS[4].propertyList);
    assert.equal(identities.exchange(`Bearer ${tokens[4]}`, "1.2.3.4").body.level, PREMIUM[4].levels[0]);
    // A score moved, a preset somehow set, a tier changed: all set again at the next start.
    robot("RageBot").score = 999;
    robot("RageBot").preset = "500";
    entries[0].tier = 1;
    identities = new BotIdentities(store, entries);
    assert.equal(robot("RageBot").score, tierBot(1).score);
    assert.equal(robot("RageBot").propertyList, TIERS[1].propertyList);
    assert.equal(robot("RageBot").preset, undefined, "a bot's robot is ranked");
    const refused = (list, reason) => assert.throws(() => new BotIdentities(store, list), reason, String(reason));
    refused({}, /must contain an array/);
    for (const tier of ["3", 6, -1, 1.5, null]) refused([{ ...entries[0], tier }], /tier must be/);
    refused([{ ...entries[0], room: "rw14e" }], /room/);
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

  await step("config clashes: a bot whose login or robot name (any case or spacing) a player owns is skipped with a warning, inert, and the player untouched; the other bots, their variants and the address reservation stay", async () => {
    const { store, done } = tempStore();
    const api = (bots) => createApi(store, () => {}, { bot: bots });
    const tokens = [0, 1, 2, 3].map(newToken);
    const entries = [
      { login: "steelmarrow@bot.robotrage", robotName: "Steelmarrow", address: "10.0.10.0", tier: 5, tokenSha256: digest(tokens[0]) },
      { login: "voltgrave@bot.robotrage", robotName: "Voltgrave", address: "10.0.11.0", tier: 5, tokenSha256: digest(tokens[1]) },
      { login: "someone@bot.robotrage", robotName: "Someone", address: "10.0.12.0", tier: 1, tokenSha256: digest(tokens[2]) },
      { login: "ragebot@bot.robotrage", robotName: "RageBot", address: "10.0.0.0", tokenSha256: digest(tokens[3]) },
    ];
    // Players took the first bot of tier 5's name (another case) and a bot login (from before its namespace was reserved).
    const player = store.createMember("pro@test", "pw");
    const taken = store.createRobot(player.id, "steelMARROW");
    taken.score = 777;
    const legacy = store.createMember("someone@bot.robotrage", "pw");
    const before = JSON.stringify([player, taken, legacy, store.robotsOf(legacy.id)]);
    const logged = [];
    const identities = new BotIdentities(store, entries, { log: (line) => logged.push(line) });
    assert.equal(identities.enabled, true);
    assert.deepEqual(identities.skipped.map((s) => s.robotName), ["Steelmarrow", "Someone"]);
    assert.equal(logged.length, 2);
    assert.match(logged[0], /^bots: BOT_CONFIG_FILE entry 1 \(steelmarrow@bot\.robotrage, Steelmarrow\) skipped: the bot robot name belongs to another account$/);
    assert.match(logged[1], /entry 3 \(someone@bot\.robotrage, Someone\) skipped: the bot login belongs to a player$/);
    assert.ok(!logged.join(" ").includes(entries[0].tokenSha256) && !logged.join(" ").includes(entries[2].tokenSha256), "no digest logged");
    assert.equal(JSON.stringify([player, taken, legacy, store.robotsOf(legacy.id)]), before, "the players' accounts and robots untouched");
    assert.equal(store.robotByName("Someone"), undefined, "nothing seeded for a skipped bot");
    // The skipped bots' tokens: refused as unknown ones; the others work, tier 5's second still its variant 1.
    for (const i of [0, 2]) assert.equal(identities.exchange(`Bearer ${tokens[i]}`, "1.2.3.4").status, 401);
    const volt = identities.exchange(`Bearer ${tokens[1]}`, "1.2.3.4");
    assert.equal(volt.status, 200);
    assert.deepEqual([volt.body.robot.score, volt.body.robot.propertyList, volt.body.level], [tierBot(5, 1).score, tierBot(5, 1).propertyList, tierBot(5, 1).level]);
    assert.equal(identities.exchange(`Bearer ${tokens[3]}`, "1.2.3.4").status, 200);
    // The player's robot: no reserved name, no bot, no refusal anywhere; the skipped address reserved for nobody.
    for (const name of ["Steelmarrow", "steelmarrow ", "Someone"]) assert.equal(identities.protectedName(name), false, name);
    assert.equal(identities.isBot(taken.robotid), false);
    assert.equal(identities.refused("steelMARROW", player, "10.55.1.1"), undefined);
    assert.equal(identities.refused("steelMARROW", undefined, "10.55.1.1"), undefined);
    assert.equal(identities.refused("steelMARROW", player, "10.0.10.0"), "Reserved bot address");
    assert.equal(identities.refused("Voltgrave", store.findMember("voltgrave@bot.robotrage"), "10.0.10.0"), "Reserved bot address");
    assert.equal(identities.refused("Voltgrave", player, "10.55.1.1"), "Bot session required", "the others' names still reserved");
    assert.equal(api(identities)({ action: "getbots" }, { address: "127.0.0.1" }), '[#err: 0, #names: ["Voltgrave", "RageBot"]]');
    assert.ok(!api(identities)({ action: "getrobotall", robotid: taken.robotid }, { address: "127.0.0.1" }).includes("aibot"));
    // A restart with the clash still there: the same; once the player's robot is gone, the bot is seeded.
    assert.equal(new BotIdentities(store, entries).skipped.length, 2);
    store.deleteRobot(taken.robotid);
    const fixed = new BotIdentities(store, entries);
    assert.deepEqual(fixed.skipped.map((s) => s.robotName), ["Someone"]);
    assert.equal(store.robotByName("Steelmarrow").score, tierBot(5, 0).score);
    assert.equal(fixed.exchange(`Bearer ${tokens[0]}`, "1.2.3.4").status, 200);
    // Every entry skipped: no bot endpoint, nothing thrown.
    const lone = store.createRobot(player.id, "Lonely");
    const none = new BotIdentities(store, [{ ...entries[3], login: "lonely@bot.robotrage", robotName: "LONELY", address: "10.0.20.0" }]);
    assert.equal(none.enabled, false);
    assert.equal(none.protectedName("Lonely"), false);
    assert.equal(none.isBot(lone.robotid), false);
    // A bot account that owns another robot (its entry renamed): skipped, its old robot still a retired bot's.
    const renamed = new BotIdentities(store, [{ ...entries[1], robotName: "Voltgrave2" }]);
    assert.deepEqual(renamed.skipped.map((s) => s.problem), ["the bot account owns another robot"]);
    assert.equal(renamed.isBot(volt.body.robot.robotid), true);
    assert.equal(renamed.protectedName("Voltgrave"), true);
    // A duplicate in the store (data from before the checks): a player's robot by a bot's name,
    // in other spacing, skips the bot and is never reserved, though the bot's own robot exists.
    store.createRobot(player.id, " voltgrave");
    const dup = new BotIdentities(store, [entries[1]]);
    assert.deepEqual(dup.skipped.map((s) => s.problem), ["the bot robot name belongs to another account"]);
    assert.equal(dup.protectedName("Voltgrave"), false);
    assert.equal(dup.refused(" voltgrave", player, "10.55.1.1"), undefined);
    store.createRobot(player.id, "VOLTGRAVE");
    assert.equal(api(new BotIdentities(store, [entries[1]]))({ action: "getbots" }, { address: "127.0.0.1" }), '[#err: 0, #names: ["RageBot", "Steelmarrow"]]', "no [AI] mark on a shared name; the retired bots' still");
    // Mistakes in the file itself still stop the server.
    assert.throws(() => new BotIdentities(store, [entries[3], { ...entries[1], robotName: "RAGEBOT" }]), /entry 2: duplicate robotName/);
    assert.throws(() => new BotIdentities(store, [{ ...entries[0], extra: 1 }]), /unknown fields/);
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
    assert.equal(store.robotByName("Arcblight").propertyList, PREMIUM[5].propertyList);
    clearTimeout(store.saveTimer);
    rmSync(dir, { recursive: true, force: true });
  });

  await step("limits: valid bot tokens skip the per-address window of session requests; invalid ones still meet it", async () => {
    const { store, done } = tempStore();
    const token = newToken();
    const identities = new BotIdentities(store, [{ login: "ragebot@bot.robotrage", robotName: "RageBot", address: "10.0.0.0", tier: 0, tokenSha256: digest(token) }]);
    for (let i = 0; i < 40; i++) assert.equal(identities.exchange(`Bearer ${token}`, "5.5.5.5").status, 200);
    for (let i = 0; i < 30; i++) assert.equal(identities.exchange(`Bearer ${newToken()}`, "5.5.5.5").status, 401);
    assert.equal(identities.exchange(`Bearer ${newToken()}`, "5.5.5.5").status, 429);
    assert.equal(identities.exchange("Basic nothing", "5.5.5.5").status, 429);
    assert.equal(identities.exchange(`Bearer ${token}`, "5.5.5.5").status, 200, "a valid token after the window is full");
    assert.equal(identities.exchange(`Bearer ${newToken()}`, "6.6.6.6").status, 401, "another address has its own window");
    done();
  });

  /** A store with one bot (its real bot session) and a player, behind createApi. */
  function botWorld({ tier = 0, playerScore, preset } = {}) {
    const t = tempStore();
    const token = newToken();
    const bots = new BotIdentities(t.store, [{ login: "ragebot@bot.robotrage", robotName: "RageBot", address: "10.0.0.0", tier, tokenSha256: digest(token) }]);
    const logs = [];
    const api = createApi(t.store, (...a) => logs.push(a.join(" ")), { limits: loadLimits({ REPORT_WINDOW_SEC: "1", WALKOVER_SEC: "1" }), bot: bots });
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

  await step("results: bot matches are ranked at half; the bot's score stays; its failings cost nobody a void and its lone claim is no walkover", async () => {
    const w = botWorld({ playerScore: 200 });
    assert.equal(prop(w.call({ action: "getrobotall", robotid: w.botId }), "score"), "100", "the bot's own fixed score");
    assert.equal(prop(w.start(), "err"), "0");
    assert.equal(w.match().bot, true);
    assert.equal(w.match().unranked, false, "one band (0-249): ranked");
    // Round 1 to the player, round 2 to the bot, round 3 to the player.
    for (const winner of [w.id, w.botId, w.id]) {
      assert.equal(prop(w.botReport(winner), "err"), "0");
      assert.equal(prop(w.report(winner), "err"), "0");
    }
    assert.equal(w.human.score, 200 + 5 - 5 + 5, "half steps, no upset bonus");
    assert.equal(w.bot.score, 100, "the bot's score never moves");
    assert.deepEqual(w.human.stats, { Win: 2, lose: 1, draw: 0 });
    assert.deepEqual(w.bot.stats, { Win: 1, lose: 2, draw: 0 });
    // A disagreement, then a lone bot claim after the player left: voids blaming nobody, no walkover.
    w.botReport(w.botId);
    w.report(w.id);
    w.botReport(w.botId);
    w.api.playerLeft("Human", "RageBot");
    await sleep(2600);
    const record = w.store.db.records?.[w.human.memberId] ?? {};
    assert.equal(record.disagreed ?? 0, 0);
    assert.equal(record.unanswered ?? 0, 0);
    assert.deepEqual(w.match().voids.map((v) => [v.kind, v.blamed.length]), [["disagreed", 0], ["unanswered", 0]]);
    assert.equal(w.human.score, 205, "no walkover from the bot's lone claim");
    // The prize: 5 per round won (2-1), paid on the next load.
    const loaded = w.call({ action: "getrobot", sessionid: w.sid, robotid: w.id });
    assert.equal(Number(prop(loaded, "money")), 50 + 2 * 5);
    w.done();
  });

  await step("results: a bot match across ranking bands is unranked on the server too, as the arena plays it", async () => {
    const w = botWorld({ tier: 2, playerScore: 240 });
    assert.equal(prop(w.call({ action: "getrobotall", robotid: w.botId }), "score"), String(tierBot(2).score));
    w.start();
    assert.equal(w.match().unranked, true, "bands 0 and 2: unranked");
    assert.ok(w.logs.some((l) => l.includes("(unranked: ranking bands differ)")));
    // Even if both sides reported (the arena doesn't): no stats, score or prize.
    w.botReport(w.id);
    w.report(w.id);
    assert.equal(w.human.score, 240);
    assert.equal(w.bot.score, tierBot(2).score);
    assert.deepEqual([w.human.stats ?? null, w.bot.stats ?? null], [null, null]);
    w.human.score = 600;
    w.start();
    assert.equal(w.match().unranked, false, "in one band: ranked");
    w.done();
  });

  await step("results: an unranked robot (a preset) against a bot is a friendly: reports from either side are answered and ignored, nothing recorded", async () => {
    const w = botWorld({ preset: "500" });
    assert.equal(prop(w.call({ action: "getrobotall", robotid: w.id }), "preset"), "500", "the bot reads the challenger's #preset");
    assert.equal(prop(w.call({ action: "getrobotall", robotid: w.botId }), "preset"), "", "a bot's robot is ranked");
    assert.equal(prop(w.start(), "err"), "0");
    const m = w.match();
    assert.deepEqual([m.unranked, m.friendly, m.bot, m.samePreset], [true, true, true, undefined]);
    for (const winner of [w.id, w.botId, 0]) {
      assert.equal(prop(w.botReport(winner), "err"), "0");
      assert.equal(prop(w.report(winner === w.id ? w.botId : winner), "err"), "0", "even a disagreeing report");
    }
    assert.ok(w.logs.filter((l) => l.includes("result ignored: a friendly with an unranked robot")).length >= 6);
    await sleep(1200);
    w.api.playerLeft("Human", "RageBot");
    await sleep(1400);
    assert.deepEqual([m.rounds, m.voids, Object.keys(m.pending).length], [0, undefined, 0]);
    assert.deepEqual([w.human.stats ?? null, w.bot.stats ?? null, w.human.score ?? 0, w.bot.score], [null, null, 0, tierBot(0).score]);
    const loaded = w.call({ action: "getrobot", sessionid: w.sid, robotid: w.id });
    assert.equal(Number(prop(loaded, "money")), 500, "no prize");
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
    assert.match(w.call({ action: "getrobotall", robotid: w.botId }), /#aibot: 1\]$/);
    assert.ok(!w.call({ action: "getrobotall", robotid: w.id }).includes("aibot"));
    // Without bots, no names.
    const { store, done } = tempStore();
    assert.equal(createApi(store, () => {}, {})({ action: "getbots" }, { address: "127.0.0.1" }), "[#err: 0, #names: []]");
    done();
    w.done();
  });

  await step("docker: every local module the game server imports is in the image (Dockerfile); nothing comes from a worker's directory; tiers.mjs imports only economy.mjs", async () => {
    // The final stage's COPY sources (not --from): files, directories (recursive) and `dir/*.ext` (one level).
    const text = readFileSync(join(ROOT, "Dockerfile"), "utf8");
    const stage = text.split(/^FROM\s/m).at(-1);
    const sources = [];
    for (const [, args] of stage.matchAll(/^COPY\s+(.+)$/gm)) {
      const words = args.trim().split(/\s+/);
      if (words.some((w) => w.startsWith("--from"))) continue;
      sources.push(...words.filter((w) => !w.startsWith("--")).slice(0, -1));
    }
    const inImage = (file) =>
      sources.some((src) => {
        if (src.includes("*")) return new RegExp(`^${src.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`).test(file);
        return file === src || file.startsWith(src.endsWith("/") ? src : `${src}/`);
      });
    // Static and dynamic imports and re-exports of relative paths, followed through.
    const seen = new Set();
    const visit = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(join(ROOT, file), "utf8");
      for (const [, spec] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["'](\.{1,2}\/[^"']+)["']/gm)) visit(join(file, "..", spec));
    };
    visit("server/index.mjs");
    const files = [...seen];
    for (const f of ["server/bots/identities.mjs", "server/bots/account.mjs", "server/bots/tiers.mjs", "server/bots/paint.mjs", "server/presets.mjs"]) assert.ok(files.includes(f), `server/index.mjs imports ${f}: ${files}`);
    assert.deepEqual(files.filter((f) => !inImage(f)), [], "Dockerfile leaves out what server/index.mjs imports");
    assert.deepEqual(files.filter((f) => f.startsWith("server/bot/")), [], "the game server imports nothing of a bot worker's");
    assert.ok(!existsSync(join(ROOT, "server/bot")), "no worker code in this repository");
    const tiersImports = [...readFileSync(join(ROOT, "server/bots/tiers.mjs"), "utf8").matchAll(/\bfrom\s*["']([^"']+)["']/g)].map((m) => m[1]);
    assert.deepEqual(tiersImports, ["../economy.mjs"]);
    const ignored = readFileSync(join(ROOT, ".dockerignore"), "utf8");
    assert.match(ignored, /^deploy\/bot-secrets\/$/m, "the credentials stay out of the build context");
    assert.match(readFileSync(join(ROOT, ".gitignore"), "utf8"), /^\/deploy\/bot-secrets\/$/m);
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
  const [steelBot, voltBot] = bots.slice(10, 12);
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
    let steel;
    // A robot from before the bots' names were reserved: tier 5's first bot's, another case.
    const old = new Store(join(dataDir, "db.json"));
    const oldRobot = old.createRobot(old.createMember("steel@test", "pw").id, "steelmarrow");
    clearTimeout(old.saveTimer);
    writeFileSync(old.path, JSON.stringify(old.db));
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
      steel = { robotid: oldRobot.robotid };
      steel.card = await mainAsp({ action: "getrobotall", robotid: steel.robotid });
      assert.equal(prop(steel.card, "err"), "0");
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
      assert.equal((await requestSession(rageBot.token, { query: "?a=1" })).status, 400);
      original = await exchange(rageBot);
      second = await exchange(spareBot);
      assert.notEqual(original.robot.robotid, second.robot.robotid);
      assert.ok(original.expires - Date.now() > 5 * 60 * 60_000 && original.expires - Date.now() <= 6 * 60 * 60_000, "a bot session lasts 6 hours");
      assert.equal(original.room, undefined);
      assert.equal(original.level, tierBot(0).level);
    });

    await step("clash: a player owning a bot's robot name (another case) doesn't stop the server; that bot is skipped (logged, no digest), its token refused; the player plays on, not a bot; the tier's other bot keeps its variant", async () => {
      assert.match(game.output(), /bots: BOT_CONFIG_FILE entry 11 \(steelmarrow@bot\.robotrage, Steelmarrow\) skipped: the bot robot name belongs to another account/);
      assert.ok(!game.output().includes(digest(steelBot.token)), "no digest logged");
      assert.equal((await requestSession(steelBot.token)).status, 401);
      const volt = await exchange(voltBot);
      assert.deepEqual([volt.robot.score, volt.robot.propertyList, volt.level], [tierBot(5, 1).score, tierBot(5, 1).propertyList, tierBot(5, 1).level]);
      const card = await mainAsp({ action: "getrobotall", robotid: steel.robotid });
      assert.equal(card, steel.card, "the player's robot unchanged, no #aibot");
      const listed = await mainAsp({ action: "getbots" });
      assert.ok(listed.includes('"Voltgrave"') && !/steelmarrow/i.test(listed), listed);
      const sid = prop(await mainAsp({ action: "loginmember", membername: "steel@test", password: "pw" }), "sid");
      assert.ok(sid);
      const lobby = await playerLobby("_R0steelmarrow9CB2", "10.66.4.1", sid);
      lobby.send("JOIN #rw14e");
      await lobby.expect((w) => w[1] === "366", "366");
      (await playerLobby("steelmarrow9CB3", "10.66.4.2", "")).ws.close();
      // Its relay connections as a player's: frames between it and another player pass.
      const listener = relayClient(await open(`${WS}/ws/p2p/listen?addr=10.66.4.1&user=steelmarrow&sid=${sid}`));
      const proSid = prop(await mainAsp({ action: "loginmember", membername: "pro@test", password: "pw" }), "sid");
      const peer = relayClient(await open(`${WS}/ws/p2p/connect?addr=10.66.4.1&sid=${proSid}`));
      peer.send("Pro", ["System"], "Logon", "logon");
      await listener.expect("WaitForNetConnection");
      peer.send("Pro", ["steelmarrow"], "ready");
      await listener.expect("ready");
      listener.send("steelmarrow", ["Pro"], "ready ok");
      await peer.expect("ready ok");
      // The skipped bot's address is reserved for nobody, the player too.
      await rejectIrc("_R0steelmarrow9CB2", steelBot.address, sid, "Reserved bot address", { bearer: undefined });
      for (const ws of [lobby.ws, listener.ws, peer.ws]) ws.close();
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
      await rejectIrc("_R0RageBot0000", rageBot.address, proSid, "Bot session required", { bearer: undefined });
      // A bot's nick needs a ranking digit (a ranked robot, presets.mjs), and its own session.
      await rejectIrc("_RbRageBot0000", rageBot.address, original.sid, "Ranked robot");
      await rejectIrc("_R0RageBot0000", rageBot.address, "", "Bot session required", { bearer: undefined });
      // A bot session in the query string, or a header that isn't a live session: refused before the upgrade.
      await rejectListener("SpareBot", spareBot.address, second.sid, 401, { query: true });
      await rejectListener("SpareBot", spareBot.address, newToken(), 401);
      const both = await refusal(`${WS}/ws/p2p/listen?user=SpareBot&addr=${spareBot.address}&sid=${second.sid}`, { bearer: second.sid });
      assert.equal(both.error, "Unexpected server response: 401", "a session in both places");
      const badAddr = await refusal(`${WS}/ws/irc?addr=10.0.1.0%20x`, { bearer: second.sid });
      assert.equal(badAddr.error, "Unexpected server response: 400");
    });

    await step("reservations: bot logins, lobby nicks (with or without the _R prefix) and relay addresses are kept for their bot", async () => {
      assert.equal(prop(await mainAsp({ action: "createmember", membername: "fake@BOT.ROBOTRAGE", password: "pw" }), "err"), "-1");
      assert.equal(prop(await mainAsp({ action: "loginmember", membername: rageBot.login, password: "pw" }), "err"), "-1");
      const sid = prop(await mainAsp({ action: "loginmember", membername: "pro@test", password: "pw" }), "sid");
      assert.ok(sid);
      await rejectIrc("_R0RageBot9CB2", "10.66.0.2", sid, "Bot session required", { bearer: undefined });
      await rejectIrc("_R2Pro9CB2", rageBot.address, sid, "Reserved bot address", { bearer: undefined });
      await rejectIrc("RageBot9CB2", "10.66.0.2", "", "Reserved bot nick", { bearer: undefined });
      await rejectIrc("_R0Pro9CB2!x@y", "10.66.0.2", sid, "Invalid nickname", { bearer: undefined });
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
      await rejectIrc("_R0Lighty9CB2", "10.66.2.1", light.sid, "Unranked robot", { bearer: undefined });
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

    await step("every bot skipped: the server starts as without bots; a mistake in BOT_CONFIG_FILE still stops it", async () => {
      const path = join(dataDir, "bots-clash.json");
      writeConfig(path, [steelBot]);
      const server = await startGame(path);
      const reply = await requestSession(steelBot.token);
      assert.deepEqual([reply.status, await reply.text()], [200, "[#err: 0]"]);
      const sid = prop(await mainAsp({ action: "loginmember", membername: "steel@test", password: "pw" }), "sid");
      (await playerLobby("_R0steelmarrow9CB2", "10.66.4.1", sid)).ws.close();
      await stop(server);
      writeFileSync(path, JSON.stringify([{ ...JSON.parse(readFileSync(configPath, "utf8"))[0], extra: 1 }]));
      await assert.rejects(startGame(path, { failing: true }), /game server exited: [^]*entry 1: unknown fields/);
    });

    await step("limits: fourteen bots from one address reach the lobby and the relay under per-address caps far below their use; a player's sockets from it still meet the caps; invalid tokens still meet the window", async () => {
      const port = PORT + 50;
      const dir = join(dataDir, "limits");
      const path = join(dataDir, "bots-limits.json");
      writeConfig(path);
      const server = await startGame(path, { port, dir, env: { WS_PER_ADDRESS: "4", WS_NEW_PER_MIN: "5" } });
      const http = `http://127.0.0.1:${port}`;
      const ws = `ws://127.0.0.1:${port}`;
      for (let i = 0; i < 30; i++) assert.equal((await requestSession(newToken(), { http })).status, 401);
      assert.equal((await requestSession(newToken(), { http })).status, 429);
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
