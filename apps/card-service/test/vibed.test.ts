import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { isAddress, isOffCurveAddress } from "@solana/kit";
import { startFakeVibed } from "../../../tests/fake-vibed/server.mjs";
import { fromBase, toBase } from "../src/money.ts";
import { checkPayment, quote, Vibed, VibedError } from "../src/vibed.ts";

let fake: any;
let vibed: Vibed;
before(async () => { fake = await startFakeVibed({ port: 0 }); vibed = new Vibed(fake.url, "vbd_test_client"); });
after(() => fake.close());
beforeEach(() => fake.control("/reset", {}));

async function newCard(type: "standard" | "online", usd: string) {
  const q = quote(await vibed.pricing(), type, toBase(usd), true, 100);
  const pay = await vibed.createCard(`key-${Math.random()}`, type, toBase(usd), "ref", type === "standard" ? "+14155550123" : undefined);
  checkPayment(pay, q, null, 100);
  return { pay, q };
}

test("quotes agree with what Vibed asks for, for both card types", async () => {
  assert.equal(fromBase((await newCard("standard", "10")).pay.payAmount!), "30.5");
  assert.equal(fromBase((await newCard("online", "5")).pay.payAmount!), "15.39");
});

test("a top-up is paid, completes and reaches the card", async () => {
  const { id } = await fake.control("/cards", { balance_usd: 0, type: "standard" });
  const pay = await vibed.createTopup("k1", id, toBase("100"), "ref");
  checkPayment(pay, quote(await vibed.pricing(), "standard", toBase("100"), false, 100), id, 100);
  await fake.control(`/payments/${pay.id}/pay`, {});
  await fake.control("/advance", { seconds: 120 });
  assert.equal((await vibed.payment(pay.id)).status, "completed");
  assert.equal((await vibed.card(id)).balance, toBase("100"));
});

test("the sandbox gives no address: each payment gets one of its own, the same each time", async () => {
  await fake.control("/settings", { no_addresses: true });
  const [a, b] = [(await newCard("online", "5")).pay, (await newCard("online", "5")).pay];
  assert.ok(isAddress(a.payAddress!) && !isOffCurveAddress(a.payAddress! as any));
  assert.notEqual(a.payAddress, b.payAddress);
  assert.equal((await vibed.payment(a.id)).payAddress, a.payAddress);
});

test("a falsified price is refused", async () => {
  await fake.control("/next", { quote: { pay_amount: 999 } });
  await assert.rejects(newCard("online", "5"), /quoted/);
});

test("repeating a request with the same key gives the same payment", async () => {
  const { id } = await fake.control("/cards", { balance_usd: 0, type: "standard" });
  const a = await vibed.createTopup("same", id, toBase("50"), "ref");
  const b = await vibed.createTopup("same", id, toBase("50"), "ref");
  assert.equal(a.id, b.id);
  assert.equal(a.payAddress, b.payAddress);
});

test("freezing shows on the card", async () => {
  const { id } = await fake.control("/cards", { balance_usd: 20, type: "standard" });
  await vibed.setFrozen(id, true);
  assert.equal((await vibed.card(id)).frozen, true);
  await vibed.setFrozen(id, false);
  assert.equal((await vibed.card(id)).frozen, false);
});

test("errors carry Vibed's code", async () => {
  await fake.control("/settings", { account_paused: true });
  await assert.rejects(vibed.balance(), (e) => e instanceof VibedError && e.code === "ACCOUNT_PAUSED" && e.status === 403);
});
