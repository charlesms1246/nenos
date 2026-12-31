import assert from "node:assert/strict";
import { test } from "node:test";
import { addressFrom, giveBack, mayTake } from "../lib/visits.ts";

test("one visitor gets three companies a day, and others are not affected", () => {
  const day = 86_400_000;
  assert.deepEqual([1, 2, 3, 4].map((t) => mayTake("192.0.2.1", t)), [true, true, true, false]);
  assert.ok(mayTake("192.0.2.2", 5));
  giveBack("192.0.2.1");
  assert.deepEqual([mayTake("192.0.2.1", 3), mayTake("192.0.2.1", 4)], [true, false], "one that was not handed over does not count");
  assert.ok(mayTake("192.0.2.1", day + 2));
  assert.deepEqual([1, 2, 3, 4].map((n) => mayTake(`2001:db8:1:2::${n}`, n)), [true, true, true, false], "one home has many IPv6 addresses");
  assert.equal(mayTake("2001:0DB8:1:00ff:0:0:0:9", 5), false, "the same /56, written in full");
  assert.ok(mayTake("2001:db8:1:103::1", 5));
  const office = Array.from({ length: 256 }, (_, n) => mayTake(`2001:db8:7:${(n * 256).toString(16)}::1`, 5)).filter(Boolean);
  assert.equal(office.length, 12, "a /48 gets four times as many");
});

test("a visitor cannot make up an address", () => {
  assert.equal(addressFrom("6.6.6.6, 192.0.2.1", 1), "192.0.2.1");
  assert.equal(addressFrom("6.6.6.6, 192.0.2.1, 10.0.0.1", 2), "192.0.2.1");
  assert.equal(addressFrom("192.0.2.1", 1), "192.0.2.1");
  assert.equal(addressFrom("192.0.2.1", 2), "unknown", "fewer than expected: everyone shares one limit");
  assert.equal(addressFrom(null, 1), "unknown");
});
