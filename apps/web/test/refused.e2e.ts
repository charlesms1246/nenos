// A load that everyone signed and Solana then did not take.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { CHANGE, startSite, type Site } from "./site.ts";

let on: Site;
/** Stands between the site and the card service, and can lose answers after the card service did its work. */
let lose = (_call: string) => false;
const between = createServer(async (req, res) => {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part);
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => name === "authorization" || name === "content-type")) as Record<string, string>;
  const answer = await fetch(on.north.local.api + req.url, { method: req.method, headers, body: parts.length ? Buffer.concat(parts) : undefined });
  const text = await answer.text();
  if (lose(`${req.method} ${req.url}`)) return void res.destroy();
  res.writeHead(answer.status, { "content-type": "application/json" }).end(text);
});
before(async () => {
  process.env.SOLANA_CLUSTER = "devnet"; // for the links to the explorer
  await new Promise<void>((done) => between.listen(5999, "127.0.0.1", done));
  on = await startSite(1450, { env: { CARD_SERVICE_URL: "http://127.0.0.1:5999" } });
}, { timeout: 170_000 });
after(async () => { between.close(); await on?.stop(); });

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
    await priya.locator("dt", { hasText: "Monthly limit" }).locator("+ dd", { hasText: `$${amount}.00` }).waitFor(CHANGE); // other figures can be the same
  };
  await ask();
  await limit("60"); // while Maya looks at the price
  // Both pages miss one look at the load, and go on looking.
  let missed = 0;
  lose = (call) => call.startsWith("GET /loads/") && missed++ < 2;
  await sign();
  const refused = loads.filter({ hasText: "not taken by Solana. Nothing was paid, and it can be asked for again" });
  await refused.waitFor({ timeout: 90_000 });
  assert.ok(missed > 2);
  assert.equal(await refused.getByRole("link", { name: "See it on Solana" }).count(), 0, "Solana has nothing to show for it");
  await on.shoot(sam, "refused");
  const signed = maya.locator("section", { hasText: "Loads you signed in the last hour" }).getByRole("listitem");
  await signed.filter({ hasText: "Sam Okoye (Sales rep): not taken by Solana. Nothing was paid" }).filter({ hasText: "$100.00" }).waitFor();
  await on.shoot(maya, "approvals-refused");
  await priya.goto(`${on.site}/${on.north.org}/approvals`);
  assert.equal(await priya.getByText("Loads you signed").count(), 0, "Priya signed nothing");

  await limit("312");
  await ask();
  await sign();
  const arrived = loads.filter({ hasText: "on the card" });
  await arrived.filter({ hasText: "$100.00" }).waitFor(CHANGE);
  assert.equal(await refused.count(), 1);
  await signed.filter({ hasText: "on the card" }).waitFor();
  assert.equal(await signed.count(), 2, "the first result is still there");

  // Too much for the month: the seat is named by its title, and both amounts have cents.
  await sam.reload();
  await sam.getByLabel("Amount to put on the card").fill("400");
  await sam.getByRole("button", { name: "See the full price" }).click();
  await sam.getByText(/^Sales rep has \$\d+\.\d\d left this month\. This needs \$41\d\.\d\d\.$/).waitFor();
});

test("a load that was sent is not asked for again when the answer gets lost", { timeout: 200_000 }, async () => {
  const [sam, maya] = await Promise.all(["Sam", "Maya"].map(on.openAs));
  const signed = maya.locator("section", { hasText: "Loads you signed in the last hour" }).getByRole("listitem");
  const sends: string[] = [];
  const ask = async (amount: string) => {
    await sam.goto(`${on.site}/${on.north.org}/card`);
    await sam.getByLabel("Amount to put on the card").fill(amount);
    await sam.getByRole("button", { name: "See the full price" }).click();
    await sam.getByText("It was sent to Maya Lindqvist").waitFor();
    await maya.goto(`${on.site}/${on.north.org}/approvals`);
    await maya.getByRole("button", { name: "See the full price" }).click();
    await maya.getByText("Vibed fee").waitFor();
  };
  // Only the answer to the signature is lost: the site looks, and goes on.
  await ask("60");
  lose = (call) => { if (call.endsWith("/submit")) sends.push(call); return call.endsWith("/submit"); };
  await maya.getByRole("button", { name: "Sign and load" }).click();
  await maya.getByText("Nothing is waiting for you.").waitFor();
  await signed.filter({ hasText: "on the card" }).filter({ hasText: "$60.00" }).waitFor(CHANGE);
  lose = () => false;

  // Nothing can be read either: the request stays, and the next try finds out.
  await ask("61");
  lose = (call) => { if (call.endsWith("/submit")) sends.push(call); return call.includes("/loads/"); };
  await maya.getByRole("button", { name: "Sign and load" }).click();
  await maya.getByRole("alert").filter({ hasText: "did not answer" }).waitFor();
  lose = (call) => { if (call.endsWith("/submit")) sends.push(call); return false; };
  await maya.reload();
  await maya.getByRole("button", { name: "See the full price" }).click();
  await maya.getByText("Nothing is waiting for you.").waitFor();
  await signed.filter({ hasText: "on the card" }).filter({ hasText: "$61.00" }).waitFor(CHANGE);
  assert.equal(sends.length, 2, "each load was sent once");
});
