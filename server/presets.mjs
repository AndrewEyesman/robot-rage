// Unranked robots and their presets. A robot is ranked (the original game: it starts
// with 50 credits and earns the rest) or unranked, chosen once when it's created
// (the robot list's create box, login013_ presets.ts). An unranked robot starts with
// one of the presets below and never counts for ranking: its matches are unranked
// (results.mjs), it earns no prize money, and it isn't on the highscore. A preset is an
// amount of credits, so robots of one preset are matched evenly; it buys and sells parts
// (Super Packs too) like any robot, with the money it has (economy.mjs). Nothing turns an
// unranked robot into a ranked one or the other way round.
//
// The lobby shows other players' robots from their IRC nicks (`_R<rank><name><ipcode>`):
// an unranked robot's nick has its preset's letter where a ranked robot has its
// ranking digit, so the room's list can mark it (a circled cross) and a challenge name
// its preset. The server checks the nick against the robot (the lobby's admit in
// index.mjs, api.mjs ircRefused).
//
// Three presets are offered, each a different kind of match, named as weight classes
// across the game (the client's table): Light, 500 (cheap parts); Medium, 1.5k (good parts
// but not all of them: a maxed robot's hardware alone is 2,100); Max, 10k (everything,
// Super Packs included: owning every part is about 9,100).
// The first six presets (250 to 10k) were offered until 2026-12-09; the ones no longer
// offered are retired: their robots keep them (letter, card, same-preset records) but no
// new robot can start with one. A letter is never reused.
//
// The client keeps its own copy of this table (port/web/src/movies/presets.ts); the
// two must agree (scripts/test-multiplayer.mjs compares them).

import { EMPTY_ROBOT, cheapestCost } from "./economy.mjs";

/**
 * id: what createrobot sends; letter: the nick's rank character; money and inventory: the
 * robot's start; retired: no longer offered for a new robot.
 */
export const PRESETS = [
  { id: "250", letter: "a", money: 250, inventory: [], retired: true },
  { id: "500", letter: "b", money: 500, inventory: [] },
  { id: "1k", letter: "c", money: 1000, inventory: [], retired: true },
  { id: "2.5k", letter: "d", money: 2500, inventory: [], retired: true },
  { id: "5k", letter: "e", money: 5000, inventory: [], retired: true },
  { id: "10k", letter: "f", money: 10000, inventory: [] },
  { id: "1.5k", letter: "g", money: 1500, inventory: [] },
];

export const presetById = (id) => PRESETS.find((p) => p.id === String(id ?? "").toLowerCase());

/** A preset a new robot may start with (createrobot): one still offered. */
export const offeredPreset = (id) => {
  const p = presetById(id);
  return p && !p.retired ? p : undefined;
};

/**
 * An unranked robot's worth: its preset's credits and its starter parts. Its money is
 * this less the cheapest cost of what it owns (economy.mjs checkSave), so it never
 * loses credits selling (or makes any); undefined for a ranked robot.
 */
export function worthOf(robot) {
  const preset = robot?.preset && presetById(robot.preset);
  return preset ? preset.money + cheapestCost(EMPTY_ROBOT.parts) : undefined;
}

/** Whether a stored robot is unranked (it has a preset). */
export const isUnranked = (robot) => !!robot?.preset;

/**
 * A new unranked robot's saved data: the client's empty robot (robotwars
 * clearRobotProplist) with the preset's money (and info1, the client's check on it)
 * and inventory, in the form the client saves.
 */
export function presetPropertyList(preset) {
  const inventory = preset.inventory.map((p) => `#${p}`).join(", ");
  return (
    "[#robotDescription: [#ram: [#r1], #torn: [], #hjul: [#h2], #motor: [#ma1], #batteri: [#b1], #vapen: [], #wpnPos: [], #special: [], #ammunition: []], " +
    `#inventory: [${inventory}], #money: ${preset.money}, #space: 100, #spaceleft: 10, #maxSpeed: 40, #pansar: 50, #info1: ${1112 - preset.money}, #saveMap: 0, #soldweapons: []]`
  );
}

/** A new ranked robot's saved data, as the client fills it in (the original's 50 credits, no spares). */
export const freshPropertyList = () => presetPropertyList({ money: EMPTY_ROBOT.money, inventory: [] });

/** The rank character an IRC nick must carry for this robot: its preset's letter, or (ranked) any digit. */
export function nickRankProblem(robot, rankChar) {
  const preset = robot?.preset && presetById(robot.preset);
  if (preset) return rankChar === preset.letter ? undefined : "Unranked robot";
  // The client's six ranking classes (lobby060_ getrankingindex): another digit breaks other players' room lists.
  return /^[0-5]$/.test(rankChar ?? "") ? undefined : "Ranked robot";
}
