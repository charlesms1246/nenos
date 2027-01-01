import type { DemoCompany } from "./demo.ts";

// The made-up people of this visit. They live in this tab only and are gone when it closes. Those of someone with an
// account stay in this browser until they log out.
const KEY = "nenos-demo";
export function readDemo(): DemoCompany | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}
export function writeDemo(demo: DemoCompany, stays = false) {
  clearDemo();
  (stays ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(demo));
}
export const clearDemo = () => [sessionStorage, localStorage].forEach((s) => s.removeItem(KEY));
/** On logging out. A trial without an account stays in its tab. */
export const forgetAccount = () => localStorage.removeItem(KEY);

/** The test wallet signs with keys of the kind Ed25519, which older browsers do not have. */
export const canRunDemo = async () => {
  try {
    await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    sessionStorage.length;
    return true;
  } catch {
    return false;
  }
};
