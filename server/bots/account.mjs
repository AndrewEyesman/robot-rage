// A configured bot's account and robot, provisioned at server startup: not through
// registration, so no address limits apply and nobody knows its password (a random one,
// never kept). Its robot is its tier's (tiers.mjs), ranked, with the tier's fixed score and
// its own paint job (paint.mjs), set again at every start.

import { randomBytes } from "node:crypto";
import { ledgerFor } from "../economy.mjs";
import { botPaintMap } from "./paint.mjs";
import { tierBot } from "./tiers.mjs";

/**
 * The bot's member and robot in the store, created or updated to its tier's robot and
 * score. Throws, the store untouched, when the login belongs to a player, the robot's name
 * to another account, or the account owns another robot: bot names and logins are reserved
 * (names.mjs), so only data from before that can clash, and the operator decides.
 */
export function seedBot(store, { login, robotname, tier = 0, variant = 0, premium = false }) {
  const { propertyList, score } = tierBot(tier, variant, premium);
  let member = store.findMember(login);
  // Every robot by that name in any case or spacing, not just the first one found.
  const named = store.allRobots().filter((r) => String(r.robotname).trim().toLowerCase() === robotname.toLowerCase());
  let [robot] = named;
  const clash = (problem) => { throw new Error(`BOT_CONFIG_FILE: ${login} (${robotname}): ${problem}`); };
  if (member && member.bot !== true) clash("the bot login belongs to a player");
  if (named.some((r) => r.memberId !== member?.id)) clash("the bot robot name belongs to another account");
  if (member && store.robotsOf(member.id).some((other) => other !== robot)) clash("the bot account owns another robot");
  if (!member) {
    member = store.createMember(login, randomBytes(32).toString("hex"));
    member.bot = true;
  }
  if (!robot) robot = store.createRobot(member.id, robotname);
  if (robot.propertyList !== propertyList) {
    robot.propertyList = propertyList;
    robot.ledger = ledgerFor(propertyList);
  }
  // A bot's robot is always ranked (presets.mjs).
  delete robot.preset;
  robot.score = score;
  robot.map = botPaintMap(robotname);
  store.save();
  return { member, robot };
}
