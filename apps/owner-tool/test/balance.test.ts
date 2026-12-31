// A missing movement of money must show, and nothing else may look like one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { address, type Address } from "@solana/kit";
import { bySlot, routes } from "../src/balance.ts";
import { parseMonth, readMonth } from "../src/summary.ts";

const move = (before: number, after: number) => ({ before: BigInt(before), after: BigInt(after) });

test("the order inside one slot does not matter, and a hole is not hidden by it", () => {
  assert.deepEqual(routes([move(5, 9), move(0, 5), move(9, 2)]), [[0n, 2n]]);
  assert.deepEqual(routes([move(5, 5)]), [[5n, 5n]]);
  // Out and back again: it can begin at either amount.
  assert.deepEqual(routes([move(5, 9), move(9, 5)]), [[5n, 5n], [9n, 9n]]);
  assert.deepEqual(routes([move(0, 5), move(7, 9)]), []);
  assert.deepEqual(routes([move(0, 5), move(7, 7)]), []);
  assert.deepEqual(bySlot([{ slot: 3n }, { slot: 1n }, { slot: 3n }]).map((g) => g.length), [1, 2]);
});

const [org, vault, token, other] = ["SysvarC1ock11111111111111111111111111111111", "SysvarRent111111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "Stake11111111111111111111111111111111111111"].map((a) => address(a)) as [Address, Address, Address, Address];
interface Tx { slot: number; day: string; to: number; from: number; failed?: boolean; program?: Address; noInner?: boolean }

/** Plain transfers only. `late` lands after the lists were read. */
async function gaps(txs: Tx[], { month = "2026-12", now = txs.at(-1)!.to, late }: { month?: string; now?: number; late?: Tx } = {}) {
  const all = [...txs, ...(late ? [late] : [])].map((t, i) => ({ ...t, signature: `s${i}` }));
  const send = (value: unknown) => ({ send: async () => value });
  const row = (t: (typeof all)[number]) => ({ signature: t.signature, slot: BigInt(t.slot), blockTime: BigInt(Date.parse(`${t.day}T12:00:00Z`) / 1000), err: t.failed ? {} : null });
  const rpc = {
    getSignaturesForAddress: (_: Address, o: { until?: string }) => {
      const newest = [...all].reverse();
      return send(o.until ? newest.slice(0, newest.findIndex((t) => t.signature === o.until)).map(row) : newest.filter((t) => t.signature !== `s${txs.length}`).map(row));
    },
    getTransaction: (signature: string) => {
      const t = all.find((x) => x.signature === signature)!;
      const held = (n: number) => [{ accountIndex: 0, uiTokenAmount: { amount: String(n) } }];
      return send({ transaction: { message: { accountKeys: [vault, t.program ?? token], instructions: [{ programIdIndex: 1, accounts: [0], data: "1" }] } }, meta: { innerInstructions: t.noInner ? null : [], preTokenBalances: held(t.from), postTokenBalances: held(t.to) } });
    },
    getTokenAccountBalance: () => send({ value: { amount: String(late?.to ?? now) } }),
  };
  return (await readMonth({ rpc: rpc as never, org, vault, month: parseMonth(month, new Date("2026-12-20"))!, seatAt: [], usdc: String, none: other, readSeats: async () => [] })).gaps;
}
const start: Tx = { slot: 1, day: "2026-11-20", from: 0, to: 10 };
const first: Tx = { slot: 5, day: "2026-12-02", from: 10, to: 30 };

test("honest histories raise no alarm", async () => {
  assert.deepEqual(await gaps([start, first]), [], "plain transfers in");
  assert.deepEqual(await gaps([start, { slot: 7, day: "2026-12-03", from: 30, to: 35 }, { ...first, slot: 7 }], { now: 35 }), [], "one slot, listed the wrong way round");
  assert.deepEqual(await gaps([start, { ...first, slot: 4, from: 1, to: 2, failed: true }, first]), [], "a failed one");
  assert.deepEqual(await gaps([start, first], { late: { slot: 9, day: "2026-12-19", from: 30, to: 99 } }), [], "one that lands meanwhile");
  assert.deepEqual(await gaps([start, { ...first, noInner: true }]), [], "no record of inner calls, and none possible");
  assert.deepEqual(await gaps([{ slot: 0, day: "2026-10-20", from: 0, to: 0 }, start, first], { month: "2026-11" }), [], "an earlier month, against the next transaction");
  assert.deepEqual(await gaps([start], { month: "2026-12" }), [], "a month in which nothing happened");
});

test("each kind of hole is reported", async () => {
  const hole = /that this Solana server does not list/;
  assert.match((await gaps([start, first], { now: 29 })).join(), hole, "after the last one");
  assert.match((await gaps([start, { ...first, from: 12 }])).join(), hole, "before the first one of the month");
  assert.match((await gaps([start, { ...first, from: 12 }], { month: "2026-11" })).join(), hole, "at the end of an earlier month");
  assert.match((await gaps([start, first], { late: { slot: 9, day: "2026-12-19", from: 31, to: 99 } })).join(), hole, "before one that lands meanwhile");
  assert.match((await gaps([start, { ...first, program: other, noInner: true }])).join(), /inside other programs/);
  assert.match((await gaps([start, { ...first, from: 10, to: 4 }])).join(), /took money from the company account/);
});
