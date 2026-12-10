// A configured bot's account and robot, provisioned at server startup: not
// through registration, so no address limits apply and nobody knows its password (a
// random one, never kept). Its robot is its tier's (tiers.mjs; a premium bot's, its tier's
// premium robot), ranked, with the tier's fixed score and its own paint job (paint.mjs),
// set again at every start; the robot passes the same checks as any player's
// (robotdata.mjs, economy.mjs) and the workshop's space rule.

import { randomBytes } from "node:crypto";
import { ledgerFor, maxArmour, parseRobot, spaceProblem, structureProblem } from "../economy.mjs";
import { robotDataProblem, robotNameProblem } from "../robotdata.mjs";
import { botPaintMap } from "./paint.mjs";
import { tierBot } from "./tiers.mjs";

/**
 * The bot's member and robot in the store, created or updated to its tier's robot and
 * score. Returns { member, robot }, or { problem } (the store untouched) when the login
 * belongs to a player, the robot's name to another account, or the account owns another robot.
 */
export function seedBot(store, { login, robotname, tier = 0, variant = 0, premium = false }) {
  const { propertyList, score } = tierBot(tier, variant, premium);
  const shape = robotDataProblem(propertyList) ?? robotNameProblem(robotname);
  if (shape) throw new Error(`bot robot data: ${shape}`);
  const parsed = parseRobot(propertyList);
  const structure = structureProblem(parsed.slots) ?? spaceProblem(parsed.slots);
  if (structure || parsed.pansar > maxArmour(parsed.slots)) throw new Error(`bot robot: ${structure ?? "too much armour"}`);

  let member = store.findMember(login);
  // Every robot by that name in any case or spacing, not just the first one found.
  const named = store.allRobots().filter((r) => String(r.robotname).trim().toLowerCase() === robotname.toLowerCase());
  let [robot] = named;
  if (member && member.bot !== true) return { problem: "the bot login belongs to a player" };
  if (named.some((r) => r.memberId !== member?.id)) return { problem: "the bot robot name belongs to another account" };
  if (member && store.robotsOf(member.id).some((other) => other !== robot)) return { problem: "the bot account owns another robot" };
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
