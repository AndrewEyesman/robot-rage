// Unranked robots and their presets, the client's side (server/presets.mjs has the
// rules and the robots' starting data; the ids and letters here must match it, which
// scripts/test-multiplayer.mjs checks).
//
// A robot is chosen ranked or unranked when it's created (login013_ presets.ts). An
// unranked robot starts with a preset and never plays for points or credits. The lobby
// learns another robot's preset from its IRC nick, `_R<rank><name><ipcode>`, where an
// unranked robot has its preset's letter in place of the ranking digit
// (robotwars s001), and from its robot data (#preset, from getrobot and getrobotall).

import { DRAWN_MARK, G, dot } from '../director';
import { char, lingoString, type LValue } from '../lingo';

export interface Preset {
  id: string;
  letter: string;
  /** The create box's button. */
  button: string;
  /** In full, for the robot's card. */
  name: string;
  /** Short, for the lobby's list and the robot list. */
  tag: string;
}

export const PRESETS: Preset[] = [
  { id: '250', letter: 'a', button: '250 CREDITS', name: '250 credits', tag: '250' },
  { id: '500', letter: 'b', button: '500 CREDITS', name: '500 credits', tag: '500' },
  { id: '1k', letter: 'c', button: '1K CREDITS', name: '1,000 credits', tag: '1K' },
  { id: '2.5k', letter: 'd', button: '2.5K CREDITS', name: '2,500 credits', tag: '2.5K' },
  { id: '5k', letter: 'e', button: '5K CREDITS', name: '5,000 credits', tag: '5K' },
  { id: '10k', letter: 'f', button: '10K CREDITS', name: '10,000 credits', tag: '10K' },
];

export const presetById = (id: LValue): Preset | undefined => {
  const s = lingoString(id ?? '').toLowerCase();
  return s ? PRESETS.find((p) => p.id === s) : undefined;
};

export const presetByLetter = (letter: LValue): Preset | undefined => {
  const s = lingoString(letter ?? '');
  return s ? PRESETS.find((p) => p.letter === s) : undefined;
};

/** A lobby nick's preset (its rank character), or undefined for a ranked robot. */
export const presetOfNick = (nick: LValue): Preset | undefined => presetByLetter(char(lingoString(nick ?? ''), 3));

/** Your own robot's preset (gUserData #preset, from getrobot), or undefined when it's ranked. */
export const myPreset = (): Preset | undefined => presetById(dot(G.gUserData, 'preset'));

/** The robot list's label: "UNRANKED · 10K". */
export const unrankedLabel = (p: Preset) => `UNRANKED · ${p.tag}`;

/** The lobby list's ranking column for an unranked robot, a circled cross (its card names the preset). */
export const UNRANKED_MARK = DRAWN_MARK;

/** The robot list's unranked label colour: the lobby list's own (0xCCCC66), dimmed. */
export const UNRANKED_RGB: [number, number, number] = [150, 150, 84];
