import assert from "node:assert/strict";
import { test } from "node:test";
import { share } from "../lib/share.ts";

test("one read is shared for a moment, never after a change or a failure", async () => {
  let time = 0, reads = 0, fail = false;
  const s = share(async () => { const n = ++reads; await null; if (fail) throw new Error("busy"); return n; }, 1000, () => time);
  assert.deepEqual(await Promise.all([s.get("a"), s.get("a"), s.get("b")]), [1, 1, 2]);
  time = 999;
  assert.equal(await s.get("a"), 1);
  time = 1000;
  assert.equal(await s.get("a"), 3);
  s.forget("a");
  assert.equal(await s.get("a"), 4);
  const before = (s.forget("a"), s.get("a")); // still running when the change comes
  s.forget("a");
  assert.notEqual(await s.get("a"), await before);
  s.forget("a");
  fail = true;
  await assert.rejects(s.get("a"));
  fail = false;
  await s.get("a");
});
