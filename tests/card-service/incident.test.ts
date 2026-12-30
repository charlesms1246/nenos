// The break-in tool against awkward moments. Each test states what must hold; a failing one is an open finding.
import assert from "node:assert/strict";
import { test } from "node:test";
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
