import { test } from "node:test";
import assert from "node:assert/strict";
import { endOf, endsSoon, lastDayOf } from "../lib/last-day.ts";

test("a last day counts in full and comes back as it was typed", () => {
  assert.equal(endOf("2027-02-28"), Date.UTC(2027, 2, 1) / 1000);
  assert.equal(endOf(""), 0);
  for (const day of ["2027-02-28", "2028-02-29", "2027-12-31"]) assert.equal(lastDayOf(endOf(day) * 1000), day);
  assert.equal(lastDayOf(null), "");
});

test("a last day is soon when it is today or tomorrow, in UTC", () => {
  for (const now of ["2027-03-10T00:00:00Z", "2027-03-10T23:59:59Z"]) {
    assert.deepEqual(["2027-03-10", "2027-03-11", "2027-03-12"].map((day) => endsSoon(endOf(day) * 1000, Date.parse(now))), [true, true, false]);
  }
  assert.equal(endsSoon(null), false);
});
