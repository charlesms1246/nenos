import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createDemo, Pool } from "../src/pool.ts";
import type { World } from "../src/world.ts";

const maker = () => {
  let n = 0;
  return { count: () => n, make: async () => ({ org: `org${++n}` }) as World };
};

test("each visitor gets a different company, and the pool fills again", async () => {
  const m = maker();
  const pool = new Pool({ file: ":memory:", make: m.make, ready: 2 });
  assert.equal(pool.take(), null);
  await Promise.all([pool.fill(), pool.fill()]);
  assert.equal(m.count(), 2);
  assert.deepEqual([pool.take()!.org, pool.take()!.org, pool.take()], ["org1", "org2", null]);
  await pool.fill();
  assert.equal(pool.take()!.org, "org3");
});

test("the daily limit holds, also for companies that failed", async () => {
  let now = Date.parse("2027-01-10T12:00:00Z");
  let tries = 0;
  const pool = new Pool({ file: ":memory:", ready: 1, perDay: 2, now: () => now, make: async () => { tries++; throw new Error("no"); } });
  await assert.rejects(pool.fill());
  await pool.fill();
  assert.equal(tries, 1, "it tried again at once");
  now += 121_000;
  await assert.rejects(pool.fill());
  now += 3_600_001;
  await pool.fill();
  assert.equal(tries, 2, "over the daily limit");
  now += 86_400_001;
  await assert.rejects(pool.fill());
  assert.equal(tries, 3);
});

test("a company from last month is not handed out", async () => {
  let now = Date.parse("2027-01-31T23:59:00Z");
  const m = maker();
  const pool = new Pool({ file: ":memory:", make: m.make, ready: 1, now: () => now });
  await pool.fill();
  now += 120_000;
  assert.equal(pool.take(), null);
  await pool.fill();
  assert.equal(pool.take()!.org, "org2");
});

test("a visitor has the Solana node to themselves for a while, unless no company is left", async () => {
  let now = Date.parse("2027-01-10T12:00:00Z");
  const m = maker();
  const pool = new Pool({ file: ":memory:", make: m.make, ready: 2, now: () => now });
  await pool.fill();
  pool.take();
  await pool.fill();
  assert.equal(m.count(), 2, "it made one next to a visitor");
  now += 180_000;
  await pool.fill();
  assert.equal(m.count(), 3);
  pool.take();
  pool.take();
  await pool.fill();
  assert.equal(m.count(), 5, "the next visitor would get none");
});

test("only the web server may take one", async () => {
  const pool = new Pool({ file: ":memory:", make: maker().make, ready: 1, perDay: 1 });
  await pool.fill();
  const demo = createDemo(pool, "secret", () => {});
  await new Promise<void>((done) => demo.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(demo.address() as AddressInfo).port}/worlds/take`;
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
  const headers = { authorization: "Bearer secret" };
  assert.equal((await fetch(url, { headers })).status, 404);
  assert.equal((await (await fetch(url, { method: "POST", headers })).json()).org, "org1");
  await pool.fill();
  assert.equal((await fetch(url, { method: "POST", headers })).status, 429, "used up for today");
  demo.close();
  demo.closeAllConnections();
});
