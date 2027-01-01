const DAY = 86_400_000;
/** Test companies for one internet connection. An office shares one. */
export const A_DAY = 10;
const companies = new Map<string, number[]>();

/**
 * What an address counts towards, and how many companies a day that may take. One IPv6 connection owns many networks:
 * a home often a /56, and an office or a tunnel a /48.
 */
function groupsOf(address: string, most: number): [string, number][] {
  if (!address.includes(":") || address.includes(".")) return [[address, most]];
  const [front, back] = address.toLowerCase().split("::").map((half) => (half ? half.split(":") : []));
  const parts = [...front, ...(back ? [...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back] : [])].map((p) => p.padStart(4, "0"));
  return [[`${parts.slice(0, 3).join(":")}:${(parts[3] ?? "").slice(0, 2)}`, most], [parts.slice(0, 3).join(":"), most * 4]];
}

/** Kept in memory only, because an address says who someone is. `seen`: what is being counted. */
export function mayTake(address: string, now = Date.now(), most = A_DAY, seen = companies): boolean {
  for (const [key, times] of seen) if ((times.at(-1) ?? 0) < now - DAY) seen.delete(key);
  const groups = groupsOf(address, most).map(([key, limit]) => ({ key, limit, recent: (seen.get(key) ?? []).filter((t) => t >= now - DAY) }));
  if (groups.some((g) => g.recent.length >= g.limit)) return false;
  for (const { key, recent } of groups) seen.set(key, [...recent, now]);
  return true;
}

/** For a visitor who got none after all. */
export const giveBack = (address: string) => groupsOf(address, 0).forEach(([key]) => companies.get(key)?.pop());

/**
 * The visitor's address. Each proxy adds the address it saw to the end, and a visitor can make up whatever stands before that.
 * With no proxy in front, next.js itself fills in the address when the visitor sends none.
 */
export const addressFrom = (forwarded: string | null, proxies: number) => forwarded?.split(",").at(-Math.max(1, proxies))?.trim() || "unknown";
