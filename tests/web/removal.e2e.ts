// A removal while a price is on the screen, and limits that promise more than the seat above has.
// Run `pnpm build` in apps/web first. CHROMIUM names a Chromium-based browser. Ports are moved by 2800.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { client, kit } from "../card-service/modules.ts";
import { CHANGE, startSite, type Site } from "../../apps/web/test/site.ts";

let on: Site;
before(async () => { on = await startSite(2800); }, { timeout: 170_000 });
after(async () => { await on?.stop(); });

test("20: a removal that starts while a load waits for its signature stops that load", { timeout: 120_000 }, async () => {
  const [sam, maya] = await Promise.all(["Sam", "Maya"].map(on.openAs));
  const rpc = kit.createSolanaRpc(on.north.local.rpc);
  const spent = async () => (await client.fetchSeatPath(rpc, on.north.org as any, 2)).map((s) => s.spent);
  const before = await spent();
  await sam.goto(`${on.site}/${on.north.org}/card`);
  await sam.getByLabel("Amount to put on the card").fill("20");
  await sam.getByRole("button", { name: "See the full price" }).click();
  const sign = sam.getByRole("button", { name: "Sign and load" });
  await sign.waitFor();

  await maya.goto(on.seat(2));
  await maya.getByRole("link", { name: "Remove Sam Okoye" }).click();
  await maya.getByRole("button", { name: "Sign and stop their loads" }).click();
  await maya.getByText("Frozen", { exact: true }).waitFor(CHANGE);

  await sign.click();
  await sam.getByRole("alert").filter({ hasText: /being removed/ }).waitFor();
  await sam.waitForTimeout(5000);
  assert.deepEqual(await spent(), before, "the load was paid");
});

test("N-2: limits below that add up to more than the seat has are shown beside it", { timeout: 60_000 }, async () => {
  const priya = await on.openAs("Priya");
  await priya.getByText("Limits below add up to $912.00").waitFor();
  await priya.goto(on.seat(1));
  await priya.getByText("These limits add up to $912.00, more than the $600.00 of this seat.").waitFor();
  await priya.goto(on.seat(4));
  await priya.getByRole("link", { name: /Backend engineer/ }).waitFor();
  assert.equal(await priya.getByText("These limits add up to").count(), 0, "said of a seat that promises less than it has");
});
