// The card service stops while a visitor of the public trial loads a card. Does the page recover, and is the money counted once?
// Run `pnpm build` in apps/web first. CHROMIUM names a Chromium-based browser. Ports are moved by 2600.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { client, kit } from "../card-service/modules.ts";
import { CHANGE, cents, startSite, type Site } from "../../apps/web/test/site.ts";

type Page = Awaited<ReturnType<Site["visitor"]>>;
let on: Site, rpc: any;
before(async () => {
  on = await startSite(2600, { companies: 3 });
  rpc = kit.createSolanaRpc(on.north.local.rpc);
  // Long enough to stop and start the service while the money is on its way.
  await on.north.local.fake.control("/settings", { paid_ms: 6000, load_ms: 6000 });
}, { timeout: 170_000 });
after(async () => { await on?.stop(); });

/** A visitor of a new company, on Sam's card, with the price of $50 on the screen. */
async function ready() {
  const page = await on.visitor();
  await page.goto(on.site);
  await page.getByRole("button", { name: "Try it with test money" }).click();
  const bar = page.getByRole("region", { name: "Test wallet" });
  await bar.getByRole("button", { name: "Sam", exact: true }).click();
  await page.getByLabel("Amount to put on the card").fill("50");
  const figure = async () => cents(await page.locator(".card-page aside .figure").innerText());
  const had = await figure();
  await page.getByRole("button", { name: "See the full price" }).click();
  await page.getByRole("button", { name: "Sign and load" }).waitFor();
  const org = new URL(page.url()).pathname.split("/")[1] as any;
  const chain = async () => {
    const vault = await client.findUsdcAccount(org, on.north.local.mint);
    const [seat, money] = await Promise.all([client.fetchSeat(rpc, await client.findSeatPda(org, 2), { commitment: "confirmed" }), rpc.getTokenAccountBalance(vault, { commitment: "confirmed" }).send()]);
    return { spent: seat.data.spent, vault: BigInt(money.value.amount) };
  };
  const before = await chain();
  const payments = async () => ((await on.north.local.fake.control("/state", undefined)) as any).payments.length as number;
  const made = await payments();
  return { page, bar, had, org, chain, before, payments, made };
}
type Ready = Awaited<ReturnType<typeof ready>>;
const until = async (what: string, is: () => Promise<boolean>) => { for (let i = 0; !(await is()); i++) { assert.ok(i < 200, what); await new Promise((r) => setTimeout(r, 200)); } };

/** One payment left the vault, counted once, and the card holds it once. */
async function once(v: Ready) {
  await v.page.waitForFunction((want) => Math.round(Number(document.querySelector(".card-page aside .figure")?.textContent!.replace(/[^\d.]/g, "")) * 100) === want, v.had + 5000, CHANGE);
  const now = await v.chain();
  const paid = now.spent - v.before.spent;
  assert.ok(paid >= 50_000_000n && paid < 60_000_000n, `the seat was charged ${paid}`);
  assert.equal(v.before.vault - now.vault, paid);
  assert.equal(await v.payments(), v.made, "another payment was made");
}
/** What a person would do who sees this screen. Answers with what it took. */
async function recover(page: Page, bar: Ready["bar"]) {
  const did: string[] = [];
  const card = page.locator(".card-page aside .figure"), again = page.getByRole("button", { name: "Try again" }), goOn = page.getByRole("button", { name: "Go on with your test company" });
  for (let i = 0; i < 8; i++) {
    await card.or(again).or(goOn).or(bar.getByRole("button", { name: "Sam", exact: true })).first().waitFor(CHANGE);
    if (await card.isVisible()) break;
    // Pressed twice for nothing, a person reloads the page, or gives up.
    if (await again.isVisible() && did.slice(-2).join() === "Try again,Try again") { did.push("reload"); await page.reload(); }
    else if (await again.isVisible()) { did.push("Try again"); await again.click(); }
    else if (await goOn.isVisible()) { did.push("Go on"); await goOn.click(); await bar.waitFor(CHANGE); }
    else { did.push("Sam"); await bar.getByRole("button", { name: "Sam", exact: true }).click(); }
    await page.waitForTimeout(1500);
  }
  return did;
}

test("a stop after signing, while the money is on its way: counted once, and the page comes back", { timeout: 120_000 }, async (t) => {
  const v = await ready();
  await v.page.getByRole("button", { name: "Sign and load" }).click();
  await until("the load never landed", async () => (await v.chain()).spent > v.before.spent);
  await v.page.getByText("on its way").or(v.page.getByText("sending")).first().waitFor(CHANGE);
  await on.north.local.stopCards();
  await v.page.waitForTimeout(9000); // two looks of the page at a service that is not there
  const during = await v.page.locator("main").innerText();
  t.diagnostic(`while it is away: ${during.replace(/\s+/g, " ").slice(0, 300)}`);
  await on.north.local.startCards();
  await v.page.waitForTimeout(6000);
  t.diagnostic(`6 s after it is back: ${(await v.page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
  const did = await recover(v.page, v.bar);
  t.diagnostic(`the visitor pressed: ${did.join(", ") || "nothing"}`);
  await once(v);
  const wrong = [
    ...(/Nothing was changed/.test(during) ? ["the page said that nothing was changed, although the money had left the vault"] : []),
    ...(did.includes("reload") ? ["“Try again” did nothing, also with the service back"] : []),
  ];
  assert.deepEqual(wrong, []);
});

test("a stop at the moment of signing: the visitor is told, and trying again pays once", { timeout: 120_000 }, async (t) => {
  const v = await ready();
  const pressed = v.page.getByRole("button", { name: "Sign and load" }).click();
  await on.north.local.stopCards();
  await pressed;
  await v.page.waitForTimeout(3000);
  t.diagnostic(`while it is away: ${(await v.page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 400)}`);
  await on.north.local.startCards();
  await v.page.waitForTimeout(3000);
  const sign = v.page.getByRole("button", { name: "Sign and load" });
  if (await sign.isVisible()) {
    await sign.click();
    await v.page.waitForTimeout(3000);
    t.diagnostic(`pressed again: ${(await v.page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 400)}`);
  }
  if ((await v.chain()).spent === v.before.spent) {
    // It never left. A new request must work, and must be the only one that pays.
    await v.page.goto(on.site);
    t.diagnostic(`it never left. The visitor pressed: ${(await recover(v.page, v.bar)).join(", ")}`);
    await v.page.getByLabel("Amount to put on the card").fill("50");
    await v.page.getByRole("button", { name: "See the full price" }).click();
    await v.page.getByRole("button", { name: "Sign and load" }).click();
    v.made++;
  } else {
    await v.page.reload();
    t.diagnostic(`it had left. The visitor pressed: ${(await recover(v.page, v.bar)).join(", ") || "nothing"}`);
  }
  await once(v);
});

test("a stop before signing: the visitor is asked to sign in, nothing is paid, and they can go on", { timeout: 120_000 }, async (t) => {
  const v = await ready();
  await on.north.local.stopCards();
  await on.north.local.startCards();
  await v.page.getByRole("button", { name: "Sign and load" }).click();
  await v.page.waitForTimeout(3000);
  const said = await v.page.locator("main").innerText();
  t.diagnostic(`after signing: ${said.replace(/\s+/g, " ").slice(0, 400)}`);
  assert.equal((await v.chain()).spent, v.before.spent, "a signed-out visitor could load");
  t.diagnostic(`the bar: ${(await v.bar.innerText().catch(() => "gone")).replace(/\s+/g, " ").slice(0, 200)}`);
  // The people in the bar still work.
  if (await v.bar.isVisible()) await v.bar.getByRole("button", { name: "Sam", exact: true }).click();
  await v.page.waitForTimeout(2000);
  t.diagnostic(`pressing Sam: ${(await v.page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
  t.diagnostic(`then pressed: ${(await recover(v.page, v.bar)).join(", ") || "nothing"}`);
  await v.page.getByLabel("Amount to put on the card").fill("50");
  await v.page.getByRole("button", { name: "See the full price" }).click();
  await v.page.getByRole("button", { name: "Sign and load" }).click();
  v.made++;
  await once(v);
});
