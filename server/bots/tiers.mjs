// The bots' tiers: one per lobby rank (`rankIndex`), each with a fixed score inside its band,
// the driver's level (0 easy to 1 hard, for the bot worker, docs/bots.md) and robots. A
// tier's two bots differ in score, level and robot (`variant`, by their order among the
// tier's entries in BOT_CONFIG_FILE). Tiers 4 and 5 also have a premium bot (`premium` in
// BOT_CONFIG_FILE) with the Super Weapons' guns (the laser and the mini-gun) and Nuclear
// Batteries.
//
// A bot's robot is roughly what a player at its tier's lower score could own (docs/bots.md,
// "Tiers"): the starting robot's 50 credits and parts (sold at 90%) plus the prizes of a
// player who climbed there winning WIN_RATE of its ranked rounds (`budget`), without Super
// Weapons or the Nuclear Battery, which the shop sold only for real money. Each build passes
// the workshop's checks (robotdata.mjs; economy.mjs structureProblem, spaceProblem and
// maxArmour).
//
// Imports nothing but economy.mjs: the bot worker uses this file too.

import { cheapestCost, EMPTY_ROBOT, saleValue } from "../economy.mjs";

/** lobby060_ getrankingindex: a score's ranking band, the digit in a ranked robot's lobby nick. */
export const rankIndex = (score) => (score < 250 ? 0 : score < 500 ? 1 : score < 1000 ? 2 : score < 2000 ? 3 : score < 4000 ? 4 : 5);

/** Ranged weapons: Spear Gun, Razor Discs, Flame Thrower, Laser Cannon, Mini-Gun; every bot of tier 3 and up carries one. */
export const RANGED = new Set(["v24", "v26", "v2", "v3", "v35"]);

/** The share of its ranked rounds a player at a given score won on its way there. */
export const WIN_RATE = 0.6;

/**
 * Credits earned per point of score (results.mjs, arena104 s002 makeWinner, s167 "update
 * m"): a ranked round moves the score by 10 either way (the upset bonus left out: it makes
 * this an upper bound), and a match won (first to 3) pays 10 credits per round won; a
 * match lost pays nothing and costs no credits. Per match at a round win rate p: score
 * 10 (2p - 1) R (R the rounds a match takes), credits 30 P(match won). Bot matches halve both.
 */
export function creditsPerPoint(p = WIN_RATE) {
  let won = 0;
  let rounds = 0;
  // First to 3: the winner's 3 rounds after l lost, in C(2 + l, l) orders.
  for (const [l, orders] of [[0, 1], [1, 3], [2, 6]]) {
    won += orders * p ** 3 * (1 - p) ** l;
    rounds += orders * (p ** 3 * (1 - p) ** l + (1 - p) ** 3 * p ** l) * (3 + l);
  }
  return (30 * won) / (10 * (2 * p - 1) * rounds);
}

const PER_POINT = creditsPerPoint();

/** The money a robot at `score` has had: the starting 50 and its prizes (its parts not counted). */
export const budget = (score) => EMPTY_ROBOT.money + Math.floor(PER_POINT * score);

/**
 * Each bot's robot, by tier and variant (its place among the tier's bots; robotDescription
 * and armour; money: what its tier's lower score's budget leaves). Every bot has its own
 * style (docs/bots.md, "Tiers") and a robot a player of its rank could roughly own, with
 * no Super Weapons or Nuclear Battery.
 */
const B = (ram, torn, hjul, motor, batteri, vapen, wpnPos, pansar) => ({ ram, torn, hjul, motor, batteri, vapen, wpnPos, pansar });
const BUILDS = [
  [ // RageBot: the starter with a Dagger; Tinkerdent: a cheap driller
    B("r1", [], "h2", "ma1", ["b1"], ["v7"], ["f"], 50),
    B("r1", [], "h3", "ma1", ["b2"], ["v10"], ["f"], 70),
  ],
  [ // Rivetjaw: a saw brawler; Sprocklet: a light spearman
    B("r2", [], "h3", "ma2", ["b2", "b2"], ["v11", "v7"], ["f", "b"], 100),
    B("r1", [], "h3", "mb1", ["b2"], ["v24"], ["f"], 60),
  ],
  [ // Clankhorn: a flamer; Gritwhirl: a disc thrower
    B("r2", ["t1"], "h3", "ma1", ["b2", "b1"], ["v10", "v2"], ["f", "t"], 150),
    B("r2", [], "h2", "ma1", ["b2", "b1"], ["v26", "v7"], ["f", "b"], 125),
  ],
  [ // Boltmauler: a slow tank; Drillvane: a fast raider
    B("r3", ["t1"], "h2", "ma1", ["b2", "b2"], ["v10", "v11", "v2"], ["f", "b", "t"], 209),
    B("r3", ["t1"], "h5", "mb3", ["b2", "b2"], ["v24", "v7", "v2"], ["f", "b", "t"], 150),
  ],
  [ // Torquehound: an all-rounder; Ironquill: a spear tank
    B("r3", ["t3"], "h5", "mb2", ["b2", "b2"], ["v26", "v10", "v2"], ["f", "b", "t"], 249),
    B("r3", ["t1"], "h3", "mb2", ["b2", "b2"], ["v24", "v11", "v22"], ["f", "b", "t"], 209),
  ],
  [ // Steelmarrow: the best without Super Weapons; Voltgrave: a heavy bruiser
    B("r3", ["t3"], "h5", "mb2", ["b2", "b2"], ["v26", "v11", "v2"], ["f", "b", "t"], 249),
    B("r3", ["t3"], "h5", "mb3", ["b2", "b2"], ["v26", "v7", "v22"], ["f", "b", "t"], 249),
  ],
];

/** The premium bots' robots (tiers 4 and 5): a front mini-gun and the laser on a tower, a Dagger or a Drill at the back. */
const PREMIUM_BUILDS = {
  4: B("r3", ["t3"], "h5", "mb3", ["b3", "b3"], ["v35", "v7", "v3"], ["f", "b", "t"], 249),
  5: B("r3", ["t3"], "h5", "mb3", ["b3", "b3"], ["v35", "v10", "v3"], ["f", "b", "t"], 249),
};

/** Per tier: the two bots' scores and levels; the premium bot's one. */
const SCORES = [[100, 150], [350, 425], [700, 850], [1400, 1650], [2800, 3300], [4800, 5500]];
const LEVELS = [[0.2, 0.3], [0.4, 0.45], [0.55, 0.6], [0.7, 0.75], [0.82, 0.87], [0.92, 0.95]];
const PREMIUM_SCORES = { 4: [3000], 5: [5200] };
const PREMIUM_LEVELS = { 4: [0.85], 5: [0.94] };

const syms = (list) => list.map((p) => `#${p}`).join(", ");

/** A build's robotDescription as Lingo text. */
export function rdText({ ram, torn = [], hjul, motor, batteri, vapen, wpnPos }) {
  return `[#ram: [#${ram}], #torn: [${syms(torn)}], #hjul: [#${hjul}], #motor: [#${motor}], #batteri: [${syms(batteri)}], #vapen: [${syms(vapen)}], #wpnPos: [${syms(wpnPos)}], #special: [], #ammunition: []]`;
}

/** The parts a build owns. */
export const partsOf = ({ ram, torn = [], hjul, motor, batteri, vapen }) => [ram, ...torn, hjul, motor, ...batteri, ...vapen];

/** What a build leaves of `money` once bought from the starting robot (its parts it doesn't use sold), as economy.mjs checkSave counts it. */
export function moneyLeft(build, money) {
  const left = [...EMPTY_ROBOT.parts];
  const added = [];
  for (const part of partsOf(build)) {
    const i = left.indexOf(part);
    if (i >= 0) left.splice(i, 1);
    else added.push(part);
  }
  return money + left.reduce((sum, part) => sum + saleValue(part), 0) - cheapestCost(added);
}

/** The stored property list of a robot (robotwars clearRobotProplist's shape). */
function propertyList(build, money) {
  return `[#robotDescription: ${rdText(build)}, #inventory: [], #money: ${money}, #space: 100, #spaceleft: 10, #maxSpeed: 40, #pansar: ${build.pansar}, #info1: ${1112 - money}]`;
}

const botOf = (tier, variant, premium, build, score, level) => {
  const money = Math.max(0, moneyLeft(build, budget(score)));
  return { tier, variant, premium, build, money, propertyList: propertyList(build, money), score, level };
};

const tierOf = (tier, builds, scores, levels, premium) => {
  const bots = builds.map((build, variant) => botOf(tier, variant, premium, build, scores[variant], levels[variant]));
  return { ...bots[0], bots, scores, levels };
};

export const TIER_COUNT = BUILDS.length;

/** Per tier: its first bot's fields (build, money, propertyList), `bots` (one entry each), `scores` and `levels`. */
export const TIERS = BUILDS.map((builds, tier) => tierOf(tier, builds, SCORES[tier], LEVELS[tier], false));

/** The premium bots' tiers, by tier. */
export const PREMIUM = Object.fromEntries(Object.entries(PREMIUM_BUILDS).map(([tier, build]) => [tier, tierOf(Number(tier), [build], PREMIUM_SCORES[tier], PREMIUM_LEVELS[tier], true)]));

/** Every tier: the ordinary ones, then the premium ones. */
export const ALL_TIERS = [...TIERS, ...Object.values(PREMIUM)];

/** Every bot, one entry each. */
export const ALL_BOTS = ALL_TIERS.flatMap((t) => t.bots);

/** One bot of a tier: its score, level and property list. `variant`: its place among the tier's bots (premium ones apart). */
export function tierBot(tier, variant = 0, premium = false) {
  const t = premium ? PREMIUM[tier] : TIERS[tier];
  if (!t) throw new Error(`no ${premium ? "premium " : ""}tier ${tier}`);
  const { score, level, propertyList } = t.bots[variant % t.bots.length];
  return { tier, premium, score, level, propertyList };
}
