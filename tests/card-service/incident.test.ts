// The break-in tool against awkward moments. Each test states what must hold; a failing one is an open finding.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Cards } from "../../apps/card-service/src/cards.ts";
import { Store } from "../../apps/card-service/src/store.ts";
import { freezeAll } from "../../apps/card-service/src/incident.ts";
import { company, tap } from "../../apps/card-service/test/support.ts";

test("a card that Vibed made just before the service was stopped does not work after freeze-all and a restart", async () => {
  const c = await company();
  try {
    await tap(c, "r1", "50", c.member, { newCard: { type: "online" } });
    await c.loads.sweep();
    await c.loads.sweep(); // paid
    await c.pass(60); // Vibed makes the card, and the service stops before it sees that
    const { cardId, status } = await c.vibed.payment(c.store.request("r1")!.paymentId!);
    assert.equal(status, "completed");
    assert.equal(c.store.cards({}).length, 0);

    const usable = await freezeAll(c.store, c.vibed);
    const after = c.restart();
    for (let i = 0; i < 3; i++) await after.sweep();
    assert.ok(usable.length > 0 || (await c.vibed.card(cardId!)).frozen, "the tool said that every card is frozen, and this one works");
  } finally {
    await c.fake.close();
  }
});

test("an order that has no card yet is listed until it has one", async () => {
  const c = await company();
  try {
    await tap(c, "r1", "50", c.member, { newCard: { type: "online" } });
    await c.loads.sweep();
    assert.deepEqual(await freezeAll(c.store, c.vibed), ["order r1"]);
    await c.loads.sweep();
    await c.pass(60);
    assert.deepEqual(await freezeAll(c.store, c.vibed), []);
    const after = c.restart();
    for (let i = 0; i < 3; i++) await after.sweep();
    const [card] = c.store.cards({});
    assert.equal(card!.frozenBy, "above");
    assert.equal((await c.vibed.card(card!.id)).frozen, true);
    assert.equal(c.store.request("r1")!.state, "completed");
  } finally {
    await c.fake.close();
  }
});

/** A member's working card, known to a database file that is still open, as after a stop: nothing closes it. */
async function onDisk(run: (c: Awaited<ReturnType<typeof company>>, original: Store, dir: string, card: string) => Promise<void>) {
  const c = await company();
  const dir = mkdtempSync(join(tmpdir(), "nenos-incident-"));
  try {
    const card = await c.card();
    const original = new Store(join(dir, "cards.db"));
    original.addCard(c.store.cards({ id: card })[0]!);
    await run(c, original, dir, card);
  } finally {
    await c.fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
/** The command as a person runs it. */
async function freezeCommand(vibed: string, database: string) {
  const tool = spawn(process.execPath, [new URL("../../apps/card-service/src/incident.ts", import.meta.url).pathname, "freeze-all"], {
    env: { PATH: process.env.PATH, VIBED_BASE_URL: vibed, VIBED_API_KEY: "vbd_test_loads", DATABASE_FILE: database },
  });
  let out = "";
  for (const s of [tool.stdout, tool.stderr]) s.on("data", (d) => (out += d));
  return { code: await new Promise((done) => tool.on("close", done)), out };
}

test("after freeze-all on a copy, only a service on that copy knows that a holder may not unfreeze", () => onDisk(async (c, original, dir, card) => {
  for (const end of ["", "-wal"]) copyFileSync(join(dir, `cards.db${end}`), join(dir, `copy.db${end}`));
  const copy = new Store(join(dir, "copy.db"));
  assert.deepEqual(await freezeAll(copy, c.vibed), []);
  assert.equal((await c.vibed.card(card)).frozen, true);
  const unfreeze = (store: Store) => new Cards({ store, vibed: c.vibed, chain: c.chain, loads: c.restart({ store }) }).setFrozen(c.org, 2, c.member.address, false);

  await assert.rejects(unfreeze(copy), /Someone above you froze this card/);
  assert.equal((await c.vibed.card(card)).frozen, true);
  // Not wanted, but so: this is why the service must start from the copy.
  await unfreeze(original);
  assert.equal((await c.vibed.card(card)).frozen, false);
}));

test("freeze-all does not call it a success when the copy of the database lacks its newest part", () => onDisk(async (c, _original, dir, card) => {
  copyFileSync(join(dir, "cards.db"), join(dir, "copy.db")); // without cards.db-wal
  const { code, out } = await freezeCommand(c.fake.url, join(dir, "copy.db"));
  assert.ok(code !== 0 || (await c.vibed.card(card)).frozen, `it said "${out.trim().split("\n").at(-1)}", and the card works`);
}));

test("another program's database is refused and left as it was", () => onDisk(async (c, _original, dir) => {
  const file = join(dir, "other.db");
  const other = new DatabaseSync(file);
  other.exec("create table theirs (x)");
  assert.notEqual((await freezeCommand(c.fake.url, file)).code, 0);
  assert.deepEqual(other.prepare("select name from sqlite_master").all().map((r) => r.name), ["theirs"]);
  other.close();
}));

test("freeze-all does not call it a success when there is no database at that place", () => onDisk(async (c, _original, dir, card) => {
  const { code, out } = await freezeCommand(c.fake.url, join(dir, "card.db")); // a slip of the pen
  assert.ok(code !== 0 || (await c.vibed.card(card)).frozen, `it said "${out.trim().split("\n").at(-1)}", and the card works`);
}));
