import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NENOS_WEB_DB = ":memory:";
const db = await import("../lib/db.ts");
const { noteEnded } = await import("../lib/ended.ts");
const END = 1_800_000_000;
const seat = (id: number, holderSeq: number, over: boolean) => ({ id, holderSeq, holder: over ? null : `w${id}`, ended: over ? { wallet: `w${id}`, name: `Person ${id}`, until: BigInt(END) } : null }) as any;
const at = (seconds: number) => async () => (END + seconds) * 1000;
const open = (org: string) => db.getOpenRemovals(org).map((r) => [r.seat, r.seq, r.name, r.ended]);

test("a review opens once Solana is past the end for certain, once only, and not again after it is finished", async () => {
  const seats = [seat(0, 1, false), seat(1, 1, true)];
  for (const time of [at(0), at(119), async () => NaN]) await noteEnded({ org: "a", seats }, time);
  assert.deepEqual(open("a"), []);
  await noteEnded({ org: "a", seats }, at(120));
  await noteEnded({ org: "a", seats }, at(500));
  assert.deepEqual(open("a"), [[1, 1, "Person 1", 1]]);
  db.finishRemoval("a", 1, 1);
  await noteEnded({ org: "a", seats }, at(900));
  assert.deepEqual(open("a"), []);
});

test("filling the seat before that does not lose the review, and more time takes the doubt away", async () => {
  await noteEnded({ org: "b", seats: [seat(0, 1, true), seat(1, 3, true)] }, at(1));
  // Seat 0 got more time after all. In seat 1 sits someone new.
  await noteEnded({ org: "b", seats: [seat(0, 1, false), seat(1, 4, false)] }, () => assert.fail("not needed"));
  assert.deepEqual(open("b"), [[1, 3, "Person 1", 1]]);
  assert.deepEqual(db.getEnded("b"), []);
  // Emptied, with nobody new in it.
  await noteEnded({ org: "b", seats: [seat(0, 1, true)] }, at(1));
  await noteEnded({ org: "b", seats: [{ ...seat(0, 1, false), holder: null }] }, () => assert.fail("not needed"));
  assert.deepEqual(open("b").map(([id]) => id).sort(), [0, 1]);
});

test("a removal that someone started stays a removal", async () => {
  db.saveRemoval({ org: "c", seat: 0, seq: 1, wallet: "w0", name: "Ann" });
  await noteEnded({ org: "c", seats: [seat(0, 1, true)] }, at(500));
  assert.deepEqual(open("c"), [[0, 1, "Ann", 0]]);
});
