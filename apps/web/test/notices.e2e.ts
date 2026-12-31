// Browser notices from the button to the push service, which is a made-up one on this computer. Google, Apple and Mozilla are not called.
// Run `pnpm build` first. CHROMIUM names a Chromium-based browser. Ports are moved by 1600.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Page } from "playwright-core";
import { startSite, type Site } from "./site.ts";

let on: Site;
const calls: { who: string; body: string; headers: Record<string, unknown> }[] = [];
const gone = new Set<string>();
const push = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const who = req.url!.slice(1);
  calls.push({ who, body, headers: req.headers });
  res.writeHead(gone.has(who) ? 410 : 201).end();
});
before(async () => {
  await new Promise<void>((done) => push.listen(0, "127.0.0.1", done));
  // The site calls a push service. In this test that call ends at the server above, and there is no pause between two notices.
  const turn = `globalThis.nenosNotices = { soon: true, woken: { get() {}, set() {} } }; import https from "node:https"; import http from "node:http";
    https.request = (address, { method, headers, signal }, done) => http.request("http://127.0.0.1:${(push.address() as AddressInfo).port}" + new URL(address).pathname, { method, headers, signal }, done);`;
  on = await startSite(1600, { env: { PUSH_KEY: randomBytes(32).toString("base64url"), PUSH_CONTACT: "https://nenos.example", NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(turn)}` } });
}, { timeout: 170_000 });
after(async () => { push.close(); await on?.stop(); });

const heard = (who: string) => calls.filter((c) => c.who === who).length;
const until = async (what: () => boolean, seconds: number) => { for (let i = 0; i < seconds * 4 && !what(); i++) await new Promise((done) => setTimeout(done, 250)); assert.ok(what(), JSON.stringify(calls.map((c) => c.who))); };
/** The browser's own part of signing up needs Google, and one without a window refuses every notice, so both are played here. */
async function prepare(page: Page, name: string) {
  await page.addInitScript((address) => {
    (window as any).asked = 0;
    Notification.requestPermission = async () => { (window as any).asked++; localStorage.setItem("allowed", "1"); return "granted"; };
    Object.defineProperty(Notification, "permission", { get: () => (localStorage.getItem("allowed") ? "granted" : "default") });
    PushManager.prototype.subscribe = async () => { localStorage.setItem("push", address); return { endpoint: address } as any; };
    PushManager.prototype.getSubscription = async () => (localStorage.getItem("push") ? { unsubscribe: async () => (localStorage.removeItem("push"), true) } as any : null);
  }, `https://fcm.googleapis.com/${name}`);
}
async function askFor(page: Page, amount: string) {
  await page.goto(`${on.site}/${on.north.org}/card`);
  await page.getByLabel("Amount to put on the card").fill(amount);
  await page.getByRole("button", { name: "See the full price" }).click();
}
const turnOn = async (page: Page, path: string) => {
  await page.goto(`${on.site}/${on.north.org}${path}`);
  await page.getByRole("button", { name: "Turn notices on" }).click();
  await page.getByRole("button", { name: "Turn notices off" }).waitFor();
};

test("a notice comes when a request waits or a load arrives or is declined, only to that person, and ends with the button, the sign-out or the seat", { timeout: 280_000 }, async () => {
  const [sam, maya, priya] = await Promise.all(["Sam", "Maya", "Priya"].map(on.openAs));
  await Promise.all([prepare(sam, "sam"), prepare(maya, "maya"), prepare(priya, "priya")]);
  await maya.goto(`${on.site}/${on.north.org}/approvals`);
  await maya.getByRole("button", { name: "Turn notices on" }).waitFor();
  assert.equal(await maya.evaluate(() => (window as any).asked), 0, "asked before the click");
  await on.shoot(maya, "notices");
  await turnOn(maya, "/approvals");
  await turnOn(sam, "/card");
  await turnOn(priya, "/approvals");
  await maya.reload();
  await maya.getByRole("button", { name: "Turn notices off" }).waitFor();

  await askFor(sam, "70");
  await sam.getByText("It was sent to Maya").waitFor();
  await until(() => heard("maya") === 1, 15);
  assert.equal(calls[0].body, "");
  assert.equal(calls[0].headers["content-length"], "0");
  assert.match(String(calls[0].headers.authorization), /^vapid t=/);
  assert.ok(!/Sam|Maya|Northwind|70/.test(JSON.stringify({ ...calls[0].headers, authorization: "", host: "" })));

  await maya.goto(`${on.site}/${on.north.org}/approvals`);
  await maya.getByRole("button", { name: "Decline" }).click();
  await until(() => heard("sam") === 1, 15);
  await askFor(sam, "72");
  await sam.getByText("It was sent to Maya").waitFor();
  await until(() => heard("maya") === 2, 15);

  await askFor(sam, "20");
  await sam.getByRole("button", { name: "Sign and load" }).click();
  await until(() => heard("sam") === 2, 60);
  assert.deepEqual([heard("maya"), heard("sam"), heard("priya")], [2, 2, 0]);

  // Maya is being removed: what waited for her moves up, and nothing more comes to her.
  await priya.goto(`${on.seat(1)}/remove/1`);
  await priya.getByRole("button", { name: "Sign and stop their loads" }).click();
  await priya.getByText("Frozen", { exact: true }).waitFor();
  await until(() => heard("priya") === 1, 80);
  assert.equal(heard("maya"), 2);

  // The button ends it for Sam. A sign-out ends it for Priya.
  await sam.goto(`${on.site}/${on.north.org}/card`);
  await sam.getByRole("button", { name: "Turn notices off" }).click();
  await sam.getByRole("button", { name: "Turn notices on" }).waitFor();
  await priya.getByRole("button", { name: "Sign out" }).click();
  await priya.getByRole("heading", { name: "Sign in to your company" }).waitFor();
  await askFor(sam, "71");
  await sam.getByText("It was sent to Priya").waitFor();
  await sam.waitForTimeout(8000);
  assert.deepEqual([heard("maya"), heard("sam"), heard("priya")], [2, 2, 1]);

  // A browser that is gone is called once more and never again.
  gone.add("sam");
  await turnOn(sam, "/card");
  await askFor(sam, "10");
  await sam.getByRole("button", { name: "Sign and load" }).click();
  await until(() => heard("sam") === 3, 60);
  await sam.goto(`${on.site}/${on.north.org}/card`);
  await sam.getByRole("button", { name: "Turn notices on" }).waitFor();
  assert.deepEqual(on.blocked, []);
});

test("a browser that cannot do it is offered nothing", { timeout: 60_000 }, async () => {
  const phone = await on.openAs("Tomasz");
  await phone.goto(`${on.site}/${on.north.org}/card`);
  await phone.getByRole("button", { name: "Turn notices on" }).waitFor();
  await phone.addInitScript(() => { delete (window as any).PushManager; });
  await phone.reload();
  await phone.getByRole("heading", { name: "Card activity" }).waitFor();
  await phone.waitForTimeout(500);
  assert.equal(await phone.getByRole("heading", { name: "Notices" }).count(), 0);
  assert.deepEqual(on.blocked, []);
});
