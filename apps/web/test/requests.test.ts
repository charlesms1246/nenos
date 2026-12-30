import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NENOS_WEB_DB = ":memory:";
const db = await import("../lib/db.ts");
const row = { id: "a", org: "one", seat: 1, seq: 1, needs_approval: 1, on_card: "50", total: "52", card_type: null, phone: "+14155550123", created_at: Date.now() };

test("a request id cannot be taken over by another company, seat, person or amount", () => {
  assert.ok(db.saveRequest(row));
  assert.ok(db.saveRequest({ ...row, total: "53" }), "a retry may bring a new price");
  for (const other of [{ org: "two" }, { seat: 2 }, { seq: 2 }, { on_card: "500" }, { card_type: "online" as const }]) assert.equal(db.saveRequest({ ...row, ...other, phone: null }), false);
  assert.deepEqual({ ...db.getRequest("a") }, { ...row, total: "53", declined_by: null });
});

test("a declined request cannot come back, and its phone number is gone", () => {
  db.saveRequest({ ...row, id: "b" });
  db.requestDeclined("b", "Priya");
  assert.equal(db.saveRequest({ ...row, id: "b" }), false);
  assert.equal(db.getRequest("b")!.phone, null);
  assert.ok(!db.getWaiting("one").some((r) => r.id === "b"));
});
