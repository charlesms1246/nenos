import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { registerHooks } from "node:module";
import { beforeEach, mock, test } from "node:test";

// The chain, the card service, the clock and the push services are made up here. The rest is the real thing.
const g = globalThis as any;
g.company = async () => g.now;
const instead: Record<string, string> = {
  "server-only": "",
  "./company.ts": "export const getCompany = () => globalThis.company();",
  "./viewer.ts": "export const waitsFor = (c) => c.approver;",
};
registerHooks({ resolve: (name, from, next) => (name in instead && (name === "server-only" || from.parentURL?.endsWith("/lib/notices.ts")) ? { url: `data:text/javascript,${encodeURIComponent(instead[name])}`, shortCircuit: true } : next(name, from)) });
process.env.NENOS_WEB_DB = ":memory:";
delete process.env.DEMO_URL;
const errors = mock.method(console, "error", () => {});
const db = await import("../lib/db.ts");
const notices: string = "../lib/notices.ts"; // the type check for tests cannot follow it to the pages
const { lookSoon, pushKey, tellWhenOver, watchNotices } = await import(notices);

let answer = 201, calls: string[] = [], states: Record<string, string> = {}, count = 0;
mock.method(https, "request", (address: string, _o: unknown, done: (a: unknown) => void) => Object.assign(new EventEmitter(), { end() { calls.push(new URL(address).pathname.slice(1)); done({ statusCode: answer, destroy() {} }); } }));
mock.method(g, "fetch", async (url: string) => Response.json({ state: states[url.split("/").at(-2)!] }));

test("a wrong or half key is said once, and a load goes on without notices", () => {
  for (const env of [{ PUSH_KEY: "wrong", PUSH_CONTACT: "https://nenos.example" }, { PUSH_KEY: randomBytes(32).toString("base64url"), PUSH_CONTACT: "" }, { PUSH_KEY: "", PUSH_CONTACT: "https://nenos.example" }]) {
    g.nenosNotices.key = undefined;
    errors.mock.resetCalls();
    Object.assign(process.env, env);
    tellWhenOver("load");
    assert.equal(pushKey(), null);
    watchNotices();
    assert.equal(errors.mock.callCount(), 1);
    assert.deepEqual(db.getOnTheWay(), []);
  }
  Object.assign(process.env, { PUSH_KEY: randomBytes(32).toString("base64url"), PUSH_CONTACT: "https://nenos.example" });
  g.nenosNotices.key = undefined;
  assert.ok(pushKey());
});

mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
let running = false;
/** Lets the timer look as often as it does in this many seconds. */
async function wait(seconds: number) {
  calls = [];
  for (let i = 0; i < seconds; i += 5) {
    mock.timers.tick(5000);
    for (let j = 0; j < 20; j++) await new Promise((done) => setImmediate(done));
  }
  return calls;
}
const ask = (state?: string) => {
  const id = `r${++count}`;
  db.saveRequest({ id, org: "o", seat: 0, seq: 1, needs_approval: Number(!state), on_card: "1", total: "1", card_type: null, phone: null, created_at: Date.now() });
  if (state) { states[id] = state; tellWhenOver(id); } else lookSoon();
  return id;
};
beforeEach(async () => {
  if (!pushKey()) return;
  if (!running) { running = true; watchNotices(); }
  answer = 201;
  g.now = { approver: "maya", seats: [{ holder: "sam", holderSeq: 1, leaving: false }] };
  await wait(400); // what an earlier test left, and its pause
  for (const who of ["maya", "sam"]) db.savePush({ id: who, wallet: who, address: `https://fcm.googleapis.com/${who}` });
});

test("many requests make one notice, and one that comes in the pause is told after it", async () => {
  for (let i = 0; i < 25; i++) ask();
  assert.deepEqual(await wait(5), ["maya"]);
  ask();
  assert.deepEqual(await wait(170), []);
  assert.deepEqual(await wait(80), ["maya"]);
  assert.deepEqual(await wait(600), []);
});

test("one that no push service took is tried again, five times at most", async () => {
  answer = 503;
  ask();
  assert.deepEqual(await wait(5), ["maya"]);
  answer = 201;
  assert.deepEqual(await wait(600), ["maya"]);
  answer = 503;
  ask();
  assert.equal((await wait(3600)).length, 5);
});

test("nobody is told later about what came while no browser was switched on", async () => {
  db.dropPush("maya");
  ask();
  assert.deepEqual(await wait(65), []);
  db.savePush({ id: "maya", wallet: "maya", address: "https://fcm.googleapis.com/maya" });
  assert.deepEqual(await wait(600), []);
});

test("a person hears of their load when it arrived, failed or was declined, and not before", async () => {
  const slow = ask("sent");
  assert.deepEqual(await wait(60), []);
  states[slow] = "completed";
  assert.deepEqual(await wait(400), ["sam"]);
  ask("returned");
  assert.deepEqual(await wait(400), ["sam"]);
  const no = ask();
  assert.deepEqual(await wait(400), ["maya"]);
  db.requestDeclined(no, "Maya");
  tellWhenOver(no);
  assert.deepEqual(await wait(400), ["sam"]);
});

test("someone who left while their notice waited gets none", async () => {
  ask(); ask("completed");
  assert.deepEqual((await wait(5)).sort(), ["maya", "sam"]);
  ask(); ask("completed");
  await wait(60);
  g.now = { approver: "priya", seats: [{ holder: "sam", holderSeq: 1, leaving: true }] };
  assert.deepEqual(await wait(600), []);
});
