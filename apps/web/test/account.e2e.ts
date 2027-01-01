// Sign up, log in from another browser, the dashboard, the account page and its settings.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import type { Page } from "playwright-core";
import { CHANGE, startSite, type Site } from "./site.ts";

let on: Site;
before(async () => { on = await startSite(1900, { companies: 4 }); }, { timeout: 170_000 });
after(async () => { await on?.stop(); assert.deepEqual(on?.blocked, []); });

const bar = (page: Page) => page.getByRole("region", { name: "Test wallet" });
const title = (page: Page, name: string) => page.getByRole("heading", { name, exact: true, level: 1 }).waitFor(CHANGE);
async function fill(page: Page, name: string, password: string, again?: string) {
  await page.getByLabel("Name", { exact: false }).first().fill(name);
  await page.getByLabel(/^Password(?! again)/).fill(password);
  if (again !== undefined) await page.getByLabel("Password again").fill(again);
  await page.getByRole("button", { name: again === undefined ? "Log in" : "Sign up" }).click();
}
const as = async (page: Page, name: string) => {
  await bar(page).getByRole("button", { name, exact: true }).click();
  await page.locator(".me", { hasText: name }).waitFor({ state: "attached" });
};

describe("accounts", { concurrency: true }, () => {
  test("someone signs up, comes back from another browser, changes the password and deletes the account", { timeout: 170_000 }, async () => {
    const first = await on.visitor();
    await first.goto(on.site);
    await first.getByRole("link", { name: "Log in" }).click();
    await first.getByRole("link", { name: "Sign up" }).click();
    await title(first, "Sign up");
    await on.shoot(first, "signup");
    await fill(first, "Robin", "correct horse", "correct house");
    await first.getByText("The two passwords are not the same.").waitFor();
    await fill(first, "Robin", "correct horse", "correct horse");
    await title(first, "Hello, Priya");
    await first.getByRole("heading", { name: "In the company account" }).waitFor();
    await on.shoot(first, "dashboard");

    // Everything works as in the trial: Sam asks for a load, and Maya finds it on the dashboard.
    await as(first, "Sam");
    await first.getByLabel("Amount to put on the card").fill("100");
    await first.getByRole("button", { name: "See the full price" }).click();
    await first.getByText("It was sent to Maya Lindqvist").waitFor();
    await as(first, "Maya");
    await first.getByRole("link", { name: "Dashboard" }).click();
    await title(first, "Hello, Maya");
    await first.getByText("A load waits for your signature.").waitFor();
    await on.shoot(first, "dashboard-lead");

    // Another tab has the keys too.
    const tab = await first.context().newPage();
    await tab.goto(`${on.site}/account`);
    await title(tab, "Your account");
    await bar(tab).getByText("You are Maya").waitFor();
    await tab.close();

    const second = await on.visitor();
    await second.goto(`${on.site}/login`);
    await fill(second, "robin", "wrong horse");
    await second.getByText("The name or the password is wrong.").waitFor();
    await fill(second, "robin", "correct horse");
    await title(second, "Hello, Priya");
    assert.equal(await bar(second).getByRole("button", { name: "Sam", exact: true }).count(), 1);

    // The card service forgot who is signed in. The page signs in again by itself.
    await second.context().clearCookies({ name: "nenos" });
    await second.goto(on.site);
    await title(second, "Hello, Priya");

    await first.goto(`${on.site}/account`);
    await first.getByText("Logged in as robin").waitFor();
    const real = first.getByRole("switch", { name: "Spend real money" });
    assert.deepEqual([await real.isDisabled(), await real.getAttribute("aria-checked")], [true, "false"]);
    await on.shoot(first, "account");
    await first.getByLabel("Present password").fill("correct horse");
    await first.getByLabel("New password", { exact: false }).first().fill("another horse");
    await first.getByLabel("New password again").fill("another horse");
    await first.getByRole("button", { name: "Change the password" }).click();
    await first.getByText("The password was changed.").waitFor();
    await second.goto(`${on.site}/account`);
    await second.getByText("You are playing without an account.").waitFor(); // logged out of the account there

    // Nothing that we keep holds the password or a key.
    const file = on.north.env.NENOS_WEB_DB, stored = [file, `${file}-wal`].map((f) => readFileSync(f, "latin1")).join("");
    assert.ok(stored.includes("robin"));
    for (const secret of ["correct horse", "another horse", ...on.demo!.keys]) assert.ok(!stored.includes(secret));

    await first.getByText("Delete this account").first().click();
    await first.locator("details[open]").getByLabel("Password").fill("another horse");
    await first.getByRole("button", { name: "Delete this account" }).click();
    await title(first, "One company account. A card for everyone.");
    await first.goto(`${on.site}/login`);
    await fill(first, "robin", "another horse");
    await first.getByText("The name or the password is wrong.").waitFor();
  });

  test("a trial is kept by signing up, a taken name is refused, and a new company can be had", { timeout: 170_000 }, async () => {
    const page = await on.visitor();
    await page.goto(on.site);
    await page.getByRole("button", { name: "Try it with test money" }).click();
    await bar(page).getByText("You are Priya").waitFor();
    const org = new URL(page.url()).pathname.split("/")[1];
    await bar(page).getByRole("link", { name: "Keep this company" }).click();
    await page.getByText("The test company you are playing comes along.").waitFor();
    await fill(page, "alex", "a long password", "a long password");
    await title(page, "Hello, Priya");
    assert.equal(await page.getByRole("link", { name: "See the whole company" }).getAttribute("href"), `/${org}`);
    await page.getByRole("button", { name: "Sign out" }).click();
    await title(page, "One company account. A card for everyone.");
    assert.equal(await page.evaluate(() => localStorage.getItem("nenos-demo") ?? sessionStorage.getItem("nenos-demo")), null, "keys stayed after logging out");

    await page.goto(`${on.site}/signup`);
    await fill(page, "alex", "someone else's", "someone else's");
    await page.getByText("This name is taken.").waitFor(CHANGE);
    await page.goto(`${on.site}/login`);
    await fill(page, "alex", "a long password");
    await title(page, "Hello, Priya");

    await page.goto(`${on.site}/account`);
    await page.getByText("Start with a new test company").first().click();
    await page.locator("details[open]").getByLabel("Password").fill("a long password");
    await page.getByRole("button", { name: "Start with a new test company" }).click();
    await title(page, "Hello, Priya");
    const next = await page.getByRole("link", { name: "See the whole company" }).getAttribute("href");
    assert.notEqual(next, `/${org}`);
  });
});
