import { LingoPropList, parseLingo } from "../../../../../server/lingo.mjs";

/**
 * A robot's description from its stored property list, as the arena reads it: part ids
 * by slot (lowercased) and its armour. A never-saved robot ("[]") is the empty robot
 * (movies/fixes.ts withRobotDefaults).
 */
export function robotDescriptionOf(propertyList) {
  const empty = { rd: { ram: ["r1"], torn: [], hjul: ["h2"], motor: ["ma1"], batteri: ["b1"], vapen: [], wpnPos: [], special: [], ammunition: [] }, pansar: 50 };
  let pl;
  try {
    pl = parseLingo(String(propertyList ?? ""));
  } catch {
    return empty;
  }
  const desc = pl instanceof LingoPropList ? pl.get("robotDescription") : undefined;
  if (!(desc instanceof LingoPropList)) return empty;
  const rd = { ram: [], torn: [], hjul: [], motor: [], batteri: [], vapen: [], wpnPos: [], special: [], ammunition: [] };
  for (const [key, value] of desc.entries) {
    const name = String(key?.name ?? key);
    const slot = Object.keys(rd).find((k) => k.toLowerCase() === name.toLowerCase()) ?? name;
    rd[slot] = Array.isArray(value) ? value.map((v) => String(v?.name ?? v).toLowerCase()) : [];
  }
  const pansar = pl.get("pansar");
  return { rd, pansar: typeof pansar === "number" ? pansar : 0 };
}
