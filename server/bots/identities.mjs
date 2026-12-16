// The bots' identities on the game server (docs/bots.md): BOT_CONFIG_FILE lists each bot's
// login, robot name and tier. Each bot's account and robot are seeded at startup
// (account.mjs). Nobody plays a bot from outside: a bot is a permanent member of the
// lobby's bot room (irc.mjs, `nicks`), and its matches are played by the challenger's own
// tab, which hosts the bot (port/web/src/bots/, results.mjs). So a bot account has no
// sessions at all, and a bot's login and robot name (as a lobby nick or a relay user) are
// refused to everyone (`refused`). Bot accounts no longer configured keep their robots and
// names, still bots, but leave the lobby and getbots.
import { readFileSync } from "node:fs";
import { seedBot } from "./account.mjs";
import { PREMIUM, rankIndex, tierBot, TIER_COUNT } from "./tiers.mjs";
import { memberProblem, robotNameProblem } from "../robotdata.mjs";
import { lobbyNick } from "../irc.mjs";

// Required strings, each unique among the entries; then the optional fields.
// `tokenSha256` and `address` were the retired bot worker's (its login token, its relay
// address): still accepted so an older bots.json loads, and ignored.
const UNIQUE = ["login", "robotName"];
const FIELDS = new Set([...UNIQUE, "tier", "premium", "tokenSha256", "address"]);
// "Not behind a router" (robotwars FormatUserName): what the worker's bots sent, kept so a
// bot's nick reads as before.
const BOT_IPCODE = "0000";
export const isBotLogin = (name) => String(name).toLowerCase().endsWith("@bot.robotrage");

export function readBotConfig(path) {
  if (!path) return [];
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    // Syntax errors from JSON.parse may quote the file's contents.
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
    const { login, robotName, tier, premium } = entry;
    if (memberProblem(login, "bot") || !/^[^\s@]+@bot\.robotrage$/i.test(login)) invalid("invalid bot login");
    if (robotNameProblem(robotName) || /[^\x20-\xff]|_/.test(robotName)) invalid("robotName must round-trip through the lobby");
    if (tier !== undefined && !(Number.isInteger(tier) && tier >= 0 && tier < TIER_COUNT)) invalid(`tier must be a whole number from 0 to ${TIER_COUNT - 1}`);
    if (premium !== undefined && typeof premium !== "boolean") invalid("premium must be true or false");
    if (premium && !PREMIUM[tier ?? 0]) invalid(`no premium bot in tier ${tier ?? 0} (only ${Object.keys(PREMIUM).join(", ")})`);
  }
}

export class BotIdentities {
  constructor(store, entries = []) {
    validate(entries);
    this.store = store;
    this.configured = [];
    this.byName = new Set();
    // The retired worker's bot sessions, if any are left in the database: no bot account
    // has a session any more.
    for (const member of Object.values(store.db.members)) {
      if (member.bot === true) store.endSessionsOf(member.name);
    }
    // A tier's bots in config order: variant 0, 1, ... (tiers.mjs); its premium bots apart.
    const perTier = new Map();
    for (const { login, robotName, tier = 0, premium = false } of entries) {
      const key = `${tier}${premium ? "p" : ""}`;
      const variant = perTier.get(key) ?? 0;
      perTier.set(key, variant + 1);
      const { robot } = seedBot(store, { login, robotname: robotName, tier, variant, premium });
      this.configured.push({ robot, level: tierBot(tier, variant, premium).level });
    }
    // Every bot account's robot, retired ones too: still a bot, its name still reserved.
    const botMembers = new Set(Object.values(store.db.members).filter((m) => m.bot === true).map((m) => m.id));
    this.robotIds = new Set();
    for (const robot of store.allRobots()) {
      if (!botMembers.has(robot.memberId)) continue;
      this.robotIds.add(robot.robotid);
      this.byName.add(String(robot.robotname).trim().toLowerCase());
    }
  }

  isBot(id) {
    return this.robotIds.has(id);
  }

  protectedName(name) {
    return this.byName.has(String(name).trim().toLowerCase());
  }

  /** The configured bots' robot names (getbots' #names). */
  names() {
    return this.configured.map(({ robot }) => robot.robotname);
  }

  /** What the challenger's tab needs to play each configured bot (getbots' #bots): its robot and driver level (tiers.mjs). */
  list() {
    return this.configured.map(({ robot, level }) => ({ robotid: robot.robotid, robotname: robot.robotname, level }));
  }

  /**
   * The configured bots' lobby nicks, as the worker made them: "_R" & rankIndex(score) &
   * the name (odd characters as "_<hex>") & ipcode 0000 (robotwars FormatUserName). Read
   * from the robots each time, so a nick follows its robot's score.
   */
  nicks() {
    return this.configured.map(({ robot }) => lobbyNick(robot.robotname, rankIndex(robot.score ?? 0), BOT_IPCODE));
  }

  /**
   * A reason to refuse a lobby nick or a relay user by its robot's name, or undefined: a
   * bot's robot is nobody's to claim, and a bot account (`member`) claims nothing.
   */
  refused(name, member) {
    if (this.protectedName(name) || member?.bot === true) return "Reserved bot name";
  }
}
