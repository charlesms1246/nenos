import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NENOS_WEB_DB = ":memory:";
const db = await import("../lib/db.ts");
const check = await import("../lib/check.ts");
const row = { id: "a", org: "one", seat: 1, seq: 1, needs_approval: 1, on_card: "50", total: "52", card_type: null, phone: "+14155550123", created_at: Date.now() };

test("a request id cannot be taken over by another company, seat, person or amount", () => {
  assert.ok(db.saveRequest(row));
  assert.ok(db.saveRequest({ ...row, total: "53" }), "a retry may bring a new price");
  for (const other of [{ org: "two" }, { seat: 2 }, { seq: 2 }, { on_card: "500" }, { card_type: "online" as const }]) assert.equal(db.saveRequest({ ...row, ...other, phone: null }), false);
  assert.deepEqual({ ...db.getRequest("a") }, { ...row, total: "53", declined_by: null, signed_by: null, signed_at: null });
});

test("what someone signed is listed for them for an hour, newest first, and the first signer counts", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const id of ["s1", "s2"]) {
    db.saveRequest({ ...row, id, org: "signed" });
    db.requestSigned(id, "maya");
    t.mock.timers.tick(1000);
  }
  db.requestSigned("s1", "priya");
  assert.deepEqual(db.getSigned("signed", "maya").map((r) => r.id), ["s2", "s1"]);
  assert.deepEqual([db.getSigned("signed", "priya"), db.getSigned("other", "maya"), db.getWaiting("signed")], [[], [], []]);
  t.mock.timers.tick(3_600_000);
  assert.deepEqual(db.getSigned("signed", "maya"), []);
});

test("a declined request cannot come back, and its phone number is gone", () => {
  db.saveRequest({ ...row, id: "b" });
  db.requestDeclined("b", "Priya");
  assert.equal(db.saveRequest({ ...row, id: "b" }), false);
  assert.equal(db.getRequest("b")!.phone, null);
  assert.ok(!db.getWaiting("one").some((r) => r.id === "b"));
});

test("names lose the characters that could make them look like another name", () => {
  assert.equal(db.cleanName("  Ma\u202Eya\u200B \n Lind\u0000qvist "), "Maya Lindqvist");
  assert.equal(db.cleanName("\u200F"), "");
  assert.equal(db.cleanName("José Ångström"), "José Ångström");
});

test("an ID check takes one answer, only while it is open, and its links cannot be changed", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const answer = { org: "one", seat: 1, seq: 1, wallet: "w", holds: 1 };
  const view = check.startCheck(), { id } = check.checkToView(view)!;
  const { key, ends } = check.checkToSign(id)!;
  assert.ok(db.saveAnswer(key, ends, answer));
  assert.equal(db.saveAnswer(key, ends, { ...answer, seat: 2 }), false);
  assert.deepEqual({ ...check.checkToView(view)!.answer }, answer);
  assert.ok(check.checkToSign(id)!.used);
  assert.equal(check.checkToView(id), null, "the person's link does not open the result");
  assert.equal(check.checkToSign(view), null);
  const later = Buffer.from(id, "base64url");
  later[21]++;
  assert.equal(check.checkToSign(later.toString("base64url")), null, "the end time is sealed");
  for (let i = 0; i < 30; i++) db.saveAnswer(`other${i}`, ends, answer);
  assert.equal(db.saveAnswer("one more", ends, answer), false, "one wallet cannot fill the table");
  assert.ok(db.saveAnswer("one more", ends, { ...answer, wallet: "x" }));
  t.mock.timers.tick(db.CHECK_LASTS + 1);
  assert.equal(check.checkToSign(id), null);
  assert.equal(check.checkToView(view), null);
});

test("names of unsigned companies are few for each wallet and only their maker can use them", () => {
  const names = { name: "Acme", code: "ACME", title: "Top", person: "Ann", holder: "h" };
  for (let i = 0; i < 8; i++) db.saveDraft(`org${i}`, "maker", names);
  db.useDraft("org0", "maker"); // pushed out by newer ones
  db.useDraft("org7", "someone else");
  assert.equal(db.getNames("org0").company, undefined);
  assert.equal(db.getNames("org7").company, undefined);
  db.useDraft("org7", "maker");
  assert.equal(db.getNames("org7").company!.name, "Acme");
});

test("a company that seats someone many times cannot hide their real seat from the ID check", () => {
  const seats = [...Array.from({ length: 300 }, (_, id) => ({ org: "spam", id })), { org: "real", id: 1 }];
  assert.ok(check.toList(seats).some((s) => s.org === "real"));
  assert.deepEqual(check.toList(seats, "real"), [{ org: "real", id: 1 }]);
  assert.deepEqual(check.toList(seats, "none"), []);
});

test("one company cannot fill the disk with receipts, and deleting one gives the room back", () => {
  const MB = 1024 * 1024, add = (id: string, org = "one") => db.reserveReceipt({ id, org, card: "c", purchase: id, added_by: "w", type: "pdf", size: 5 * MB });
  for (let i = 0; i < 100; i++) assert.equal(add(`r${i}`), true);
  assert.equal(add("more"), "full");
  assert.equal(add("other", "two"), true);
  db.dropReceipt("r0");
  assert.equal(add("more"), true);
});
