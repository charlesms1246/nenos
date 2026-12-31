// Plays the trial on a running site, as a visitor would, and says how long each step took. For checking a new host.
//   CHROMIUM=<browser> [SLOW=1] node dev/visit.ts <address of the site>      SLOW: a cheap phone on a slow line
import { chromium } from "playwright-core";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const page = await browser.newPage(process.env.SLOW ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : {});
if (process.env.SLOW) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 90_000 });
}
page.setDefaultTimeout(150_000);
let since = Date.now();
const done = (what: string) => {
  console.log(`${String(Math.round((Date.now() - since) / 100) / 10).padStart(6)} s  ${what}`);
  since = Date.now();
};
const bar = page.getByRole("region", { name: "Test wallet" });
const press = (name: string) => page.getByRole("button", { name }).click();
const go = (name: string) => bar.getByRole("button", { name }).click();
try {
  await page.goto(process.argv[2]!);
  done("home page");
  await press("Try it with test money");
  await go("Open Sam's card as Sam");
  const amount = page.getByLabel("Amount to put on the card");
  await amount.waitFor();
  done("company opened");
  await amount.fill("50");
  await press("See the full price");
  await press("Sign and load");
  const link = page.getByRole("link", { name: "See it on Solana" });
  await link.waitFor();
  await bar.getByText("Now ask for $100.").waitFor();
  done(`Sam's $50 paid: ${await link.getAttribute("href")}`);
  await amount.fill("100");
  await press("See the full price");
  await go("Open the request as Maya");
  await page.getByRole("heading", { name: "Approvals" }).waitFor(); // the page before has a price button too
  done("Sam's $50 arrived, $100 asked");
  await press("See the full price");
  await press("Sign and load");
  await go("Open Maya's seat as Priya");
  done("Sam's $100 approved by Maya");
  await page.getByRole("link", { name: "Remove Maya Lindqvist" }).click();
  await press("Sign and stop their loads");
  await page.getByRole("button", { name: "Sign and empty the seat" }).waitFor();
  done("Maya's card frozen");
  await press("Sign and empty the seat");
  await page.getByRole("heading", { name: "The seat was emptied" }).waitFor();
  done("Maya's seat emptied");
  await press("Empty 1 seat");
  await press("Keep everyone listed and finish");
  await bar.getByText("Put Leo in the seat.").waitFor();
  done("Dario's seat emptied");
  await press("Place someone");
  await press("Fill in Leo Marchetti");
  await page.getByLabel("confirmed this whole address").check();
  await press("Sign and place");
  await bar.getByText("That was it").waitFor();
  done("Leo placed");
} catch (error) {
  console.error((error as Error).message, "\n", (await page.locator("main").innerText().catch(() => "")).slice(0, 1500));
  process.exitCode = 1;
}
await browser.close();
