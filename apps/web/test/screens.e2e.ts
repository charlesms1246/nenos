// Drives the built site in a real browser, with made-up wallets, against the real card service and a local Solana node.
// Run `pnpm build` first. CHROMIUM names a Chromium-based browser.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { after, before, describe, test } from "node:test";
import { generateKeyPairSigner, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction, signBytes } from "@solana/kit";
import { chromium, type Browser, type Page } from "playwright-core";
import { startNorthwind } from "../dev/northwind.ts";

const PORT = 3190;
const site = `http://127.0.0.1:${PORT}`;
const CHANGE = { timeout: 45_000 }; // a change is shown once Solana has made it final
let north: Awaited<ReturnType<typeof startNorthwind>>;
let web: ChildProcess, browser: Browser;
const refusing = new Set<string>();

before(async () => {
  north = await startNorthwind();
  web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", `${PORT}`, "-H", "127.0.0.1"], {
    cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, ...north.env }, stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    web.stdout!.on("data", (d) => /Ready/.test(String(d)) && resolve());
    web.on("exit", () => reject(new Error("the site did not start")));
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  if (process.env.SHOTS) await takeShots(process.env.SHOTS);
}, { timeout: 170_000 });
after(async () => {
  await browser?.close();
  web?.kill();
  await north?.stop();
});

/** Pictures of the main screens before anything changes, in the folder named by SHOTS. */
async function takeShots(folder: string) {
  const screens = [["company", "Priya", ""], ["seat", "Priya", "/seats/1"], ["card", "Maya", "/card"], ["order", "Ines", "/card"]];
  await Promise.all(screens.map(async ([file, name, path]) => {
    const context = await browser.newContext();
    await context.addCookies([{ name: "nenos", value: await north.login(north.people.get(name)!), url: site }]);
    const page = await context.newPage();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${site}/${north.org}${path}`, { waitUntil: "networkidle" });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${file} is wider than ${width}`);
      await page.screenshot({ path: `${folder}/${file}-${width}.png`, fullPage: true });
    }
  }));
}

/** A browser of its own for one person, with a wallet that holds their key. */
async function openAs(name: string): Promise<Page> {
  const me = north.people.get(name)!;
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(15_000);
  await page.exposeFunction("signForTest", async (kind: "message" | "tx", bytes: number[]) => {
    if (refusing.has(name)) throw new Error("User rejected the request.");
    const data = new Uint8Array(bytes);
    if (kind === "message") return [...(await signBytes(me.keyPair.privateKey, data))];
    return [...getTransactionEncoder().encode(await partiallySignTransaction([me.keyPair], getTransactionDecoder().decode(data)))];
  });
  await page.addInitScript((address) => {
    const sign = (kind: string, bytes: Uint8Array) => (window as any).signForTest(kind, [...bytes]).then((b: number[]) => new Uint8Array(b));
    const account = { address, publicKey: new Uint8Array(32), chains: ["solana:devnet"], features: ["solana:signMessage", "solana:signTransaction"] };
    const wallet = {
      version: "1.0.0", name: "Test Wallet", icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", chains: ["solana:devnet"], accounts: [account],
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
        "solana:signMessage": { version: "1.1.0", signMessage: async ({ message }: any) => [{ signedMessage: message, signature: await sign("message", message) }] },
        "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy"], signTransaction: async ({ transaction }: any) => [{ signedTransaction: await sign("tx", transaction) }] },
      },
    };
    const register = ({ register }: any) => register(wallet);
    window.addEventListener("wallet-standard:app-ready", (e: any) => register(e.detail));
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }));
  }, me.address as string);
  await page.goto(`${site}/${north.org}`);
  await page.getByRole("heading", { name: "Sign in to your company" }).waitFor();
  assert.ok(await page.getByText("Test money").isVisible());
  await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
  await page.waitForURL(`${site}/${north.org}`);
  return page;
}
const cents = (text: string) => Math.round(Number(text.replace(/[^\d.]/g, "")) * 100);
const seat = (id: number) => `${site}/${north.org}/seats/${id}`;

describe("screens", { concurrency: true }, () => {
  test("a load: full price, a refusal, then the money on the card and off every limit", { timeout: 120_000 }, async () => {
    const page = await openAs("Maya");
    const [cookie] = await page.context().cookies();
    assert.deepEqual([cookie.httpOnly, cookie.sameSite], [true, "Strict"]);
    assert.equal(await page.getByText("At risk now").count(), 0, "a manager below the top cannot read every card, so no figure is shown");

    await page.getByRole("link", { name: "My card" }).click();
    await page.getByRole("heading", { name: "My virtual card" }).waitFor();
    const balance = page.locator("aside .figure"), left = page.locator(".limits .num").first();
    const [cardBefore, leftBefore] = [cents(await balance.innerText()), cents(await left.innerText())];
    await page.getByLabel("Amount to put on the card").fill("50");
    await page.getByRole("button", { name: "See the full price" }).click();
    assert.match(await page.locator(".load .price").innerText(), /Vibed fee\s+\$1\.50\s+Nenos fee\s+\$0\.50\s+Leaves the company vault\s+\$52\.00/);
    assert.equal(cents(await left.innerText()), leftBefore - 5200);

    refusing.add("Maya");
    await page.getByRole("button", { name: "Sign and load" }).click();
    await page.getByText("You did not sign, so nothing happened.").waitFor();
    refusing.delete("Maya");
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
    const page = await openAs("Tomasz");
    await page.getByRole("link", { name: "My card" }).click();
    const answer = page.waitForResponse((r) => r.url().endsWith("/secret/show"));
    await page.getByRole("button", { name: "Show card details" }).click();
    assert.equal((await answer).headers()["cache-control"], "no-store");
    await page.locator(".secret dd").first().waitFor();
    const outside = await fetch(`${site}/secret/show`, { method: "POST", headers: { cookie: "nenos=x" }, body: "{}" });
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
    const page = await openAs("Ines");
    await page.goto(seat(4));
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
    await page.getByText("Noor Haddad").waitFor(CHANGE);
    assert.match(await page.locator(".badge").innerText(), /NWND-0007\.1$/);
  });

  test("the top seat sees what is at risk and changes one field of a seat below", { timeout: 90_000 }, async () => {
    const page = await openAs("Priya");
    const risk = page.locator("section", { hasText: "At risk now" });
    const [total, ...parts] = (await risk.locator(".figure, dd").allInnerTexts()).map(cents);
    assert.equal(total, parts.reduce((a, b) => a + b));
    await page.goto(seat(6));
    await page.getByRole("button", { name: "Change limits" }).click();
    await page.getByLabel("Monthly limit").fill("90");
    await page.getByRole("button", { name: "Sign and save" }).click();
    const terms = page.locator("section", { hasText: "Largest single load" }).locator("dd");
    await page.locator("dd", { hasText: "$90.00" }).waitFor(CHANGE);
    assert.deepEqual((await terms.allInnerTexts()).slice(0, 4), ["$90.00", "$0.00", "$60.00", "No"]);
  });

  test("closing a branch stops loads there and can be undone from above", { timeout: 90_000 }, async () => {
    const page = await openAs("Priya");
    await page.goto(seat(3));
    await page.getByRole("button", { name: "Close branch" }).click();
    await page.getByRole("button", { name: "Sign and close" }).click();
    await page.getByText("This branch is closed.").waitFor(CHANGE);
    await page.getByRole("button", { name: "Reopen branch" }).waitFor();
    const dario = await openAs("Dario");
    await dario.getByRole("link", { name: "My card" }).click();
    await dario.getByText("You cannot load until it is reopened.").waitFor();
  });
});
