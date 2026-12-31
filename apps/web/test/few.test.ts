import assert from "node:assert/strict";
import { test } from "node:test";
import { fewAtOnce } from "../lib/few.ts";

test("five at a time, in order, and one failure fails all", async () => {
  let now = 0, most = 0;
  const twice = async (n: number) => {
    most = Math.max(most, ++now);
    await new Promise((done) => setTimeout(done, 5 - (n % 5)));
    now--;
    return n * 2;
  };
  assert.deepEqual(await fewAtOnce([...Array(12).keys()], twice), [...Array(12).keys()].map((n) => n * 2));
  assert.equal(most, 5);
  await assert.rejects(fewAtOnce([1, 2], async (n) => { if (n === 2) throw new Error("no balance"); }), /no balance/);
});
