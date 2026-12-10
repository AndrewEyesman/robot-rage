// The bots' identities on the game server (docs/bots.md): BOT_CONFIG_FILE lists each bot's
// login, robot name, relay address, tier and its token's SHA-256 digest (never the token).
// Each bot's account and robot are seeded at startup (account.mjs). An external bot worker
// exchanges a token for a bot session (POST /api/bot/session, `exchange`) and then plays
// as a player does; a bot's login, robot name (its lobby nick, its relay user) and relay
// address are reserved for that session (`refused`). Bot accounts no longer configured
// keep their robots, names and scoring rules but get no session. An entry that clashes
// with the store (a player's login or robot name, from before they were reserved:
// names.mjs) is skipped with a warning, so no player can stop the server; mistakes in the
// file itself still do.
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { seedBot } from "./account.mjs";
import { PREMIUM, tierBot, TIER_COUNT } from "./tiers.mjs";
import { Window } from "../limits.mjs";
import { memberProblem, robotNameProblem } from "../robotdata.mjs";

const MINUTE = 60_000;
// Required strings, each unique among the entries; then the optional fields.
const UNIQUE = ["login", "robotName", "address", "tokenSha256"];
const FIELDS = new Set([...UNIQUE, "tier", "room", "premium"]);
export const ROOM_PATTERN = /^#[^\s,\x00]{1,49}$/;
export const isBotLogin = (name) => String(name).toLowerCase().endsWith("@bot.robotrage");

export function readBotConfig(path) {
  if (!path) return [];
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    // Syntax errors from JSON.parse may quote the contents of the secret file.
    throw new Error("BOT_CONFIG_FILE must contain valid JSON");
  }
}

// A skipped entry's relay address: reserved for nobody (players' addresses are never 10.0.x.x).
const SKIPPED = Object.freeze({});

function validate(entries) {
  if (!Array.isArray(entries)) throw new Error("BOT_CONFIG_FILE must contain an array");
  const seen = new Map(UNIQUE.map((key) => [key, new Set()]));
  for (const [i, entry] of entries.entries()) {
    const invalid = (reason) => { throw new Error(`BOT_CONFIG_FILE entry ${i + 1}: ${reason}`); };
    if (!entry || typeof entry !== "object" || Object.keys(entry).some((key) => !FIELDS.has(key))) invalid("unknown fields");
    for (const key of UNIQUE) {
      if (typeof entry[key] !== "string" || entry[key] !== entry[key].trim()) invalid(`invalid ${key}`);
      const value = entry[key].toLowerCase();
      if (seen.get(key).has(value)) invalid(`duplicate ${key}`);
      seen.get(key).add(value);
    }
    const { login, robotName, address, tokenSha256, tier, room, premium } = entry;
    if (memberProblem(login, "bot") || !/^[^\s@]+@bot\.robotrage$/i.test(login)) invalid("invalid bot login");
    if (robotNameProblem(robotName) || /[^\x20-\xff]|_/.test(robotName)) invalid("robotName must round-trip through the lobby");
    const octet = /^10\.0\.(0|[1-9]\d{0,2})\.0$/.exec(address);
    if (!octet || Number(octet[1]) > 255) invalid("invalid relay address");
    if (!/^[\da-f]{64}$/i.test(tokenSha256)) invalid("invalid tokenSha256");
    if (tier !== undefined && !(Number.isInteger(tier) && tier >= 0 && tier < TIER_COUNT)) invalid(`tier must be a whole number from 0 to ${TIER_COUNT - 1}`);
    if (room !== undefined && (typeof room !== "string" || !ROOM_PATTERN.test(room))) invalid("room must be an IRC channel name");
    if (premium !== undefined && typeof premium !== "boolean") invalid("premium must be true or false");
    if (premium && !PREMIUM[tier ?? 0]) invalid(`no premium bot in tier ${tier ?? 0} (only ${Object.keys(PREMIUM).join(", ")})`);
  }
}

export class BotIdentities {
  constructor(store, entries = [], { log = () => {} } = {}) {
    validate(entries);
    this.store = store;
    this.skipped = [];
    this.credentials = [];
    this.byName = new Map();
    this.byAddress = new Map();
    this.robotIds = new Set();
    this.attempts = new Window(30, MINUTE);
    this.nextSweep = 0;
    // A tier's bots in config order: variant 0, 1, ... (tiers.mjs); its premium bots apart.
    const perTier = new Map();
    for (const [i, { login, robotName, address, tokenSha256, tier = 0, room, premium = false }] of entries.entries()) {
      const key = `${tier}${premium ? "p" : ""}`;
      const variant = perTier.get(key) ?? 0;
      perTier.set(key, variant + 1);
      const { member, robot, problem } = seedBot(store, { login, robotname: robotName, tier, variant, premium });
      if (problem) {
        // No session, no reserved name; the player's account and robot stay as they are.
        this.skipped.push({ login, robotName, problem });
        this.byAddress.set(address, SKIPPED);
        log(`bots: BOT_CONFIG_FILE entry ${i + 1} (${login}, ${robotName}) skipped: ${problem}`);
        continue;
      }
      const identity = { member, robot, address, room, tier, premium, level: tierBot(tier, variant, premium).level };
      this.credentials.push({ identity, digest: Buffer.from(tokenSha256, "hex") });
      this.byAddress.set(address, identity);
      this.byName.set(robotName.toLowerCase(), identity);
    }
    const managedMembers = new Set(Object.values(store.db.members).filter((m) => m.bot === true).map((m) => m.id));
    const nameOf = (robot) => String(robot.robotname).trim().toLowerCase();
    const playerNames = new Set(store.allRobots().filter((r) => !managedMembers.has(r.memberId)).map(nameOf));
    for (const robot of store.allRobots()) {
      if (managedMembers.has(robot.memberId)) {
        this.robotIds.add(robot.robotid);
        // Keep a retired bot's name and scoring rules, without enabling a worker; never a
        // name a player's robot also has.
        const name = nameOf(robot);
        if (!this.byName.has(name) && !playerNames.has(name)) this.byName.set(name, { robot });
      }
    }
  }

  /** Whether any bot is configured: without one the server has no bot session endpoint. */
  get enabled() {
    return this.credentials.length > 0;
  }

  isBot(id) {
    return this.robotIds.has(id);
  }

  protectedName(name) {
    return this.byName.has(String(name).trim().toLowerCase());
  }

  // Valid tokens skip the per-address window, so one worker host can run many bots; any
  // other attempt counts against it.
  exchange(authorization, address) {
    const now = Date.now();
    if (now >= this.nextSweep) {
      this.attempts.sweep(now);
      this.nextSweep = now + MINUTE;
    }
    const token = /^Bearer ([0-9a-f]{64})$/.exec(authorization ?? "")?.[1];
    let match;
    if (token) {
      const digest = createHash("sha256").update(token).digest();
      for (const candidate of this.credentials) {
        if (timingSafeEqual(digest, candidate.digest)) match = candidate.identity;
      }
    }
    if (!match && !this.attempts.hit(address, now)) return { status: 429 };
    if (this.store.banFor({ address })) return { status: 403 };
    if (!match) return { status: 401 };
    const { member, robot, level, tier, room } = match;
    if (this.store.banFor({ account: member.name })) return { status: 403 };
    const { robotid, robotname, score, propertyList } = robot;
    const sid = this.store.createSession(member);
    const body = { sid, expires: this.store.sessionDeadline(sid), address: match.address, level, tier, robot: { robotid, robotname, score, propertyList } };
    if (room) body.room = room;
    return { status: 200, body };
  }

  // A listener or a lobby nick may claim a configured address only as its assigned robot.
  refused(name, member, address) {
    const identity = this.byName.get(String(name).trim().toLowerCase());
    const reserved = this.byAddress.get(address);
    if (reserved && reserved !== identity) return "Reserved bot address";
    if (identity || member?.bot) {
      if (!identity?.member || identity.member !== member) return "Bot session required";
      if (address !== undefined && address !== identity.address) return "Wrong bot address";
    }
  }
}
