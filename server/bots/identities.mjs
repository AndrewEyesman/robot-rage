// The bots' identities on the game server (docs/bots.md): BOT_CONFIG_FILE lists each bot's
// login, robot name, relay address, tier and its token's SHA-256 digest (never the token).
// Each bot's account and robot are seeded at startup (account.mjs). An external bot worker
// exchanges a token for a bot session (POST /api/bot/session, `exchange`) and then plays
// as a player does; a bot's login, robot name (its lobby nick, its relay user) and relay
// address are reserved for that session (`refused`). Bot accounts no longer configured
// keep their robots and names, still bots, but get no session.
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { seedBot } from "./account.mjs";
import { PREMIUM, tierBot, TIER_COUNT } from "./tiers.mjs";
import { memberProblem, robotNameProblem } from "../robotdata.mjs";

// Required strings, each unique among the entries; then the optional fields.
const UNIQUE = ["login", "robotName", "address", "tokenSha256"];
const FIELDS = new Set([...UNIQUE, "tier", "premium"]);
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
    const { login, robotName, address, tokenSha256, tier, premium } = entry;
    if (memberProblem(login, "bot") || !/^[^\s@]+@bot\.robotrage$/i.test(login)) invalid("invalid bot login");
    if (robotNameProblem(robotName) || /[^\x20-\xff]|_/.test(robotName)) invalid("robotName must round-trip through the lobby");
    const octet = /^10\.0\.(0|[1-9]\d{0,2})\.0$/.exec(address);
    if (!octet || Number(octet[1]) > 255) invalid("invalid relay address");
    if (!/^[\da-f]{64}$/i.test(tokenSha256)) invalid("invalid tokenSha256");
    if (tier !== undefined && !(Number.isInteger(tier) && tier >= 0 && tier < TIER_COUNT)) invalid(`tier must be a whole number from 0 to ${TIER_COUNT - 1}`);
    if (premium !== undefined && typeof premium !== "boolean") invalid("premium must be true or false");
    if (premium && !PREMIUM[tier ?? 0]) invalid(`no premium bot in tier ${tier ?? 0} (only ${Object.keys(PREMIUM).join(", ")})`);
  }
}

export class BotIdentities {
  constructor(store, entries = []) {
    validate(entries);
    this.store = store;
    this.credentials = [];
    this.byName = new Map();
    this.byAddress = new Map();
    // A restart may remove a bot or rotate its credential: no bot session outlives it.
    for (const member of Object.values(store.db.members)) {
      if (member.bot === true) store.endSessionsOf(member.name);
    }
    // A tier's bots in config order: variant 0, 1, ... (tiers.mjs); its premium bots apart.
    const perTier = new Map();
    for (const { login, robotName, address, tokenSha256, tier = 0, premium = false } of entries) {
      const key = `${tier}${premium ? "p" : ""}`;
      const variant = perTier.get(key) ?? 0;
      perTier.set(key, variant + 1);
      const { member, robot } = seedBot(store, { login, robotname: robotName, tier, variant, premium });
      const identity = { member, robot, address, tier, premium, level: tierBot(tier, variant, premium).level };
      this.credentials.push({ identity, digest: Buffer.from(tokenSha256, "hex") });
      this.byAddress.set(address, identity);
      this.byName.set(robotName.toLowerCase(), identity);
    }
    // Every bot account's robot, retired ones too: still a bot, its name still reserved.
    const botMembers = new Set(Object.values(store.db.members).filter((m) => m.bot === true).map((m) => m.id));
    this.robotIds = new Set();
    for (const robot of store.allRobots()) {
      if (!botMembers.has(robot.memberId)) continue;
      this.robotIds.add(robot.robotid);
      const name = String(robot.robotname).trim().toLowerCase();
      if (!this.byName.has(name)) this.byName.set(name, { robot });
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

  /** The configured bots' robot names (getbots). */
  names() {
    return this.credentials.map(({ identity }) => identity.robot.robotname);
  }

  exchange(authorization, address) {
    const token = /^Bearer ([0-9a-f]{64})$/.exec(authorization ?? "")?.[1];
    let match;
    if (token) {
      const digest = createHash("sha256").update(token).digest();
      for (const candidate of this.credentials) {
        if (timingSafeEqual(digest, candidate.digest)) match = candidate.identity;
      }
    }
    if (this.store.banFor({ address })) return { status: 403 };
    if (!match) return { status: 401 };
    const { member, robot, level, tier } = match;
    if (this.store.banFor({ account: member.name })) return { status: 403 };
    const { robotid, robotname, score, propertyList } = robot;
    const sid = this.store.createSession(member);
    return { status: 200, body: { sid, expires: this.store.sessionDeadline(sid), address: match.address, level, tier, robot: { robotid, robotname, score, propertyList } } };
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
