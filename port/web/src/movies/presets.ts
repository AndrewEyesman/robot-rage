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
  /**
   * What the game calls it everywhere: the create box's button (in capitals), the robot
   * list's "UNRANKED · MAX", the card's Preset line, the challenge, the stats page.
   */
  name: string;
  /** Its starting credits, in words: beside its button, and under the name panel's question. */
  credits: string;
  /** No longer offered for a new robot; its robots keep it (server/presets.mjs). */
  retired?: boolean;
}

export const PRESETS: Preset[] = [
  { id: '250', letter: 'a', name: '250', credits: '250 credits', retired: true },
  { id: '500', letter: 'b', name: 'Light', credits: '500 credits' },
  { id: '1k', letter: 'c', name: '1K', credits: '1,000 credits', retired: true },
  { id: '2.5k', letter: 'd', name: '2.5K', credits: '2,500 credits', retired: true },
  { id: '5k', letter: 'e', name: '5K', credits: '5,000 credits', retired: true },
  { id: '10k', letter: 'f', name: 'Max', credits: '10,000 credits' },
  { id: '1.5k', letter: 'g', name: 'Medium', credits: '1,500 credits' },
];

/** The presets a new robot can start with, cheapest first. */
export const OFFERED_PRESETS = ['500', '1.5k', '10k'].map((id) => PRESETS.find((p) => p.id === id && !p.retired)!);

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

/** The robot list's label: "UNRANKED · MAX". */
export const unrankedLabel = (p: Preset) => `UNRANKED · ${p.name.toUpperCase()}`;

/** The lobby list's ranking column for an unranked robot, a circled cross (its card names the preset). */
export const UNRANKED_MARK = DRAWN_MARK;

/** The robot list's unranked label colour: the lobby list's own (0xCCCC66), dimmed. */
export const UNRANKED_RGB: [number, number, number] = [150, 150, 84];
