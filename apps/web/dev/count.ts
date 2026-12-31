// Counts what each page and step asks of the Solana node, apart for the site and the card service. Run `pnpm build` first.
//   node dev/count.ts
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { startDemo } from "../test/demo-maker.ts";
import { startNorthwind } from "./northwind.ts";

const SHIFT = 1500;
const north = await startNorthwind({ shift: SHIFT, fast: true });
/** Passes requests on and counts them by name. */
async function counter(port: number) {
  const seen = new Map<string, number>();
  const server = createServer(async (req, res) => {
    const body = Buffer.concat(await req.toArray());
    const { method } = JSON.parse(body.toString());
    seen.set(method, (seen.get(method) ?? 0) + 1);
    const answer = await fetch(north.local.rpc, { method: "POST", headers: { "content-type": "application/json" }, body });
    res.writeHead(answer.status, { "content-type": "application/json" }).end(await answer.text());
  });
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${port}`, server, take: () => { const text = [...seen].map(([m, n]) => `${m} ${n}`).join(", ") || "none"; seen.clear(); return text; } };
}
const [bySite, byService] = [await counter(4060 + SHIFT), await counter(4070 + SHIFT)];
const demo = await startDemo(north.local, 1, 4050 + SHIFT);
await north.local.stopCards();
north.local.settings.SOLANA_RPC_URL = byService.url;
await north.local.startCards();
const site = `http://127.0.0.1:${3190 + SHIFT}`;
const web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", `${3190 + SHIFT}`, "-H", "127.0.0.1"], {
  cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, ...north.env, ...demo.env, SOLANA_RPC_URL: bySite.url }, stdio: ["ignore", "pipe", "inherit"],
});
await new Promise<void>((ready) => web.stdout.on("data", (d) => /Ready/.test(String(d)) && ready()));
try {
  const priya = await north.login(north.people.get("Priya")!);
  await sleep(1500);
  bySite.take(), byService.take();
  await sleep(10_000);
  console.log(`10 s without visitors\n  site     ${bySite.take()}\n  service  ${byService.take()}`);
  for (const [name, path] of [["company", ""], ["seat", "/seats/2"], ["my card", "/card"], ["approvals", "/approvals"], ["removal", "/seats/2/remove/1"], ["trial step", null]] as const) {
    await sleep(3000); // let anything shared run out
    bySite.take(), byService.take();
    const began = Date.now();
    await (await fetch(path === null ? `${site}/demo/step?org=${north.org}` : `${site}/${north.org}${path}`, { headers: { cookie: `nenos=${priya}` } })).text();
    console.log(`${name}, ${Date.now() - began} ms\n  site     ${bySite.take()}\n  service  ${byService.take()}`);
  }
} finally {
  web.kill();
  for (const { server } of [bySite, byService]) server.close();
  demo.stop();
  await north.stop();
}
