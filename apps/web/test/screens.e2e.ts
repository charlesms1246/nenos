// The main screens against the real card service and a local Solana node.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { generateKeyPairSigner } from "@solana/kit";
import { CHANGE, cents, startSite, type Site } from "./site.ts";

let on: Site;
before(async () => { on = await startSite(1100); }, { timeout: 170_000 });
after(() => on?.stop());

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
    assert.match(await page.locator(".load .price").innerText(), /Vibed fee\s+\$1\.50\s+Nenos fee\s+\$0\.50\s+Leaves the company vault\s+\$52\.00/);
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
    await page.getByRole("button", { name: "Add a seat below" }).click();
    await page.getByLabel("Title").fill("Data analyst");
    await page.getByLabel("Monthly limit").fill("120.50");
    await page.getByLabel("Largest single load").fill("40");
    await page.getByRole("button", { name: "Sign and add" }).click();
    await page.getByRole("link", { name: /Data analyst/ }).click(CHANGE);
    await page.getByRole("heading", { name: "Data analyst" }).waitFor();
    await page.getByRole("button", { name: "Place someone" }).click();
    await page.getByLabel("Name").fill("Noor Haddad");
    await page.getByLabel("Their wallet address").fill((await generateKeyPairSigner()).address);
    await page.getByRole("button", { name: "Sign and place" }).click();
    await page.locator(".person", { hasText: "Noor Haddad" }).waitFor(CHANGE);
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
    await page.getByRole("button", { name: "Reopen branch" }).waitFor();
    const dario = await on.openAs("Dario");
    await dario.getByRole("link", { name: "My card" }).click();
    await dario.getByText("You cannot load until it is reopened.").waitFor();
  });
});
