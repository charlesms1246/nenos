// This folder has no packages of its own; these are the card service's.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const from = createRequire(new URL("../../apps/card-service/package.json", import.meta.url));
export const client = await import("../../packages/client/src/index.ts");
export const owner = await import("../../packages/client/src/owner.ts") as any;
export const kit = await import(pathToFileURL(from.resolve("@solana/kit")).href) as typeof import("@solana/kit");
