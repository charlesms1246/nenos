import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { fromBase, has, needs, parseExact, percentOf, toBase } from "../src/money.ts";
import { checkPayment, quote, type Payment, type Pricing } from "../src/vibed.ts";
import { readWebhook } from "../src/webhook.ts";

const pricing: Pricing = {
  standard: { card: toBase("20.1"), percent: "3", fixed: 0n, firstMin: toBase("10"), min: toBase("9") },
  online: { card: toBase("10.05"), percent: "3.8", fixed: toBase("0.1"), firstMin: toBase("5"), min: toBase("5") },
};

test("amounts convert exactly and bad ones are refused", () => {
  assert.equal(toBase("105.72"), 105_720_000n);
  assert.equal(toBase("0.000001"), 1n);
  assert.equal(fromBase(105_720_000n), "105.72");
  assert.equal(fromBase(7_000_000n), "7");
  for (const bad of ["1.0000001", "-1", "1e3", "", " 1", "NaN"]) assert.throws(() => toBase(bad), bad);
});

test("sentences show whole cents, and never as much as is needed when there is less", () => {
  assert.deepEqual([has(419_300_000n), needs(419_300_000n), has(0n), has(1_234_567_000_000n)], ["$419.30", "$419.30", "$0.00", "$1,234,567.00"]);
  assert.deepEqual([has(9_999_999n), needs(9_999_999n), needs(10_000_001n)], ["$9.99", "$10.00", "$10.01"]);
});

test("numbers keep the text that was sent", () => {
  assert.deepEqual(parseExact('{"a":[0.1,9007199254740993],"b":"x","c":null}'), { a: ["0.1", "9007199254740993"], b: "x", c: null });
});

test("percentages round up", () => {
  assert.equal(percentOf(toBase("100"), "3.8"), toBase("3.8"));
  assert.equal(percentOf(1n, "3"), 1n);
});

test("quotes match the worked costs", () => {
  assert.equal(quote(pricing, "standard", toBase("300"), false, 100).total, toBase("312"));
  assert.equal(quote(pricing, "standard", toBase("10"), true, 100).total, toBase("30.5"));
  assert.equal(quote(pricing, "online", toBase("5"), true, 100).total, toBase("15.39"));
  assert.throws(() => quote(pricing, "standard", toBase("9"), true, 100), /The smallest load is \$10\.00\./);
});

test("a payment that differs from the quote is refused", () => {
  const q = quote(pricing, "standard", toBase("100"), false, 100);
  const good: Payment = {
    id: "p", kind: "topup", status: "waiting", cardId: "c", amount: toBase("100"), payAmount: toBase("104"),
    payAddress: "addr", received: null, expiresAt: 1,
  };
  checkPayment(good, q, "c", 100);
  const bad: Partial<Payment>[] = [
    { status: "paid" }, { cardId: "other" }, { amount: toBase("90") }, { payAddress: null },
    { payAmount: toBase("104.02") }, { payAmount: toBase("103.98") }, { payAmount: null }, { expiresAt: null },
  ];
  for (const b of bad) assert.throws(() => checkPayment({ ...good, ...b }, q, "c", 100), JSON.stringify(Object.keys(b)));
});

test("webhooks need a valid signature and never carry codes onward", () => {
  const raw = Buffer.from(JSON.stringify({ id: "e1", type: "card.otp", data: { card_id: "c1", code: "482913" } }));
  const sign = (secret: string) => createHmac("sha256", secret).update(raw).digest("hex");
  const e = readWebhook(raw, sign("s"), "s");
  assert.deepEqual(e, { id: "e1", type: "card.otp", cardId: "c1", paymentId: null });
  assert.equal(readWebhook(raw, sign("other"), "s"), null);
  assert.equal(readWebhook(raw, undefined, "s"), null);
  assert.equal(readWebhook(raw, "zz", "s"), null);
  assert.throws(() => readWebhook(raw, sign(""), ""));
});
