// The public trial: a new visitor with no wallet removes the manager and sees the team's next load arrive.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import type { Page } from "playwright-core";
import { CHANGE, cents, startSite, type Site } from "./site.ts";

let on: Site;
before(async () => { on = await startSite(1400, { companies: 2 }); }, { timeout: 170_000 });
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
  await page.getByRole("heading", { name: "Fire a manager. The team keeps working." }).waitFor();
  assert.equal(await bar.count(), 0);
  await shoot("trial-home");
  await page.getByRole("button", { name: "Try it with test money" }).click();
  await bar.getByText("Maya runs sales and was just fired. Remove Maya.").waitFor();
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

  await bar.getByRole("button", { name: "Open Maya's seat" }).click();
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

  await bar.getByRole("button", { name: "Open Sam's card as Sam" }).click();
  const balance = page.locator("aside .figure");
  const had = cents(await balance.innerText());
  await page.getByLabel("Amount to put on the card").fill("50");
  await page.getByRole("button", { name: "See the full price" }).click();
  await page.getByRole("button", { name: "Sign and load" }).click();
  await page.getByText("on the card", { exact: false }).locator("visible=true").first().waitFor();
  await page.waitForFunction((want) => Math.round(Number(document.querySelector("aside .figure")!.textContent!.replace(/[^\d.]/g, "")) * 100) === want, had + 5000, CHANGE);
  assert.match((await page.getByRole("link", { name: "See it on Solana" }).getAttribute("href"))!, /^https:\/\/explorer\.solana\.com\/tx\/\w{80,}\?cluster=devnet$/);
  await shoot("trial-loaded");

  await bar.getByRole("button", { name: "Open the empty seat as Priya" }).click(CHANGE);
  await page.getByRole("button", { name: "Place someone" }).click();
  await page.getByRole("button", { name: "Fill in Leo Marchetti" }).click();
  await page.getByLabel("confirmed this whole address").check();
  await page.getByRole("button", { name: "Sign and place" }).click();
  await page.locator(".badge", { hasText: "NWND-0001.2" }).waitFor(CHANGE);

  // More than Sam may sign for goes to the new manager.
  await bar.getByRole("button", { name: "Open Sam's card as Sam" }).click();
  await page.getByLabel("Amount to put on the card").fill("100");
  await page.getByRole("button", { name: "See the full price" }).click();
  await page.getByText("It was sent to Leo Marchetti (Sales lead).").waitFor();
  await bar.getByRole("button", { name: "Open the request as Leo" }).click();
  await page.getByRole("heading", { name: "Approvals" }).waitFor(); // the page before has a price button too
  await page.getByRole("button", { name: "See the full price" }).click();
  await page.getByRole("button", { name: "Sign and load" }).click();
  await bar.getByText("That was it").waitFor();
  await shoot("trial-end");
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
    await page.getByRole("button", { name: "Try it with test money" }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("nenos-demo")), null);
  });
});

test("when no company is ready, a visitor is told so and may keep asking", { timeout: 60_000 }, async () => {
  const page = await on.visitor();
  await page.goto(on.site);
  for (let n = 0; n < 4; n++) {
    const answered = page.waitForResponse((r) => r.request().method() === "POST");
    await page.getByRole("button", { name: "Try it with test money" }).click();
    await answered;
    await page.getByText("The next test company is being made. Try again in a few minutes.").waitFor();
  }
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
