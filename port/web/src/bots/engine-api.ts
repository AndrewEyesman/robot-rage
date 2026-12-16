// What a bot engine gives the in-tab bots (tabbot.ts): whether the bot takes a challenge,
// and the match it then plays as the host (player 1). tabbot.ts does the lobby, the
// handshake and the clock; the engine only plays. engine.ts picks the engine.
//
// The match speaks SMUS frames (6-byte header, then the message: director/multiuser.ts
// encodeMessage), so an engine keeps its own codec and its own idea of Lingo values.

/** A robot as the server keeps it (getrobotall). */
export interface BotRobot {
  robotid: number;
  robotname: string;
  /** Its stored property list, as Lingo text ("[]" for a never-saved robot). */
  propertyList: string;
}

export interface BotMatchOptions {
  /** The bot's robot. */
  me: BotRobot;
  /** The challenger's robot. */
  opponent: BotRobot;
  /** The bot's skill, 0-1 (getbots #level). */
  level: number;
  /** The sender and the one recipient each frame the match sends must name. */
  sender: string;
  recipient: string;
  /** Hands a frame to the challenger's arena. */
  send(frame: Uint8Array): void;
  /** The match's clock in ms, 50 a tick. */
  now(): number;
  /** The match is over (both sides have left the arena): tabbot.ts drops the connection soon after. */
  onEnd(reason: string): void;
}

export interface BotMatch {
  /** A frame from the challenger's arena. */
  receive(frame: Uint8Array): void;
  /** The challenger's connection went away. */
  connectionLost(): void;
  /** One 50 ms frame: decide the keys, move, send the robot's position. */
  tick(): void;
  /** Breaks the bot's own robot, for the checks (port/tools/bot-tab-test.mjs). */
  wreck(): void;
}

export interface BotEngine {
  /** Loads what its matches need (the arena's map from `assets`); called before each challenge, may be called again after a failure. */
  prepare(assets: string): Promise<void>;
  /** The challenger's parts the bot can't fight yet: any, and it declines. */
  unsupported(opponent: BotRobot): string[];
  start(options: BotMatchOptions): BotMatch;
}
