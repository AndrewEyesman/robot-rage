#!/usr/bin/env node
// Makes the bots' credentials (docs/bots.md, "Setting up"): fourteen bots, two per tier
// (server/bots/tiers.mjs) and a premium one in tiers 4 and 5, each with a new random 32-byte
// token. Writes the game server's configuration (BOT_CONFIG_FILE: logins, robot names,
// relay addresses, tiers, the premium flag and the tokens' SHA-256 digests, no tokens) and
// the bot worker's tokens file (one token a line, in the same order). Both files read-only
// (0444); new directories 0700. Tokens are never printed.
//
//   node scripts/provision-bots.mjs [--config deploy/bot-secrets/game/bots.json]
//                                   [--tokens deploy/bot-secrets/worker/tokens] [--force]
//
// Meant to run on the bot worker's host, by whoever runs the worker: the tokens stay there,
// and only bots.json goes to the game server's operator.
//
// Existing files are kept unless --force (which replaces both, revoking every old token).
// RageBot keeps its login, name and address, so its robot and history carry over.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PREMIUM, TIER_COUNT } from "../server/bots/tiers.mjs";

// Two a tier, in tier order (a tier's first bot is its variant 0), then the premium bots.
const NAMES = [
  "RageBot", "Tinkerdent",
  "Rivetjaw", "Sprocklet",
  "Clankhorn", "Gritwhirl",
  "Boltmauler", "Drillvane",
  "Torquehound", "Ironquill",
  "Steelmarrow", "Voltgrave",
];
const PREMIUM_NAMES = { 4: "Gaussfang", 5: "Arcblight" };

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  options: {
    config: { type: "string", default: resolve(ROOT, "deploy/bot-secrets/game/bots.json") },
    tokens: { type: "string", default: resolve(ROOT, "deploy/bot-secrets/worker/tokens") },
    force: { type: "boolean", default: false },
  },
});
const configPath = resolve(values.config);
const tokensPath = resolve(values.tokens);
if (configPath === tokensPath) throw new Error("--config and --tokens must be different files");

const existing = [configPath, tokensPath].filter((path) => existsSync(path));
if (existing.length && !values.force) {
  console.error(`refusing to overwrite ${existing.join(" and ")} (--force replaces them and revokes every old token)`);
  process.exit(1);
}

const named = [
  ...NAMES.map((robotName, i) => ({ robotName, tier: Math.floor(i / 2) % TIER_COUNT })),
  ...Object.keys(PREMIUM).map((tier) => ({ robotName: PREMIUM_NAMES[tier], tier: Number(tier), premium: true })),
];
const bots = named.map(({ robotName, tier, premium }, i) => ({
  login: `${robotName.toLowerCase()}@bot.robotrage`,
  robotName,
  address: `10.0.${i}.0`,
  tier,
  ...(premium && { premium }),
  token: randomBytes(32).toString("hex"),
}));
const config = bots.map(({ token, ...bot }) => ({ ...bot, tokenSha256: createHash("sha256").update(token).digest("hex") }));

for (const path of [configPath, tokensPath]) {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  else if (statSync(dir).mode & 0o077) console.warn(`warning: ${dir} is open to other users (chmod 700 it)`);
}

// Each file is written beside its target and renamed over it, so --force replaces the
// read-only files whole and a failure leaves the old ones.
const temps = [];
try {
  for (const [path, text] of [[configPath, JSON.stringify(config, null, 2) + "\n"], [tokensPath, bots.map((b) => b.token).join("\n") + "\n"]]) {
    const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    temps.push(temp);
    writeFileSync(temp, text, { flag: "wx", mode: 0o444 });
  }
  renameSync(temps[0], configPath);
  renameSync(temps[1], tokensPath);
} finally {
  for (const temp of temps) rmSync(temp, { force: true });
}

console.log(`${bots.length} bots: the game server's configuration in ${configPath} (send only this file to the game's operator), the worker's tokens in ${tokensPath} (keep them on this host)`);
for (const { robotName, login, address, tier, premium } of bots) console.log(`  tier ${tier}${premium ? "p" : " "} ${robotName.padEnd(12)} ${login.padEnd(30)} ${address}`);
