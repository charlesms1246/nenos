// The program lets a manager move a team below the eighth level, without our service. What still has to work there?
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { client, kit } from "./modules.ts";
import { buildTx } from "../../apps/card-service/src/chain.ts";
import { Cards } from "../../apps/card-service/src/cards.ts";
import { Changes } from "../../apps/card-service/src/changes.ts";
import { company, EMPTY, type Company } from "../../apps/card-service/test/support.ts";

let c: Company, card: string;
const terms = { limit: 1_000_000n, signMax: 1_000_000n, canManage: true };
/** Sends a change of the owner straight to the chain. */
async function direct(instruction: Promise<any>) {
  const tx = buildTx(c.service.address, await c.chain.lifetime(), [await instruction]);
  await c.chain.send(await c.sign(await c.sign(tx, c.owner), c.service));
}
beforeEach(async () => {
  c = await company();
  card = await c.card();
});
afterEach(() => c.fake.close());

async function sink() {
  const authority = c.owner, payer = c.service;
  // Seats 3 to 8, one below the other, and then the member's manager under the last one.
  const path = [0];
  for (let id = 3; id <= 8; id++) {
    await direct(client.createSeat({ authority, payer, org: c.org, seatId: id, parentPath: [...path], ...terms }));
    path.unshift(id);
  }
  await direct(client.moveSeat({ authority, org: c.org, seatId: 1, newParentPath: path, above: [] }));
}

test("the card of someone who was moved too deep can still be frozen from above", async () => {
  await sink();
  const cards = new Cards({ store: c.store, vibed: c.vibed, chain: c.chain, loads: c.loads });
  await cards.setFrozen(c.org, 2, c.owner.address, true).catch(() => {});
  assert.equal((await c.vibed.card(card)).frozen, true);
});

test("the card of someone who left a seat that is too deep is frozen by the sweep", async () => {
  await sink();
  await c.place(2, EMPTY);
  for (let i = 0; i < 3; i++) await c.loads.sweep();
  assert.equal((await c.vibed.card(card)).frozen, true);
});

test("what one company can make us pay for in a day has an end, however many wallets it uses", async () => {
  const changes = new Changes({ store: c.store, chain: c.chain, signer: c.service, mint: c.mint, now: c.now });
  const more = await Promise.all([1, 2].map(() => kit.generateKeyPairSigner()));
  const seat = async (parent: number, who: Company["owner"]) => {
    const p = await changes.prepare({ kind: "createSeat", org: c.org, parent, ...terms }, who.address);
    await changes.submit(p.id, who.address, await c.sign(p.tx, who));
  };
  for (const [i, who] of more.entries()) {
    await direct(client.createSeat({ authority: c.owner, payer: c.service, org: c.org, seatId: 3 + i, parentPath: [0], ...terms }));
    await c.place(3 + i, who.address);
  }
  let made = 0;
  for (const [parent, who] of [[0, c.owner], [1, c.manager], [3, more[0]], [4, more[1]]] as const) {
    try { for (;;) { await seat(parent, who as Company["owner"]); made++; } } catch (e) { assert.match((e as Error).message, /Too many changes/); }
  }
  assert.ok(made <= 300, `${made} seats with 4 wallets, each with rent that we pay`);
});
