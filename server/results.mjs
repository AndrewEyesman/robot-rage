// Ranked results that count only when both players agree.
//
// The challenge host reports each match it starts (setrwgames, naming both
// robots). After each ranked round both players report the round
// (setrobotscore: user1id = the sender's robot, user2id = the opponent, winner =
// a robot id or 0 for a tie). A round counts (stats, scores, prize) only when
// the two reports agree and arrive within REPORT_WINDOW_MS of each other, for a
// match the server saw start. A report that finds no started match, a report the
// other side never confirms, and two reports that disagree record nothing.
//
// Walkovers and disconnects: the side that vanishes sends nothing, and the
// survivor's arena claims the round as a walkover (its connection reports the
// other side gone). That lone claim counts only when the relay saw the other side
// leave (left(): its own, session-checked connection closed on its own, not
// replaced or dropped by the other side) and the other side never reported:
// then the leaver loses the round and the match ends, as in the arena. Otherwise
// an unconfirmed report records nothing, so faking a disconnect (closing your own
// connection, or cutting the other side's) still can't win anything. (A surrender
// counts as before: the surrendering client reports the opponent as the winner.)
// Rounds confirmed before the disconnect keep counting.
//
// Voids, for moderators: a round that didn't count is noted on its match (`voids`) and
// counted on the accounts involved (`store.db.records`, by member id, beside the rounds
// they had confirmed): two reports that disagree count against both accounts
// (`disagreed`); a claim the other side never answered, once it can no longer count as a
// walkover, against the silent one (`unanswered`), unless the claimant had left the match
// first (then against nobody). Nothing is decided from them: a modified client can void a
// round it's losing this way, and so can lag (an arena with a high ping doesn't report),
// so a moderator reads the counts beside the match records (scripts/moderate.mjs).
//
// Win trading (off by default, RANKED_PER_PAIR_PER_HOUR): the same two accounts play
// at most rankedPerPairPerHour ranked matches (with a confirmed round) an hour; later
// starts play unranked: the rounds are checked as usual but change no stats or
// scores and pay nothing.
//
// One household's accounts (networks.mjs, `sharedNetwork`): a match between two accounts
// whose sessions were used from the same home network in the last 30 days is unranked from
// its start, like the win-trading limit's (no score, stats or prize), whatever robots they
// play; so is a fair fight between their unranked robots of one preset.
//
// Unranked robots (presets.mjs): a match with one in it is unranked from its start, like
// the win-trading limit's, whatever its rounds' reports say. Two unranked robots of the
// same preset (a fair fight) still record their wins, losses and ties (`onRecord`), with
// no score or prize, under the same per-pair hourly limit as ranked matches. Any other
// match with an unranked robot is a friendly (`friendly`): the port's clients don't
// report it, and a report for it (an old client's, or anyone's) is ignored, so it can
// neither count nor put a void on the silent side.
//
// Prizes mirror the arena's "update m" (behavior 167): a ranked match the player
// didn't lose (rounds won >= rounds lost) pays 10 credits per round won, here
// counted over confirmed rounds only. A robot's matches are settled when its
// owner next loads or saves the robot (after its last unconfirmed report has had
// time to be confirmed); the prize becomes a pending credit (economy).
//
// Bots (bots/identities.mjs, `isBot`; docs/bots.md): the player's own tab plays the bot,
// as the match's host, so the player starts the match (api.mjs setrwgames: the bot's robot
// always the host, the player's session owning the guest) and nobody else is there to
// agree with its reports. A ranked robot's match with a bot in its own ranking band (as
// between players: lobby060_ getRankClass) plays for credits only, capped per account per
// UTC day (`botCreditsPerDay`; 0 makes every bot match a friendly). Each of the player's
// reports counts at once (`counted`), its own claims and walkovers included, up to the
// first to three rounds won; the bot's robot never reports (no session owns it). The
// prize is a ranked match's (10 per round won, if won >= lost), cut to what is left of
// the account's day; the bot's side never earns. A modified tab can claim every round, so
// the daily cap is what bounds a bot match: every path to credits goes through
// takeBotCredits, by the account. Nothing else changes: no score, stats, highscore or void
// counts for anyone, and the rounds don't count on the accounts' records (`bump`: those
// are rounds two players agreed on). A match with a bot in another band, or an unranked
// robot's, is a friendly.

import { isUnranked } from "./presets.mjs";
import { rankIndex } from "./bots/tiers.mjs";

export const REPORT_WINDOW_MS = 30_000; // default: a round's two reports must arrive this close together
export const WALKOVER_MS = 60_000; // a walkover claim and the other side's leaving must be this close together
export const MATCH_TTL_MS = 2 * 60 * 60_000; // a match with no activity for this long is over
const MATCH_KEEP_MS = 7 * 24 * 60 * 60_000; // settled or not, a match record is dropped after this
const WINS_TO_END = 3; // first to three rounds (arena main framescript #done)
const MAX_ROUNDS = 15; // ties included; a cap on what one match can record
const HOUR_MS = 60 * 60_000;
const MAX_VOIDS = 30; // the voids a match record keeps
export const PRIZE_PER_ROUND = 10;

/** The UTC day of a time, as YYYY-MM-DD: when the bot credit limit starts again. */
export const utcDay = (now) => new Date(now).toISOString().slice(0, 10);

/**
 * `onRound(winner, own, opponent)`: a ranked round counted (robots); `onRecord`: the
 * same for a round between two robots of one preset (wins and losses only). `robot(id)`: a
 * robot by id. `isBot(robotid)`: whether a robot is a bot's. `reportWindowMs`, `walkoverMs`,
 * `rankedPerPairPerHour` (0: no limit), `botCreditsPerDay` (0: bot matches pay nothing): limits.mjs.
 */
export function createResults(store, log, { onRound, onRecord = () => {}, robot = (id) => store.robot(id), isBot = () => false, reportWindowMs = REPORT_WINDOW_MS, walkoverMs = WALKOVER_MS, rankedPerPairPerHour = 0, botCreditsPerDay = 0, sharedNetwork = () => undefined }) {
  const REPORT_WINDOW_MS = reportWindowMs;
  const WALKOVER_MS = walkoverMs;
  // A lone claim is void once it can be neither confirmed nor a walkover.
  const VOID_AFTER_MS = Math.max(REPORT_WINDOW_MS, WALKOVER_MS);
  const matches = () => (store.db.matches ||= {});
  const records = () => (store.db.records ||= {});
  // Credits paid for bot matches today, by member id: { day, paid }.
  const botCredits = () => (store.db.botCredits ||= {});

  /** Up to `amount` of the bot credits left for robot `id`'s account today, taken from its day. */
  function takeBotCredits(id, amount, now) {
    const memberId = robot(id)?.memberId;
    if (memberId === undefined) return 0;
    const day = utcDay(now);
    const e = botCredits()[memberId]?.day === day ? botCredits()[memberId] : (botCredits()[memberId] = { day, paid: 0 });
    const taken = Math.max(0, Math.min(amount, botCreditsPerDay - e.paid));
    e.paid += taken;
    return taken;
  }

  /**
   * Adds one to a field of the record of the account that owns robot `id`: its
   * confirmed rounds (`rounds`) and the voids counted against it, by member id.
   */
  function bump(id, field) {
    const memberId = robot(id)?.memberId;
    if (memberId === undefined) return;
    const r = (records()[memberId] ||= { rounds: 0, disagreed: 0, unanswered: 0 });
    r[field] = (r[field] ?? 0) + 1;
  }

  /** Drops match records with no activity for MATCH_KEEP_MS. Returns how many. */
  function prune(now = Date.now()) {
    let n = 0;
    for (const [id, m] of Object.entries(matches())) {
      if (now - m.last > MATCH_KEEP_MS) {
        delete matches()[id];
        n++;
      }
    }
    for (const [memberId, e] of Object.entries(store.db.botCredits ?? {})) if (e.day !== utcDay(now)) delete botCredits()[memberId];
    if (n) store.save();
    return n;
  }

  const isOpen = (m, now) => !m.closed && now - m.last <= MATCH_TTL_MS;

  function openMatchOf(a, b, now) {
    return Object.values(matches())
      .filter((m) => isOpen(m, now) && ((m.host === a && m.guest === b) || (m.host === b && m.guest === a)))
      .sort((x, y) => y.started - x.started)[0];
  }

  /**
   * setrwgames: the host starts a match. `authenticated`: the sender's session owns the host
   * robot, or in a bot match (the bot always the host) the guest.
   */
  function start(host, guest, authenticated, now = Date.now()) {
    prune(now);
    if (!host || !guest || host.robotid === guest.robotid || host.memberId === guest.memberId) return undefined;
    // A bot only ever hosts, against a player (two bots, or a bot as the guest: api.mjs refuses).
    if (isBot(guest.robotid)) return undefined;
    const open = openMatchOf(host.robotid, guest.robotid, now);
    // An unauthenticated start (an old client, or anyone) can't replace a match in progress.
    if (open && !authenticated) return open;
    if (open) open.closed = true;
    const id = String(store.nextId());
    // Ranked matches with a confirmed round between these two accounts in the last hour.
    const members = [host.memberId, guest.memberId].sort().join(":");
    const recent = Object.values(matches()).filter((x) => x.members === members && x.rounds > 0 && (!x.unranked || x.samePreset) && now - x.started < HOUR_MS).length;
    const overLimit = rankedPerPairPerHour > 0 && recent >= rankedPerPairPerHour;
    const bot = isBot(host.robotid) || isBot(guest.robotid);
    const household = !bot && sharedNetwork(host, guest, now);
    const unrankedRobot = isUnranked(host) || isUnranked(guest);
    const samePreset = !bot && isUnranked(host) && host.preset === guest.preset && !overLimit && !household;
    // A ranked robot against a bot in its own ranking band plays for credits only; an unranked robot never earns.
    const sameBand = rankIndex(host.score ?? 0) === rankIndex(guest.score ?? 0);
    const botPays = bot && !unrankedRobot && sameBand && botCreditsPerDay > 0;
    const friendly = (bot && !botPays) || (unrankedRobot && !samePreset);
    const unranked = bot || unrankedRobot || overLimit || !!household;
    const m = {
      id,
      host: host.robotid,
      guest: guest.robotid,
      members,
      started: now,
      last: now,
      authenticated,
      unranked,
      ...(samePreset ? { samePreset: true } : {}),
      ...(household ? { sameNetwork: true } : {}),
      ...(friendly ? { friendly: true } : {}),
      ...(bot ? { bot: true } : {}),
      ...(botPays ? { botCredits: true } : {}),
      rounds: 0,
      tally: { [host.robotid]: { won: 0, lost: 0, draw: 0 }, [guest.robotid]: { won: 0, lost: 0, draw: 0 } },
      pending: {},
      settled: {},
    };
    matches()[id] = m;
    store.save();
    log("match started", id, host.robotname, "vs", guest.robotname, authenticated ? "" : "(no session)", botPays ? "(a bot: credits only)" : bot ? `(a bot: practice${!unrankedRobot && !sameBand ? ", another ranking band" : ""})` : household ? `(unranked: the accounts share a home network, ${household})` : unrankedRobot ? "(unranked robot)" : unranked ? `(unranked: ${recent} ranked matches between these accounts in the last hour)` : "");
    return m;
  }

  /** A confirmed round: the tally, and (ranked) the robots' stats and scores. */
  function count(m, winner, own, opponent) {
    m.rounds++;
    if (!m.bot) {
      bump(m.host, "rounds");
      bump(m.guest, "rounds");
    }
    const t = m.tally;
    if (!winner) {
      t[m.host].draw++;
      t[m.guest].draw++;
    } else {
      const loser = winner === m.host ? m.guest : m.host;
      t[winner].won++;
      t[loser].lost++;
    }
    if (!m.unranked) onRound(winner, own, opponent);
    else if (m.samePreset) onRecord(winner, own, opponent);
    if (t[m.host].won >= WINS_TO_END || t[m.guest].won >= WINS_TO_END || m.rounds >= MAX_ROUNDS) m.closed = true;
  }

  const nameOf = (id) => robot(id)?.robotname ?? id;

  /**
   * A round that didn't count: `reports`, robot id -> the winner it reported; `blamed`,
   * the robot ids whose accounts the void counts against, as `kind`.
   */
  function voidRound(m, kind, reports, blamed, now) {
    // A bot match's void is nobody's: one still pending from the worker's days (the worker
    // reported too) must not count against the player.
    if (m.bot) blamed = [];
    (m.voids ||= []).push({ at: now, kind, reports, blamed });
    if (m.voids.length > MAX_VOIDS) m.voids.splice(0, m.voids.length - MAX_VOIDS);
    for (const id of blamed) bump(id, kind);
    log("result void", m.id, kind, blamed.length ? `(${blamed.map(nameOf).join(", ")})` : m.bot ? "(nobody's: a bot match)" : "(nobody's: the claimant left first)");
  }

  /**
   * `id`'s unconfirmed claim, past its window: void, against the other side for not
   * answering, unless the claimant left first.
   */
  function expire(m, id, now) {
    const claim = m.pending[id];
    delete m.pending[id];
    const otherId = id === m.host ? m.guest : m.host;
    const myLeave = m.left?.[id];
    const theirLeave = m.left?.[otherId];
    const leftFirst = myLeave !== undefined && !(theirLeave < myLeave);
    voidRound(m, "unanswered", { [id]: claim.winner }, leftFirst ? [] : [otherId], now);
    store.save();
  }

  /**
   * The relay saw `leaver`'s connection to `other` close on its own (a session-checked
   * connection, not replaced or dropped): noted on their open match, for resolve().
   */
  function left(leaver, other, now = Date.now()) {
    const m = openMatchOf(leaver.robotid, other.robotid, now);
    if (!m) return;
    (m.left ||= {})[leaver.robotid] = now;
    store.save();
    log("match", m.id, leaver.robotname, "left");
  }

  /**
   * Walkovers: a side's unconfirmed claim of a round for itself counts once the report
   * window has passed, when the other side left within WALKOVER_MS of the claim (and
   * not after this side left) and sent no report of its own. The match ends there.
   */
  function resolve(m, now) {
    if (m.closed || !m.left) return;
    for (const id of [m.host, m.guest]) {
      const claim = m.pending[id];
      if (!claim || claim.winner !== id || now - claim.at <= REPORT_WINDOW_MS) continue;
      const otherId = id === m.host ? m.guest : m.host;
      const theirLeave = m.left[otherId];
      const myLeave = m.left[id];
      if (theirLeave === undefined || Math.abs(claim.at - theirLeave) > WALKOVER_MS) continue;
      if (myLeave !== undefined && myLeave < theirLeave) continue;
      if (m.pending[otherId]) continue;
      const own = robot(id);
      const opponent = robot(otherId);
      if (!own || !opponent) continue;
      delete m.pending[id];
      count(m, id, own, opponent);
      m.closed = true;
      log("result confirmed", m.id, "round", m.rounds, "winner", id, "(walkover: the other side left)");
      store.save();
      return;
    }
  }

  /**
   * resolve() for every open match, then the voids of claims nobody answered (the server
   * calls it every few seconds).
   */
  function resolveAll(now = Date.now()) {
    for (const m of Object.values(matches())) {
      if (isOpen(m, now)) resolve(m, now);
      for (const id of Object.keys(m.pending ?? {}).map(Number)) if (now - m.pending[id].at > VOID_AFTER_MS) expire(m, id, now);
    }
  }

  /**
   * setrobotscore from `own` about `opponent`. Returns what happened:
   * "nomatch", "pending", "confirmed", "mismatch" or "over".
   */
  function report(own, opponent, winner, now = Date.now()) {
    const m = openMatchOf(own.robotid, opponent.robotid, now);
    if (!m) {
      log("result ignored: no started match", own.robotname, "vs", opponent.robotname);
      return "nomatch";
    }
    if (m.friendly) {
      log(`result ignored: a friendly with ${m.bot ? "a bot" : "an unranked robot"}`, own.robotname, "vs", opponent.robotname);
      return "friendly";
    }
    if (m.bot) return counted(m, own, opponent, winner, now);
    resolve(m, now);
    if (m.closed) return "over";
    m.last = now;
    // This side's last claim went unanswered (it has moved on to another round).
    const mine = m.pending[own.robotid];
    if (mine && now - mine.at > REPORT_WINDOW_MS) expire(m, own.robotid, now);
    const other = m.pending[opponent.robotid];
    if (other && now - other.at <= REPORT_WINDOW_MS) {
      delete m.pending[opponent.robotid];
      delete m.pending[own.robotid];
      if (other.winner !== winner) {
        voidRound(m, "disagreed", { [own.robotid]: winner, [opponent.robotid]: other.winner }, [own.robotid, opponent.robotid], now);
        store.save();
        return "mismatch";
      }
      if (m.closed) return "over";
      count(m, winner, own, opponent);
      log("result confirmed", m.id, "round", m.rounds, "winner", winner || "tie");
      store.save();
      return "confirmed";
    }
    // A newer report from the same side replaces its unconfirmed one.
    m.pending[own.robotid] = { winner, at: now };
    store.save();
    return "pending";
  }

  /**
   * A bot match's round, reported by the player: it counts at once, as the player's tab
   * saw it (it played both sides). Never a report as the bot's robot.
   */
  function counted(m, own, opponent, winner, now) {
    if (isBot(own.robotid)) {
      log("result ignored: a report as a bot", own.robotname, "vs", opponent.robotname);
      return "nomatch";
    }
    m.last = now;
    count(m, winner, own, opponent);
    log("result counted", m.id, "round", m.rounds, "winner", winner || "tie", "(a bot match: the player's report)");
    store.save();
    return "confirmed";
  }

  /**
   * Settle a robot's finished matches: the prize for each (10 per confirmed round
   * won, if it won at least as many as it lost; a bot match's cut to what's left of the
   * account's bot credits today), once. A match is left for later
   * while the robot's own last report still waits for the opponent's.
   */
  function settle(robotid, now = Date.now()) {
    const prizes = [];
    for (const m of Object.values(matches())) {
      if ((m.host !== robotid && m.guest !== robotid) || m.settled[robotid]) continue;
      if (isOpen(m, now)) resolve(m, now);
      // Nothing confirmed yet in a match still open: it may only just have started.
      if (!m.rounds && isOpen(m, now)) continue;
      const mine = m.pending[robotid];
      if (mine && now - mine.at <= REPORT_WINDOW_MS) continue;
      const opponentId = m.host === robotid ? m.guest : m.host;
      const theirs = m.pending[opponentId];
      if (theirs && now - theirs.at <= REPORT_WINDOW_MS) continue;
      m.settled[robotid] = true;
      const { won, lost } = m.tally[robotid];
      if (m.botCredits && !isBot(robotid) && won > 0 && won >= lost) {
        const prize = PRIZE_PER_ROUND * won;
        const amount = takeBotCredits(robotid, prize, now);
        const limited = amount < prize ? `, ${amount} of ${prize}: ${botCreditsPerDay} a day` : "";
        if (limited) log("bot credits limited", m.id, nameOf(robotid), `${amount} of ${prize}`);
        if (amount) prizes.push({ amount, reason: `match ${m.id}: ${won}-${lost} (bot${limited})` });
      } else if (!m.unranked && won > 0 && won >= lost) prizes.push({ amount: PRIZE_PER_ROUND * won, reason: `match ${m.id}: ${won}-${lost}` });
    }
    if (prizes.length) store.save();
    return prizes;
  }

  /** The latest match between two robots, open or not (an abuse report's match). */
  function lastMatchOf(a, b) {
    return Object.values(matches())
      .filter((m) => (m.host === a && m.guest === b) || (m.host === b && m.guest === a))
      .sort((x, y) => y.started - x.started)[0];
  }

  return { start, report, left, resolveAll, settle, openMatchOf, lastMatchOf, prune };
}
