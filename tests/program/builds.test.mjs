import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { MINT } from "./world.mjs";

const manifest = new URL("../../programs/nenos/Cargo.toml", import.meta.url).pathname;
const check = (features) => spawnSync("cargo", ["check", "--quiet", "--manifest-path", manifest, "--features", features], { encoding: "utf8" });

test("each build has the right USDC mint", () => {
  const source = readFileSync(new URL("../../programs/nenos/src/lib.rs", import.meta.url), "utf8");
  const mints = [...source.matchAll(/#\[cfg\(([^\n]+)\)\]\s*pub const USDC_MINT: Pubkey = pubkey!\("(\w+)"\)/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(Object.fromEntries(mints), {
    'feature = "mainnet"': "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    'feature = "test-mint"': MINT,
    'not(any(feature = "mainnet", feature = "test-mint"))': "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  });
});

test("mainnet and test-mint cannot be built together; mainnet alone can", () => {
  const both = check("mainnet,test-mint");
  assert.notEqual(both.status, 0);
  assert.match(both.stderr, /choose one of mainnet and test-mint/);
  const one = check("mainnet");
  assert.equal(one.status, 0, one.stderr);
});
