import type { Purchase } from "./csv.ts";
import { nameOf, wasPaid } from "./gift-cards.ts";
import { toUnits } from "./money.ts";

/** Subscription services, as they may be written on a statement. In small letters, with a space for every other sign. */
const SERVICES = [
  "1password", "adobe", "airtable", "amazon web services", "anthropic", "apple com bill", "asana", "atlassian", "aws", "calendly", "canva", "chatgpt", "claude ai", "cloudflare", "digitalocean", "docusign", "dropbox",
  "figma", "github", "google (cloud|one|workspace)", "gsuite", "heroku", "hetzner", "hubspot", "intercom", "linkedin", "mailchimp", "microsoft 365", "miro", "monday com", "netflix", "netlify", "notion", "openai", "prime video",
  "quickbooks", "salesforce", "shopify", "slack", "spotify", "squarespace", "vercel", "xero", "youtube premium", "zapier", "zendesk", "zoom",
];
const KNOWN = new RegExp(`\\b(${SERVICES.join("|")})\\b`);
const DAY = 86_400_000;
/** Days between two payments, and how long after the last one it still counts as running. */
const RHYTHMS = [{ often: "weekly", from: 6, to: 8, runs: 16 }, { often: "monthly", from: 26, to: 35, runs: 70 }] as const;
/** A known service may charge once a year. */
const YEAR = 400;

export interface Repeating { shop: string; /** The last payment, in millionths of a dollar. */ amount: bigint; last: string; often: "weekly" | "monthly" | null }

/** Payments that look like they come again. A guess from names, amounts and dates: it can miss some and name others wrongly. */
export function repeating(rows: Purchase[], now = Date.now()): Repeating[] {
  const shops = new Map<string, { at: number; amount: bigint; row: Purchase }[]>();
  for (const row of rows) {
    const at = Date.parse(row.date), amount = -(toUnits(row.amountUsd) ?? 0n);
    if (!wasPaid(row) || Number.isNaN(at)) continue;
    // Many shops add a number that differs each time.
    const name = nameOf(row).split(" ").filter((word) => !/\d{3,}/.test(word)).join(" ") || nameOf(row);
    shops.set(name, [...(shops.get(name) ?? []), { at, amount, row }]);
  }
  const found: (Repeating & { at: number })[] = [];
  for (const [name, paid] of shops) {
    paid.sort((a, b) => b.at - a.at);
    let hit: { often: Repeating["often"]; pay: (typeof paid)[number] } | null = null;
    for (const pay of paid) {
      // About the same amount: someone may also buy other things there.
      const same = paid.filter((p) => p.at <= pay.at && p.amount * 10n >= pay.amount * 9n && p.amount * 10n <= pay.amount * 11n);
      const gaps = same.slice(1).map((p, i) => Math.round((same[i].at - p.at) / DAY));
      const rhythm = RHYTHMS.find((r) => now - pay.at <= r.runs * DAY && gaps.length > 0 && gaps.filter((g) => g >= r.from && g <= r.to).length * 2 >= gaps.length);
      if (rhythm) { hit = { often: rhythm.often, pay }; break; }
    }
    if (!hit && KNOWN.test(name) && now - paid[0].at <= YEAR * DAY) hit = { often: null, pay: paid[0] };
    if (hit) found.push({ shop: hit.pay.row.description, amount: hit.pay.amount, last: hit.pay.row.date, often: hit.often, at: hit.pay.at });
  }
  return found.sort((a, b) => b.at - a.at).map(({ at: _, ...r }) => r);
}
