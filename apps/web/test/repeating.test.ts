import assert from "node:assert/strict";
import { test } from "node:test";
import { repeating } from "../lib/repeating.ts";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const paid = (daysAgo: number, description: string, amountUsd = "-20.00", status = "success") =>
  ({ id: `${daysAgo}`, date: new Date(NOW - daysAgo * 86_400_000).toISOString(), description, amountUsd, status, declineReason: null });
const found = (...rows: ReturnType<typeof paid>[]) => repeating(rows, NOW).map((r) => [r.shop, r.often]);

test("the same shop about every month or week counts from the second payment", () => {
  assert.deepEqual(found(paid(3, "ACME GYM 88121"), paid(34, "ACME GYM 77310")), [["ACME GYM 88121", "monthly"]]);
  assert.deepEqual(found(paid(2, "Veg Box"), paid(9, "Veg Box"), paid(16, "Veg Box")), [["Veg Box", "weekly"]]);
  assert.deepEqual(found(paid(3, "Acme Gym")), [], "once");
  assert.deepEqual(found(paid(3, "Acme Gym"), paid(15, "Acme Gym")), [], "twelve days apart");
  assert.deepEqual(found(paid(100, "Acme Gym"), paid(130, "Acme Gym")), [], "it ended long ago");
});

test("other purchases at the same shop neither hide a subscription nor look like one", () => {
  assert.deepEqual(found(paid(1, "Shop", "-83.10"), paid(4, "Shop", "-8.99"), paid(11, "Shop", "-31.00"), paid(34, "Shop", "-8.99")), [["Shop", "monthly"]]);
  assert.deepEqual(found(paid(1, "Uber Trip", "-18.70"), paid(8, "Uber Trip", "-7.20")), []);
  assert.deepEqual(found(...[0, 1, 2, 3, 4, 7, 8].map((d) => paid(d, "Coffee", "-3.50"))), []);
});

test("a known service counts from the first payment, by whole words", () => {
  assert.deepEqual(found(paid(3, "ZOOM.US 888-799")), [["ZOOM.US 888-799", null]]);
  assert.deepEqual(found(paid(3, "Zoomania Toys"), paid(4, "Slackline Park")), []);
});

test("declined payments and refunds do not count", () => {
  assert.deepEqual(found(paid(3, "LinkedIn Premium", "-39.99", "declined"), paid(4, "Figma", "15.00")), []);
  assert.deepEqual(found(paid(3, "Acme Gym"), paid(33, "Acme Gym", "-20.00", "declined")), []);
});

test("the last amount is shown, and the newest comes first", () => {
  const rows = repeating([paid(33, "Zoom", "-15.99"), paid(3, "Zoom", "-16.99"), paid(1, "Figma", "-45.00")], NOW);
  assert.deepEqual(rows.map((r) => [r.shop, r.amount]), [["Figma", 45_000_000n], ["Zoom", 16_990_000n]]);
});
