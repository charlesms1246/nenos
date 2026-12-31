// The whole public trial in the WebKit of this Mac, the engine of Safari, at the size of a phone. Only on macOS with Xcode's tools.
// Run `pnpm build` in apps/web first. CHROMIUM names a Chromium-based browser, which the shared starter opens too. Ports are moved by 2600.
// SHOTS names a folder for pictures. This is Safari's engine on a Mac: an iPhone's keyboard, toolbar and touch are not in it.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startSite, type Site } from "../../apps/web/test/site.ts";

const SHIFT = 2600, PORT = 3195 + SHIFT, SITE = `https://127.0.0.1:${PORT}`;
let on: Site, kit: ChildProcess, ask: (command: object) => Promise<any>, tls: ReturnType<typeof createServer>;
const cookies: string[] = [];

before(async () => {
  on = await startSite(SHIFT, { companies: 1 });
  // WebKit keeps a Secure cookie only over https, so a small proxy stands where the real host has one.
  const dir = mkdtempSync(join(tmpdir(), "nenos-tls-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", `${dir}/key`, "-out", `${dir}/cert`], { stdio: "ignore" });
  const to = new URL(on.site);
  tls = createServer({ key: readFileSync(`${dir}/key`), cert: readFileSync(`${dir}/cert`) }, (req, res) => {
    const inner = request({ host: to.hostname, port: to.port, path: req.url, method: req.method, headers: { ...req.headers, "x-forwarded-proto": "https" } }, (r) => {
      for (const c of r.headers["set-cookie"] ?? []) cookies.push(c.replace(/=[^;]*/, "=…"));
      res.writeHead(r.statusCode!, r.headers);
      r.pipe(res);
    });
    inner.on("error", () => res.destroy());
    req.pipe(inner);
  });
  await new Promise<void>((done, fail) => tls.once("error", fail).listen(PORT, "127.0.0.1", done));
  kit = spawn("swift", [new URL("webkit.swift", import.meta.url).pathname], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: kit.stdout! })[Symbol.asyncIterator]();
  ask = async (command) => {
    kit.stdin!.write(`${JSON.stringify(command)}\n`);
    const { value, done } = await lines.next();
    if (done) throw new Error("WebKit stopped");
    const answer = JSON.parse(value);
    if (answer.error) throw new Error(answer.error);
    return answer.ok;
  };
}, { timeout: 240_000 });
after(async () => { kit?.kill(); tls?.closeAllConnections(); tls?.close(); await on?.stop(); });

const js = (code: string, args = {}) => ask({ do: "js", code, args });
const text = () => js("return document.body?.innerText ?? ''").catch(() => "");
async function until<T>(what: string, check: () => Promise<T>, most = 60_000): Promise<T> {
  for (const end = Date.now() + most; Date.now() < end; await sleep(150)) {
    const found = await check().catch(() => null); // a page that is just leaving cannot answer
    if (found) return found;
  }
  await shot("failed").catch(() => {});
  throw new Error(`not seen: ${what}\n${await text()}\n${JSON.stringify(await ask({ do: "said" }).catch(() => ""))}`);
}
/** Goes there, and does not take the page before for the new one. */
async function load(url: string) {
  await js("window.before = true").catch(() => {});
  await ask({ do: "load", url });
  await until(url, () => js("return !window.before && document.readyState === 'complete'"));
}
const see = (words: string) => until(words, async () => (await text()).includes(words));
let shots = 0;
const shot = async (name: string) => { if (process.env.SHOTS) await ask({ do: "shot", path: join(process.env.SHOTS, `${String(++shots).padStart(2, "0")}-${name}.png`) }); };
/** Finds a control by what it says, brings it to the middle and clicks it, if it is on and nothing lies over it. */
async function press(words: string, within = "body") {
  const at = await until(`${words}, ready to press`, () => js(`
    const root = [...document.querySelectorAll(within)].at(-1);
    const e = root && [...root.querySelectorAll("button, a, label, input")].find((e) => (e.innerText || e.getAttribute("aria-label") || "").trim().startsWith(words) && !e.disabled && e.offsetParent);
    if (!e) return null;
    e.scrollIntoView({ block: "center" });
    const b = (e.control ?? e).getBoundingClientRect(), x = b.x + b.width / 2, y = b.y + b.height / 2, top = document.elementFromPoint(x, y);
    return top && (e.contains(top) || top.contains(e)) ? { x, y } : null`, { words, within }));
  if (process.env.SAY) console.log("press", words, JSON.stringify(at), JSON.stringify(await ask({ do: "said" })));
  await ask({ do: "click", ...at });
}
const balance = async () => Math.round(Number((await js("return document.querySelector('aside .figure').textContent")).replace(/[^\d.]/g, "")) * 100);
/** What a phone needs of every page. */
async function fits(name: string) {
  const found = await js(`
    const small = [...document.querySelectorAll("input:not([type=checkbox], [type=radio]), select")].filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).length;
    const bar = document.querySelector(".demo")?.getBoundingClientRect();
    return { wide: document.documentElement.scrollWidth - innerWidth, small, barHeight: bar ? Math.round(bar.height) : 0, barAtBottom: !bar || Math.abs(bar.bottom - innerHeight) < 1 };`);
  if (process.env.SHOTS) console.log(name, JSON.stringify(found));
  await shot(name);
  assert.ok(found.wide <= 0, `${name} is wider than the screen`);
  assert.equal(found.small, 0, `${name}: iPhones zoom in on a field with letters under 16 pixels`);
  assert.ok(found.barAtBottom, `${name}: the bar is not at the bottom`);
}
async function amount(value: string) {
  await press("Amount to put on the card");
  await until("focus in the amount", () => js("return document.activeElement?.matches('.money input')"));
  await ask({ do: "type", text: value });
  assert.equal(await js("return document.activeElement.value"), value);
}

test("the whole trial in Safari's engine", { timeout: 400_000 }, async () => {
  await load(SITE);
  await see("Fire a manager");
  console.log(await js("return navigator.userAgent"));
  await fits("home");
  await press("Try it with test money");
  await see("Maya runs sales");
  await fits("company");
  const org = await js("return location.pathname");
  assert.ok(cookies.some((c) => /Secure; HttpOnly; SameSite=strict/i.test(c)), cookies.join("\n"));

  // Back to the first page: it must not stand there with a button that is stuck.
  await ask({ do: "back" });
  await sleep(2500);
  console.log("after Back:", await js("return location.pathname + ' | ' + ([...document.querySelectorAll('.try button')].map((b) => b.innerText + (b.disabled ? ' (off)' : '')).join(', ') || 'no trial button')"));
  await shot("back");
  await load(SITE + org);

  await press("Open Maya's seat");
  await see("can still be loaded this month");
  await fits("seat");
  for (const dialog of ["Change limits", "Add a seat below", "Move", "Close branch"]) {
    await press(dialog);
    const box = await until(`${dialog} dialog`, () => js("const d = document.querySelector('dialog[open]'); if (!d) return null; const b = d.getBoundingClientRect(); return { left: b.left, right: innerWidth - b.right, top: b.top, bottom: innerHeight - b.bottom, scrolls: d.scrollHeight - d.clientHeight }"));
    if (process.env.SHOTS) console.log(dialog, JSON.stringify(box));
    assert.ok(box.left >= 0 && box.right >= 0 && box.top >= 0 && box.bottom >= 0, `${dialog} does not fit`);
    await fits(`dialog-${dialog.replaceAll(" ", "-")}`);
    await press("Cancel", "dialog[open]");
    await until("dialog closed", () => js("return !document.querySelector('dialog[open]')"));
  }
  await press("Remove Maya Lindqvist");
  await see("Stop their loads and freeze their cards");
  await fits("removal");
  await press("Sign and stop their loads");
  await press("Sign and empty the seat");
  await see("The seat was emptied");
  await press("Empty 1 seat");
  await press("Keep everyone listed and finish");

  await press("Open Sam's card as Sam");
  await see("Amount to put on the card");
  await see("Sam Okoye");
  const had = await balance();
  await fits("card");
  await amount("50");
  await press("See the full price");
  await see("Leaves the company vault");
  await fits("price");
  await press("Sign and load");
  await see("See it on Solana");
  await until("$50 more on the card", async () => (await balance()) === had + 5000);
  // A fresh signature shows the details. What they are stays out of the output.
  await press("Show card details");
  await see("This disappears after a minute");

  await press("Open the empty seat as Priya");
  await press("Place someone");
  await press("Fill in Leo Marchetti", "dialog[open]");
  await fits("dialog-place");
  // The phone on its side: the longest dialog and its last button must still be within reach.
  await ask({ do: "size", width: 750, height: 330 });
  await sleep(500);
  await fits("dialog-place-on-its-side");
  await press("Leo Marchetti confirmed", "dialog[open]");
  await until("the box is ticked", () => js("return document.querySelector('dialog[open] [type=checkbox]').checked"));
  await press("Sign and place", "dialog[open]");
  await until("Leo in the seat", () => js("return !document.querySelector('dialog[open]')"));
  await sleep(1500);
  await fits("seat-on-its-side");
  await ask({ do: "size", width: 390, height: 664 });
  await press("Open Sam's card as Sam");
  await see("My virtual card");
  await amount("100");
  await press("See the full price");
  await see("It was sent to Leo Marchetti");
  await press("Open the request as Leo");
  await see("Approvals");
  await fits("approvals");
  await press("See the full price", "main");
  await press("Sign and load", "main");
  await see("That was it");
  await press("Sam", ".people-row");
  await until("$150 more on the card", async () => (await js("return location.pathname")).endsWith("/card") && (await balance()) === had + 15000);
  await fits("end");
  // WebKit also names each request that ended because its page was left.
  assert.deepEqual((await ask({ do: "said" })).filter((line: string) => !line.includes("Load failed")), [], "the pages complained");
});
