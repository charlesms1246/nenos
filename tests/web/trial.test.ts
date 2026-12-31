// The public trial against a visitor with bad intentions, by HTTP and without a browser. A failing test is an open finding.
// Run `pnpm build` in apps/web first. Ports are moved by 2200.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { kit } from "../card-service/modules.ts";
import { startNorthwind } from "../../apps/web/dev/northwind.ts";
import { A_DAY, mayTake } from "../../apps/web/lib/visits.ts";
import { startDemo } from "../../apps/web/test/demo-maker.ts";

const SHIFT = 2200;
const site = `http://127.0.0.1:${3190 + SHIFT}`;
const app = new URL("../../apps/web/", import.meta.url).pathname;
const manifest = JSON.parse(readFileSync(`${app}.next/server/server-reference-manifest.json`, "utf8")).node as Record<string, { exportedName: string }>;
const actionId = (name: string) => Object.entries(manifest).find(([, a]) => a.exportedName === name)![0];

/** Stands before the maker of companies, so that a test can keep its answers back. */
let wait: Promise<void> = Promise.resolve();
const gate = createServer(async (req, res) => {
  await wait;
  const answer = await fetch(demo.env.DEMO_URL + req.url, { method: req.method, headers: { authorization: req.headers.authorization ?? "" } });
  res.writeHead(answer.status).end(await answer.text());
});

let north: Awaited<ReturnType<typeof startNorthwind>>, demo: Awaited<ReturnType<typeof startDemo>>, web: ChildProcess;
before(async () => {
  north = await startNorthwind({ shift: SHIFT, fast: true, empty: true });
  demo = await startDemo(north.local, 3, 4050 + SHIFT);
  await new Promise<void>((done) => gate.listen(4051 + SHIFT, "127.0.0.1", done));
  web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", `${3190 + SHIFT}`, "-H", "127.0.0.1"], { cwd: app, env: { ...process.env, ...north.env, ...demo.env, DEMO_URL: `http://127.0.0.1:${4051 + SHIFT}`, PUSH_KEY: Buffer.alloc(32, 7).toString("base64url"), PUSH_CONTACT: "https://nenos.example" } });
  let output = "";
  await new Promise<void>((ready, fail) => {
    for (const s of [web.stdout!, web.stderr!]) s.on("data", (d) => { output += d; if (/Ready/.test(output)) ready(); });
    web.on("exit", () => fail(new Error(`the site did not start\n${output}`)));
  });
}, { timeout: 170_000 });
after(async () => { gate.close(); web?.kill(); demo?.stop(); await north?.stop(); });

async function act(name: string, args: unknown[], extra: Record<string, string> = {}) {
  const res = await fetch(`${site}/`, {
    method: "POST", redirect: "manual", body: JSON.stringify(args),
    headers: { "next-action": actionId(name), "content-type": "text/plain;charset=UTF-8", accept: "text/x-component", origin: site, ...extra },
  });
  const text = await res.text();
  const answer = /1:(\{"(?:ok|error)".*)$/m.exec(text)?.[1];
  return { status: res.status, headers: res.headers, text, answer: answer ? JSON.parse(answer) : null };
}
const signText = async (who: any, message: string) => Buffer.from((await who.signMessages([kit.createSignableMessage(message)]))[0]![who.address]!).toString("base64");

test("two visitors get different companies and keys, and neither can see, sign in to or change the other's", async () => {
  // Both ask at the same moment.
  const [a, b] = (await Promise.all(["192.0.2.1", "192.0.2.2"].map((ip) => act("takeDemo", [], { "x-forwarded-for": ip })))).map((r) => {
    assert.ok(r.answer?.ok, r.text);
    assert.match(r.headers.get("cache-control") ?? "", /no-store|no-cache/, "an answer with keys may be kept by a proxy");
    return r.answer.ok;
  });
  assert.notEqual(a.org, b.org);
  const keys = [...a.people, ...b.people].map((p: any) => p.key);
  assert.equal(new Set(keys).size, 14);

  // B signs in as their own finance lead, with the key from the answer.
  const priya = await kit.createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(Buffer.from(b.people[0].key, "base64")));
  assert.equal(priya.address, b.people[0].address);
  const { message } = (await act("startSignIn", [priya.address])).answer.ok;
  const signedIn = await act("finishSignIn", [message, await signText(priya, message)]);
  const cookie = signedIn.headers.get("set-cookie")!.split(";")[0]!;
  assert.match(await (await fetch(`${site}/${b.org}`, { headers: { cookie } })).text(), /Priya Nair/);

  for (const path of ["", "/seats/1", "/card", "/approvals", "/seats/1/activity.csv"]) {
    const text = await (await fetch(`${site}/${a.org}${path}`, { headers: { cookie }, redirect: "manual" })).text();
    assert.ok(!/Northwind|Lindqvist|Uber|Okoye/.test(text), `B can read ${path} of A`);
    for (const key of keys) assert.ok(!text.includes(key));
  }
  for (const [name, args] of [
    ["setFrozen", [a.org, 1, true]], ["startChange", [a.org, { kind: "setHolder", seat: 1, holder: null }]],
    ["startLoad", [{ id: "00000000-0000-4000-8000-000000000001", org: a.org, seat: 0, onCard: "20" }]],
  ] as const) assert.ok((await act(name, [...args], { cookie })).answer?.error, `B may ${name} in A's company`);
  // Notes work in B's own company. Files are off for everyone.
  const view = await (await fetch(`${north.local.api}/orgs/${b.org}/seats/1/card`, { headers: { authorization: `Bearer ${cookie.split("=")[1]}` } })).json();
  const which = { org: b.org, seat: 1, seq: 1, card: view.card.id, purchase: view.purchases.rows[0].id };
  const url = `${site}/${b.org}/seats/1/receipt?${new URLSearchParams({ seq: "1", card: which.card, purchase: which.purchase })}`;
  for (const method of ["GET", "POST", "DELETE"]) {
    const res = await fetch(url, { method, headers: { cookie, "sec-fetch-site": "same-origin" }, body: method === "POST" ? "%PDF-1.7" : undefined });
    assert.equal(res.status, 404);
    assert.match(await res.text(), /switched off in the trial/);
  }
  // Browser notices are off here, even with a key.
  assert.match((await act("turnNoticesOn", [b.org, "https://push.example.com/b"], { cookie })).answer.error, /switched off/);
  assert.match((await act("saveNote", [which, "x", ""], { cookie })).answer.error, /Only the person whose card/);
  assert.match(await (await fetch(`${site}/${b.org}/seats/1`, { headers: { cookie } })).text(), /purchases have(<!-- -->)? no (<!-- -->)?note/);
  // Anyone may ask for the text to sign. Signing it as B removes nobody in A's company.
  const text = (await act("confirmRemoval", [a.org, 1], { cookie })).answer.ok.message;
  assert.ok((await act("startRemoval", [a.org, 1, text, await signText(priya, text)], { cookie })).answer?.error);
  // B's signature does not sign in A's people.
  const other = (await act("startSignIn", [a.people[0].address])).answer.ok.message;
  assert.ok((await act("finishSignIn", [other, await signText(priya, other)])).answer.error);
  // The only thing the site tells about A's company without a sign-in.
  assert.deepEqual(await (await fetch(`${site}/demo/step?org=${a.org}`)).json(), { step: 0 });
});

test("an invite in the trial comes only from a company that we made, and carries none of its words", async () => {
  const enter = async (who: any) => {
    const { message } = (await act("startSignIn", [who.address])).answer.ok;
    return (await act("finishSignIn", [message, await signText(who, message)])).headers.get("set-cookie")!.split(";")[0]!;
  };
  // Northwind stands for a company that a visitor made.
  const own = north.people.get("Priya")!;
  assert.match((await act("invite", [north.org, 1], { cookie: await enter(own) })).answer.error, /only the test companies that we made/);

  const world = (await act("takeDemo", [], { "x-forwarded-for": "192.0.2.3" })).answer.ok;
  const priya = await kit.createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(Buffer.from(world.people[0].key, "base64")));
  const cookie = await enter(priya);
  const change = { kind: "createSeat", parent: 0, limit: "10", signMax: "0", canManage: false };
  const made = (await act("startChange", [world.org, change], { cookie })).answer.ok;
  const tx = await kit.partiallySignTransaction([priya.keyPair], kit.getTransactionDecoder().decode(Buffer.from(made.tx, "base64")));
  const signed = Buffer.from(kit.getTransactionEncoder().encode(tx)).toString("base64");
  assert.ok(!(await act("submitChange", [world.org, change, made.id, signed, "Winner, go to evil.example"], { cookie })).answer.error);
  // A made-up company has seats 0 to 6.
  const secret = (await act("invite", [world.org, 7], { cookie })).answer.ok;
  assert.match(await (await fetch(`${site}/${world.org}/seats/7`, { headers: { cookie } })).text(), /evil\.example/);
  const page = await (await fetch(`${site}/invite/${secret}`)).text();
  assert.match(page, /Join a test company/);
  assert.ok(!/evil\.example|Northwind/.test(page), "typed words reached the invite page");
});

test("another website cannot take a company or act for a visitor", async () => {
  const { status, answer } = await act("takeDemo", [], { origin: "https://evil.example", "x-forwarded-for": "192.0.2.9" });
  assert.ok(status >= 400 && !answer);
});

test("one IPv6 home counts as one visitor, however its address is written", () => {
  // The same /64, which a node may write in short.
  assert.deepEqual(Array.from({ length: A_DAY + 1 }, (_, n) => mayTake(`2001:db8::${n + 1}`, n)), [...Array(A_DAY).fill(true), false]);
});

test("one internet connection cannot empty the day", () => {
  // A home often gets a /56: 256 networks of /64, all usable at once.
  let taken = 0;
  for (let net = 0; net < 256; net++) for (let i = 0; i < A_DAY; i++) if (mayTake(`2001:db8:5:${(0x100 + net).toString(16)}::1`, 10)) taken++;
  assert.ok(taken < 60, `one home could take ${taken} companies, and 60 are made each day`);
});

test("an internet connection that had its share is told so", async () => {
  // One that found no company ready does not count afterwards, so they all have to be waiting.
  let go = () => {};
  wait = new Promise((done) => { go = done; });
  const take = () => act("takeDemo", [], { "x-forwarded-for": "192.0.2.77" });
  const all = Array.from({ length: A_DAY + 1 }, take);
  const full = (await Promise.race(all)).answer;
  go();
  await Promise.all(all);
  assert.equal(full?.error, "10 test companies were taken from your internet connection today.");
  assert.ok(!(await take()).answer.full, "those that got nothing still count");
});
