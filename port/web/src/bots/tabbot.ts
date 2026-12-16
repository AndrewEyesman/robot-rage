// The bots, played inside the player's own tab (docs/bots.md). The server lists the bots
// (getbots) and keeps them in the lobby's bot room; challenging one never leaves this
// page: the lobby's IRC messages to the bot's nick come here, and so does the match
// connection to its address (director/multiuser.ts, setLocalPeers). The bot answers as
// a player's lobby and arena would, as the match host (player 1), with no network in
// between: its robot moves on the same frame it decides its keys, and the arena's ping
// (which holds back the player's own keys by half of it) is next to nothing.
//
// The bot's play is a bot engine's (engine-api.ts; engine.ts picks it), loaded with the
// first challenge. What a bot did in the lobby and on the relay when a worker played
// them is here, without sockets:
//
// - SMUS_SendIP -> SMUS_GetIP with the bot's address here (10.0.<n>.0, which no tab's
//   own address is: myAddress() never has a 0 second byte) and its robot id.
// - Challenge -> SMUS_DeclineChallenge (a robot with a weapon the bot can't fight yet),
//   SMUS_AddChallenge_Busy (already in a match in this tab), or 1.5 s later
//   SMUS_ConnectToMe, again every 4 s until the lobby connects, given up after 25 s.
// - On the link: P2P_Ping -> P2P_Pong, P2P_Ping_Exit ends the link, P2P_Connected
//   starts the match: setrwgames with the player's session (the server pays a bot match
//   only from the player's reports, server/results.mjs), P2P_ConnectedOK, then the
//   arena's messages, 20 frames a second on this page's clock.
//
// The bot reports nothing: the player's arena reports each round (#botgame).

import { G, dot } from '../director';
import { cycleHooks } from '../director/player';
import { latin1Text } from '../director/net';
import { decodeMessage, encodeMessage, setLocalPeers, type LocalLink } from '../director/multiuser';
import { LingoPropList, parseLingo, toLingo } from '../../../../server/lingo.mjs';
import { loadBotEngine } from './engine';
import type { BotEngine, BotMatch, BotRobot } from './engine-api';

const FRAME_MS = 50;
const ANSWER_MS = 1500; // a player takes a moment to accept, and the challenger must have reached its P2P frame
const CONNECT_TO_ME_EVERY_MS = 4000;
const HANDSHAKE_MS = 25_000; // the challenger gives up after 20 s (lobby060_ s033 waitForConnection)
const LEAVE_MS = 3000; // after a match, before dropping the connection
const ARENA_SUBJECTS = ['ready', 'ready ok', '!', 'p2p_ping'];

interface BotInfo {
  robotid: number;
  robotname: string;
  level: number;
  address: string;
}

type Robot = BotRobot;

interface Peer {
  deliver(frame: Uint8Array): void;
  closed(): void;
}

/** A challenge the bot took, from the lobby's IRC to the end of the match. */
interface Engagement {
  bot: BotInfo;
  botNick: string;
  nick: string;
  reply: (line: string) => void;
  state: 'validating' | 'handshake' | 'starting' | 'match' | 'leaving';
  opponent?: Robot;
  own?: Robot;
  at: number;
  nextAsk: number;
  link?: { peer: Peer; user: string };
  match?: BotMatch;
  /** The challenger's connection to the bot went away. */
  linkClosed?: boolean;
  clock: number;
  started: number;
  frames: number;
  timers: Set<ReturnType<typeof setTimeout>>;
}

let bots: BotInfo[] = [];
let engaged: Engagement | null = null;
let engine: Promise<BotEngine> | null = null;

const log = (text: string) => console.info(`bot: ${text}`);

/** The bot engine, loaded with the first challenge and ready to play; again after a failure. */
function loadEngine(): Promise<BotEngine> {
  engine ??= loadBotEngine().then(async (e) => {
    await e.prepare('/assets');
    return e;
  });
  return engine.catch((error) => {
    engine = null;
    throw error;
  });
}

/**
 * A lobby nick back to its robot's name: "_R" & rank & name (odd characters as "_<hex>")
 * & a 4-character ipcode (robotwars FormatUserName). The same as server/irc.mjs
 * robotNameOfNick, which can't be imported here: irc.mjs reads the server's settings.
 * Lingo's starts() ignores case, so "_r" counts too.
 */
function robotNameOfNick(nick: string): string {
  if (!/^_r/i.test(nick)) return nick;
  const decoded = nick.slice(3).replace(/_([0-9A-F]{2})/g, (_, h: string) => {
    const n = parseInt(h, 16);
    return String.fromCharCode(n < 32 || n === 95 ? 32 : n);
  });
  return decoded.slice(0, -4);
}

/** A main.asp action with the player's session; its reply as a property list. */
async function action(name: string, fields: Record<string, string | number>): Promise<{ props: LingoPropList; text: string }> {
  // Director's forms percent-encode Latin-1 bytes, names in a match description too.
  const encode = (v: string | number) => String(v).replace(/[^a-zA-Z0-9_.~-]/g, (c) => '%' + (c.charCodeAt(0) & 255).toString(16).padStart(2, '0'));
  const session = dot(G.gLobby, 'session');
  const body = Object.entries({ action: name, sessionid: typeof session === 'string' ? session : '', ...fields }).map(([k, v]) => `${k}=${encode(v)}`).join('&');
  const r = await fetch(`${location.origin}/api/main.asp`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  const text = await latin1Text(r);
  const props = parseLingo(text);
  if (!(props instanceof LingoPropList)) throw new Error(`${name}: not a property list`);
  return { props, text };
}

/** A robot as getrobotall gives it, with its stored property list as text. */
async function robotById(id: number): Promise<Robot | null> {
  const { props, text } = await action('getrobotall', { robotid: id });
  const entry = props.entry('propertyList');
  if (props.get('err') !== 0 || !entry || props.get('robotid') !== id) return null;
  return { robotid: id, robotname: String(props.get('robotname')), propertyList: text.slice(entry[2], entry[3]) };
}

/** The server's bots (getbots #bots), once per page; again after a failure. */
let listed: Promise<void> | null = null;
function listBots() {
  listed ??= action('getbots', {})
    .then(({ props }) => {
      const list = props.get('bots');
      bots = (Array.isArray(list) ? list : [])
        .filter((b): b is LingoPropList => b instanceof LingoPropList)
        .map((b, i) => ({ robotid: Number(b.get('robotid')), robotname: String(b.get('robotname') ?? ''), level: Number(b.get('level') ?? 0.5), address: `10.0.${i}.0` }))
        .filter((b) => Number.isSafeInteger(b.robotid) && b.robotname);
    })
    .catch(() => {
      listed = null;
    });
}

const botByName = (name: string) => bots.find((b) => b.robotname.toLowerCase() === name.trim().toLowerCase());

function later(e: Engagement, ms: number, fn: () => void) {
  const t = setTimeout(() => {
    e.timers.delete(t);
    if (engaged === e) fn();
  }, ms);
  e.timers.add(t);
}

function privmsg(e: Engagement, text: string) {
  e.reply(`:${e.botNick}!Shockplay@${e.bot.address} PRIVMSG ${e.nick} :${text}`);
}

function sendTo(bot: BotInfo, peer: Peer, user: string, subject: string, content: string) {
  peer.deliver(encodeMessage({ errorCode: 0, timeStamp: 0, subject, senderID: bot.robotname, recipients: [user], content }));
}

function disengage(e: Engagement) {
  if (engaged !== e) return;
  engaged = null;
  for (const t of e.timers) clearTimeout(t);
  e.timers.clear();
}

// ---------------------------------------------------------------- the lobby

function onIrc(line: string, nick: string, reply: (line: string) => void): boolean {
  const m = /^PRIVMSG\s+(\S+)\s+:(.*)$/i.exec(line);
  if (!m || m[1].startsWith('#')) return false;
  const target = m[1];
  const bot = botByName(robotNameOfNick(target));
  if (!bot) return false;
  const parts = m[2].split(' ');
  const rID = parts[0];
  const message = parts.slice(2).join(' ');
  const answer = (text: string) => reply(`:${target}!Shockplay@${bot.address} PRIVMSG ${nick} :${text}`);
  switch (rID) {
    case 'SMUS_SendIP':
      answer(`SMUS_GetIP 0 ${bot.address}_${bot.robotid.toString(16).toUpperCase()}`);
      break;
    case 'Challenge':
      void challenge(bot, target, nick, message, reply);
      break;
    case 'SMUS_AbortP2P':
    case 'SMUS_ReverseP2P':
      if (engaged?.bot === bot && ['validating', 'handshake', 'starting'].includes(engaged.state)) {
        if (rID === 'SMUS_ReverseP2P') answer('SMUS_AbortP2P ');
        log(`${engaged.opponent?.robotname ?? nick} gave up connecting (${rID})`);
        disengage(engaged);
      }
      break;
  }
  // Anything else to a bot (chat, draw offers) goes nowhere, as the worker ignored it.
  return true;
}

async function challenge(bot: BotInfo, botNick: string, nick: string, message: string, reply: (line: string) => void) {
  const answer = (text: string) => reply(`:${botNick}!Shockplay@${bot.address} PRIVMSG ${nick} :${text}`);
  if (engaged) return answer('SMUS_AddChallenge_Busy ');
  let id = NaN;
  try {
    const L = parseLingo(message);
    id = L instanceof LingoPropList ? Number(L.get('id')) : NaN;
  } catch {
    // not a challenge the bot can read: declined below
  }
  const now = Date.now();
  const e: Engagement = { bot, botNick, nick, reply, state: 'validating', at: now, nextAsk: now + ANSWER_MS, clock: 0, started: 0, frames: 0, timers: new Set() };
  engaged = e;
  let unsupported: string[] = [];
  let valid = false;
  try {
    const [botEngine, opponent, own] = await Promise.all([
      loadEngine(),
      Number.isSafeInteger(id) && id > 0 && id !== bot.robotid ? robotById(id) : null,
      robotById(bot.robotid),
    ]);
    if (engaged !== e) return;
    valid = !!opponent && !!own && opponent.robotname.toLowerCase() === robotNameOfNick(nick).trim().toLowerCase();
    if (valid) {
      e.opponent = opponent!;
      e.own = own!;
      unsupported = botEngine.unsupported(opponent!);
    }
  } catch (error) {
    if (engaged === e) log(`could not take the challenge: ${error}`);
  }
  if (engaged !== e) return;
  if (!valid || unsupported.length) {
    log(unsupported.length ? `declines ${e.opponent!.robotname}: can't fight ${unsupported.join(', ')} yet` : `challenge from ${nick} refused`);
    return later(e, ANSWER_MS, () => {
      privmsg(e, 'SMUS_DeclineChallenge ');
      disengage(e);
    });
  }
  e.state = 'handshake';
  e.at = Date.now();
  e.nextAsk = e.at + ANSWER_MS;
  e.started = performance.now();
  e.frames = 0;
  cycleHooks.add(tick);
  log(`${bot.robotname} accepts ${e.opponent!.robotname}'s challenge`);
}

// ---------------------------------------------------------------- the link

function connect(host: string, user: string, peer: Peer): LocalLink | null {
  const bot = bots.find((b) => b.address === host);
  if (!bot) return null;
  let open = true;
  const ours = () => engaged?.bot === bot && engaged.opponent?.robotname.toLowerCase() === user.toLowerCase() ? engaged : null;
  return {
    send(frame) {
      if (!open) return;
      const e = ours();
      if (e?.match && e.link?.peer === peer) return e.match.receive(frame);
      let msg: ReturnType<typeof decodeMessage>;
      try {
        msg = decodeMessage(frame.subarray(6));
      } catch {
        return;
      }
      const system = msg.recipients.length === 1 && msg.recipients[0] === 'System';
      if (msg.subject === 'Logon' && system) {
        // The relay's WaitForNetConnection: the challenger's connection has arrived.
        if (e && e.state === 'handshake') e.link = { peer, user };
        return;
      }
      if (system) return;
      switch (msg.subject) {
        case 'P2P_Ping':
          return sendTo(bot, peer, user, 'P2P_Pong', typeof msg.content === 'string' ? msg.content : '');
        case 'P2P_Ping_Exit':
          // The bot breaks the connection, which the relay would close.
          open = false;
          return setTimeout(() => peer.closed(), 0);
        case 'P2P_Connected':
          if (e && e.state === 'handshake' && e.link?.peer === peer) void startMatch(e, { subject: msg.subject, frame });
          return;
        default:
          // The arena dev page skips P2P_Connected and starts with "ready".
          if (e && e.link?.peer === peer && ARENA_SUBJECTS.includes(msg.subject)) {
            if (e.state === 'handshake') void startMatch(e, { subject: msg.subject, frame });
          }
      }
    },
    close() {
      if (!open) return;
      open = false;
      const e = ours();
      if (!e || e.link?.peer !== peer) return;
      e.linkClosed = true;
      if (e.match) e.match.connectionLost();
      else if (e.state === 'handshake' || e.state === 'starting') disengage(e);
    },
  };
}

async function startMatch(e: Engagement, first: { subject: string; frame: Uint8Array }) {
  const { bot, opponent, own, link } = e;
  if (!opponent || !own || !link) return;
  e.state = 'starting';
  const inbox: Uint8Array[] = first.subject === 'P2P_Connected' ? [] : [first.frame];
  let botEngine: BotEngine;
  try {
    botEngine = await loadEngine();
    const description = toLingo({ server: bot.robotid, client: opponent.robotid, servername: bot.robotname, clientname: opponent.robotname, serverip: bot.robotname });
    const { props } = await action('setrwgames', { gamegescription: description });
    if (props.get('err') !== 0) throw new Error(`setrwgames err ${props.get('err')}`);
  } catch (error) {
    if (engaged !== e) return;
    log(`could not register the match: ${error}`);
    privmsg(e, 'SMUS_AbortP2P ');
    link.peer.closed();
    return disengage(e);
  }
  if (engaged !== e) return;
  e.state = 'match';
  if (first.subject === 'P2P_Connected') sendTo(bot, link.peer, link.user, 'P2P_ConnectedOK', '');
  e.clock = 0;
  e.match = botEngine.start({
    me: own,
    opponent,
    level: bot.level,
    sender: bot.robotname,
    recipient: link.user,
    send: (frame) => link.peer.deliver(frame),
    now: () => e.clock,
    onEnd: (reason) => endMatch(e, reason),
  });
  for (const frame of inbox) e.match.receive(frame);
  log(`${bot.robotname} vs ${opponent.robotname} started`);
}

function endMatch(e: Engagement, reason: string) {
  log(`${e.bot.robotname} vs ${e.opponent?.robotname}: over (${reason})`);
  e.state = 'leaving';
  later(e, LEAVE_MS, () => {
    // The host's BreakConnection: the relay closed the player's connection.
    e.link?.peer.closed();
    disengage(e);
  });
}

/** The bot's frames, from the page's cycle: as many 50 ms frames as the clock says, at most five behind. */
function tick() {
  const e = engaged;
  if (!e || (e.state !== 'handshake' && e.state !== 'match')) {
    if (!e) cycleHooks.delete(tick);
    return;
  }
  const due = Math.floor((performance.now() - e.started) / FRAME_MS);
  if (due - e.frames > 5) e.frames = due - 5;
  while (e.frames < due && engaged === e) {
    e.frames++;
    if (e.state === 'match' && e.match) {
      e.match.tick();
      e.clock += FRAME_MS;
    }
    if (e.state === 'handshake') {
      const now = Date.now();
      if (now - e.at > HANDSHAKE_MS) {
        log(`${e.opponent?.robotname} never connected`);
        privmsg(e, 'SMUS_AbortP2P ');
        disengage(e);
      } else if (now >= e.nextAsk && !e.link) {
        privmsg(e, 'SMUS_ConnectToMe ');
        e.nextAsk = now + CONNECT_TO_ME_EVERY_MS;
      }
    }
  }
}

setLocalPeers({
  irc(line, nick, reply) {
    listBots();
    return onIrc(line, nick, reply);
  },
  connect(host, user, peer) {
    return connect(host, user, peer);
  },
});
if (typeof location !== 'undefined') listBots();

/** The bot's match in this tab, if any (for the checks, port/tools/bot-tab-test.mjs). */
export const currentMatch = () => (engaged?.match ? { match: engaged.match, linkClosed: !!engaged.linkClosed } : undefined);
