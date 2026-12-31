// A tree of 8 levels on a real local Solana node: made, loaded, edited, moved, closed and reopened, all through the card service.
// Prints the size and compute that the node recorded. Ports are moved by 2700. Takes about a minute.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { client, kit } from "./modules.ts";
import { startLocal } from "../../apps/card-service/dev/local.ts";

let local: Awaited<ReturnType<typeof startLocal>>;
before(async () => { local = await startLocal({ quiet: true, shift: 2700, fast: true }); }, { timeout: 180_000 });
after(() => local?.stop());

test("a tree of 8 levels on a real node", { timeout: 400_000 }, async (t) => {
  const rpc = kit.createSolanaRpc(local.rpc);
  const [owner, member] = [await kit.generateKeyPairSigner(), await kit.generateKeyPairSigner()];
  type Who = typeof owner;
  const call = async (token: string | null, method: string, path: string, body?: object) => {
    const res = await fetch(local.api + path, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
    return { status: res.status, ...((await res.json()) as any) };
  };
  const sign = async (who: Who, tx: string) => {
    const signed = await kit.partiallySignTransaction([who.keyPair], kit.getTransactionDecoder().decode(Buffer.from(tx, "base64")));
    return { tx: Buffer.from(kit.getTransactionEncoder().encode(signed)).toString("base64") };
  };
  const login = async (who: Who) => {
    const { message } = await call(null, "POST", "/signin/challenge", { wallet: who.address });
    const [s] = await who.signMessages([kit.createSignableMessage(message)]);
    return (await call(null, "POST", "/signin", { message, signature: Buffer.from(s![who.address]!).toString("base64") })).token as string;
  };
  const [o, m] = [await login(owner), await login(member)];
  const until = async (what: string, is: () => Promise<boolean>) => {
    for (let i = 0; i < 300; i++) {
      if (await is().catch(() => false)) return;
      await sleep(200);
    }
    assert.fail(`never happened: ${what}\n${local.log()}`);
  };
  let org: any;
  const path = async (id: number) => (await client.fetchSeatPath(rpc, org, id));
  const change = async (body: object, done: () => Promise<boolean>) => {
    const p = await call(o, "POST", "/changes", { org, ...body });
    assert.equal(p.status, 200, p.error);
    const sent = await call(o, "POST", `/changes/${p.id}/submit`, await sign(owner, p.tx));
    assert.equal(sent.status, 200, sent.error);
    org ??= p.org;
    await until(JSON.stringify(body), done);
  };
  const load = async (body: object) => {
    const id = randomUUID();
    const p = await call(m, "POST", "/loads", { id, org, seat: 7, ...body });
    if (p.status !== "sign") return p;
    await call(m, "POST", `/loads/${id}/submit`, await sign(member, p.tx));
    await until("load", async () => (await call(m, "GET", `/loads/${id}`)).state === "completed");
    return p;
  };
  const spent = async (id: number) => (await path(id)).map((s) => s.spent);

  // Made: seat 0 to seat 7, each below the last.
  await change({ kind: "createOrg", limit: "2000", signMax: "1000", holder: null }, async () => (await path(0)).length === 1);
  for (let parent = 0; parent < 7; parent++) {
    await change({ kind: "createSeat", parent, limit: "500", signMax: "200", canManage: true }, async () => (await path(parent + 1)).length === parent + 2);
  }
  assert.deepEqual((await path(7)).map((s) => s.seatId), [7, 6, 5, 4, 3, 2, 1, 0]);
  assert.match((await call(o, "POST", "/changes", { kind: "createSeat", org, parent: 7, limit: "1", signMax: "1", canManage: false })).error, /8 levels deep/);
  await change({ kind: "setHolder", seat: 7, holder: member.address }, async () => (await path(7))[0]!.holder === member.address);
  await local.fund(org, { usdc: "1000" });

  // Loaded: every level is charged the same.
  await load({ onCard: "20", newCard: { type: "online" } });
  const first = await spent(7);
  assert.ok(first[0]! > 0n && first.every((s) => s === first[0]), first.join());
  const [payment] = ((await local.fake.control("/state")) as any).payments;
  const [record] = await client.findLoadRecordPda({ payAddress: payment.pay_address });
  const [{ signature }] = (await rpc.getSignaturesForAddress(record).send()).slice(-1) as any;
  const landed = (await rpc.getTransaction(signature, { encoding: "base64", maxSupportedTransactionVersion: 0 }).send()) as any;
  assert.equal(landed.meta.err, null);
  const bytes = Buffer.from(landed.transaction[0], "base64").length;
  t.diagnostic(`a load at 8 levels: ${bytes} bytes of 1232, ${landed.meta.computeUnitsConsumed} compute units`);
  assert.ok(bytes <= 1232);

  // Edited.
  await change({ kind: "setTerms", seat: 7, limit: "300" }, async () => (await path(7))[0]!.limit === 300_000_000n);
  assert.deepEqual(await spent(7), first);

  // The program itself refuses a loop and a false path. Sent straight to the node, past our service.
  const straight = async (instruction: any) => {
    await local.fund(owner.address, { sol: "1" });
    const { value } = await rpc.getLatestBlockhash().send();
    const message = kit.appendTransactionMessageInstructions([instruction], kit.setTransactionMessageLifetimeUsingBlockhash(value,
      kit.setTransactionMessageFeePayer(owner.address, kit.createTransactionMessage({ version: "legacy" })))) as any;
    const { value: result } = await rpc.simulateTransaction(kit.getBase64EncodedWireTransaction(await kit.partiallySignTransaction([owner.keyPair], kit.compileTransaction(message)) as any), { encoding: "base64" }).send();
    return (result.logs ?? []).join("\n");
  };
  const move = { authority: owner, org, seatId: 3, above: [], signerIndex: 0 };
  assert.match(await straight(await client.moveSeat({ ...move, newParentPath: [2, 1, 0] })), /success$/m, "the check below would prove nothing");
  assert.match(await straight(await client.moveSeat({ ...move, newParentPath: [5, 4, 3, 2, 1, 0] })), /Error Code: \w+/);
  assert.match(await straight(await client.moveSeat({ ...move, newParentPath: [2, 0] })), /Error Code: BadPath/);

  // Moved, with what it spent, and back to the bottom.
  await change({ kind: "moveSeat", seat: 7, newParent: 0 }, async () => (await path(7)).length === 2);
  assert.deepEqual(await spent(7), [first[0], first[0]]);
  await load({ onCard: "20" });
  assert.deepEqual((await spent(6)).slice(0, 6), first.slice(1, 7), "the old branch was charged after the move");
  await change({ kind: "moveSeat", seat: 7, newParent: 6 }, async () => (await path(7)).length === 8);

  // Closed far above, and reopened.
  await change({ kind: "setTerms", seat: 2, active: false }, async () => !(await path(2))[0]!.active);
  const before = await spent(7);
  assert.match((await load({ onCard: "20" })).error, /closed/i);
  assert.deepEqual(await spent(7), before);
  await change({ kind: "setTerms", seat: 2, active: true }, async () => (await path(2))[0]!.active);
  await load({ onCard: "20" });
  assert.ok((await spent(7)).every((s, i) => s > before[i]!));
});
