#!/usr/bin/env node
// Writes the bots' configuration (docs/bots.md, "Setting up"): fourteen bots, two per tier
// (server/bots/tiers.mjs) and a premium one in tiers 4 and 5, under the reserved names
// (server/bots/names.mjs). The file (BOT_CONFIG_FILE) holds each bot's login, robot name,
// tier and the premium flag; nothing in it is secret any more (no worker logs the bots in).
//
//   node scripts/provision-bots.mjs [--config deploy/bot-secrets/game/bots.json] [--force]
//
// The default path is the one docker-compose.bot-server.yml reads. An existing file is
// kept unless --force. The bots' logins and names stay the same, so their robots carry
// over; a bots.json from the bot worker's days (with token digests and relay addresses)
// still loads as it is, and --force keeps those fields, so a server from before the
// in-tab bots (a rollback), which needs them, still starts with the new file.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { NAMES, PREMIUM_NAMES } from "../server/bots/names.mjs";
import { PREMIUM, TIER_COUNT } from "../server/bots/tiers.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  options: {
    config: { type: "string", default: resolve(ROOT, "deploy/bot-secrets/game/bots.json") },
    force: { type: "boolean", default: false },
  },
});
const configPath = resolve(values.config);

if (existsSync(configPath) && !values.force) {
  console.error(`refusing to overwrite ${configPath} (--force replaces it)`);
  process.exit(1);
}

const bots = [
  ...NAMES.map((robotName, i) => ({ robotName, tier: Math.floor(i / 2) % TIER_COUNT })),
  ...Object.keys(PREMIUM).map((tier) => ({ robotName: PREMIUM_NAMES[tier], tier: Number(tier), premium: true })),
].map(({ robotName, tier, premium }) => ({ login: `${robotName.toLowerCase()}@bot.robotrage`, robotName, tier, ...(premium && { premium }) }));

// The retired worker's fields from the file being replaced, by login.
let previous = [];
try {
  if (existsSync(configPath)) previous = JSON.parse(readFileSync(configPath, "utf8"));
} catch {
  // unreadable: nothing to keep
}
for (const bot of bots) {
  const old = Array.isArray(previous) ? previous.find((p) => p?.login === bot.login) : undefined;
  if (typeof old?.address === "string") bot.address = old.address;
  if (typeof old?.tokenSha256 === "string") bot.tokenSha256 = old.tokenSha256;
}

const dir = dirname(configPath);
if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
// Written beside its target and renamed over it, so --force replaces a read-only file
// whole and a failure leaves the old one.
const temp = `${configPath}.${randomBytes(6).toString("hex")}.tmp`;
try {
  writeFileSync(temp, JSON.stringify(bots, null, 2) + "\n", { flag: "wx", mode: 0o444 });
  renameSync(temp, configPath);
} finally {
  rmSync(temp, { force: true });
}

console.log(`${bots.length} bots in ${configPath}`);
for (const { robotName, login, tier, premium } of bots) console.log(`  tier ${tier}${premium ? "p" : " "} ${robotName.padEnd(12)} ${login}`);
