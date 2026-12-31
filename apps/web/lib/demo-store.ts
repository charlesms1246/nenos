import type { DemoCompany } from "./demo.ts";

// The made-up people of this visit. They live in this tab only and are gone when it closes.
const KEY = "nenos-demo";
export function readDemo(): DemoCompany | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}
export const writeDemo = (demo: DemoCompany) => sessionStorage.setItem(KEY, JSON.stringify(demo));
export const clearDemo = () => sessionStorage.removeItem(KEY);
