// The public trial by keyboard alone, on a wide and a narrow screen: from the first page to the new person in the seat.
// Run `pnpm build` in apps/web first. CHROMIUM names a Chromium-based browser. Ports are moved by 2500. SAY=1 prints each stop.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { CHANGE, cents, startSite, type Site } from "../../apps/web/test/site.ts";

type Page = Awaited<ReturnType<Site["visitor"]>>;
type Locator = ReturnType<Page["locator"]>;
let on: Site;
before(async () => { on = await startSite(2500, { companies: 2 }); }, { timeout: 170_000 });
after(async () => { await on?.stop(); });

const MOST = 45; // more stops than this between two steps is no way to use a page

for (const width of [1440, 390]) test(`the whole trial by keyboard at ${width} pixels`, { timeout: 200_000 }, async () => {
  const page = await on.visitor();
  await page.setViewportSize({ width, height: 900 });
  const said: string[] = [];
  /** Presses Tab until this has the focus. It must then be seen: with a ring, on the screen and with nothing on top. */
  async function reach(what: Locator, name: string) {
    await what.waitFor(CHANGE);
    const has = () => what.evaluate((e) => e === document.activeElement);
    let stops = 0;
    for (; !(await has()); stops++) {
      assert.ok(stops < MOST, `${name}: not reached in ${MOST} stops`);
      await page.keyboard.press("Tab");
    }
    await page.waitForTimeout(100); // the page may still be scrolling to it
    const seen = await what.evaluate((e) => {
      const box = e.getBoundingClientRect(), style = getComputedStyle(e), field = e.closest("label, .money");
      const at = (x: number, y: number) => { const top = document.elementFromPoint(x, y); return !!top && (e.contains(top) || top.contains(e)); };
      const ring = (s: CSSStyleDeclaration) => (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== "none";
      return { visible: at(box.x + box.width / 2, box.y + box.height / 2), ring: ring(style) || (!!field && ring(getComputedStyle(field))) };
    });
    said.push(`${String(stops).padStart(3)} stops  ${name}${seen.visible ? "" : "  HIDDEN"}${seen.ring ? "" : "  NO RING"}`);
    if (process.env.SAY) console.log(width, said.at(-1));
    assert.deepEqual(seen, { visible: true, ring: true }, `${name} has the focus, but cannot be seen`);
  }
  async function press(what: Locator, name: string, key = "Enter") {
    await reach(what, name);
    await page.keyboard.press(key);
  }
  const button = (name: string | RegExp) => page.getByRole("button", { name });
  const bar = page.getByRole("region", { name: "Test wallet" });
  const go = (name: string) => press(bar.getByRole("button", { name }), name);

  await page.goto(on.site);
  await press(button("Try it with test money"), "Try it");
  // Sam's load.
  await go("Open Sam's card as Sam");
  const amount = page.getByLabel("Amount to put on the card"), figure = page.locator("aside .figure");
  await amount.waitFor();
  const had = cents(await figure.innerText());
  await reach(amount, "Amount");
  await page.keyboard.type("50");
  await page.keyboard.press("Enter");
  await press(button("Sign and load"), "Sign and load");
  await page.waitForFunction((want) => Math.round(Number(document.querySelector("aside .figure")?.textContent!.replace(/[^\d.]/g, "")) * 100) === want, had + 5000, CHANGE);

  // Sam asks for more than Sam may sign for, and Maya signs.
  await button("See the full price").waitFor(CHANGE); // it says so while the load before is on its way
  await reach(amount, "Amount");
  await page.keyboard.type("100");
  await page.keyboard.press("Enter");
  await page.getByText("It was sent to Maya Lindqvist (Sales lead).").waitFor();
  await go("Open the request as Maya");
  await page.getByRole("heading", { name: "Approvals" }).waitFor();
  await press(button("See the full price"), "See the full price");
  await press(button("Sign and load"), "Maya signs");

  // Maya leaves.
  await go("Open Maya's seat as Priya");
  await press(page.getByRole("link", { name: "Remove Maya Lindqvist" }), "Remove Maya");
  await press(button("Sign and stop their loads"), "Stop loads");
  await press(button("Sign and empty the seat"), "Empty the seat");
  await page.getByRole("heading", { name: "The seat was emptied" }).waitFor(CHANGE);
  await press(button("Empty 1 seat"), "Empty Dario's seat");
  await press(button("Keep everyone listed and finish"), "Finish");

  // Leo takes the seat.
  const place = button("Place someone");
  await press(place, "Place someone");
  const dialog = page.getByRole("dialog");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await place.evaluate((e) => e === document.activeElement), "after Escape the focus is not back on the button");
  await page.keyboard.press("Enter");
  await press(dialog.getByRole("button", { name: "Fill in Leo Marchetti" }), "Fill in Leo");
  await press(dialog.getByLabel("confirmed this whole address"), "Compared", "Space");
  await press(dialog.getByRole("button", { name: "Sign and place" }), "Sign and place");
  await page.locator(".badge", { hasText: "NWND-0001.2" }).waitFor(CHANGE);
  await bar.getByText("That was it").waitFor(CHANGE);
  // The money is on Sam's card.
  await press(bar.getByRole("button", { name: "Sam", exact: true }), "Sam");
  await page.waitForFunction((want) => Math.round(Number(document.querySelector("aside .figure")?.textContent!.replace(/[^\d.]/g, "")) * 100) === want, had + 15000, CHANGE);
});
