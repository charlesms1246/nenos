import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "nenos-old-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("an older database keeps its requests and test people, and goes on", async () => {
  const file = join(dir, "web.db"), old = new DatabaseSync(file);
  old.exec(`create table request (
    id text primary key, org text not null, seat integer not null, seq integer not null, needs_approval integer not null,
    on_card text not null, total text not null, card_type text, phone text, created_at integer not null, declined_by text
  ) strict`);
  old.prepare("insert into request values ('a', 'one', 2, 1, 1, '50', '52', null, null, ?, null)").run(Date.now());
  old.exec("create table made_up (wallet text primary key) strict; insert into made_up values ('sam')");
  old.close();
  process.env.NENOS_WEB_DB = file;
  const db = await import("../lib/db.ts");
  assert.deepEqual(db.getWaiting("one").map((r) => [r.id, r.signed_by]), [["a", null]]);
  db.requestSigned("a", "maya");
  assert.deepEqual(db.getSigned("one", "maya").map((r) => r.id), ["a"]);
  assert.ok(db.saveRequest({ id: "b", org: "one", seat: 2, seq: 1, needs_approval: 1, on_card: "5", total: "6", card_type: null, phone: null, created_at: Date.now() }));
  assert.ok(db.isDemoWallet("sam"));
  db.saveDemo({ org: "two", manager: "Maya", next: "Leo", loaded: "0" }, [{ address: "leo", name: "Leo" }]);
  assert.equal(db.getMadeUp("leo")!.org, "two");
});
