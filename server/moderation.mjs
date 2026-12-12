// What a moderator reads (scripts/moderate.mjs: offline from the data file, online
// through adminrecord and adminreports): an account's ranked record and its recent
// matches, and the arena's abuse reports. Plain objects, from the data results.mjs and
// api.mjs keep in the store. A report keeps a copy of its match, as matches are pruned
// after a week.
//
// And what a moderator does to a robot (resetRobot, offline or through adminreset): wipe
// a boosted ranked record, and with it, optionally, put back its saved data from a backup.

import { isRobotData, ledgerFor, ledgerOf } from "./economy.mjs";

const RECENT_MATCHES = 10;
const iso = (t) => (t ? new Date(t).toISOString() : "");

/** An account's record (confirmed rounds, voids against it), its robots and recent matches. */
export function accountRecord(store, member) {
  const robots = store.robotsOf(member.id);
  const ids = new Set(robots.map((r) => r.robotid));
  const matches = Object.values(store.db.matches ?? {})
    .filter((m) => ids.has(m.host) || ids.has(m.guest))
    .sort((a, b) => b.started - a.started)
    .slice(0, RECENT_MATCHES)
    .map((m) => matchView(store, m));
  return {
    account: member.name,
    robots: robots.map((r) => r.robotname),
    record: { rounds: 0, disagreed: 0, unanswered: 0, ...store.db.records?.[member.id] },
    matches,
  };
}

/** A match record (or an abuse report's copy of one), in robot names. */
export function matchView(store, m) {
  const name = (id) => store.robot(id)?.robotname ?? String(id);
  const host = m.tally?.[m.host] ?? {};
  const guest = m.tally?.[m.guest] ?? {};
  const draws = host.draw ? `, ${host.draw} draw(s)` : "";
  return {
    id: m.id,
    started: iso(m.started),
    score: `${name(m.host)} ${host.won ?? 0}-${guest.won ?? 0} ${name(m.guest)}${draws}`,
    state: [m.closed ? "over" : "open", m.unranked ? "unranked" : "ranked"].join(", "),
    left: Object.entries(m.left ?? {}).map(([id, at]) => `${name(id)} at ${iso(at)}`),
    voids: (m.voids ?? []).map((v) => ({
      at: iso(v.at),
      kind: v.kind,
      reports: Object.entries(v.reports).map(([id, winner]) => `${name(id)}: ${winner ? `${name(winner)} won` : "tie"}`),
      against: v.blamed.map(name),
    })),
  };
}

/** The abuse reports, newest first. */
export function abuseReports(store, limit = 20) {
  const name = (id, fallback) => store.robot(id)?.robotname ?? fallback ?? String(id);
  return (store.db.reports ?? [])
    .slice(-limit)
    .reverse()
    .map((r) => {
      // The match as it is now (its voids may come after the report), else the report's copy.
      const m = (r.match && store.db.matches?.[r.match.id]) ?? r.match;
      return {
        id: r.id,
        at: iso(r.at),
        reporter: name(r.reporter, r.reporterName),
        reported: name(r.reported, r.reportedName),
        match: m ? matchView(store, m) : undefined,
        chat: r.chat,
      };
    });
}

/**
 * Reset a robot's ranked record: wins, losses, draws and score to nothing, its queued
 * credits (unpaid prizes and grants) dropped, and its matches over and settled, so no
 * prize from before the reset is paid later. `propertyList`: also put back this saved
 * data (the robot's, from a backup), with the money and parts it holds as the ledger.
 * The voids counted against its account stay. Returns what it had before, or undefined
 * for data that isn't a robot's.
 */
export function resetRobot(store, robot, { propertyList } = {}) {
  if (propertyList !== undefined && !isRobotData(propertyList)) return undefined;
  const ledger = ledgerOf(robot);
  const before = {
    stats: { Win: 0, lose: 0, draw: 0, ...robot.stats },
    score: robot.score ?? 0,
    credits: (robot.credits ?? []).reduce((sum, c) => sum + c.amount, 0),
    money: ledger.money,
    parts: [...ledger.parts],
  };
  robot.stats = { Win: 0, lose: 0, draw: 0 };
  robot.score = 0;
  robot.credits = [];
  for (const m of Object.values(store.db.matches ?? {})) {
    if (m.host !== robot.robotid && m.guest !== robot.robotid) continue;
    m.closed = true;
    (m.settled ||= {})[robot.robotid] = true;
  }
  if (propertyList !== undefined) {
    robot.propertyList = propertyList;
    robot.ledger = ledgerFor(propertyList);
  }
  store.save();
  return before;
}
