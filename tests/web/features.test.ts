// Acceptance checks of the web app that had no test, by HTTP and without a browser.
// Run `pnpm build` in apps/web first. Ports are moved by 2100. Takes about a minute.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { client, kit } from "../card-service/modules.ts";
import { startNorthwind } from "../../apps/web/dev/northwind.ts";

const SHIFT = 2100;
const site = `http://127.0.0.1:${3190 + SHIFT}`;
const app = new URL("../../apps/web/", import.meta.url).pathname;
const manifest = JSON.parse(readFileSync(`${app}.next/server/server-reference-manifest.json`, "utf8")).node as Record<string, { exportedName: string }>;
const actionId = (name: string) => Object.entries(manifest).find(([, a]) => a.exportedName === name)![0];

let north: Awaited<ReturnType<typeof startNorthwind>>, web: ChildProcess, org: any, rpc: any;
type Who = NonNullable<ReturnType<typeof north.people.get>>;
const tokens: Record<string, string> = {};
before(async () => {
  north = await startNorthwind({ shift: SHIFT, fast: true });
  org = north.org;
  rpc = kit.createSolanaRpc(north.local.rpc);
  web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", `${3190 + SHIFT}`, "-H", "127.0.0.1"], { cwd: app, env: { ...process.env, ...north.env } });
  let output = "";
  await new Promise<void>((ready, fail) => {
    for (const s of [web.stdout!, web.stderr!]) s.on("data", (d) => { output += d; if (/Ready/.test(output)) ready(); });
    web.on("exit", () => fail(new Error(`the site did not start\n${output}`)));
  });
  for (const [name, who] of [...north.people, ["Owner", north.owner] as const]) tokens[name] = await north.login(who);
}, { timeout: 170_000 });
after(async () => { web?.kill(); await north?.stop(); });

const page = async (who: string | null, path: string) => {
  const res = await fetch(site + path, { headers: who ? { cookie: `nenos=${tokens[who]}` } : {}, redirect: "manual" });
  return { status: res.status, text: (await res.text()).replaceAll("<!-- -->", "") };
};
async function act(who: string, name: string, args: unknown[]) {
  const res = await fetch(`${site}/`, {
    method: "POST", redirect: "manual", body: JSON.stringify(args),
    headers: { cookie: `nenos=${tokens[who]}`, "next-action": actionId(name), "content-type": "text/plain;charset=UTF-8", accept: "text/x-component", origin: site },
  });
  const text = await res.text();
  const answer = /1:(\{"(?:ok|error)".*)$/m.exec(text)?.[1];
  assert.ok(answer, `${name}: ${text.slice(0, 300)}`);
  return JSON.parse(answer);
}
const signTx = async (who: Who, tx: string) => Buffer.from(kit.getTransactionEncoder().encode(
  await kit.partiallySignTransaction([who.keyPair], kit.getTransactionDecoder().decode(Buffer.from(tx, "base64"))))).toString("base64");
const signText = async (who: Who, message: string) => Buffer.from((await who.signMessages([kit.createSignableMessage(message)]))[0]![who.address]!).toString("base64");
const cents = (text: string) => Math.round(Number(text.replace(/[^\d.-]/g, "")) * 100);
const service = async (who: string, path: string) => (await fetch(north.local.api + path, { headers: { authorization: `Bearer ${tokens[who]}` } })).json();
const tokensOf = async (at: any) => BigInt((await rpc.getTokenAccountBalance(await client.findUsdcAccount(at, north.local.mint), { commitment: "confirmed" }).send()).value.amount);

const WARNING = /If your owner key or our program(&#x27;|')s upgrade key is stolen: everything in the company account\./;
/** What the page says, and the same worked out from the chain and from Vibed. */
async function risk(who: string) {
  const { text } = await page(who, `/${org}`);
  const panel = /At risk now<\/h2>(.*?)<\/section>/s.exec(text)?.[1];
  assert.ok(panel, "no figure on the page");
  assert.match(panel, WARNING);
  const [total, cards, canLeave, owed] = [...panel.matchAll(/<(?:p class="figure num"|dd)>([^<]*)</g)].map((m) => cents(m[1]!));
  const { cards: all } = await north.local.fake.control("/state");
  const [top] = await client.fetchSeatPath(rpc, org, 0);
  const vault = await tokensOf(org), left = top.limit - top.spent;
  const want = { cards: all.reduce((sum: number, c: any) => sum + Math.round(c.balance / 10_000), 0), canLeave: Number((vault < left ? vault : left) / 10_000n) };
  return { said: { cards, canLeave }, want, total: total!, owed: owed!, sum: cards! + canLeave! + owed!, panel };
}

test("C-1: the deposit address appears only once the chain names this person as the owner", { timeout: 60_000 }, async () => {
  const founder = await kit.generateKeyPairSigner() as Who;
  tokens.Founder = await north.login(founder);
  const start = () => act("Founder", "startCompany", [{ name: "Harbour", code: "HARB", limit: "100", signMax: "50", title: "Top", person: "Me", holder: founder.address }]);
  const { ok: made } = await start();
  const vault = await client.findUsdcAccount(made.org, north.local.mint);
  assert.ok(!JSON.stringify(made).includes(vault));
  assert.equal((await page("Founder", `/${made.org}`)).status, 404);
  assert.equal((await act("Founder", "submitCompany", [made.org, made.id, await signTx(founder, made.tx)])).error, undefined);
  assert.ok((await page("Founder", `/${made.org}`)).text.includes(vault));
  // The answer names a company of someone else, as a broken-into card service might.
  const { ok: other } = await start();
  const wrong = await act("Founder", "submitCompany", [org, other.id, await signTx(founder, other.tx)]);
  assert.match(wrong.error, /does not name you as its owner/);
});

test("Q-7: every screen says test money, and card screens say virtual card", async () => {
  for (const [who, path] of [[null, "/"], [null, "/check"], ["Priya", "/start"], ["Priya", `/${org}`], ["Priya", `/${org}/approvals`], ["Priya", `/${org}/card`], ["Priya", `/${org}/seats/2`], ["Priya", `/${org}/seats/2/remove/1`]] as const) {
    const { status, text } = await page(who, path);
    assert.equal(status, 200, path);
    const seen = text.replace(/<script.*?<\/script>/gs, "").replace(/<[^>]+>/g, " ");
    assert.match(seen, /test money/i, path);
    assert.doesNotMatch(seen, /\b(protected|guaranteed)\b/i, path);
    if (/card$|remove/.test(path)) assert.match(seen, /virtual card/i, path);
  }
});

test("E-1, E-2: refunds and old activity show as such, and the file has the same rows and total as the screen", async () => {
  const { card } = await service("Tomasz", `/orgs/${org}/seats/5/card`);
  const state = (await north.local.fake.control("/state")).cards.find((c: any) => c.id === card.id);
  const refund = { id: "refund-1", description: "Hetzner refund", amount_usd: 12.5, status: "success", decline_reason: null, date: new Date().toISOString() };
  await north.local.fake.control(`/cards/${card.id}`, { transactions: [refund, ...state.transactions], busy: true });
  const { text } = await page("Tomasz", `/${org}/seats/5`);
  assert.match(text, /has not sent fresh activity/);
  const rows = [...text.matchAll(/<tr[^>]*><td>[^<]*<\/td><td>(.*?)<\/td><td class="num">([^<]*)<\/td><\/tr>/gs)].map((m) => ({ what: m[1]!, amount: m[2]! }));
  assert.equal(rows.find((r) => r.what === "Hetzner refund")!.amount, "+$12.50");
  const lines = (await page("Tomasz", `/${org}/seats/5/activity.csv`)).text.trim().split("\r\n").slice(1);
  assert.equal(lines.length, rows.length);
  const inFile = lines.reduce((sum, l) => sum + cents(/^"[^"]*","(?:[^"]|"")*",(-?[\d.]+),/.exec(l)![1]!), 0);
  // The screen writes money leaving the card without a sign.
  assert.equal(inFile, rows.reduce((sum, r) => sum + (r.amount.startsWith("+") ? 1 : -1) * cents(r.amount), 0));
});

test("C-13, C-17: the at-risk figure is right with and without money owed, for the top seat and the owner", { timeout: 120_000 }, async () => {
  for (const who of ["Priya", "Owner"]) {
    const r = await risk(who);
    assert.deepEqual(r.said, r.want);
    assert.deepEqual([r.total, r.owed], [r.sum, 0]);
  }
  // The service's float is taken away, so that a failed load stays owed.
  const signer = await kit.createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(north.local.settings.SIGNER_KEY_FILE!, "utf8")))) as Who;
  await north.local.fund(north.owner.address, { usdc: "1" });
  const [from, to] = await Promise.all([signer.address, north.owner.address].map((a) => client.findUsdcAccount(a as any, north.local.mint)));
  const data = Buffer.alloc(9);
  data[0] = 3;
  data.writeBigUInt64LE(await tokensOf(signer.address), 1);
  const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const message = kit.appendTransactionMessageInstructions([{ programAddress: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as any, data, accounts: [{ address: from, role: 1 }, { address: to, role: 1 }, { address: signer.address, role: 2 }] }],
    kit.setTransactionMessageLifetimeUsingBlockhash(value, kit.setTransactionMessageFeePayer(signer.address, kit.createTransactionMessage({ version: "legacy" }))));
  await rpc.sendTransaction(kit.getBase64EncodedWireTransaction(await kit.partiallySignTransaction([signer.keyPair], kit.compileTransaction(message)) as any), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; (await tokensOf(signer.address)) > 0n; i++) { assert.ok(i < 80); await sleep(250); }
  await sleep(6000); // the service reads final state

  await north.local.fake.control("/next", { outcome: "failed" });
  const id = randomUUID();
  const asked = await act("Maya", "startLoad", [{ id, org, seat: 1, onCard: "50" }]);
  assert.equal(asked.ok.status, "sign");
  assert.equal((await act("Maya", "submitLoad", [id, await signTx(north.people.get("Maya")!, asked.ok.tx)])).error, undefined);
  for (let i = 0; (await service("Maya", `/loads/${id}`)).state !== "owed"; i++) { assert.ok(i < 200, "never owed"); await sleep(250); }
  const r = await risk("Priya");
  assert.deepEqual(r.said, r.want);
  assert.deepEqual([r.total, r.owed], [r.sum, 5200]);
  assert.match(r.panel, /Owed back to you, pending/);
  await north.local.fund(signer.address, { usdc: "100" });
  for (let i = 0; (await service("Maya", `/loads/${id}`)).state !== "returned"; i++) { assert.ok(i < 200, "never returned"); await sleep(250); }
  await sleep(2000);
  const end = await risk("Priya");
  assert.deepEqual([end.owed, end.total], [0, end.sum]);
  assert.deepEqual(end.said, end.want);
});

test("E-1: after a replacement, a manager can still see what the earlier person bought", { timeout: 90_000 }, async () => {
  assert.match((await page("Priya", `/${org}/seats/2`)).text, /Uber Trip/);
  const priya = north.people.get("Priya")!;
  const { ok } = await act("Priya", "confirmRemoval", [org, 2]);
  assert.equal((await act("Priya", "startRemoval", [org, 2, ok.message, await signText(priya, ok.message)])).error, undefined);
  for (const [holder, label] of [[null, undefined], [(await kit.generateKeyPairSigner()).address, "Next Person"]] as const) {
    const wanted = { kind: "setHolder", seat: 2, holder };
    const start = await act("Priya", "startChange", [org, wanted]);
    assert.ok(start.ok, start.error);
    assert.equal((await act("Priya", "submitChange", [org, wanted, start.ok.id, await signTx(priya, start.ok.tx), label])).error, undefined);
  }
  const now = (await page("Priya", `/${org}/seats/2`)).text;
  assert.match(now, /Next Person/);
  const places = [now];
  for (const path of ["/seats/2/activity.csv", "/seats/2/remove/1", ""]) places.push((await page("Priya", `/${org}${path}`)).text);
  assert.ok(places.some((t) => /Uber Trip/.test(t)), "Sam's purchases are on no page and in no file any more");
});

test("the proof page: the chain's own figures for anyone, no names, and links that lead somewhere", async () => {
  const { status, text } = await page(null, "/proof");
  assert.equal(status, 200, "it asks for a sign-in");
  const seats = await Promise.all(Array.from({ length: 7 }, async (_, i) => (await client.fetchSeatPath(rpc, org, i, { commitment: "confirmed" }))[0]!));
  const rows = [...text.matchAll(/<td>Seat (\d+)<small>[^<]*<\/small><\/td><td class="num">([^<]*)<\/td><td class="num">([^<]*)<\/td>/g)].map((m) => [Number(m[1]), cents(m[2]!), cents(m[3]!)]);
  assert.deepEqual(rows, seats.map((s: any, i) => [i, Number(s.limit / 10_000n), Number(s.spent / 10_000n)]));
  assert.ok(text.includes(`In the account now</dt><dd class="total">$${(Number(await tokensOf(org)) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2 })}`), "the account's balance");
  const code = createHash("sha256").update(readFileSync(new URL("../../target/deploy/nenos.so", import.meta.url))).digest("hex");
  assert.ok(text.includes(code), "the program's code is not the file that was put on the chain");
  assert.ok(/Its newest loads<\/h2><table>.*?<td>Seat \d+, then/s.test(text), "no load is listed");
  for (const secret of ["Northwind", "Priya", "Okoye", "Sales rep", "NWND"]) assert.ok(!text.includes(secret), `${secret} is shown to strangers`);
  assert.doesNotMatch(text, /protected|guaranteed/i);
  const files = [...text.matchAll(/github\.com\/charlesms1246\/nenos\/blob\/main\/([^"\\]+)"/g)].map((m) => m[1]!);
  assert.ok(files.length > 10);
  for (const file of files) assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), `${file} is not in the repository`);

  assert.match((await page(null, `/proof?org=${org}`)).text, /In the account now/);
  assert.match((await page(null, `/proof?org=${north.owner.address}`)).text, /There is no company at this address/);
  assert.ok(!(await page(null, `/proof?org=${encodeURIComponent('"><script>x()</script>')}`)).text.includes("<script>x()"));
  // Each question costs us requests to the Solana node, so there is one limit for everybody.
  for (let i = 0; i < 60; i++) await page(null, "/proof?org=x");
  assert.match((await page(null, `/proof?org=${org}`)).text, /could not be read/);
  assert.match((await page(null, "/proof")).text, /In the account now/, "the page itself must stay");
});
