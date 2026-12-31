const DAY = 86_400_000;
const seen = new Map<string, number[]>();

/** One home or office usually has a whole /64 of IPv6 addresses. */
const homeOf = (address: string) => (address.includes(":") && !address.includes(".") ? address.split(":").slice(0, 4).join(":") : address);

/** One address may take three companies a day. Kept in memory only, because an address says who someone is. */
export function mayTake(address: string, now = Date.now(), most = 3): boolean {
  const who = homeOf(address);
  for (const [key, times] of seen) if ((times.at(-1) ?? 0) < now - DAY) seen.delete(key);
  const recent = (seen.get(who) ?? []).filter((t) => t >= now - DAY);
  if (recent.length >= most) return false;
  seen.set(who, [...recent, now]);
  return true;
}

/** For a visitor who got none after all. */
export const giveBack = (address: string) => void seen.get(homeOf(address))?.pop();

/**
 * The visitor's address. Each proxy adds the address it saw to the end, and a visitor can make up whatever stands before that.
 * With no proxy in front, next.js itself fills in the address when the visitor sends none.
 */
export const addressFrom = (forwarded: string | null, proxies: number) => forwarded?.split(",").at(-Math.max(1, proxies))?.trim() || "unknown";
