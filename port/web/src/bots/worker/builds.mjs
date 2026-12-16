// Robot builds as the worker's simulation and tools use them. The tiers themselves (each
// bot's robot, score and level) are the game server's (game/server/bots/tiers.mjs).
import { PREMIUM, TIERS } from "../../../../../server/bots/tiers.mjs";
import { robotDescriptionOf } from "./description.mjs";

/** Every bot the server can run, one entry each (tier, variant, premium, propertyList, score, level), with its robot's `rd` and `pansar`. */
export const ALL_BOTS = [...TIERS.flat(), ...Object.values(PREMIUM).flat()].map((b) => ({ ...b, ...robotDescriptionOf(b.propertyList) }));

/**
 * The starting robot with a Dagger at the front (the original RageBot's robot): the shape
 * the bot takes a player's robot for when it looks like no bot's, and bot-match.mjs's player.
 */
export const STARTER = { ram: "r1", torn: [], hjul: "h2", motor: "ma1", batteri: ["b1"], vapen: ["v7"], wpnPos: ["f"], pansar: 50 };

/** A build's robotDescription as part ids (sim.mjs's `rd`). */
export function buildRd({ ram, torn = [], hjul, motor, batteri, vapen, wpnPos }) {
  return { ram: [ram], torn, hjul: [hjul], motor: [motor], batteri, vapen, wpnPos, special: [], ammunition: [] };
}

/** Every robot whose 3D shape mounts.json has (tools/bot-geometry.mjs): the bots', then the starter; each with its `rd`. */
export const MEASURED = [...ALL_BOTS.map((b) => ({ name: `tier ${b.tier}${b.premium ? " premium" : ""} bot ${b.variant}`, rd: b.rd })), { name: "starter", rd: buildRd(STARTER) }];

/** An `rd` as Lingo robotDescription text (the server's tiers.mjs rdText shape). */
export function rdText(rd) {
  const syms = (list = []) => list.map((p) => `#${p}`).join(", ");
  return `[#ram: [${syms(rd.ram)}], #torn: [${syms(rd.torn)}], #hjul: [${syms(rd.hjul)}], #motor: [${syms(rd.motor)}], #batteri: [${syms(rd.batteri)}], #vapen: [${syms(rd.vapen)}], #wpnPos: [${syms(rd.wpnPos)}], #special: [], #ammunition: []]`;
}

/** A robot's 3D look as a key (the parts with models: chassis, tower, wheels, weapons and their places). */
export function lookKey(rd) {
  const list = (slot) => (rd[slot] ?? []).join(",");
  return `${list("ram")}|${list("torn")}|${list("hjul")}|${(rd.vapen ?? []).map((v, i) => `${v}${rd.wpnPos?.[i] ?? ""}`).join(",")}`;
}
