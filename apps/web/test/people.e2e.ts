// Approving larger loads, and removing people while their team keeps working.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";
import { generateKeyPairSigner } from "@solana/kit";
import type { Page } from "playwright-core";
import { CHANGE, cents, startSite, type Site } from "./site.ts";

let on: Site;
before(async () => { on = await startSite(1200); }, { timeout: 170_000 });
after(() => on?.stop());

const card = (name?: string) => `${on.site}/${on.north.org}/card${name ?? ""}`;
async function ask(page: Page, amount: string) {
  await page.goto(card());
  await page.getByLabel("Amount to put on the card").fill(amount);
  await page.getByRole("button", { name: "See the full price" }).click();
}
async function place(page: Page, seat: number, name: string, wallet: string) {
  await page.goto(on.seat(seat));
  await page.getByRole("button", { name: "Place someone" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Their wallet address").fill(wallet);
  await page.getByRole("button", { name: "Sign and place" }).click();
  await page.getByRole("link", { name: `Remove ${name}` }).waitFor(CHANGE);
}

describe("people", { concurrency: true }, () => {
  test("a manager approves and declines loads, is removed, and the team keeps loading", { timeout: 170_000 }, async () => {
    const [sam, dario, maya, priya] = await Promise.all(["Sam", "Dario", "Maya", "Priya"].map(on.openAs));
    await Promise.all([ask(sam, "100"), ask(dario, "120")]);
    for (const page of [sam, dario]) await page.getByText("It was sent to Maya Lindqvist (Sales lead).").waitFor();

    await maya.goto(`${on.site}/${on.north.org}/approvals`);
    const request = (name: string) => maya.getByRole("region", { name: `Request from ${name}` });
    await request("Sam Okoye").getByText("Load $100.00 on their virtual card").waitFor();
    await on.shoot(maya, "approvals");
    await request("Dario Conti").getByRole("button", { name: "Decline" }).click();
    await request("Dario Conti").waitFor({ state: "detached" });
    await dario.goto(card());
    await dario.getByText("declined by Maya Lindqvist").waitFor();

    await request("Sam Okoye").getByRole("button", { name: "See the full price" }).click();
    await request("Sam Okoye").getByText("Vibed fee").waitFor();
    await request("Sam Okoye").getByRole("button", { name: "Sign and load" }).click();
    await maya.getByText("Nothing is waiting for you.").waitFor();
    await sam.goto(card());
    // $45 less a $13.85 purchase, then the approved $100.
    await sam.locator("aside .figure", { hasText: "$131.15" }).waitFor(CHANGE);

    // Maya adds a seat for a wallet nobody knows. This is what the check of people below is for.
    await maya.goto(on.seat(1));
    await maya.getByRole("button", { name: "Add a seat below" }).click();
    await maya.getByLabel("Title").fill("Field agent");
    await maya.getByLabel("Monthly limit").fill("100");
    await maya.getByLabel("Largest single load").fill("50");
    await maya.getByRole("button", { name: "Sign and add" }).click();
    await maya.getByRole("link", { name: /Field agent/ }).waitFor(CHANGE);
    await place(maya, 7, "Alex Moreau", (await generateKeyPairSigner()).address);

    await priya.goto(on.seat(1));
    const loaded = async () => cents(await priya.locator("dt:text('Loaded this month') + dd").innerText());
    const before = await loaded();
    await priya.getByRole("link", { name: "Remove Maya Lindqvist" }).click();
    await priya.getByRole("button", { name: "Sign and stop their loads" }).click();
    await priya.getByText("$65.26 is on this card. We cannot move it back.").waitFor();
    await priya.getByText("Frozen", { exact: true }).waitFor();
    await maya.goto(card());
    await maya.getByText("You are being removed from this seat").waitFor();

    // Leaving and coming back loses nothing.
    await priya.goto(`${on.site}/${on.north.org}`);
    await priya.getByText("Removing Maya Lindqvist is not finished.").getByRole("link").click();
    await priya.getByRole("button", { name: "Sign and empty the seat" }).click();
    await priya.getByRole("heading", { name: "The seat was emptied" }).waitFor(CHANGE);

    // The team loads at once, before anyone new is in the seat.
    await ask(sam, "20");
    await sam.getByRole("button", { name: "Sign and load" }).click();
    await sam.locator("aside .figure", { hasText: "$151.15" }).waitFor(CHANGE);

    const row = (name: string) => priya.locator(".people li", { hasText: name });
    assert.match(await row("Sam Okoye").innerText(), /Placed by the owner/);
    assert.ok(await row("Sam Okoye").getByLabel("Keep").isChecked());
    assert.match(await row("Alex Moreau").innerText(), /Placed by Maya Lindqvist/);
    assert.ok(await row("Alex Moreau").getByLabel("Empty the seat").isChecked());
    await on.shoot(priya, "remove");
    await priya.getByRole("button", { name: "Empty 1 seat" }).click();
    await priya.getByRole("button", { name: "Keep everyone listed and finish" }).click(CHANGE);
    await priya.waitForURL(on.seat(1));
    assert.equal(await priya.getByText("is not finished").count(), 0);

    await place(priya, 1, "Noor Haddad", (await generateKeyPairSigner()).address);
    assert.match(await priya.locator(".badge").innerText(), /NWND-0001\.2$/);
    assert.equal(await loaded(), before + 2106, // an online card: 3.8% + $0.10 to Vibed, 1% to us
      "the seat keeps what was loaded, and counts the team's load made in between");
    await priya.goto(`${on.site}/${on.north.org}`);
    await priya.locator("section", { hasText: "At risk now" }).getByText("$65.26").waitFor();
    await maya.goto(`${on.site}/${on.north.org}`);
    await maya.getByText("You do not have a seat").or(maya.getByText(/not found|nothing here/i)).first().waitFor();
  });

  test("a manager cannot freeze a card in a seat they are not above", { timeout: 120_000 }, async () => {
    const ines = await on.openAs("Ines");
    await place(ines, 6, "Someone from sales", on.north.people.get("Dario")!.address);
    await ines.getByRole("link", { name: "Remove Someone from sales" }).click();
    await ines.getByRole("button", { name: "Sign and stop their loads" }).click();
    await ines.getByText("Someone above Contractor must handle it.").waitFor();
    await ines.getByRole("button", { name: "Sign and empty the seat" }).click();
    await ines.getByRole("button", { name: "Finish" }).waitFor(CHANGE);
    await ines.getByText("Someone above Contractor must handle it.").waitFor();
    await ines.getByRole("button", { name: "Finish" }).click();
    await ines.waitForURL(on.seat(6));
    const page = await on.openAs("Dario");
    await page.goto(card());
    await page.getByRole("button", { name: "Freeze", exact: true }).waitFor();
  });

  test("a phone number is kept only while an order waits for an approver", { timeout: 90_000 }, async () => {
    const [ines, priya] = await Promise.all(["Ines", "Priya"].map(on.openAs));
    const phones = () => {
      const db = new DatabaseSync(on.north.env.NENOS_WEB_DB, { readOnly: true });
      try { return db.prepare("select phone from request where phone is not null").all().map((r) => r.phone); } finally { db.close(); }
    };
    await ines.goto(card());
    await ines.getByLabel("Mobile number for payment codes").fill("+14155550199");
    await ines.getByLabel("First amount on the card").fill("320");
    await ines.getByRole("button", { name: "See the full price" }).click();
    await ines.getByText("It was sent to Priya Nair (Finance lead).").waitFor();
    assert.deepEqual(phones(), ["+14155550199"]);
    await priya.goto(`${on.site}/${on.north.org}/approvals`);
    await priya.getByRole("button", { name: "Decline" }).click();
    await priya.getByText("Nothing is waiting for you.").waitFor();
    assert.deepEqual(phones(), []);
  });
});
