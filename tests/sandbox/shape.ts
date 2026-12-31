// Says which fields an answer of Vibed has and what form they have, never what is in them, except for a few words that are no secret.
const OPEN = new Set([
  "status", "type", "purpose", "object", "card_type", "wallet_method", "livemode", "frozen", "activation_pending", "processing", "stale", "error", "message",
  "pay_currency", "pay_network", "decline_reason", "description", "kind", "wallet_code_status", "reason", "currency", "outcome", "ok",
]);
const isOpen = (path: string[]) => {
  const key = path.at(-1)!;
  if (key === "code") return path.at(-2) === "error"; // elsewhere it is a payment code
  return OPEN.has(key) || /(_usd|_usdc|_amount|_percent)$/.test(key);
};

/** "12/29" becomes 99/99, a link only its kind and length. */
export function form(value: unknown): string {
  if (typeof value !== "string") return value === null ? "null" : typeof value;
  if (value === "SANDBOX-no-real-address") return value;
  if (/^\d{4}-\d\d-\d\dT/.test(value)) return "time";
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) return "uuid";
  if (/^[a-z]+:/i.test(value)) return `${value.split(":")[0]}: link`;
  if (value.length > 40) return `text of ${value.length}`;
  return `"${value.replace(/[0-9]/g, "9").replace(/[a-z]/g, "a").replace(/[A-Z]/g, "A")}"`;
}

/** One line for each field. Only the first item of a list is shown. */
export function shape(value: unknown, path: string[] = []): string[] {
  const name = path.join(".");
  if (Array.isArray(value)) return [`${name}: list${value.length ? "" : ", empty"}`, ...(value.length ? shape(value[0], [...path, "0"]) : [])];
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => shape(v, [...path, k]));
  return [`${name}: ${isOpen(path) && value !== null ? `${typeof value} ${JSON.stringify(value)}` : form(value)}`];
}
