// Can the owner's monthly summary leave something out without saying INCOMPLETE? A pretend Solana server answers here, and can lose things.
// Real servers do lose things: some keep holes in their history, and some do not record the calls that one program makes of another.
import assert from "node:assert/strict";
import { test } from "node:test";
import { client, kit, owner as own } from "../card-service/modules.ts";
import { parseMonth, readMonth } from "../../apps/owner-tool/src/summary.ts";

const NONE = "11111111111111111111111111111111" as any;
const usd = (n: number) => BigInt(n) * 1_000_000n;
const key = async () => await kit.generateKeyPairSigner();
const [boss, sam, cards, multisig] = [await key(), await key(), await key(), await key()];
const mint = (await key()).address;
const [org] = await client.findOrgPda({ orgId: 1n });
const vault = await client.findUsdcAccount(org, mint);

interface Tx { name: string; at: string; calls: any[]; /** What it does to the vault. */ moves: bigint; inside?: boolean }
const load = async (name: string, at: string, amount: bigint): Promise<Tx> => {
  const to = (await key()).address;
  return { name, at, moves: -amount, calls: [await client.load({ cardService: cards, human: sam, payer: cards, org, mint, payAddress: to, destination: await client.findUsdcAccount(to, mint), path: [0], amount, holderSeq: 1, signerIndex: 0 } as any)] };
};
const history = async (month: string): Promise<Tx[]> => [
  { name: "created", at: `${month}-02`, moves: 0n, calls: [await client.getCreateOrgInstructionAsync({ owner: boss, payer: boss, mint, orgId: 1n, limit: usd(500), signMax: usd(500), holder: sam.address })] },
  // Money comes in by a plain transfer.
  { name: "deposit", at: `${month}-03`, moves: usd(1000), calls: [{ programAddress: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", accounts: [{ address: vault }], data: new Uint8Array([3]) }] },
  await load("first load", `${month}-04`, usd(60)),
  { name: "withdrawal", at: `${month}-05`, moves: -usd(100), inside: true, calls: [await own.getWithdrawInstructionAsync({ owner: boss, org, mint, destination: (await key()).address, amount: usd(100) })] },
  await load("second load", `${month}-06`, usd(40)),
];

/** `lost` names transactions that the server's lists leave out. `noInner`: it does not record calls between programs. */
function server(txs: Tx[], { lost = [] as string[], noInner = false } = {}) {
  let held = 0n;
  const all = txs.map((t, i) => {
    const before = held;
    held += t.moves;
    const keys = [...new Set<string>([boss.address, vault, multisig.address, ...t.calls.flatMap((c) => [c.programAddress, ...c.accounts.map((a: any) => a.address)])])];
    const calls = t.calls.map((c) => ({ programIdIndex: keys.indexOf(c.programAddress), accounts: c.accounts.map((a: any) => keys.indexOf(a.address)), data: kit.getBase58Decoder().decode(c.data) }));
    const balance = (n: bigint) => [{ accountIndex: keys.indexOf(vault), mint, owner: org, uiTokenAmount: { amount: n.toString(), decimals: 6 } }];
    const outer = { programIdIndex: keys.indexOf(multisig.address), accounts: calls.flatMap((c) => c.accounts), data: "1" };
    return {
      name: t.name, touches: new Set(t.calls.flatMap((c) => c.accounts.map((a: any) => a.address))), signature: `sig-${i}`, slot: BigInt(100 + i), blockTime: BigInt(Date.parse(`${t.at}T12:00:00Z`) / 1000),
      body: {
        transaction: { message: { accountKeys: keys, instructions: t.inside ? [outer] : calls } },
        meta: { err: null, innerInstructions: noInner ? null : t.inside ? [{ index: 0, instructions: calls }] : [], loadedAddresses: { writable: [], readonly: [] }, preTokenBalances: balance(before), postTokenBalances: balance(held) },
      },
    };
  });
  const answer = (value: unknown) => ({ send: async () => value });
  return {
    getSignaturesForAddress: (at: string) => answer(all.filter((t) => t.touches.has(at) && !lost.includes(t.name)).reverse().map(({ signature, slot, blockTime }) => ({ signature, slot, blockTime, err: null }))),
    getTransaction: (signature: string) => { const t = all.find((x) => x.signature === signature)!; return answer({ slot: t.slot, blockTime: t.blockTime, ...t.body }); },
    getTokenAccountBalance: () => answer({ value: { amount: held.toString(), decimals: 6 } }),
  } as any;
}
const seats = [await client.findSeatPda(org, 0)];
const NOW = new Date("2026-12-20T00:00:00Z");
const read = (rpc: any, month: string) => {
  const m = parseMonth(month, NOW)!;
  return readMonth({ rpc, org, vault, month: m, seatAt: seats, usdc: String, none: NONE, readSeats: async () => [{ seatId: 0, month: m.number, spent: usd(100) }] as any });
};

for (const month of ["2026-11", "2026-12"]) {
  const which = month === "2026-12" ? "this month" : "an earlier month";
  test(`${which}: with the whole history, everything is there and nothing is called incomplete`, async () => {
    const s = await read(server(await history(month)), month);
    assert.deepEqual([s.gaps, s.loads.map((l) => l.amount), s.withdrawals.map((w) => w.amount)], [[], [usd(60), usd(40)], [usd(100)]]);
  });
  for (const lost of ["first load", "withdrawal"]) {
    test(`${which}: a ${lost} missing from the server's lists is reported`, async () => {
      const s = await read(server(await history(month), { lost: [lost] }), month);
      assert.equal(s.loads.length + s.withdrawals.length, 2, "nothing was lost, so this shows nothing");
      assert.notDeepEqual(s.gaps, [], `the ${lost} is left out, and the summary looks complete`);
    });
  }
}

test("a withdrawal by a multisig is reported when the server does not record calls between programs", async () => {
  const s = await read(server(await history("2026-12"), { noInner: true }), "2026-12");
  assert.equal(s.withdrawals.length, 0, "it was found, so this shows nothing");
  assert.notDeepEqual(s.gaps, [], "the withdrawal is left out, and the summary looks complete");
});

test("the creation of another company does not count as the start of this one's history", async () => {
  const [, , first, withdrawal, second] = await history("2026-11");
  const other = await client.getCreateOrgInstructionAsync({ owner: boss, payer: boss, mint, orgId: 2n, limit: 1n, signMax: 1n, holder: sam.address });
  // Anyone can name our company beside their own. The server has dropped everything before that.
  const tx = { name: "other", at: "2026-11-05", moves: 0n, calls: [{ ...other, accounts: [...other.accounts, { address: org }, { address: vault }] }] };
  const s = await read(server([first!, tx, withdrawal!, second!], { lost: ["first load"] }), "2026-11");
  assert.equal(s.loads.length, 1);
  assert.notDeepEqual(s.gaps, [], "the first load is left out, and the summary looks complete");
});
