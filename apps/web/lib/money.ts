// Amounts are USDC base units (six decimals) as bigint, and decimal strings on the wire.
export function toUnits(text: string): bigint | null {
  const match = /^(-?)(\d{1,12})(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!match) return null;
  const units = BigInt(match[2]) * 1_000_000n + BigInt((match[3] ?? "").padEnd(6, "0"));
  return match[1] ? -units : units;
}

/** What a person may type: dollars with at most two decimals. */
export const typedDollars = (text: string) => (/^\d{1,9}(\.\d{1,2})?$/.test(text.trim()) ? toUnits(text) : null);

/** Whole cents only, rounded down, so that "left" never promises more than there is. */
export function dollars(units: bigint): string {
  const cents = (units < 0n ? -units : units) / 10_000n;
  const text = `$${(cents / 100n).toLocaleString("en-US")}.${(cents % 100n).toString().padStart(2, "0")}`;
  return units < 0n ? `-${text}` : text;
}

export const min = (a: bigint, b: bigint) => (a < b ? a : b);
