import { test } from "node:test";
import assert from "node:assert/strict";
import { ok, refused, world } from "./world.mjs";

const BIG = 10n ** 9n;

test("audit: the card service key can never be the human signature as well", async () => {
  const w = await world();
  const boss = await w.person();
  const org = await w.createOrg({ limit: BIG, holder: boss.address });
  const seat = await w.addSeat(org, 0);
  // By mistake or on purpose, a manager places the service's own key. From here one key would be enough.
  await w.send(await w.setHolderIx(org, seat.id, boss, w.service.address));
  const r = await w.load(org, seat.id, 5n, { by: w.service, index: 0 });
  refused(r, "NotAllowed");
  assert.equal((await w.seat(org, seat.id)).spent, 0n);
});

test("audit: a stranger returning one unit makes a full return fail, so read amount_left first", async () => {
  const w = await world();
  const org = await w.createOrg({ limit: BIG });
  const seat = await w.addSeat(org, 0);
  const { pay } = ok(await w.load(org, seat.id, 100n));
  const stranger = await w.person();
  await w.fund(stranger.address, 1n);
  await w.fund(w.service.address, 1000n);
  ok(await w.send(await w.returnIx(org, pay, 1n, stranger)));
  refused(await w.send(await w.returnIx(org, pay, 100n, w.service)), "OverReturn");
  ok(await w.send(await w.returnIx(org, pay, (await w.readLoad(pay)).amount_left, w.service)));
  assert.equal((await w.seat(org, seat.id)).spent, 0n);
});
