// Home networks, against win trading between one person's (or one household's) accounts:
// each account remembers the networks its sessions were used from (`member.networks`,
// network -> last seen), and a ranked match between two accounts that share one is played
// unranked (results.mjs). A network is an IPv6 address's /64 (one home's prefix; its
// devices change the rest of the address) or a whole IPv4 address (a home router's).
// Private, loopback and link-local addresses name no network: the server behind a proxy
// without TRUST_PROXY, or a LAN game, would otherwise make every player one household.

import { normalizeAddress } from "./limits.mjs";

export const NETWORK_KEEP_MS = 30 * 24 * 60 * 60_000; // how long an account's network counts
const MAX_NETWORKS = 40; // per account: the most recently seen are kept
const TOUCH_MS = 60 * 60_000; // how stale a network's time may get before it's rewritten

/** The network an address belongs to ("v4:1.2.3.4", "v6:2001:db8:1:2"), or undefined. */
export function networkOf(address) {
  const a = normalizeAddress(address);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (v4) {
    const [p, q] = [Number(v4[1]), Number(v4[2])];
    if (v4.slice(1).some((n) => Number(n) > 255)) return undefined;
    const local = p === 10 || p === 127 || p === 0 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 169 && q === 254) || (p === 100 && q >= 64 && q <= 127);
    return local ? undefined : `v4:${a}`;
  }
  if (!a.includes(":")) return undefined;
  const groups = expandV6(a);
  if (!groups) return undefined;
  const first = parseInt(groups[0], 16);
  // ::1 and ::, unique local (fc00::/7), link-local (fe80::/10).
  if (groups.slice(0, 7).every((g) => g === "0") || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return undefined;
  return `v6:${groups.slice(0, 4).join(":")}`;
}

/** An IPv6 address's eight groups (no leading zeros), or undefined. */
function expandV6(a) {
  const [address] = a.split("%");
  const halves = address.split("::");
  if (halves.length > 2) return undefined;
  const part = (s) => (s ? s.split(":") : []);
  const head = part(halves[0]);
  const tail = part(halves[1]);
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return undefined;
  return groups.map((g) => parseInt(g, 16).toString(16));
}

/** Note that a member's session was used from this address. Returns whether the store changed. */
export function noteNetwork(member, address, now = Date.now()) {
  const network = networkOf(address);
  if (!member || member.bot || !network) return false;
  const networks = (member.networks ||= {});
  if (now - (networks[network] ?? 0) < TOUCH_MS) return false;
  networks[network] = now;
  const kept = Object.entries(networks)
    .filter(([, at]) => now - at <= NETWORK_KEEP_MS)
    .sort((x, y) => y[1] - x[1])
    .slice(0, MAX_NETWORKS);
  member.networks = Object.fromEntries(kept);
  return true;
}

/** A network both members used in the last NETWORK_KEEP_MS, or undefined. */
export function sharedNetwork(a, b, now = Date.now()) {
  if (!a?.networks || !b?.networks || a === b) return undefined;
  return Object.keys(a.networks).find((n) => now - a.networks[n] <= NETWORK_KEEP_MS && now - (b.networks[n] ?? -Infinity) <= NETWORK_KEEP_MS);
}
