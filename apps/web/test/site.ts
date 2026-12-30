// The built site with its own Solana node, card service and made-up company, driven in a real browser with made-up wallets.
// Run `pnpm build` first. CHROMIUM names a Chromium-based browser. SHOTS names a folder for pictures.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { getTransactionDecoder, getTransactionEncoder, partiallySignTransaction, signBytes } from "@solana/kit";
import { chromium, type Page } from "playwright-core";
import { startNorthwind } from "../dev/northwind.ts";

export const CHANGE = { timeout: 45_000 }; // a change is shown once Solana has made it final
export const cents = (text: string) => Math.round(Number(text.replace(/[^\d.]/g, "")) * 100);

/** `shift` moves every port, so that test files can run side by side. The card service tests use shifts below 1000. */
export async function startSite(shift: number) {
  const north = await startNorthwind({ shift, fast: true });
  const site = `http://127.0.0.1:${3190 + shift}`;
  const refusing = new Set<string>();
  const web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", `${3190 + shift}`, "-H", "127.0.0.1"], {
    cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, ...north.env }, stdio: ["ignore", "pipe", "inherit"],
  });
  const stopAll = async () => { web.kill(); await north.stop(); };
  try {
    await new Promise<void>((resolve, reject) => {
      web.stdout.on("data", (d) => /Ready/.test(String(d)) && resolve());
      web.on("exit", () => reject(new Error("the site did not start")));
    });
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });

    /** A browser of its own for one person, with a wallet that holds their key. */
    const openAs = async(name: string): Promise<Page> => {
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
    return { north, site, refusing, openAs, shoot, seat, stop: async () => { await browser.close(); await stopAll(); } };
  } catch (error) {
    await stopAll();
    throw error;
  }
}
export type Site = Awaited<ReturnType<typeof startSite>>;
