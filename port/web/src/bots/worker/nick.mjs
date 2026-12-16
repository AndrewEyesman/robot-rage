// Lobby nicks: "_R" & rank & name & ipcode (robotwars FormatUserName). The rank character is
// a ranked robot's band digit (0-5) or an unranked robot's preset letter (a-g).
export { rankIndex } from "../../../../../server/bots/tiers.mjs";

/**
 * A lobby nick back to its robot's name (odd characters as "_<hex>"). A copy of
 * server/irc.mjs robotNameOfNick: importing irc.mjs reads the server's limits from the
 * environment. Lingo's starts() ignores case, so "_r" counts too.
 */
export function robotNameOfNick(nick) {
  if (!/^_r/i.test(nick ?? "")) return String(nick ?? "");
  const decoded = nick.slice(3).replace(/_([0-9A-F]{2})/g, (_, h) => {
    const n = parseInt(h, 16);
    return String.fromCharCode(n < 32 || n === 95 ? 32 : n);
  });
  return decoded.slice(0, -4);
}

/** The lobby nick's robot name part: odd characters as "_<hex>" (robotwars formatInternalUserName). */
export function nickName(name) {
  let r = "";
  for (let i = 0; i < name.length; i++) {
    const ch = name.charCodeAt(i);
    if (ch < 48 || ch > 122 || ch === 95 || (ch < 65 && i === 0) || ch === 64 || ch === 60 || ch === 62) r += "_" + ch.toString(16).toUpperCase();
    else r += name[i];
  }
  return r;
}
