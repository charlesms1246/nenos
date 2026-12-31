import assert from "node:assert/strict";
import { test } from "node:test";
import { toCsv } from "../lib/csv.ts";

test("shop names cannot become formulas or break the columns, and amounts stay numbers", () => {
  const row = { id: "1", date: "2026-12-31T10:00:00Z", amountUsd: "-12.50", status: "success", declineReason: null };
  const text = toCsv([{ ...row, description: '=HYPERLINK("x"),1' }, { ...row, description: "Two\nlines" }], { id: "A-0001.1", title: "@lead", person: "Ann", card: "1234" });
  assert.match(text, /"'=HYPERLINK\(""x""\),1",-12\.50,/);
  assert.match(text, /"Two\nlines"/);
  assert.match(text, /"'@lead"/);
});
