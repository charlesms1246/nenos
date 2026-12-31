// The service stops at every single point where it changes something: just before the change, and just after it.
// A new process then goes on from the same database. The money must be right each time.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fromBase, toBase } from "../../apps/card-service/src/money.ts";
import { Store } from "../../apps/card-service/src/store.ts";
import { company, type Company } from "../../apps/card-service/test/support.ts";

const CHANGES = new Set([
  "createTopup", "createCard", "sandboxPay", "setFrozen", "send",
  "addRequest", "move", "addCard", "owe", "clearDebt", "closeCard", "markLeaver", "setFrozenBy", "startRemoval",
]);
class Stopped extends Error {}

/** Counts changes and stops everything at the given one. */
function breaker(at: number, when: "before" | "after") {
  const b = { count: 0, dead: false, where: "" };
  const wrap = <T extends object>(target: T): T => new Proxy(target, {
    get(t, key) {
      const v = (t as any)[key];
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        if (b.dead) throw new Stopped();
        if (!CHANGES.has(String(key))) return v.apply(t, args);
        const stop = b.count++ === at;
        if (stop) b.where = String(key);
        if (stop && when === "before") { b.dead = true; throw new Stopped(); }
        const out = v.apply(t, args);
        if (!stop) return out;
        const end = () => { b.dead = true; throw new Stopped(); };
        return out instanceof Promise ? out.then(end) : end();
      };
    },
  });
  return { b, wrap };
}

const online = { newCard: { type: "online" as const } };
const standard = { newCard: { type: "standard" as const, phone: "+14155550123" } };
const CASES = [
  { name: "a load that arrives", card: true, extra: {}, outcome: "completed", vault: "2896", state: "completed" },
  { name: "a load that fails", card: true, extra: {}, outcome: "failed", vault: "3000", state: "returned" },
  { name: "an order for an online card", card: false, extra: online, outcome: "completed", vault: "2885.05", state: "completed" },
  { name: "a standard card that never switches on", card: false, extra: standard, outcome: "not_activated", vault: "3000", state: "returned" },
];

async function life(c: Company, loads: Company["loads"], extra: object) {
  const p = await loads.prepare({ id: "r1", org: c.org, seat: 2, human: c.member.address, onCard: toBase("100"), ...extra });
  assert.equal(p.status, "sign");
  await loads.submit("r1", c.member.address, await c.sign((p as Extract<typeof p, { status: "sign" }>).tx, c.member));
}
async function sweeps(c: Company, loads: Company["loads"]) {
  for (const wait of [0, 0, 120, 0, 0, 700, 0, 0, 0]) {
    if (wait) await c.pass(wait);
    await loads.sweep();
  }
}

for (const k of CASES) {
  for (const when of ["before", "after"] as const) {
    test(`13: ${k.name}: stopped ${when} each change`, { timeout: 120_000 }, async (t) => {
      const points: string[] = [];
      for (let at = 0; ; at++) {
        const c = await company();
        try {
          if (k.card) await c.card();
          await c.fake.control("/next", { outcome: k.outcome });
          const { b, wrap } = breaker(at, when);
          const loads = c.restart({ store: wrap(c.store), chain: wrap(c.chain), vibed: wrap(c.vibed) });
          await life(c, loads, k.extra).catch(() => {});
          if (!b.dead) await sweeps(c, loads).catch((e) => { if (!(e instanceof Stopped)) throw e; });
          if (!b.where) {
            assert.equal(c.store.request("r1")!.state, k.state);
            break; // there was no such change: every point has been tried
          }
          points.push(b.where);
          // The new process. The page repeats its request only if the person was never told that it was sent.
          const again = c.restart();
          await again.sweep();
          if (["quoted", undefined].includes(c.store.request("r1")?.state)) await life(c, again, k.extra);
          await sweeps(c, again);
          const at_ = `stopped ${when} change ${at}, ${b.where}`;
          assert.equal(c.store.request("r1")!.state, k.state, at_);
          assert.equal(fromBase(await c.vault()), k.vault, at_);
          assert.equal(fromBase((await c.seat(2)).spent), fromBase(toBase("3000") - toBase(k.vault)), at_);
          const all = Object.values((await c.fake.control("/state")).payments) as { status: string }[];
          assert.equal(all.filter((p) => p.status !== "waiting").length, 1, at_);
          assert.deepEqual(c.store.owed(), [], at_);
          assert.equal(c.store.cards({ seat: 2 }).filter((x) => !x.left).length, k.outcome === "not_activated" ? 0 : 1, at_);
        } finally {
          await c.fake.close();
        }
      }
      assert.ok(points.length >= 6, points.join());
      t.diagnostic(points.join(", "));
    });
  }
}

test("14: a real copy of the database from before the load was sent: taken up again, never paid twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nenos-restore-"));
  const c = await company();
  try {
    const store = new Store(join(dir, "cards.db"));
    store.addCard({ id: await c.card(), org: c.org, seat: 2, holderSeq: 1, holder: c.member.address, type: "standard", frozenBy: null, left: false });
    const loads = c.restart({ store });
    const p = await loads.prepare({ id: "r1", org: c.org, seat: 2, human: c.member.address, onCard: toBase("100") });
    const reader = new DatabaseSync(join(dir, "cards.db"));
    reader.exec(`vacuum into '${join(dir, "backup.db")}'`);
    reader.close();
    await loads.submit("r1", c.member.address, await c.sign((p as any).tx, c.member));
    await sweeps(c, loads);
    assert.equal(store.request("r1")!.state, "completed");
    store.close();

    const old = new Store(join(dir, "backup.db"));
    assert.equal(old.request("r1")!.state, "quoted");
    // The chain in these tests finds records through the first store, which never saw this one.
    const address = old.request("r1")!.payAddress as never;
    const records = async () => [await c.record(address)].filter((r) => r !== null);
    const after = c.restart({ store: old, chain: { ...c.chain, records } });
    await sweeps(c, after);
    assert.equal(old.request("r1")!.state, "completed");
    assert.equal(fromBase(await c.vault()), "2896");
    assert.equal(await c.created(), 1);
    old.close();
  } finally {
    await c.fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
