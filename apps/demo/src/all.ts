// The whole public demo on one machine: card service, company maker, website and, without a Vibed key, a stand-in for Vibed.
// Only the website can be reached from outside. If one part stops, all stop, and the host starts everything again.
//   SOLANA_RPC_URL, USDC_MINT      devnet
//   SIGNER_KEY, DEMO_KEY           the contents of the two key files
//   SITE_ADDRESS                   where visitors open the site, such as https://demo.example.org. Shown in what they sign
//   VIBED_API_KEY, VIBED_BASE_URL  a test key. Left out: the stand-in
//   TRUSTED_PROXIES                how many proxies stand in front of the website. 1 on most hosts. Needed to tell visitors apart
//   DATA                           a folder that is kept. PORT: where the website listens
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createQueue } from "./queue.ts";

const need = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const file = (path: string) => new URL(`../../../${path}`, import.meta.url).pathname;
const base = Number(process.env.INNER_PORTS ?? 4000);
const at = { vibed: base + 10, cards: base + 20, demo: base + 50 };
const secrets = mkdtempSync(join(tmpdir(), "nenos-keys-"));
const keyFile = (name: string) => {
  const path = join(secrets, name);
  writeFileSync(path, need(name), { mode: 0o600 });
  return path;
};

const real = !!process.env.VIBED_API_KEY;
const kept = need("DATA");
mkdirSync(kept, { recursive: true });
// The stand-in forgets its cards when it stops. Records about them would then point at nothing, so they start empty too.
const data = real ? kept : mkdtempSync(join(tmpdir(), "nenos-demo-"));

const children: ReturnType<typeof spawn>[] = [];
let ending = false;
function end(code: number) {
  if (ending) return;
  ending = true;
  for (const child of children) child.kill();
  rmSync(secrets, { recursive: true, force: true });
  if (!real) rmSync(data, { recursive: true, force: true });
  setTimeout(() => process.exit(code), 3000).unref();
  process.exitCode = code;
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => end(0));

/** Each part gets only the settings it needs, so the website never holds a key. */
async function start(name: string, args: string[], env: Record<string, string>, ready: string, cwd?: string) {
  if (ending) return; // a part that failed must not leave the later ones running
  const child = spawn(process.execPath, args, { cwd, env: { PATH: process.env.PATH!, NODE_ENV: "production", ...env }, stdio: "inherit" });
  children.push(child);
  child.once("exit", (code) => {
    if (!ending) console.error(`${name} stopped with ${code}`);
    end(1);
  });
  for (let i = 0; !(await fetch(ready).then(() => true, () => false)); i++) {
    if (ending) return;
    if (i > 240) throw new Error(`${name} did not start`);
    await sleep(500);
  }
  console.log(`${name} is up`);
}

const chain = { SOLANA_RPC_URL: need("SOLANA_RPC_URL"), USDC_MINT: need("USDC_MINT") };
const vibed = real
  ? { VIBED_BASE_URL: `http://127.0.0.1:${at.vibed}`, VIBED_API_KEY: need("VIBED_API_KEY") }
  : { VIBED_BASE_URL: `http://127.0.0.1:${at.vibed}/api/v1`, VIBED_API_KEY: "vbd_test_standin" };
const [cards, demo] = [`http://127.0.0.1:${at.cards}`, `http://127.0.0.1:${at.demo}`];
const DEMO_TOKEN = randomBytes(32).toString("hex");
const port = process.env.PORT ?? "3000";
try {
  if (real) {
    const queue = createQueue(need("VIBED_BASE_URL"));
    await new Promise<void>((done, fail) => queue.once("error", fail).listen(at.vibed, "127.0.0.1", done));
    queue.unref();
  } else {
    await start("stand-in for Vibed", [file("tests/fake-vibed/server.mjs")], { FAKE_VIBED_PORT: `${at.vibed}` }, `http://127.0.0.1:${at.vibed}/`);
    await fetch(`http://127.0.0.1:${at.vibed}/__control/settings`, { method: "POST", body: JSON.stringify({ activation_ms: 2000 }) });
  }
  await start("card service", [file("apps/card-service/src/main.ts")], {
    ...chain, ...vibed, SIGNER_KEY_FILE: keyFile("SIGNER_KEY"), DATABASE_FILE: join(data, "cards.db"), SITE_NAME: "Nenos (test money)", SITE_ADDRESS: need("SITE_ADDRESS"), PORT: `${at.cards}`,
    VIBED_WEBHOOK_SECRET: process.env.VIBED_WEBHOOK_SECRET || randomBytes(32).toString("hex"), PARTNER_FEE_BPS: process.env.PARTNER_FEE_BPS ?? "100",
    FULL_SWEEP_SECONDS: process.env.FULL_SWEEP_SECONDS ?? "15",
  }, `${cards}/session`);
  await start("company maker", [file("apps/demo/src/main.ts")], {
    ...chain, ...vibed, CARD_SERVICE_URL: cards, BANK_KEY_FILE: keyFile("DEMO_KEY"), DEMO_FILE: join(kept, "demo.db"), ...(!real && { START_EMPTY: "1" }), // how many were made today is kept
    DEMO_TOKEN, PORT: `${at.demo}`,
    WORLDS_PER_DAY: process.env.WORLDS_PER_DAY ?? "60", WORLDS_READY: process.env.WORLDS_READY ?? "3",
  }, demo);
  rmSync(secrets, { recursive: true, force: true }); // both have read their key by now
  await start("website", ["node_modules/next/dist/bin/next", "start", "-H", process.env.HOST ?? "0.0.0.0", "-p", port], {
    SOLANA_RPC_URL: chain.SOLANA_RPC_URL, NENOS_MINT: chain.USDC_MINT, SOLANA_CLUSTER: "devnet", CARD_SERVICE_URL: cards, DEMO_URL: demo, DEMO_TOKEN,
    NENOS_WEB_DB: join(data, "web.db"), TRUSTED_PROXIES: process.env.TRUSTED_PROXIES ?? "1", ...(real && { VIBED_SANDBOX: "1" }),
  }, `http://127.0.0.1:${port}/`, file("apps/web"));
} catch (e) {
  console.error((e as Error).message);
  end(1);
}
