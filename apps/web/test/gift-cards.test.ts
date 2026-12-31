import assert from "node:assert/strict";
import { test } from "node:test";
import { atGiftCardSeller } from "../lib/gift-cards.ts";

test("gift-card sellers are found by whole words, and only when money was paid", () => {
  const at = (description: string, amountUsd = "-25.00", status = "success") => atGiftCardSeller({ id: "1", date: "", description, amountUsd, status, declineReason: null });
  for (const name of ["BITREFILL*8841", "Amazon Gift Card", "GIFTCARDS.COM", "eGifter Inc", "G2A.COM LIMITED", "Raise.com", "Apple e-gift"]) assert.ok(at(name), name);
  for (const name of ["Uber Trip", "Bag2All", "The Gift Shop", "Fundraise community", "Gifted Coffee", "Top-up"]) assert.ok(!at(name), name);
  assert.ok(!at("Bitrefill", "25.00"), "a refund");
  assert.ok(!at("Bitrefill", "-25.00", "declined"));
});
