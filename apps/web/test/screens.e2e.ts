// The main screens against the real card service and a local Solana node.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { generateKeyPairSigner } from "@solana/kit";
import { CHANGE, addSeat, cents, place, startSite, type Site } from "./site.ts";

let on: Site;
before(async () => { on = await startSite(1100); }, { timeout: 170_000 });
after(async () => {
  await on?.stop();
  assert.deepEqual(on?.blocked, [], "the security policy stopped something on our own pages");
});

describe("screens", { concurrency: true }, () => {
  test("a load: full price, a refusal, then the money on the card and off every limit", { timeout: 120_000 }, async () => {
    const page = await on.openAs("Maya");
    const [cookie] = await page.context().cookies();
    assert.deepEqual([cookie.httpOnly, cookie.sameSite], [true, "Strict"]);
    await on.shoot(page, "company-manager");
    assert.equal(await page.getByText("At risk now").count(), 0, "a manager below the top cannot read every card, so no figure is shown");

    await page.getByRole("link", { name: "My card" }).click();
    await page.getByRole("heading", { name: "My virtual card" }).waitFor();
    await on.shoot(page, "card");
    const balance = page.locator("aside .figure"), left = page.locator(".limits .num").first();
    const [cardBefore, leftBefore] = [cents(await balance.innerText()), cents(await left.innerText())];
    await page.getByLabel("Amount to put on the card").fill("50");
    await page.getByRole("button", { name: "See the full price" }).click();
    assert.match(await page.locator(".load .price").innerText(), /Vibed fee\s+\$1\.50\s+Nenos fee\s+\$0\.50\s+Leaves the company account\s+\$52\.00/);
    assert.equal(cents(await left.innerText()), leftBefore - 5200);

    on.refusing.add("Maya");
    await page.getByRole("button", { name: "Sign and load" }).click();
    await page.getByText("You did not sign, so nothing happened.").waitFor();
    on.refusing.delete("Maya");
    await page.getByRole("button", { name: "Sign and load" }).click();
    await page.getByText("on the card", { exact: true }).waitFor(CHANGE);
    await page.reload();
    assert.equal(cents(await balance.innerText()), cardBefore + 5000);
    assert.equal(cents(await left.innerText()), leftBefore - 5200);

    await page.getByLabel("Amount to put on the card").fill("599");
    await page.getByRole("button", { name: "See the full price" }).click();
    await page.locator(".load [role=alert]").waitFor();
  });

  test("a card: details need a signature and are not kept, freezing hides the load form", { timeout: 90_000 }, async () => {
    const page = await on.openAs("Tomasz");
    await page.getByRole("link", { name: "My card" }).click();
    const answer = page.waitForResponse((r) => r.url().endsWith("/secret/show"));
    await page.getByRole("button", { name: "Show card details" }).click();
    assert.equal((await answer).headers()["cache-control"], "no-store");
    await page.locator(".secret dd").first().waitFor();
    const outside = await fetch(`${on.site}/secret/show`, { method: "POST", headers: { cookie: "nenos=x" }, body: "{}" });
    assert.equal(outside.status, 403);

    await page.getByRole("button", { name: "Freeze" }).click();
    await page.getByText("This card is frozen.").waitFor();
    assert.equal(await page.getByLabel("Amount to put on the card").count(), 0);
    await page.getByRole("button", { name: "Unfreeze" }).click();
    await page.getByLabel("Amount to put on the card").waitFor();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("heading", { name: "Sign in to your company" }).waitFor();
  });

  test("a manager adds a seat below their own and places someone, but cannot change their own limits", { timeout: 120_000 }, async () => {
    const page = await on.openAs("Ines");
    await page.goto(on.seat(4));
    await page.getByRole("button", { name: "Add a seat below" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Change limits" }).count(), 0);
    await addSeat(page, "Data analyst", "120.50", "40");
    await page.getByRole("link", { name: /Data analyst/ }).click();
    await page.getByRole("heading", { name: "Data analyst" }).waitFor();
    await place(page, "Noor Haddad", (await generateKeyPairSigner()).address);
    assert.match(await page.locator(".badge").innerText(), /NWND-0007\.1$/);
  });

  test("the top seat sees what is at risk and changes one field of a seat below", { timeout: 90_000 }, async () => {
    const page = await on.openAs("Priya");
    const risk = page.locator("section", { hasText: "At risk now" });
    const [total, ...parts] = (await risk.locator(".figure, dd").allInnerTexts()).map(cents);
    assert.equal(total, parts.reduce((a, b) => a + b));
    await page.goto(on.seat(6));
    await page.getByRole("button", { name: "Change limits" }).click();
    await page.getByLabel("Monthly limit").fill("90");
    await page.getByRole("button", { name: "Sign and save" }).click();
    const terms = page.locator("section", { hasText: "Largest single load" }).locator("dd");
    await page.locator("dd", { hasText: "$90.00" }).waitFor(CHANGE);
    assert.deepEqual((await terms.allInnerTexts()).slice(0, 4), ["$90.00", "$0.00", "$60.00", "No"]);
  });

  test("closing a branch stops loads there and can be undone from above", { timeout: 90_000 }, async () => {
    const page = await on.openAs("Priya");
    await page.goto(on.seat(3));
    await page.getByRole("button", { name: "Close branch" }).click();
    await page.getByRole("button", { name: "Sign and close" }).click();
    await page.getByText("This branch is closed.").waitFor(CHANGE);
    await page.getByText("0 of 1 card in this branch frozen.").waitFor();
    await page.getByRole("button", { name: "Freeze every card in this branch" }).click();
    await page.getByText("1 of 1 card in this branch frozen.").waitFor();
    const dario = await on.openAs("Dario");
    await dario.getByRole("link", { name: "My card" }).click();
    await dario.getByText("You cannot load until it is reopened.").waitFor();
    await dario.getByText("Someone above you froze this card.").waitFor();
    await page.getByRole("button", { name: "Reopen branch" }).click();
    await page.getByRole("button", { name: "Sign and reopen" }).click();
    await page.getByRole("button", { name: "Close branch" }).waitFor(CHANGE);
    await page.getByRole("button", { name: "Unfreeze" }).click();
    await page.getByRole("button", { name: "Freeze", exact: true }).waitFor();
    await dario.reload();
    await dario.getByLabel("Amount to put on the card").waitFor();
  });

  test("the owner can look but not change, and copies commands for the owner tool", { timeout: 60_000 }, async () => {
    const page = await on.openAs("Owner");
    await page.getByText("At risk now").waitFor();
    await page.getByText(`nenos-owner withdraw --amount all --org ${on.north.org}`).waitFor();
    await on.shoot(page, "owner");
    await page.goto(on.seat(1));
    await page.getByRole("heading", { name: "Sales lead" }).waitFor();
    for (const name of ["Change limits", "Add a seat below", "Move", "Close branch"]) assert.equal(await page.getByRole("button", { name }).count(), 0, name);
  });

  test("card activity downloads as CSV with the rows on the screen, for those who may see it", { timeout: 60_000 }, async () => {
    const page = await on.openAs("Ines");
    await page.goto(on.seat(5));
    const rows = await page.locator("tbody tr").count();
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download as CSV" }).click()]);
    const lines = (await (await import("node:fs/promises")).readFile(await file.path(), "utf8")).trim().split("\r\n");
    assert.equal(lines.length, rows + 1);
    assert.match(lines.find((l) => l.includes("Cloudflare"))!, /,-40(\.00?)?,"success","","NWND-0005\.1","Backend engineer","Tomasz Zielinski"/);
    const other = await page.request.get(`${on.seat(1)}/activity.csv`);
    assert.equal(other.status(), 403);
  });

  test("a purchase at a gift-card seller is marked, and counted only for those above", { timeout: 60_000 }, async () => {
    const card = (await on.north.local.fake.control("/state")).cards.find((c: { transactions: { description: string }[] }) => c.transactions.some((t) => t.description === "Hetzner Online"));
    const bought = await fetch(`${on.north.local.fake.url}/sandbox/cards/${card.id}/transactions`, {
      method: "POST", headers: { authorization: "Bearer vbd_test_local", "content-type": "application/json" }, body: JSON.stringify({ merchant: "BITREFILL*8841", amount_usd: "20" }),
    });
    assert.equal(bought.status, 200);
    const [ines, tomasz, sam] = await Promise.all(["Ines", "Tomasz", "Sam"].map(on.openAs));
    await ines.getByRole("heading", { name: "1 purchase at gift-card sellers" }).waitFor();
    await on.shoot(ines, "gift-cards");
    await ines.getByRole("link", { name: "Tomasz Zielinski, Backend engineer" }).click();
    await ines.getByRole("row", { name: /BITREFILL/ }).getByText("Known gift-card seller").waitFor();
    for (const page of [tomasz, sam]) {
      await page.waitForLoadState("networkidle");
      assert.equal(await page.getByText("gift-card sellers").count(), 0);
    }
  });

  test("without DEMO_URL there is no trial and no wallet inside the page", { timeout: 60_000 }, async () => {
    const page = await on.visitor();
    const scripts: Promise<string>[] = [];
    page.on("response", (r) => { if (r.request().resourceType() === "script") scripts.push(r.text()); });
    for (const path of ["", "/check"]) await page.goto(on.site + path, { waitUntil: "networkidle" });
    const signedIn = await on.openAs("Sam");
    signedIn.on("response", (r) => { if (r.request().resourceType() === "script") scripts.push(r.text()); });
    await signedIn.reload({ waitUntil: "networkidle" });
    const texts = await Promise.all(scripts);
    assert.ok(texts.length > 5);
    for (const text of texts) assert.ok(!text.includes("Nenos test wallet"), "a script of the real product holds the test wallet");
    assert.equal(await page.getByRole("button", { name: "Try it with test money" }).count(), 0);
    assert.equal((await page.request.get(`${on.site}/demo/step?org=${on.north.org}`)).status(), 404);
  });
});
