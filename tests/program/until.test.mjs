// A person's time in a seat can end on a date. Then they count as gone, and nobody below notices.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ZERO, ok, refused, world } from "./world.mjs";

const DAY = 86_400;
//   0 boss - 1 ann, until tomorrow - 2 amy
async function team() {
  const w = await world();
  const boss = await w.person();
  const org = await w.createOrg({ limit: 10n ** 9n, holder: boss.address });
  const ann = await w.addSeat(org, 0), amy = await w.addSeat(org, ann.id);
  const end = w.time() + DAY;
  const until = (id, by, value) => w.setTermsIx(org, id, by, { until: value });
  ok(await w.send(await until(ann.id, boss, end)));
  const load = async (id, over) => w.send(await w.loadIx(org, id, 5n, over));
  return { w, org, boss, ann, amy, end, until, load };
}

test("to the second: works one second before the end and not at the end", async () => {
  const { w, ann, end, load } = await team();
  w.setTime(end - 1);
  ok(await load(ann.id));
  w.setTime(end);
  refused(await load(ann.id), "TimeOver");
});

test("after it they can do nothing, and the team below goes on", async () => {
  const { w, org, boss, ann, amy, end, load } = await team();
  w.setTime(end);
  const before = await w.seat(org, ann.id);
  refused(await load(amy.id, { by: ann.holder }), "TimeOver");
  refused(await w.send((await w.createSeatIx(org, ann.id, ann.holder)).ix), "TimeOver");
  refused(await w.send(await w.setHolderIx(org, amy.id, ann.holder, ZERO)), "TimeOver");
  refused(await w.send(await w.setTermsIx(org, amy.id, ann.holder, { limit: 1n })), "TimeOver");
  refused(await load(ann.id, { by: boss }), "TimeOver");
  ok(await load(amy.id));
  ok(await load(amy.id, { by: boss }));
  assert.equal((await w.seat(org, ann.id)).spent, before.spent + 10n);
});

test("nobody can give time back once it is over, and a new person starts without an end", async () => {
  const { w, org, boss, ann, end, until, load } = await team();
  w.setTime(end);
  for (const by of [boss, org.owner]) for (const value of [0, end + DAY]) refused(await w.send(await until(ann.id, by, value)), "TimeOver");
  ok(await w.send(await w.setHolderIx(org, ann.id, boss, ann.holder.address)));
  const seat = await w.seat(org, ann.id);
  assert.deepEqual([seat.until, seat.holder_seq], [0n, 2]);
  ok(await load(ann.id));
});

test("it can be moved or taken away before it is over, only from above", async () => {
  const { w, org, boss, ann, amy, end, until } = await team();
  refused(await w.send(await until(ann.id, ann.holder, 0)), "NotAllowed", "BadPath");
  refused(await w.send(await until(ann.id, amy.holder, 0)), "NotAllowed", "BadPath");
  ok(await w.send(await until(ann.id, boss, end + DAY)));
  ok(await w.send(await w.setTermsIx(org, ann.id, boss, { limit: 77n })));
  assert.equal((await w.seat(org, ann.id)).until, BigInt(end + DAY));
  ok(await w.send(await until(ann.id, org.owner, 0)));
  assert.equal((await w.seat(org, ann.id)).until, 0n);
});

test("an end must lie ahead and needs somebody in the seat; emptying a seat clears it", async () => {
  const { w, org, boss, ann, amy, end, until } = await team();
  const place = (holder, value) => w.setHolderIx(org, amy.id, boss, holder, { args: { until: value } });
  const someone = (await w.person()).address;
  for (const value of [w.time(), w.time() - 1, -1, -(2n ** 63n)]) {
    refused(await w.send(await until(ann.id, boss, value)), "BadEnd");
    refused(await w.send(await place(someone, value)), "BadEnd");
  }
  refused(await w.send(await place(ZERO, end)), "BadEnd");
  ok(await w.send(await place(someone, end)));
  assert.equal((await w.seat(org, amy.id)).until, BigInt(end));
  ok(await w.send(await place(ZERO, 0)));
  assert.equal((await w.seat(org, amy.id)).until, 0n);
  refused(await w.send(await until(amy.id, boss, end)), "BadEnd");
});
