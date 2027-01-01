// Three people with three wallets start from nothing: a company, a seat, a virtual card, and loads that succeed and fail.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { address, generateKeyPairSigner } from "@solana/kit";
import type { Page } from "playwright-core";
import { CHANGE, addSeat, cents, place, startSite, type Site } from "./site.ts";

let on: Site;
before(async () => { on = await startSite(1300, { empty: true }); }, { timeout: 170_000 });
after(async () => {
  await on?.stop();
  assert.deepEqual(on?.blocked, [], "the security policy stopped something on our own pages");
});

test("a company from nothing, with the at-risk figure right at each step", { timeout: 170_000 }, async () => {
  const [ownerKey, leadKey, memberKey] = await Promise.all([1, 2, 3].map(() => generateKeyPairSigner()));
  const { local } = on.north;
  await local.fake.control("/settings", { activation_ms: 3_600_000 }); // the test switches the new card on by hand

  const owner = await on.enter("owner", ownerKey);
  await owner.getByRole("link", { name: "Create a company" }).click();
  await owner.getByLabel("Company name").fill("Harbour Studio");
  await owner.getByLabel("Short code").fill("harb");
  await owner.getByLabel("Most that can leave the company account").fill("500");
  await owner.getByLabel("Largest single load").fill("200");
  await owner.getByLabel("Title").fill("Studio manager");
  await owner.getByLabel("Someone else").check();
  await owner.getByLabel("Name", { exact: true }).fill("Lena Fischer");
  await owner.getByLabel("Their wallet address").fill(leadKey.address);
  await on.shoot(owner, "start");
  await owner.getByLabel("confirmed this whole address").check();
  await owner.getByRole("button", { name: "Sign and create" }).click();
  await owner.getByRole("heading", { name: "Harbour Studio" }).waitFor(CHANGE);
  const home = owner.url(), org = home.split("/").at(-1)!;

  const riskOf = async (page: Page) => {
    await page.goto(home);
    const panel = page.locator("section", { hasText: "At risk now" });
    const [total, cards, canLeave, owed] = (await panel.locator(".figure, dd").allInnerTexts()).map(cents);
    assert.equal(total, cards + canLeave + owed);
    return { cards, canLeave, owed };
  };
  const deposit = async (usdc: string) => {
    await local.fund(address(org), { usdc });
    await sleep(2000); // pages share one read of the chain for a moment, and money from outside does not end that
  };
  assert.deepEqual(await riskOf(owner), { cards: 0, canLeave: 0, owed: 0 }, "an empty vault can lose nothing");
  await deposit("300");
  assert.deepEqual(await riskOf(owner), { cards: 0, canLeave: 30_000, owed: 0 }, "the vault is the lower figure");
  await deposit("700");
  assert.deepEqual(await riskOf(owner), { cards: 0, canLeave: 50_000, owed: 0 }, "the month's limit is the lower figure");

  const lead = await on.enter("lead", leadKey);
  await lead.getByRole("heading", { name: "Hello, Lena" }).waitFor(); // signing in leads to the dashboard, here of someone with a wallet
  await lead.goto(`${home}/seats/0`);
  await addSeat(lead, "Designer", "300", "60");
  await addSeat(lead, "Art director", "400", "100", true);
  await lead.goto(`${home}/seats/1`);
  await place(lead, "Tariq Aziz", memberKey.address);

  const member = await on.enter("member", memberKey);
  await member.getByRole("heading", { name: "Hello, Tariq" }).waitFor();
  const load = async (amount: string) => {
    await member.goto(`${home}/card`);
    await member.getByLabel(/amount on the card|Amount to put/).fill(amount);
  };
  await load("10");
  await member.getByLabel("Mobile number for payment codes").fill("+14155550177");
  await member.getByRole("button", { name: "See the full price" }).click();
  const first = cents(await member.locator(".load .price dd.total").innerText());
  await member.getByRole("button", { name: "Sign and load" }).click();
  await member.getByText("Your card is switching on.").waitFor(CHANGE);
  await on.shoot(member, "switching-on");
  const [made] = (await local.fake.control("/state")).cards;
  await fetch(`${local.fake.url}/sandbox/cards/${made.id}/activate`, { method: "POST", headers: { authorization: "Bearer vbd_test_local" }, body: "{}" });
  await member.locator("aside .figure", { hasText: "$10.00" }).waitFor(CHANGE);
  assert.deepEqual(await riskOf(lead), { cards: 1000, canLeave: 50_000 - first, owed: 0 });

  await load("100");
  await member.getByRole("button", { name: "See the full price" }).click();
  await member.getByText("It was sent to Lena Fischer (Studio manager).").waitFor();
  await lead.goto(`${home}/approvals`);
  await lead.getByRole("button", { name: "See the full price" }).click();
  const second = cents(await lead.locator(".price dd.total").innerText());
  await lead.getByRole("button", { name: "Sign and load" }).click();
  await lead.getByText("Nothing is waiting for you.").waitFor();
  await member.reload();
  await member.locator("aside .figure", { hasText: "$110.00" }).waitFor(CHANGE);
  const settled = { cards: 11_000, canLeave: 50_000 - first - second, owed: 0 };
  assert.deepEqual(await riskOf(lead), settled);

  // A load that the supplier fails: the money comes back and the limit with it. Nothing is tried again.
  await load("33");
  await member.getByRole("button", { name: "See the full price" }).click();
  await member.getByRole("button", { name: "Sign and load" }).waitFor();
  const payment = (await local.fake.control("/state")).payments.find((p: { amount_usd: number }) => p.amount_usd === 33);
  await local.fake.control(`/payments/${payment.id}`, { outcome: "failed" });
  await member.getByRole("button", { name: "Sign and load" }).click();
  await member.getByText("failed, returned to the company account. It can be loaded again").waitFor(CHANGE);
  await on.shoot(member, "failed-load");
  assert.deepEqual(await riskOf(lead), settled);

  // Moving the seat keeps what it loaded.
  await lead.goto(`${home}/seats/1`);
  const loaded = () => lead.locator("dt:text('Loaded this month') + dd").innerText();
  const kept = await loaded();
  assert.equal(cents(kept), first + second);
  await lead.getByRole("button", { name: "Move" }).click();
  await lead.getByLabel("Put it under").selectOption({ label: "Art director" });
  await lead.getByRole("button", { name: "Sign and move" }).click();
  await lead.locator(".crumbs", { hasText: "Art director" }).waitFor(CHANGE);
  assert.equal(await loaded(), kept);
  // The seats above it, before and now, cannot tell their own loads from the team's this month.
  for (const title of ["Art director"]) {
    await lead.locator(".crumbs").getByRole("link", { name: title }).click();
    await lead.getByText("cannot be told apart until").waitFor();
    assert.equal(await lead.getByText("By the team below").count(), 0);
  }
});
