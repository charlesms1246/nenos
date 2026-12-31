import { test } from "node:test";
import assert from "node:assert/strict";
import { endOf, lastDayOf } from "../lib/last-day.ts";

test("a last day counts in full and comes back as it was typed", () => {
  assert.equal(endOf("2027-02-28"), Date.UTC(2027, 2, 1) / 1000);
  assert.equal(endOf(""), 0);
  for (const day of ["2027-02-28", "2028-02-29", "2027-12-31"]) assert.equal(lastDayOf(endOf(day) * 1000), day);
  assert.equal(lastDayOf(null), "");
});
