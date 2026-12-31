// A link for an empty seat: it works once, seats nobody by itself, and ends with the person who made it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { generateKeyPairSigner } from "@solana/kit";
import { CHANGE, startSite, type Site } from "./site.ts";

let on: Site;
before(async () => { on = await startSite(1350); }, { timeout: 170_000 });
after(async () => {
  await on?.stop();
  assert.deepEqual(on?.blocked, [], "the security policy stopped something on our own pages");
});

test("an invited person answers with their own wallet, and is seated only after someone above signs", { timeout: 170_000 }, async () => {
  const [ines, priya] = await Promise.all(["Ines", "Priya"].map(on.openAs));
  const make = async (page: typeof ines) => {
    await page.goto(on.seat(6));
    await page.getByRole("button", { name: /^Make an? (new|invite) link$/ }).click();
    return page.locator("code", { hasText: "/invite/" }).innerText();
  };
  const stranger = await on.visitor();
  const refused = async (link: string) => { await stranger.goto(link); await stranger.getByRole("heading", { name: "This invite cannot be used" }).waitFor(); };

  const first = await make(ines);
  await stranger.goto(first);
  await stranger.getByRole("heading", { name: "Join Northwind" }).waitFor();
  assert.equal(await stranger.getByText("$").count(), 0, "a link shows no figures");
  await ines.reload();
  await ines.getByText("nobody has answered yet").waitFor();
  assert.equal(await ines.locator("code", { hasText: "/invite/" }).count(), 0, "shown once only");
  const link = await make(ines);
  await refused(first); // the new one took its place

  const noor = await generateKeyPairSigner(), page = await on.enter("Noor", noor);
  const old = await on.openAs("Ines"); // stays on the page as it was before the answer
  await old.goto(on.seat(6));
  await old.getByText("nobody has answered yet").waitFor();
  await page.goto(link);
  await on.shoot(page, "invite");
  await page.getByLabel("Your name").fill("Noor Aziz");
  await page.getByRole("button", { name: "Send my name and address" }).click();
  assert.equal((await page.getByLabel("Your address").innerText()).replace(/\s/g, ""), noor.address);
  await on.shoot(page, "invite-sent");
  const answered = async () => {
    await stranger.goto(link);
    await stranger.getByRole("heading", { name: "This invite was answered" }).waitFor();
    assert.ok(!/Northwind|Noor/.test(await stranger.locator("main").innerText()));
  };
  await answered();
  // Noor comes back without a sign-in, and goes on where they were.
  await page.context().clearCookies();
  await page.goto(link);
  await page.getByRole("heading", { name: "This invite was answered" }).waitFor();
  await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
  await page.getByRole("heading", { name: "One step left" }).waitFor();
  await old.getByRole("button", { name: "Make a new link" }).click();
  await old.getByText("Someone has answered the last link.").waitFor();
  const late = await on.enter("Late", await generateKeyPairSigner());
  await late.goto(link);
  await late.getByRole("heading", { name: "This invite cannot be used" }).waitFor();
  await page.goto(`${on.site}/${on.north.org}`);
  assert.equal(await page.getByText("Northwind").count(), 0, "an answer gives no access");

  await ines.goto(on.seat(6));
  await ines.getByRole("heading", { name: "Someone answered the invite" }).waitFor();
  await ines.getByText("They wrote the name “Noor Aziz”.").waitFor();
  await on.shoot(ines, "invite-answered");
  await ines.getByRole("button", { name: "Place someone" }).click();
  assert.equal((await ines.getByLabel("Address to compare").innerText()).replace(/\s/g, ""), noor.address);
  await ines.getByLabel("confirmed this whole address").check();
  await ines.getByRole("button", { name: "Sign and place" }).click();
  await ines.getByRole("link", { name: "Remove Noor Aziz" }).waitFor(CHANGE);
  await page.goto(link);
  await page.getByRole("heading", { name: "You have your seat" }).waitFor();
  await answered();
  await page.getByRole("link", { name: "Open my card" }).click();
  await page.getByRole("heading", { name: "My virtual card" }).waitFor();

  // An invite from someone who is then removed ends with them.
  await ines.getByRole("link", { name: "Remove Noor Aziz" }).click();
  await ines.getByRole("button", { name: "Sign and stop their loads" }).click();
  await ines.getByRole("button", { name: /take them off|empty/i }).click();
  await ines.getByRole("heading", { name: "The seat was emptied" }).waitFor(CHANGE);
  const last = await make(ines);
  await stranger.goto(last);
  await stranger.getByRole("heading", { name: "Join Northwind" }).waitFor();
  await stranger.getByText("open this page in your wallet’s own browser").waitFor();

  // A closed seat takes nobody.
  await priya.goto(on.seat(6));
  await priya.getByRole("button", { name: "Close branch" }).click();
  await priya.getByRole("button", { name: "Sign and close" }).click();
  await priya.getByText("This branch is closed.").waitFor(CHANGE);
  await refused(last);
  assert.equal(await priya.getByRole("button", { name: /invite link|new link/ }).count(), 0);
  await priya.getByRole("button", { name: "Reopen branch" }).click();
  await priya.getByRole("button", { name: "Sign and reopen" }).click();
  await priya.getByRole("button", { name: "Close branch" }).waitFor(CHANGE);

  await priya.goto(on.seat(4));
  await priya.getByRole("link", { name: "Remove Ines Duarte" }).click();
  await priya.getByRole("button", { name: "Sign and stop their loads" }).click();
  await priya.getByText("Their loads are stopped").waitFor();
  await refused(last);
});
