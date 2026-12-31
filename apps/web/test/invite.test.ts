import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { inviteStands } from "../lib/above.ts";

const dir = mkdtempSync(join(tmpdir(), "nenos-invite-")), file = join(dir, "web.db");
process.env.NENOS_WEB_DB = file;
const db = await import("../lib/db.ts");
after(() => rmSync(dir, { recursive: true, force: true }));

const seat = (id: number, holder: string | null, holderSeq: number) => ({ holder, holderSeq, canManage: id < 2, open: true, leaving: false, path: [2, 1, 0].slice(2 - id) });
const tree = () => [seat(0, "priya", 1), seat(1, "ines", 1), seat(2, null, 3)];
const invited = { seat: 2, seq: 3, by: "ines", by_seat: 1, by_seq: 1, ends: 1000 };
const stands = (change: (seats: ReturnType<typeof tree>) => void = () => {}, now = 999) => { const seats = tree(); change(seats); return inviteStands(seats, invited, now); };

test("an invite ends with its time, its seat and the person who made it", () => {
  assert.ok(stands());
  assert.ok(!stands(undefined, 1000));
  assert.ok(!stands((s) => { s[2].holder = "noor"; }));
  assert.ok(!stands((s) => { s[2].holderSeq = 4; }), "someone sat there since");
  assert.ok(!stands((s) => { s[2].open = false; }), "closed");
  assert.ok(!stands((s) => { s[2].path = [2, 0]; }), "moved away");
  for (const change of [{ holder: null }, { leaving: true }, { canManage: false }, { open: false }]) assert.ok(!stands((s) => { Object.assign(s[1], change); }), JSON.stringify(change));
});
test("an invite does not come back when the person who made it does", () => {
  assert.ok(!stands((s) => { s[1].holderSeq = 2; }), "placed in the same seat again");
  assert.ok(!stands((s) => { s[1].holder = null; s[0].holder = "ines"; s[0].holderSeq = 2; }), "placed in another seat above");
});

const row = (hash: string, ends = Date.now() + 60_000) => ({ hash, org: "org", seat: 2, seq: 3, by: "ines", by_seat: 1, by_seq: 1, ends });
test("a new link takes the place of an unanswered one, never of an answer that still stands", () => {
  assert.ok(db.saveInvite(row("a"), null));
  assert.ok(db.saveInvite(row("b"), null));
  assert.equal(db.getInvite("a"), undefined);
  assert.ok(db.answerInvite("b", "noor", "Noor", Date.now() + 60_000));
  assert.ok(!db.answerInvite("b", "thief", "Noor", Date.now() + 60_000));
  assert.ok(!db.saveInvite(row("c"), null));
  assert.ok(!db.saveInvite(row("c"), "a"), "another one had ended, not this one");
  assert.deepEqual([db.getInviteTo("org", 2)?.hash, db.getInviteTo("org", 2)?.wallet], ["b", "noor"]);
  assert.ok(db.saveInvite(row("c"), "b"));
  assert.deepEqual([db.getInviteTo("org", 2)?.hash, db.getInviteTo("org", 2)?.wallet, db.getInviteTo("org", 2)?.name], ["c", null, null]);
});
test("names and wallets of ended invites are deleted without a new invite", () => {
  db.saveInvite(row("late", Date.now() - 1), "c");
  db.answerInvite("late", "noor", "Noor", Date.now() - 1);
  // Opening the database runs what also runs each hour.
  const kept = globalThis as { nenosDb?: DatabaseSync };
  kept.nenosDb!.close();
  delete kept.nenosDb;
  assert.equal(db.getInvite("late"), undefined);
});
