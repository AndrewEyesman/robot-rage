// The provisioned bots' robot names (scripts/provision-bots.mjs). createrobot always
// refuses them, with or without bots configured, so no player's robot can clash with one.

/** Two a tier, in tier order (a tier's first bot is its variant 0). */
export const NAMES = [
  "RageBot", "Tinkerdent",
  "Rivetjaw", "Sprocklet",
  "Clankhorn", "Gritwhirl",
  "Boltmauler", "Drillvane",
  "Torquehound", "Ironquill",
  "Steelmarrow", "Voltgrave",
];

/** The premium bots', by tier. */
export const PREMIUM_NAMES = { 4: "Gaussfang", 5: "Arcblight" };

const reserved = new Set([...NAMES, ...Object.values(PREMIUM_NAMES)].map((name) => name.toLowerCase()));

export const isReservedBotName = (name) => reserved.has(String(name).trim().toLowerCase());
