// A load that everyone signed and Solana then did not take.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { CHANGE, startSite, type Site } from "./site.ts";

let on: Site;
before(async () => {
  process.env.SOLANA_CLUSTER = "devnet"; // for the links to the explorer
  on = await startSite(1450);
}, { timeout: 170_000 });
after(() => on?.stop());

test("a load that Solana did not take stays on the member's page, says that nothing was paid, and can be asked again", { timeout: 200_000 }, async () => {
  const [sam, maya, priya] = await Promise.all(["Sam", "Maya", "Priya"].map(on.openAs));
  const loads = sam.locator("section", { hasText: "Your loads" }).getByRole("listitem");
  const ask = async () => {
    await sam.goto(`${on.site}/${on.north.org}/card`);
    await sam.getByLabel("Amount to put on the card").fill("100");
    await sam.getByRole("button", { name: "See the full price" }).click();
    await sam.getByText("It was sent to Maya Lindqvist").waitFor();
    await maya.goto(`${on.site}/${on.north.org}/approvals`);
    await maya.getByRole("button", { name: "See the full price" }).click();
    await maya.getByText("Vibed fee").waitFor();
  };
  const sign = async () => {
    await maya.getByRole("button", { name: "Sign and load" }).click();
    await maya.getByText("Nothing is waiting for you.").waitFor();
    await sam.reload();
  };
  const limit = async (amount: string) => {
    await priya.goto(on.seat(2));
    await priya.getByRole("button", { name: "Change limits" }).click();
    await priya.getByLabel("Monthly limit").fill(amount);
    await priya.getByRole("button", { name: "Sign and save" }).click();
    await priya.locator("dd", { hasText: `$${amount}.00` }).first().waitFor(CHANGE);
  };
  await ask();
  await limit("60"); // while Maya looks at the price
  await sign();
  const refused = loads.filter({ hasText: "not taken by Solana. Nothing was paid, and you can ask again" });
  await refused.waitFor({ timeout: 90_000 });
  assert.equal(await refused.getByRole("link", { name: "See it on Solana" }).count(), 0, "Solana has nothing to show for it");
  await on.shoot(sam, "refused");

  await limit("312");
  await ask();
  await sign();
  const arrived = loads.filter({ hasText: "on the card" });
  await arrived.filter({ hasText: "$100.00" }).waitFor(CHANGE);
  assert.equal(await refused.count(), 1);

  // Too much for the month: the seat is named by its title, and both amounts have cents.
  await sam.reload();
  await sam.getByLabel("Amount to put on the card").fill("400");
  await sam.getByRole("button", { name: "See the full price" }).click();
  await sam.getByText(/^Sales rep has \$\d+\.\d\d left this month\. This needs \$41\d\.\d\d\.$/).waitFor();
});
