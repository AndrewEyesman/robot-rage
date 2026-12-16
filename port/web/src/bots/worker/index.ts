// pionner's bot code from the former bot worker (the .mjs files here: its simulation, weapons with their
// measured 3D numbers in mounts.json, driver and match logic) as the in-tab bots' engine
// (engine-api.ts). It runs its own simulation of both robots and its own SMUS codec.

import type { BotEngine, BotMatch, BotRobot } from '../engine-api';
import { ArenaMatch } from './match.mjs';
import { BotDriver } from './ai.mjs';
import { loadArenaMap } from './geometry.mjs';
import { unsupportedWeapons } from './parts.mjs';
import { decodeFrame, encodeFrame as encode } from './smus.mjs';
import { robotDescriptionOf } from './description.mjs';

interface Match {
  receive(msg: unknown): void;
  connectionLost(): void;
  tick(): void;
  arena?: { me: { damage(amount: number, why: string): void } };
}

const encodeFrame = encode as (m: { subject: string; sender: string; recipients: string[]; content: unknown }) => Uint8Array;

let map: unknown;
let loading: Promise<unknown> | null = null;

const robot = (r: BotRobot) => ({ robotid: r.robotid, robotname: r.robotname, ...robotDescriptionOf(r.propertyList) });

export const engine: BotEngine = {
  async prepare(assets) {
    loading ??= loadArenaMap(assets).catch((error: unknown) => {
      loading = null;
      throw error;
    });
    map = await loading;
  },
  unsupported(opponent) {
    return unsupportedWeapons(robotDescriptionOf(opponent.propertyList).rd);
  },
  start(o): BotMatch {
    const match: Match = new (ArenaMatch as any)({
      role: 'host',
      me: robot(o.me),
      opponent: robot(o.opponent),
      map,
      send: (subject: string, content: unknown) => o.send(encodeFrame({ subject, sender: o.sender, recipients: [o.recipient], content })),
      driver: new (BotDriver as any)({ level: o.level }),
      now: o.now,
      // The position with the keys every frame: nothing to save in a tab, and the arena's
      // copy of the bot's robot never drifts from the bot's own.
      refresh: { frames: 1 },
      onEnd: o.onEnd,
    });
    return {
      receive(frame) {
        let msg: unknown;
        try {
          msg = decodeFrame(frame);
        } catch {
          return;
        }
        match.receive(msg);
      },
      connectionLost: () => match.connectionLost(),
      tick: () => match.tick(),
      wreck: () => match.arena?.me.damage(10000, 'test'),
    };
  },
};
