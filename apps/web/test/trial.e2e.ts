// The public trial: a new visitor with no wallet loads a card, approves a larger load and replaces a person.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { generateKeyPairSigner } from "@solana/kit";
import type { Page } from "playwright-core";
import { A_DAY } from "../lib/visits.ts";
import { CHANGE, cents, startSite, type Site } from "./site.ts";

let on: Site;
before(async () => { on = await startSite(1400, { companies: 6 }); }, { timeout: 170_000 });
after(async () => {
  await on?.stop();
  assert.deepEqual(on?.blocked, [], "the security policy stopped something on our own pages");
});

async function visit(width: number): Promise<Page> {
  const page = await on.visitor();
  await page.setViewportSize({ width, height: 900 });
  const fits = async (what: string) => assert.deepEqual(await page.evaluate((w) => document.documentElement.scrollWidth <= w ? [] : [...document.querySelectorAll("body *")]
    .filter((e) => e.getBoundingClientRect().right > w + 1 && !e.closest(".people-row")).map((e) => `${e.tagName}.${e.className} ${e.textContent!.slice(0, 30)}`), width), [], `${what} is wider than ${width}`);
  const shoot = async (file: string) => { await fits(file); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${file}-${width}.png` }); };
  const bar = page.getByRole("region", { name: "Test wallet" });

  await page.goto(on.site);
  await page.getByRole("heading", { name: "One company account. A card for everyone." }).waitFor();
  assert.equal(await bar.count(), 0);
  await shoot("trial-home");
  await page.getByRole("button", { name: "Try it with test money" }).click();
  await bar.getByText("Sam is a sales rep. Load $50 on Sam's card").waitFor();
  assert.ok(await page.getByText("a stand-in for Vibed").isVisible());
  await shoot("trial-company");

  // A link opened in another tab has no keys, and says so.
  const tab = await page.context().newPage();
  await tab.goto(page.url());
  await tab.getByText("only that tab has the test keys").waitFor();
  await tab.close();
  // Going home does not lose the company.
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Go on with your test company" }).click();

  await bar.getByRole("button", { name: "Open Sam's card as Sam" }).click();
  await page.getByRole("heading", { name: "My virtual card" }).waitFor();
  const balance = page.locator("aside .figure");
  const had = cents(await balance.innerText());
  await page.getByLabel("Amount to put on the card").fill("50");
  await page.getByRole("button", { name: "See the full price" }).click();
  await page.getByRole("button", { name: "Sign and load" }).click();
  await page.getByText("on the card", { exact: false }).locator("visible=true").first().waitFor();
  await page.waitForFunction((want) => Math.round(Number(document.querySelector("aside .figure")!.textContent!.replace(/[^\d.]/g, "")) * 100) === want, had + 5000, CHANGE);
  assert.match((await page.getByRole("link", { name: "See it on Solana" }).getAttribute("href"))!, /^https:\/\/explorer\.solana\.com\/tx\/\w{80,}\?cluster=devnet$/);
  await shoot("trial-loaded");

  // More than Sam may sign for goes to the manager. Sam's button is not offered here, on Sam's own page.
  await bar.getByText("Now ask for $100.").waitFor();
  assert.equal(await bar.getByRole("button", { name: "Open Sam's card" }).count(), 0);
  await page.getByLabel("Amount to put on the card").fill("100");
  await page.getByRole("button", { name: "See the full price" }).click();
  await page.getByText("It was sent to Maya Lindqvist (Sales lead).").waitFor();
  await bar.getByRole("button", { name: "Open the request as Maya" }).click();
  await page.getByRole("heading", { name: "Approvals" }).waitFor(); // the page before has a price button too
  await page.getByRole("button", { name: "See the full price" }).click();
  await page.getByRole("button", { name: "Sign and load" }).click();

  await bar.getByRole("button", { name: "Open Maya's seat as Priya" }).click();
  await page.getByRole("link", { name: "Remove Maya Lindqvist" }).click();
  await page.getByRole("button", { name: "Sign and stop their loads" }).click();
  await page.getByRole("button", { name: "Sign and empty the seat" }).click();
  await page.getByRole("heading", { name: "The seat was emptied" }).waitFor(CHANGE);
  const dario = page.locator(".people li", { hasText: "Dario Conti" });
  await dario.getByText("Placed by Maya Lindqvist").waitFor();
  assert.ok(await dario.getByLabel("Empty the seat").isChecked());
  await bar.getByText("Maya placed Dario").waitFor();
  await shoot("trial-review");
  await page.getByRole("button", { name: "Empty 1 seat" }).click();
  await page.getByRole("button", { name: "Keep everyone listed and finish" }).click(CHANGE);

  await bar.getByText("Put Leo in the seat.").waitFor(CHANGE); // finishing leads to the seat itself
  await page.getByRole("button", { name: "Place someone" }).click();
  await page.getByRole("button", { name: "Fill in Leo Marchetti" }).click();
  await page.getByLabel("confirmed this whole address").check();
  await page.getByRole("button", { name: "Sign and place" }).click();
  await page.locator(".badge", { hasText: "NWND-0001.2" }).waitFor(CHANGE);

  await bar.getByText("That was it").waitFor();
  assert.equal(await bar.getByRole("link", { name: "See what was tested" }).getAttribute("href"), "/proof");
  await shoot("trial-end");
  // Sam's budget and card are as before, and a larger load now goes to the new person in the seat.
  await bar.getByRole("button", { name: "Sam", exact: true }).click();
  await page.getByRole("heading", { name: "My virtual card" }).waitFor();
  assert.equal(cents(await balance.innerText()), had + 15000);
  await page.getByLabel("Amount to put on the card").fill("70");
  await page.getByRole("button", { name: "See the full price" }).click();
  await page.getByText("It was sent to Leo Marchetti (Sales lead).").waitFor();
  return page;
}

describe("the trial", { concurrency: true }, () => {
  for (const width of [1440, 390]) test(`a visitor without a wallet plays it through at ${width} pixels`, { timeout: 150_000 }, async () => {
    const page = await visit(width);
    // The keys are in this tab and nowhere else.
    const kept: { people: { key: string }[] } = JSON.parse((await page.evaluate(() => sessionStorage.getItem("nenos-demo")))!);
    assert.equal(kept.people.length, 7);
    const file = on.north.env.NENOS_WEB_DB;
    const stored = [file, `${file}-wal`].map((f) => readFileSync(f, "latin1")).join("");
    const shown = await page.content();
    for (const key of on.demo!.keys) assert.ok(!stored.includes(key) && !shown.includes(key) && !page.url().includes(key));

    // A new card is offered as online only, and a changed request is refused.
    const bar = page.getByRole("region", { name: "Test wallet" });
    await bar.getByRole("button", { name: "Leo" }).click();
    await page.locator(".me", { hasText: "Leo Marchetti" }).waitFor({ state: "attached" });
    await page.getByRole("link", { name: "My card" }).click();
    await page.getByRole("heading", { name: "Order your virtual card" }).waitFor();
    assert.equal(await page.getByLabel("Standard").count(), 0);

    await bar.getByRole("button", { name: "Close the steps" }).click();
    await bar.getByRole("button", { name: "Show the steps" }).waitFor();
    await bar.getByRole("button", { name: "End the trial" }).click();
    const ending = page.getByRole("dialog", { name: "End the trial?" });
    await ending.getByText("This test company cannot be opened again.").waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/trial-ending-${width}.png` });
    await ending.getByRole("button", { name: "Stay in the trial" }).click();
    assert.ok(await page.evaluate(() => sessionStorage.getItem("nenos-demo")));
    await bar.getByRole("button", { name: "End the trial" }).click();
    await ending.getByRole("button", { name: "End the trial" }).click();
    await page.getByRole("button", { name: "Try it with test money" }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("nenos-demo")), null);
  });

  /** Each from an address of their own. */
  const begin = async (address: string) => {
    const page = await on.visitor();
    await page.setExtraHTTPHeaders({ "x-forwarded-for": address });
    await page.goto(on.site);
    await page.getByRole("button", { name: "Try it with test money" }).click();
    const bar = page.getByRole("region", { name: "Test wallet" });
    await bar.getByText("Sam is a sales rep.").waitFor();
    return { page, bar };
  };
  test("someone who removes Maya first is not sent back to the loads", { timeout: 150_000 }, async () => {
    const { page, bar } = await begin("198.51.100.1");
    await bar.getByRole("button", { name: "Priya" }).click();
    await page.getByRole("link", { name: /^Sales lead/ }).click();
    await page.getByRole("link", { name: "Remove Maya Lindqvist" }).click();
    await page.getByRole("button", { name: "Sign and stop their loads" }).click();
    await page.getByRole("button", { name: "Sign and empty the seat" }).click();
    await bar.getByText("Maya placed Dario").waitFor(CHANGE);
    await page.getByRole("button", { name: "Empty 1 seat" }).click();
    await page.getByRole("button", { name: "Keep everyone listed and finish" }).click(CHANGE);
    await bar.getByText("Put Leo in the seat.").waitFor(CHANGE);
    await bar.getByRole("button", { name: "Maya" }).click();
    await page.getByText("Maya was removed and sees nothing of this company any more.").waitFor();
    // A page that does not exist is still just that for someone with a seat.
    await bar.getByRole("button", { name: "Priya", exact: true }).click();
    await page.locator(".me", { hasText: "Priya Nair" }).waitFor({ state: "attached" });
    await page.goto(`${on.site}/nothing`);
    await page.getByRole("heading", { name: "Nothing here for you" }).waitFor();
  });
  test("Leo has no seat, answers an invite in the same tab, and gets one", { timeout: 150_000 }, async () => {
    const { page, bar } = await begin("198.51.100.4");
    await bar.getByRole("button", { name: "Leo" }).click();
    await page.getByText("Leo has no seat yet. Act as Priya and put Leo in one.").waitFor();
    await on.shoot(page, "trial-leo-no-seat");
    await bar.getByRole("button", { name: "Priya", exact: true }).click();
    await page.getByRole("link", { name: /^Test engineer/ }).click();
    await page.getByRole("button", { name: "Make an invite link" }).click();
    await page.getByText("and act as Leo.").waitFor();
    await on.shoot(page, "trial-leo-link");
    await page.getByRole("link", { name: "open the link in this tab" }).click();
    await page.getByRole("heading", { name: "Join a test company" }).waitFor();
    const link = page.url();
    await bar.getByRole("button", { name: "Leo" }).click();
    await bar.getByText("You are Leo").waitFor();
    assert.equal(page.url(), link, "switching left the invite");
    await page.getByLabel("Your name").fill("Leo Marchetti");
    await page.getByRole("button", { name: "Send my name and address" }).click();
    await page.getByRole("heading", { name: "One step left" }).waitFor();
    await bar.getByRole("button", { name: "Priya", exact: true }).click();
    await page.getByRole("heading", { name: "Someone answered this invite" }).waitFor();
    await on.shoot(page, "trial-leo-answered");
    await page.getByRole("link", { name: "Open the seat" }).click();
    await page.getByRole("button", { name: "Place someone" }).click();
    await page.getByLabel("confirmed this whole address").check();
    await page.getByRole("button", { name: "Sign and place" }).click();
    await page.getByRole("link", { name: "Remove Leo Marchetti" }).waitFor(CHANGE);
    await bar.getByRole("button", { name: "Leo" }).click();
    await page.locator(".me", { hasText: "Leo Marchetti" }).waitFor({ state: "attached" });
    assert.ok(page.url().endsWith(JSON.parse((await page.evaluate(() => sessionStorage.getItem("nenos-demo")))!).org));
  });
  test("a request that Maya declines counts as answered", { timeout: 150_000 }, async () => {
    const { page, bar } = await begin("198.51.100.2");
    await bar.getByRole("button", { name: "Open Sam's card as Sam" }).click();
    await page.getByLabel("Amount to put on the card").fill("50");
    await page.getByRole("button", { name: "See the full price" }).click();
    await page.getByRole("button", { name: "Sign and load" }).click();
    await bar.getByText("Now ask for $100.").waitFor(CHANGE);
    await page.getByLabel("Amount to put on the card").fill("100");
    await page.getByRole("button", { name: "See the full price" }).click(CHANGE);
    await bar.getByRole("button", { name: "Open the request as Maya" }).click();
    await page.getByRole("button", { name: "Decline" }).click();
    await bar.getByText("People change too.").waitFor();
  });
  test("a real person who takes a seat by invite is not told to look for test keys", { timeout: 150_000 }, async () => {
    const { page, bar } = await begin("198.51.100.3");
    await bar.getByRole("button", { name: "Priya" }).click();
    await page.getByRole("link", { name: /^Test engineer/ }).click();
    await page.getByRole("button", { name: "Make an invite link" }).click();
    const link = await page.locator("code", { hasText: "/invite/" }).innerText();
    const noor = await on.enter("Noor", await generateKeyPairSigner());
    await noor.goto(link);
    await noor.getByRole("heading", { name: "Join a test company" }).waitFor();
    await noor.getByLabel("Your name").fill("Noor Aziz");
    await noor.getByRole("button", { name: "Send my name and address" }).click();
    await noor.getByRole("heading", { name: "One step left" }).waitFor();
    await page.reload();
    await page.getByRole("heading", { name: "Someone answered the invite" }).waitFor();
    await page.getByRole("button", { name: "Place someone" }).click();
    await page.getByLabel("confirmed this whole address").check();
    await page.getByRole("button", { name: "Sign and place" }).click();
    await page.getByRole("link", { name: "Remove Noor Aziz" }).waitFor(CHANGE);
    await noor.goto(link);
    await noor.getByText("You now hold a test seat at a test company.").waitFor();
    await noor.getByRole("link", { name: "Open my card" }).click();
    await noor.getByRole("heading", { name: "Order your virtual card" }).waitFor();
    await noor.reload();
    // The field opens once the page is live, and by then the bar would be there.
    await noor.getByLabel("First amount on the card").fill("20");
    assert.equal(await noor.getByRole("region", { name: "Test wallet" }).count(), 0);
    assert.equal(await noor.getByText("only that tab has the test keys").count(), 0);
  });
});

test("when no company is ready, a visitor is told so and may keep asking", { timeout: 60_000 }, async () => {
  const page = await on.visitor();
  await page.goto(on.site);
  for (let n = 0; n <= A_DAY; n++) {
    const answered = page.waitForResponse((r) => r.request().method() === "POST");
    await page.getByRole("button", { name: "Try it with test money" }).click();
    await answered;
    await page.getByText("The next test company is being made. Try again in a few minutes.").waitFor();
  }
  // The same answer, changed into the one for a connection that had its share.
  await page.route("**/*", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace(/\{"error":"[^"]*"/, '{"full":true,"error":"10 test companies were taken from your internet connection today."') });
  });
  await page.getByRole("button", { name: "Try it with test money" }).click();
  await page.getByText("10 test companies were taken from your internet connection today. Come back tomorrow, or see a live company on the proof page.").waitFor();
  assert.equal(await page.getByRole("link", { name: "proof page", exact: true }).getAttribute("href"), "/proof");
  await on.shoot(page, "trial-full");
});

test("a button waits until the page can act on it", { timeout: 60_000 }, async () => {
  const page = await on.visitor();
  await page.route("**/*.js", (route) => route.abort());
  await page.goto(on.site);
  const button = page.getByRole("button", { name: "Try it with test money" });
  await button.waitFor();
  assert.ok(await button.isDisabled());
  assert.equal(await page.getByText("This browser cannot sign").count(), 0);
});

test("a browser that cannot sign says so before anything is pressed", { timeout: 60_000 }, async () => {
  const page = await on.visitor();
  await page.addInitScript(() => { (crypto.subtle as any).generateKey = () => Promise.reject(new DOMException("Unrecognized name.", "NotSupportedError")); });
  await page.goto(on.site);
  await page.getByText("This browser cannot sign for the made-up people.").waitFor();
  assert.ok(await page.getByRole("button", { name: "Try it with test money" }).isDisabled());
});

test("the front page's motion stays away from those who do not want it, and a page change leaves nothing on top", { timeout: 60_000 }, async () => {
  const calm = await on.visitor(), lively = await on.visitor();
  await calm.emulateMedia({ reducedMotion: "reduce" });
  for (const page of [calm, lively]) await page.goto(on.site);
  const tall = (page: typeof calm) => page.locator(".hero").evaluate((e) => e.getBoundingClientRect().height / innerHeight);
  assert.equal(Math.round(await tall(calm)), 1);
  assert.equal(Math.round(await tall(lively)), 2);
  // Every line of the receipt is there before anyone scrolls.
  assert.equal(await calm.locator(".slip .checks > div").evaluateAll((rows) => rows.filter((e) => getComputedStyle(e).visibility === "visible").length), 3);
  assert.equal(await calm.evaluate(() => document.getAnimations().length), 0);

  const drawn = (page: typeof calm) => page.locator("canvas.wipe:not(.parting)").evaluate((c: HTMLCanvasElement) => c.width > 0 && c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.some((v) => v > 0));
  for (const page of [calm, lively]) {
    await page.getByRole("link", { name: "Check an employee ID" }).click();
    await page.waitForURL("**/check");
  }
  assert.equal(await calm.locator("canvas.wipe:not(.parting)").evaluate((c: HTMLCanvasElement) => c.width), 0);
  assert.ok(await lively.locator("canvas.wipe:not(.parting)").evaluate((c: HTMLCanvasElement) => c.width) > 0, "the pixels ran");
  await lively.waitForTimeout(1000); // not before the first pixel is drawn
  for (let i = 0; i < 40 && await drawn(lively); i++) await lively.waitForTimeout(100);
  assert.equal(await drawn(lively), false);
});

test("the navbar stays while the page scrolls and leads to every page, and the pitch turns with the keys", { timeout: 60_000 }, async () => {
  for (const width of [1440, 390]) {
    const page = await on.visitor(), errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width, height: 800 });
    await page.goto(on.site);
    const bar = page.locator("header.top");
    for (const [name, path] of [["How it works", "how-it-works"], ["Security", "security"], ["Get started", "get-started"], ["Pitch", "pitch"]]) {
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      const box = (await bar.boundingBox())!;
      assert.ok(box.y >= 0 && box.y < 30, `the navbar is at ${box.y} before ${name}`);
      await bar.getByRole("link", { name }).click();
      await page.waitForURL(`**/${path}`);
      await page.locator("h1").first().waitFor();
      assert.equal(await bar.getByRole("link", { name }).getAttribute("aria-current"), "page");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} is wider than ${width}`);
    }
    await page.keyboard.press("ArrowRight");
    await page.getByRole("heading", { name: "Company money is hard to hand out" }).waitFor();
    await page.keyboard.press("ArrowLeft");
    await page.getByRole("heading", { name: "One company account. A card for everyone." }).waitFor();
    for (const name of ["Terms", "Privacy"]) {
      await page.locator("footer").getByRole("link", { name, exact: true }).click();
      await page.getByRole("heading", { name, level: 1 }).waitFor();
    }
    // Leaving the front page again and again, while its picture is being drawn.
    for (let i = 0; i < 6; i++) {
      await page.locator("header.top .brand").click();
      await page.waitForURL(on.site + "/");
      await page.waitForTimeout(150);
      await page.locator("header.top").getByRole("link", { name: "Security" }).click();
      await page.waitForURL("**/security");
    }
    assert.deepEqual(errors, []);
    await page.context().close();
  }
});

test("the first page opens by itself, once, and only for someone who arrives", { timeout: 60_000 }, async () => {
  const page = await on.visitor(), cover = page.locator(".preloader");
  await page.goto(on.site, { waitUntil: "commit" });
  await cover.waitFor();
  await cover.waitFor({ state: "detached", timeout: 6_000 });
  await page.getByRole("button", { name: "Try it with test money" }).click({ trial: true });
  await page.locator("header.top").getByRole("link", { name: "Security" }).click();
  await page.waitForURL("**/security");
  assert.equal(await cover.count(), 0);
  const html = (site: string, cookie = "") => fetch(on.site, { headers: { "sec-fetch-site": site, ...(cookie && { cookie }) } }).then((r) => r.text());
  assert.match(await html("none"), /class="preloader"/);
  assert.doesNotMatch(await html("same-origin"), /class="preloader"/);
  assert.doesNotMatch(await html("none", "nenos=someone"), /class="preloader"/);
  // Without scripts the cover goes too.
  const plain = await page.context().browser()!.newContext({ javaScriptEnabled: false }), still = await plain.newPage();
  await still.goto(on.site);
  await still.locator(".preloader").waitFor({ state: "hidden", timeout: 9_000 });
  await plain.close();
  // Every icon the page names is there.
  for (const href of await page.locator("link[rel~=icon], link[rel=apple-touch-icon]").evaluateAll((all) => all.map((e) => (e as HTMLLinkElement).href))) assert.equal((await fetch(href)).status, 200, href);
  assert.equal((await fetch(`${on.site}/favicon.ico`)).status, 200);
});
