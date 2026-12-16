// The bots' tiers: one per lobby rank (`rankIndex`), each with a fixed score inside its band,
// the driver's level (0 easy to 1 hard, for the tab that plays the bot: getbots, docs/bots.md) and robots. A
// tier's two bots differ in score, level and robot (`variant`, by their order among the
// tier's entries in BOT_CONFIG_FILE). Tiers 4 and 5 also have a premium bot (`premium` in
// BOT_CONFIG_FILE) with the Super Weapons' guns (the laser and the mini-gun) and Nuclear
// Batteries. Each build is one a player of the tier's rank could roughly own, and passes
// the workshop's checks (scripts/test-bots.mjs).
//
// Imports nothing, so the client's bot code can use it as is.

/** lobby060_ getrankingindex: a score's ranking band, the digit in a ranked robot's lobby nick. */
export const rankIndex = (score) => (score < 250 ? 0 : score < 500 ? 1 : score < 1000 ? 2 : score < 2000 ? 3 : score < 4000 ? 4 : 5);

/** Each bot's robot (robotDescription and armour), by tier and variant; its style in docs/bots.md, "Tiers". */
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
function rdText({ ram, torn = [], hjul, motor, batteri, vapen, wpnPos }) {
  return `[#ram: [#${ram}], #torn: [${syms(torn)}], #hjul: [#${hjul}], #motor: [#${motor}], #batteri: [${syms(batteri)}], #vapen: [${syms(vapen)}], #wpnPos: [${syms(wpnPos)}], #special: [], #ammunition: []]`;
}

/** The stored property list of a bot's robot (robotwars clearRobotProplist's shape): no money, as it never shops. */
const propertyList = (build) => `[#robotDescription: ${rdText(build)}, #inventory: [], #money: 0, #space: 100, #spaceleft: 10, #maxSpeed: 40, #pansar: ${build.pansar}, #info1: 1112]`;

const botsOf = (tier, builds, scores, levels, premium) =>
  builds.map((build, variant) => ({ tier, variant, premium, propertyList: propertyList(build), score: scores[variant], level: levels[variant] }));

export const TIER_COUNT = BUILDS.length;

/** Per tier, its bots (one entry each: tier, variant, premium, propertyList, score, level). */
export const TIERS = BUILDS.map((builds, tier) => botsOf(tier, builds, SCORES[tier], LEVELS[tier], false));

/** The premium bots, by tier (a list of one each). */
export const PREMIUM = Object.fromEntries(Object.entries(PREMIUM_BUILDS).map(([tier, build]) => [tier, botsOf(Number(tier), [build], PREMIUM_SCORES[tier], PREMIUM_LEVELS[tier], true)]));

/** One bot of a tier: its score, level and property list. `variant`: its place among the tier's bots (premium ones apart). */
export function tierBot(tier, variant = 0, premium = false) {
  const bots = premium ? PREMIUM[tier] : TIERS[tier];
  if (!bots) throw new Error(`no ${premium ? "premium " : ""}tier ${tier}`);
  return bots[variant % bots.length];
}
