// The built site with its own Solana node, card service and made-up company, driven in a real browser with made-up wallets.
// Run `pnpm build` first. CHROMIUM names a Chromium-based browser. SHOTS names a folder for pictures.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { getTransactionDecoder, getTransactionEncoder, partiallySignTransaction, signBytes, type KeyPairSigner } from "@solana/kit";
import { chromium, type Page } from "playwright-core";
import { startDemo } from "./demo-maker.ts";
import { startNorthwind } from "../dev/northwind.ts";

export const CHANGE = { timeout: 45_000 }; // a change is shown once Solana has made it final
export const cents = (text: string) => Math.round(Number(text.replace(/[^\d.]/g, "")) * 100);

/** `shift` moves every port, so that test files can run side by side. The card service tests use shifts below 1000. */
export async function startSite(shift: number, { empty = false, companies = 0, env = {} as Record<string, string> } = {}) {
  const north = await startNorthwind({ shift, fast: true, empty: empty || companies > 0 });
  const demo = companies ? await startDemo(north.local, companies, 4050 + shift) : null;
  const site = `http://127.0.0.1:${3190 + shift}`;
  const refusing = new Set<string>();
  const blocked: string[] = [];
  const web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", `${3190 + shift}`, "-H", "127.0.0.1"], {
    cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, ...north.env, ...demo?.env, ...env }, stdio: ["ignore", "pipe", "inherit"],
  });
  const stopAll = async () => { web.kill(); demo?.stop(); await north.stop(); };
  try {
    await new Promise<void>((resolve, reject) => {
      web.stdout.on("data", (d) => /Ready/.test(String(d)) && resolve());
      web.on("exit", () => reject(new Error("the site did not start")));
    });
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });

    /** A browser of its own, without a wallet. Any script the security policy stops is an error. */
    const visitor = async (): Promise<Page> => {
      const page = await (await browser.newContext()).newPage();
      page.setDefaultTimeout(15_000);
      page.on("console", (m) => { if (/Content.Security.Policy/i.test(m.text())) blocked.push(m.text()); });
      return page;
    };
    /** The same, with a wallet that holds this person's key, signed in. */
    const enter = async (name: string, me: KeyPairSigner): Promise<Page> => {
      const page = await visitor();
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
      await page.goto(demo ? `${site}/get-started` : site);
      if (!demo) await page.getByRole("heading", { name: "Sign in to your company" }).waitFor();
      assert.ok(await page.getByText("Test money", { exact: true }).isVisible());
      await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
      await page.getByRole("button", { name: "Sign out" }).waitFor();
      return page;
    };
    const openAs = async (name: string) => {
      const page = await enter(name, name === "Owner" ? north.owner : north.people.get(name)!);
      await page.goto(`${site}/${north.org}`);
      return page;
    };

    /** A picture at both widths, taken only when SHOTS is set. Fails if the page is wider than the screen. */
    const shoot = async (page: Page, file: string) => {
      if (!process.env.SHOTS) return;
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${file} is wider than ${width}`);
        await page.screenshot({ path: `${process.env.SHOTS}/${file}-${width}.png`, fullPage: true });
      }
      await page.setViewportSize({ width: 1280, height: 720 });
    };
    const seat = (id: number) => `${site}/${north.org}/seats/${id}`;
    return { north, demo, site, refusing, blocked, visitor, enter, openAs, shoot, seat, stop: async () => { await browser.close(); await stopAll(); } };
  } catch (error) {
    await stopAll();
    throw error;
  }
}
/** Places someone, after comparing the whole address with them. */
export async function place(page: Page, name: string, wallet: string) {
  await page.getByRole("button", { name: "Place someone" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Their wallet address").fill(wallet);
  assert.equal((await page.getByLabel("Address to compare").innerText()).replace(/\s/g, ""), wallet);
  await page.getByRole("button", { name: "Sign and place" }).click();
  await page.getByLabel("confirmed this whole address").check(); // the browser held the form back until now
  await page.getByRole("button", { name: "Sign and place" }).click();
  await page.getByRole("link", { name: `Remove ${name}` }).waitFor(CHANGE);
}
export async function addSeat(page: Page, title: string, limit: string, signMax: string, manages = false) {
  await page.getByRole("button", { name: "Add a seat below" }).click();
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Monthly limit").fill(limit);
  await page.getByLabel("Largest single load").fill(signMax);
  if (manages) await page.getByLabel("May add seats below").check();
  await page.getByRole("button", { name: "Sign and add" }).click();
  await page.getByRole("link", { name: new RegExp(title) }).waitFor(CHANGE);
}
export type Site = Awaited<ReturnType<typeof startSite>>;
