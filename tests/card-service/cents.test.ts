// What Vibed's rounding does to our prices, and what a full sandbox does to a load. Each test states what must hold; a failing one is an open finding.
import assert from "node:assert/strict";
import { test } from "node:test";
import { company, tap } from "../../apps/card-service/test/support.ts";
import { fromBase, toBase } from "../../apps/card-service/src/money.ts";
import { dollars } from "../../apps/web/lib/money.ts";

test("Q-2: the parts of a price add up to its total, as the site writes them", async () => {
  const c = await company();
  try {
    await c.fake.control("/settings", { partner_fee_percent: 0 });
    const wrong: string[] = [];
    for (const onCard of ["5", "11", "7.13", "20.01"]) {
      const p = await c.restart({ partnerFeeBps: 0 }).prepare({ id: `r${onCard}`, org: c.org, seat: 2, human: c.member.address, onCard: toBase(onCard), newCard: { type: "online" } });
      assert.equal(p.status, "sign");
      const { quote: q, total } = p as Extract<typeof p, { status: "sign" }>;
      const parts = [q.onCard, q.cardPrice, q.vibedFee, q.ourFee].map(dollars);
      const cents = (text: string) => Math.round(Number(text.replace(/[$,]/g, "")) * 100);
      if (parts.reduce((sum, t) => sum + cents(t), 0) !== cents(dollars(total))) wrong.push(`${parts.join(" + ")} is shown as ${dollars(total)}`);
    }
    assert.deepEqual(wrong, []);
  } finally { await c.fake.close(); }
});

// How Vibed rounds a partner's fee is not known: ours is 0% there today. This is the largest total that rounding up can give.
test("Q-2: a load is not refused when Vibed rounds its price and our fee up to a cent each", async () => {
  const c = await company();
  try {
    await c.card();
    const price = 10.32, fee = 0.11; // 10.01 + 3% = 10.3103, and 1% = 0.1001
    await c.fake.control("/next", { outcome: "completed", quote: { price_usd: price, fee_usd: fee, pay_amount: 10.43 } });
    await assert.doesNotReject(tap(c, "r1", "10.01"));
  } finally { await c.fake.close(); }
});

test("when the sandbox is full, a paid order waits, a person is told, and it is finished once there is room", async () => {
  const c = await company();
  try {
    await c.fake.control("/settings", { open_cards_max: 0 });
    const before = await c.vault();
    await tap(c, "r1", "50", c.member, { newCard: { type: "online" } });
    for (let i = 0; i < 3; i++) await c.loads.sweep();
    assert.equal(c.store.request("r1")!.state, "landed");
    assert.match(c.pages.join("\n"), /holds up to 0 open cards/);
    const { total } = c.store.request("r1")!;
    assert.equal(await c.vault(), before - total);
    await c.fake.control("/settings", { open_cards_max: 1 });
    await c.loads.sweep();
    await c.pass(60);
    await c.loads.sweep();
    assert.equal(c.store.request("r1")!.state, "completed");
    assert.equal(fromBase(before - await c.vault()), fromBase(total));
    assert.equal(await c.created(), 1);
  } finally { await c.fake.close(); }
});
