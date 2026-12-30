// USDC amounts are bigint base units (6 decimals). They never pass through a float.
export const USDC = 1_000_000n;

export function toBase(text: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (!m) throw new Error(`not a USDC amount: ${text}`);
  return BigInt(m[1]!) * USDC + BigInt((m[2] ?? "").padEnd(6, "0"));
}

export function fromBase(base: bigint): string {
  if (base < 0n) throw new Error("negative amount");
  const frac = (base % USDC).toString().padStart(6, "0").replace(/0+$/, "");
  return `${base / USDC}${frac && `.${frac}`}`;
}

/** Percentage of an amount, rounded up. `percent` is decimal text such as "3.8". */
export function percentOf(base: bigint, percent: string): bigint {
  const scaled = toBase(percent) * base;
  const by = 100n * USDC;
  return (scaled + by - 1n) / by;
}

/** Like JSON.parse, but every number stays as the exact text that was sent. */
export function parseExact(json: string): any {
  return JSON.parse(json, function (_key, value, ctx?: { source: string }) {
    return typeof value === "number" ? ctx!.source : value;
  } as (key: string, value: any) => any);
}
