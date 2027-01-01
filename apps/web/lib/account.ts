import "server-only";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { accountOf } from "./db.ts";
import { demoOn } from "./demo.ts";

export const ACCOUNT = "nenos-account";
export const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** Who is logged in with a name and a password. It gives no rights in any company: those come from the wallet that signed in. */
export async function getAccount() {
  const token = demoOn() && (await cookies()).get(ACCOUNT)?.value;
  return token ? accountOf(hash(token)) ?? null : null;
}
