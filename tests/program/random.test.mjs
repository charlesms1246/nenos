/*
Random sequences of create, move, replace, close, change terms, load, return and time passing, by
random people with random and often wrong claims. A separate model of the rules decides what should
happen to each load and return, and keeps its own books. After every step:
  - for every seat and month, money out minus money returned is at most the highest limit in force that month
  - every counter, limit and parent on chain equals the model's
  - the vault holds exactly what the model says

  SEED=7 STEPS=5000 node --test random.test.mjs      repeat or extend a run
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { ZERO, ok, world } from "./world.mjs";

const SEEDS = process.env.SEED ? [Number(process.env.SEED)] : [1, 2, 3, 4, 5, 6];
const STEPS = Number(process.env.STEPS ?? 500);

function random(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const int = (n) => Math.floor(next() * n);
  return { int, pick: (list) => list[int(list.length)], chance: (p) => next() < p };
}

for (const seed of SEEDS) {
  test(`6: random sequence, seed ${seed}`, async (t) => {
    const r = random(seed);
    const w = await world();
    const crowd = [];
    for (let i = 0; i < 6; i++) crowd.push(await w.person());
    const org = await w.createOrg({ limit: 400n, sign_max: 200n, holder: crowd[0].address });
    crowd.push(org.owner);
    const giver = await w.person();
    await w.fund(giver.address, 10n ** 12n);

    // The model. Its months come from the calendar, not from the program.
    const seats = new Map([[0, { parent: null, holder: crowd[0].address, seq: 1, limit: 400n, sign: 200n, manage: true, active: true, until: 0, spent: 0n, month: null }]]);
    const loads = [];
    const books = new Map(); // "seat/month" -> { net, highest limit }
    let vault = w.tokens(org.vault);
    let time = Date.parse("2027-01-25T00:00:00Z") / 1000;
    const inTime = (s) => !s.until || time < s.until;
    const someEnd = () => time + r.int(12 * 24 * 3600) - 24 * 3600; // sometimes in the past
    const month = () => new Date(time * 1000).toISOString().slice(0, 7);
    const up = (id) => { const ids = []; for (let i = id; i !== null; i = seats.get(i).parent) ids.push(i); return ids; };
    const book = (id, m) => {
      const key = `${id}/${m}`;
      if (!books.has(key)) books.set(key, { net: 0n, highest: seats.get(id).limit });
      return books.get(key);
    };
    const noteLimits = () => { for (const [id, s] of seats) { const b = book(id, month()); if (s.limit > b.highest) b.highest = s.limit; } };
    noteLimits();
    w.setTime(time);

    const addresses = (ids) => Promise.all(ids.map((i) => w.seatAddress(org, i)));
    const anyId = () => r.pick([...seats.keys()]);
    const count = {};
    const tally = (name, success) => { const c = (count[name] ??= [0, 0]); c[success ? 0 : 1]++; };

    const steps = {
      async create() {
        if (seats.size > 14) return;
        const parent = anyId(), by = r.pick(crowd), ids = up(parent), index = r.int(ids.length);
        const terms = { limit: BigInt(r.int(500)), sign_max: BigInt(r.int(300)), can_manage: r.chance(0.7) };
        const { id, ix } = await w.createSeatIx(org, parent, by, terms, { path: await addresses(ids), index });
        const claim = seats.get(ids[index]);
        const allowed = ids.length < 8 && ids.every((i) => seats.get(i).active) && seats.get(parent).manage && (by === org.owner || (claim.holder === by.address && claim.manage && inTime(claim)));
        const res = await w.send(ix);
        tally("create", res.ok);
        assert.equal(res.ok, allowed, `create: ${res.error}`);
        if (res.ok) seats.set(id, { parent, holder: ZERO, seq: 0, limit: terms.limit, sign: terms.sign_max, manage: terms.can_manage, active: true, until: 0, spent: 0n, month: null });
      },
      async holder() {
        const id = anyId(), by = r.pick(crowd), who = r.chance(0.3) ? ZERO : r.pick(crowd).address;
        const until = r.chance(0.4) ? someEnd() : 0;
        await edit("holder", id, by, (path, index) => w.setHolderIx(org, id, by, who, { path, index, args: { until } }), (s) => { s.holder = who; s.until = until; if (who !== ZERO) s.seq++; },
          () => !until || (who !== ZERO && until > time));
      },
      async terms() {
        const id = anyId(), by = r.pick(crowd), c = {};
        if (r.chance(0.5)) c.limit = BigInt(r.int(500));
        if (r.chance(0.3)) c.sign_max = BigInt(r.int(300));
        if (r.chance(0.2)) c.can_manage = r.chance(0.7);
        if (r.chance(0.3)) c.active = r.chance(0.7);
        if (r.chance(0.2)) c.until = r.chance(0.3) ? 0 : someEnd();
        await edit("terms", id, by, (path, index) => w.setTermsIx(org, id, by, c, { path, index }), (s) => {
          s.limit = c.limit ?? s.limit; s.sign = c.sign_max ?? s.sign; s.manage = c.can_manage ?? s.manage; s.active = c.active ?? s.active; s.until = c.until ?? s.until;
        }, (s) => c.until === undefined || (inTime(s) && (c.until === 0 || (s.holder !== ZERO && c.until > time))));
      },
      async move() {
        const id = anyId(), parent = anyId(), by = r.pick(crowd), to = up(parent), from = up(id).slice(1), index = r.int(to.length);
        const isOwner = by === org.owner;
        const res = await w.send(await w.moveIx(org, id, parent, by, { to: await addresses(to), from: isOwner ? [] : await addresses(from), index }));
        const claim = seats.get(to[index]);
        const allowed = id !== 0 && !to.includes(id) && to.length < 8 && to.every((i) => seats.get(i).active) && seats.get(parent).manage
          && (isOwner || (claim.holder === by.address && claim.manage && inTime(claim) && from.includes(to[index])));
        tally("move", res.ok);
        assert.equal(res.ok, allowed, `move ${id} under ${parent}: ${res.error}`);
        if (res.ok) seats.get(id).parent = parent;
      },
      async load() {
        const id = anyId(), target = seats.get(id), ids = up(id), amount = BigInt(r.int(150));
        const index = r.chance(0.6) ? 0 : r.int(Math.min(ids.length, 8));
        const claim = seats.get(ids[index]);
        const by = r.chance(0.8) && claim.holder !== ZERO ? w.people.get(claim.holder) : r.pick(crowd);
        const seq = r.chance(0.95) ? target.seq : target.seq + 1;
        const m = month();
        const allowed = amount > 0n && ids.length <= 8 && ids.every((i) => seats.get(i).active) && target.holder !== ZERO && seq === target.seq
          && claim.holder === by.address && inTime(target) && (index === 0 || (claim.manage && inTime(claim))) && ids.slice(index).every((i) => amount <= seats.get(i).sign)
          && ids.every((i) => { const s = seats.get(i); return (s.month === m ? s.spent : 0n) + amount <= s.limit; });
        const res = await w.load(org, id, amount, { by, index, seq, path: await addresses(ids) });
        tally("load", res.ok);
        assert.equal(res.ok, allowed, `load ${amount} on ${id}: ${res.error}`);
        if (!res.ok) return;
        for (const i of ids) {
          const s = seats.get(i);
          s.spent = (s.month === m ? s.spent : 0n) + amount;
          s.month = m;
          book(i, m).net += amount;
        }
        vault -= amount;
        loads.push({ pay: res.pay, ids, month: m, left: amount });
      },
      async giveBack() {
        if (!loads.length) return;
        const l = r.pick(loads), amount = BigInt(r.int(Number(l.left) + 5));
        const res = await w.send(await w.returnIx(org, l.pay, amount, giver));
        tally("return", res.ok);
        assert.equal(res.ok, amount > 0n && amount <= l.left, `return: ${res.error}`);
        if (!res.ok) return;
        l.left -= amount;
        vault += amount;
        for (const i of l.ids) {
          const s = seats.get(i);
          if (s.month === l.month) { s.spent -= amount; book(i, l.month).net -= amount; }
        }
      },
      async wait() {
        time += r.int(6 * 24 * 3600);
        w.setTime(time);
      },
    };
    async function edit(name, id, by, make, apply, valid) {
      const above = up(id).slice(1), isOwner = by === org.owner;
      if (!isOwner && !above.length) return;
      const index = above.length ? r.int(above.length) : 0;
      const res = await w.send(await make(isOwner ? [] : await addresses(above), index));
      const claim = isOwner ? null : seats.get(above[index]);
      const allowed = valid(seats.get(id)) && (isOwner || (claim.holder === by.address && claim.manage && inTime(claim) && above.slice(index).every((i) => seats.get(i).active)));
      tally(name, res.ok);
      assert.equal(res.ok, allowed, `${name} on ${id}: ${res.error}`);
      if (res.ok) apply(seats.get(id));
    }

    const mix = ["create", "holder", "terms", "terms", "move", "move", "load", "load", "load", "load", "giveBack", "wait"];
    for (let step = 0; step < STEPS; step++) {
      await steps[r.pick(mix)]();
      noteLimits();
      for (const [key, b] of books) assert.ok(b.net >= 0n && b.net <= b.highest, `step ${step}: seat/month ${key}: ${b.net} out, highest limit ${b.highest}`);
      assert.equal(w.tokens(org.vault), vault);
      for (const [id, s] of seats) {
        const c = await w.seat(org, id);
        assert.deepEqual([c.spent, c.limit, c.sign_max, c.holder, c.holder_seq, c.can_manage, c.active, Number(c.until)], [s.spent, s.limit, s.sign, s.holder, s.seq, s.manage, s.active, s.until], `step ${step}: seat ${id}`);
        if (id) assert.equal(c.parent, s.parent);
      }
    }
    t.diagnostic(`accepted/refused: ${Object.entries(count).map(([k, [a, b]]) => `${k} ${a}/${b}`).join(", ")}`);
    for (const [name, [accepted, denied]] of Object.entries(count)) assert.ok(accepted && denied, `${name} was never both accepted and refused`);
  });
}
