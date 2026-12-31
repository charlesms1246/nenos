// Approving larger loads, and removing people while their team keeps working.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";
import { generateKeyPairSigner } from "@solana/kit";
import type { Page } from "playwright-core";
import { CHANGE, addSeat, cents, place, startSite, type Site } from "./site.ts";

let on: Site;
before(async () => { on = await startSite(1200); }, { timeout: 170_000 });
after(async () => {
  await on?.stop();
  assert.deepEqual(on?.blocked, [], "the security policy stopped something on our own pages");
});

const card = (name?: string) => `${on.site}/${on.north.org}/card${name ?? ""}`;
async function ask(page: Page, amount: string) {
  await page.goto(card());
  await page.getByLabel("Amount to put on the card").fill(amount);
  await page.getByRole("button", { name: "See the full price" }).click();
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
    await maya.getByText("Zoom.us").waitFor();
    assert.equal(await maya.getByRole("heading", { name: "Payments that repeat" }).count(), 0, "only for those above");
    await addSeat(maya, "Field agent", "100", "50");
    await maya.goto(on.seat(7));
    await place(maya, "Alex Moreau", (await generateKeyPairSigner()).address);
    // Alex is a contractor, so the time ends by itself.
    const lastDay = new Date(Date.now() + 40 * 86_400_000);
    await maya.getByRole("button", { name: "Change limits" }).click();
    await maya.getByLabel("Last day, if you know it").fill(lastDay.toISOString().slice(0, 10));
    await maya.getByRole("button", { name: "Sign and save" }).click();
    await maya.getByText("Last day of Alex Moreau").waitFor(CHANGE);
    await maya.getByText(lastDay.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }), { exact: true }).waitFor();

    // Maya can show her ID now. A second check stays open for later.
    const guard = await on.visitor();
    const startCheck = async () => {
      await guard.goto(`${on.site}/check`);
      await guard.getByRole("button", { name: "Start a check" }).click();
      const link = guard.locator("code", { hasText: "/check/sign/" });
      await link.filter({ hasText: "http" }).waitFor();
      return link.innerText();
    };
    await maya.goto(await startCheck());
    await maya.getByText("Only sign if you are talking to the person who sent this link right now.").waitFor();
    await on.shoot(maya, "check-sign");
    await maya.getByRole("button", { name: "Sign and show" }).click();
    await guard.getByRole("heading", { name: "This ID is valid now" }).waitFor();
    assert.match(await guard.locator(".facts").innerText(), /NWND-0001\.1[\s\S]*Title, stated by the organisation\s+Sales lead/);
    await on.shoot(guard, "check-valid");
    const firstCheck = guard.url();
    await maya.goto(await startCheck());
    await maya.getByRole("button", { name: "Sign and show" }).waitFor();
    const secondCheck = guard.url();

    // A request that is already waiting for Maya when she goes.
    await ask(sam, "70");
    await sam.getByText("It was sent to Maya Lindqvist (Sales lead).").waitFor();

    // What Sam keeps with a purchase is seen above, and only Sam may change it.
    await sam.goto(on.seat(2));
    await sam.getByText("1 purchase has no receipt or note.").waitFor();
    await sam.getByRole("button", { name: "Add details for Uber Trip" }).click();
    await sam.getByLabel("Receipt").setInputFiles({ name: "x.exe", mimeType: "image/png", buffer: Buffer.from("not a picture") });
    await sam.getByText("Choose a JPEG, PNG, WebP or PDF file.").waitFor();
    await sam.getByLabel("Receipt").setInputFiles({ name: "x.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 made up") });
    await sam.getByRole("button", { name: "Delete the receipt" }).waitFor();
    await sam.getByLabel("Note").fill("Taxi to a client");
    await sam.getByLabel("Category").selectOption("Travel");
    await on.shoot(sam, "note");
    await sam.getByRole("button", { name: "Save" }).click();
    await sam.getByText("Travel: Taxi to a client").waitFor();
    assert.equal(await sam.getByText("no receipt or note").count(), 0);
    await priya.goto(on.seat(2));
    await priya.getByText("Travel: Taxi to a client").waitFor();
    assert.equal(await priya.getByRole("button", { name: /details for/ }).count(), 0);
    const [receipt] = await Promise.all([priya.waitForEvent("download"), priya.getByRole("link", { name: "Download the receipt for Uber Trip" }).click()]);
    assert.match(receipt.suggestedFilename(), /^receipt-[\d-]+\.pdf$/);

    await priya.goto(on.seat(1));
    const loaded = async () => cents(await priya.locator("dt:text('Loaded this month') + dd").innerText());
    const before = await loaded();
    // Payments that repeat: for those above only, and on the removal page before and after the first signature.
    const zoom = priya.getByRole("listitem").filter({ hasText: "a known subscription service" });
    await priya.getByRole("heading", { name: "Payments that repeat" }).waitFor();
    assert.match(await zoom.innerText(), /^Zoom\.us[^]*\$15\.99$/);
    assert.equal(await zoom.getByText("May stop").count(), 0, "nobody is leaving yet");
    await priya.getByRole("link", { name: "Remove Maya Lindqvist" }).click();
    await zoom.getByText("May stop").waitFor();
    assert.equal(await priya.getByText("LinkedIn").count(), 0, "a declined payment");
    await on.shoot(priya, "may-stop");
    await priya.getByRole("button", { name: "Sign and stop their loads" }).click();
    await priya.getByText("$65.26 is on this card. We cannot move it back.").waitFor();
    await priya.getByText("Frozen", { exact: true }).waitFor();
    await zoom.getByText("May stop").waitFor();
    await guard.goto(firstCheck);
    await guard.getByRole("heading", { name: "This ID is not valid" }).waitFor();
    await maya.getByRole("button", { name: "Sign and show" }).click();
    await guard.goto(secondCheck);
    await guard.getByRole("heading", { name: "This ID is not valid" }).waitFor();
    assert.equal(await guard.getByText("Sales lead").count(), 0);
    await maya.goto(card());
    await maya.getByText("You are being removed from this seat").waitFor();
    await maya.goto(on.seat(1));
    await maya.getByText("You are being removed from this seat, so your card is not shown here.").waitFor();
    const owner = await on.openAs("Owner");
    await owner.goto(on.seat(1));
    await owner.getByText("The card of Maya Lindqvist is frozen.").waitFor();
    await owner.context().close();
    await maya.goto(`${on.site}/${on.north.org}/approvals`);
    assert.equal(await maya.getByRole("button", { name: "See the full price" }).count(), 0);

    await priya.goto(on.seat(1));
    await priya.getByText("The card of Maya Lindqvist is frozen.").waitFor();
    // It moved up to the next manager.
    await priya.goto(`${on.site}/${on.north.org}/approvals`);
    const moved = priya.getByRole("region", { name: "Request from Sam Okoye" });
    await moved.getByRole("button", { name: "See the full price" }).click();
    await moved.getByRole("button", { name: "Sign and load" }).click();
    await moved.waitFor({ state: "detached" });
    await priya.getByText(/^Sam Okoye \(Sales rep\): (sending|on its way|on the card)$/).waitFor(); // it does not just vanish
    await sam.goto(card());
    await sam.locator("aside .figure", { hasText: "$201.15" }).waitFor(CHANGE);

    // Leaving and coming back loses nothing.
    await priya.goto(`${on.site}/${on.north.org}`);
    await priya.getByText("Removing Maya Lindqvist is not finished.").getByRole("link").click();
    await priya.getByRole("button", { name: "Sign and empty the seat" }).click();
    await priya.getByRole("heading", { name: "The seat was emptied" }).waitFor(CHANGE);

    // The team loads at once, before anyone new is in the seat.
    await ask(sam, "20");
    await sam.getByRole("button", { name: "Sign and load" }).click();
    await sam.locator("aside .figure", { hasText: "$221.15" }).waitFor(CHANGE);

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

    await place(priya, "Noor Haddad", (await generateKeyPairSigner()).address);
    assert.match(await priya.locator(".title .badge").innerText(), /NWND-0001\.2$/);
    // What Maya bought stays with Maya, not with the next person.
    const earlier = priya.locator("#earlier");
    await earlier.getByText("Maya Lindqvist").waitFor();
    await earlier.getByRole("cell", { name: "Trainline London" }).waitFor();
    await priya.getByText("There is no virtual card in this seat yet.").waitFor();
    const file = await priya.request.get(new URL((await earlier.getByRole("link", { name: "Download as CSV" }).getAttribute("href"))!, on.site).href);
    assert.match(await file.text(), /Trainline London.*"NWND-0001\.1","Sales lead","Maya Lindqvist"/);
    await on.shoot(priya, "earlier");
    assert.equal(await loaded(), before + 7346 + 2106, // $70 and $20 on an online card: 3.8% + $0.10 to Vibed, 1% to us
      "the seat keeps what was loaded, and counts the team's load made in between");
    await priya.goto(`${on.site}/${on.north.org}`);
    await priya.locator("section", { hasText: "At risk now" }).getByText(/Not counted: \$(65\.26|163\.66) left/).waitFor(); // the second when Tomasz is already out
    await maya.goto(`${on.site}/${on.north.org}`);
    await maya.getByText("You do not have a seat").or(maya.getByText(/not found|nothing here/i)).first().waitFor();
  });

  test("a manager cannot freeze a card in a seat they are not above", { timeout: 120_000 }, async () => {
    const ines = await on.openAs("Ines");
    await ines.goto(on.seat(6));
    await place(ines, "Someone from sales", on.north.people.get("Dario")!.address);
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
    await priya.getByText("the number ending in 0199").waitFor();
    await priya.getByRole("button", { name: "Decline" }).click();
    await priya.getByText("Nothing is waiting for you.").waitFor();
    assert.deepEqual(phones(), []);
  });

  test("a card that could not be frozen reads still usable, and the removal cannot be finished until it is", { timeout: 120_000 }, async () => {
    const ines = await on.openAs("Ines");
    const { local, login, people, org } = on.north;
    const { card: { id } } = await (await fetch(`${local.api}/orgs/${org}/seats/5/card`, { headers: { authorization: `Bearer ${await login(people.get("Tomasz")!)}` } })).json();
    await local.fake.control("/fault", { method: "POST", path: `/cards/${id}/freeze$`, status: 500, code: "INTERNAL", times: 60 });
    await ines.goto(on.seat(5));
    await ines.getByRole("link", { name: "Remove Tomasz Zielinski" }).click();
    await ines.getByRole("button", { name: "Sign and stop their loads" }).click();
    await ines.getByText("Still usable", { exact: true }).waitFor(CHANGE);
    await ines.getByText("$98.40 is on this card and can be spent.").waitFor();
    await ines.getByRole("button", { name: "Sign and empty the seat" }).click();
    const finish = ines.getByRole("button", { name: "Finish" });
    await finish.waitFor(CHANGE);
    assert.ok(await finish.isDisabled());
    await on.shoot(ines, "still-usable");
    // The next person comes and goes while the first card still works. Both removals wait for it.
    await ines.goto(on.seat(5));
    await place(ines, "Vera Lund", (await generateKeyPairSigner()).address);
    await ines.getByRole("link", { name: "Remove Vera Lund" }).click();
    await ines.getByRole("button", { name: "Sign and stop their loads" }).click();
    await ines.getByRole("button", { name: "Sign and empty the seat" }).click();
    await finish.waitFor(CHANGE);
    await ines.locator(".people li", { hasText: "Tomasz Zielinski" }).getByText("Still usable").waitFor();
    assert.ok(await finish.isDisabled());
    // The supplier works again. The page follows by itself.
    // Every forced failure but the last is used up here, so the freeze that works is the card service's own.
    for (;;) {
      const [{ times }] = (await local.fake.control("/state")).faults;
      if (times <= 1) break;
      await Promise.all(Array.from({ length: times - 1 }, () => fetch(`${local.fake.url}/cards/${id}/freeze`, { method: "POST", headers: { authorization: "Bearer vbd_test_local" }, body: "{}" })));
    }
    await ines.getByText("Frozen", { exact: true }).waitFor({ timeout: 60_000 });
    await finish.click();
    await ines.waitForURL(on.seat(5));
    assert.equal(await ines.getByText("is not finished").count(), 0);
  });
});
