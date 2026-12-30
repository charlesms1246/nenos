import assert from "node:assert/strict";
import { test } from "node:test";
import { Store, type LoadRequest } from "../src/store.ts";

const request = (over: Partial<LoadRequest> = {}): LoadRequest => ({
  id: "r1", org: "o", seat: 3, holder: "alice", holderSeq: 1, signerSeat: 3, kind: "topup", cardType: "standard",
  onCard: 100_000_000n, total: 9_007_199_254_740_993n, paymentId: "p1", payAddress: "a1", cardId: "c1",
  state: "quoted", tx: null, lastValidHeight: null, signature: null, createdAt: 1, recordClosed: false, ...over,
});

test("a request survives a round trip with exact amounts", () => {
  const s = new Store(":memory:");
  s.addRequest(request());
  assert.deepEqual({ ...s.request("r1") }, request());
  assert.equal(s.requestByAddress("a1")?.id, "r1");
});

test("one Vibed payment can belong to one request only", () => {
  const s = new Store(":memory:");
  s.addRequest(request());
  assert.throws(() => s.addRequest(request({ id: "r2", payAddress: "a2" })), /UNIQUE/);
  assert.throws(() => s.addRequest(request({ id: "r2", paymentId: "p2" })), /UNIQUE/);
});

test("only one caller can move a request out of a state", () => {
  const s = new Store(":memory:");
  s.addRequest(request());
  assert.equal(s.move("r1", "quoted", "sent", { signature: "sig" }), true);
  assert.equal(s.move("r1", "quoted", "sent", { signature: "other" }), false);
  assert.equal(s.request("r1")?.signature, "sig");
});

test("a debt is recorded once and stays until it is cleared", () => {
  const s = new Store(":memory:");
  s.addRequest(request({ state: "landed" }));
  assert.equal(s.owe("r1", "landed", 104_000_000n, "failed", 1), true);
  assert.equal(s.owe("r1", "landed", 104_000_000n, "failed", 1), false);
  assert.deepEqual(s.owed("o").map((d) => d.amount), [104_000_000n]);
  assert.deepEqual(s.owed("elsewhere"), []);
  assert.equal(s.clearDebt("r1", 5), true);
  assert.equal(s.clearDebt("r1", 5), false);
  assert.deepEqual(s.owed(), []);
});

test("starting a removal marks every card of that person, in any seat", () => {
  const s = new Store(":memory:");
  const card = { org: "o", holderSeq: 1, type: "online" as const, frozenBy: null, left: false };
  s.addCard({ ...card, id: "c1", seat: 3, holder: "alice" });
  s.addCard({ ...card, id: "c2", seat: 9, holder: "alice" });
  s.addCard({ ...card, id: "c3", seat: 4, holder: "bob" });
  s.startRemoval("o", 3, 1, "alice");
  assert.deepEqual(s.cards({ org: "o" }).map((c) => c.left), [true, true, false]);
  assert.equal(s.removing("o", 3, 1), true);
  assert.equal(s.removing("o", 3, 2), false);
});

test("an event id counts once", () => {
  const s = new Store(":memory:");
  assert.equal(s.firstSight("e", 1), true);
  assert.equal(s.firstSight("e", 2), false);
});
