// The one-command demo: what it leaves on the disk, and what a restart costs. Run `pnpm build` in apps/web first. Ports are moved by 2300.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startLocal } from "../../apps/card-service/dev/local.ts";

let local: Awaited<ReturnType<typeof startLocal>>, dir: string;
before(async () => {
  local = await startLocal({ quiet: true, shift: 2300, fast: true });
  dir = mkdtempSync(join(tmpdir(), "nenos-all-test-"));
}, { timeout: 120_000 });
after(async () => { await local?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });

function start() {
  const child = spawn(process.execPath, [new URL("../../apps/demo/src/all.ts", import.meta.url).pathname], {
    env: {
      PATH: process.env.PATH!, TMPDIR: dir, DATA: join(dir, "data"), INNER_PORTS: "7600", PORT: "7690", HOST: "127.0.0.1", SITE_ADDRESS: "http://localhost:7690", SOLANA_RPC_URL: local.rpc, USDC_MINT: local.mint,
      SIGNER_KEY: readFileSync(local.settings.SIGNER_KEY_FILE!, "utf8"), DEMO_KEY: readFileSync(local.adminKey, "utf8"), WORLDS_PER_DAY: "1", WORLDS_READY: "1",
    },
  });
  let said = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (said += d));
  const gone = new Promise<void>((done) => child.once("exit", () => done()));
  return {
    gone,
    said: () => said,
    until: async (what: RegExp, seconds: number) => {
      for (let i = 0; i < seconds * 4 && child.exitCode === null && !what.test(said); i++) await sleep(250);
      return what.test(said);
    },
    stop: async () => { child.kill("SIGTERM"); await gone; },
  };
}
const MADE = /made \w{32,44} in/;

let left: string[];
test("a restart does not start the day's limit of companies again", { timeout: 240_000 }, async () => {
  const one = start();
  try {
    assert.ok(await one.until(MADE, 100) && await one.until(/website is up/, 60), one.said());
    left = readdirSync(dir);
  } finally { await one.stop(); }
  const two = start();
  try {
    assert.ok(await two.until(/website is up/, 60), two.said());
    assert.equal(await two.until(MADE, 60), false, "one company a day is allowed, and a restart paid for a second one");
  } finally { await two.stop(); }
});

test("the two key files are gone while the demo runs, and nothing but its records is left afterwards", () => {
  assert.ok(left.some((f) => f.startsWith("nenos-demo-")), "this looked in the wrong folder");
  assert.deepEqual(left.filter((f) => f.startsWith("nenos-keys-")), []);
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("nenos-")), []);
});

test("when one part cannot start, the others do not stay behind", { timeout: 60_000 }, async () => {
  const taken = createServer((request) => request.socket.destroy()).listen(7650, "127.0.0.1"); // the company maker wants this port
  await once(taken, "listening");
  const run = start();
  try {
    await run.gone;
    await sleep(3000); // time for a website that was left behind to come up
    await assert.rejects(fetch("http://127.0.0.1:7690/"), "the website was started after the failure");
  } finally { await run.stop(); taken.close(); }
});
