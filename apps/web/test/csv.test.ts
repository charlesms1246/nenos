import assert from "node:assert/strict";
import { test } from "node:test";
import { toCsv } from "../lib/csv.ts";
import { earlierPeople } from "../lib/past.ts";

test("shop names cannot become formulas or break the columns, and amounts stay numbers", () => {
  const row = { id: "1", date: "2026-12-31T10:00:00Z", amountUsd: "-12.50", status: "success", declineReason: null };
  const text = toCsv([{ rows: [{ ...row, description: '=HYPERLINK("x"),1' }, { ...row, description: "Two\nlines" }], who: { id: "A-0001.1", title: "@lead", person: "Ann", card: "1234" } }]);
  assert.match(text, /"'=HYPERLINK\(""x""\),1",-12\.50,/);
  assert.match(text, /"Two\nlines"/);
  assert.match(text, /"'@lead"/);
  const kept = toCsv([{ rows: [{ ...row, description: "Shop" }], kept: new Map([["1", { note: "=1+1", category: "Travel", receipt: "wallet" }]]), who: { id: "A-0001.1", title: "Lead", person: "Ann", card: "1234" } }]);
  assert.match(kept, /"1234","Travel","'=1\+1","yes"\r\n$/);
});

test("earlier people are everyone before the present one, or everyone when the seat is empty", () => {
  const seat = { id: 2, holder: "w", holderSeq: 3, badge: "NWND-0002.3" };
  assert.deepEqual(earlierPeople(seat, new Map([["2.1", "Sam"]])), [
    { seq: 2, name: "Name not known", badge: "NWND-0002.2" }, { seq: 1, name: "Sam", badge: "NWND-0002.1" },
  ]);
  assert.equal(earlierPeople({ ...seat, holder: null }, new Map()).length, 3);
  assert.equal(earlierPeople({ ...seat, holder: null, holderSeq: 0 }, new Map()).length, 0);
  assert.equal(earlierPeople({ ...seat, holderSeq: 1 }, new Map()).length, 0);
});
