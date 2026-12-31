// What the built site shows and allows once the time of someone in a seat is over. By HTTP, with a real node.
// Run `pnpm build` in apps/web first. Ports are moved by 2400.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { client, kit } from "../card-service/modules.ts";
import { startNorthwind } from "../../apps/web/dev/northwind.ts";

const SHIFT = 2400;
const site = `http://127.0.0.1:${3190 + SHIFT}`;
const app = new URL("../../apps/web/", import.meta.url).pathname;
const manifest = JSON.parse(readFileSync(`${app}.next/server/server-reference-manifest.json`, "utf8")).node as Record<string, { exportedName: string }>;
const actionId = (name: string) => Object.entries(manifest).find(([, a]) => a.exportedName === name)![0];

let north: Awaited<ReturnType<typeof startNorthwind>>, web: ChildProcess, org: string;
const tokens: Record<string, string> = {};
before(async () => {
  north = await startNorthwind({ shift: SHIFT, fast: true });
  org = north.org;
  web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", `${3190 + SHIFT}`, "-H", "127.0.0.1"], { cwd: app, env: { ...process.env, ...north.env } });
  let output = "";
  await new Promise<void>((ready, fail) => {
    for (const s of [web.stdout!, web.stderr!]) s.on("data", (d) => { output += d; if (/Ready/.test(output)) ready(); });
    web.on("exit", () => fail(new Error(`the site did not start\n${output}`)));
  });
  for (const [name, who] of north.people) tokens[name] = await north.login(who);
}, { timeout: 170_000 });
after(async () => { web?.kill(); await north?.stop(); });

const page = async (who: string, path: string) => {
  const res = await fetch(site + path, { headers: { cookie: `nenos=${tokens[who]}` }, redirect: "manual" });
  return { status: res.status, text: (await res.text()).replaceAll("<!-- -->", "") };
};
async function act(who: string, name: string, args: unknown[]) {
  const res = await fetch(`${site}/`, {
    method: "POST", body: JSON.stringify(args),
    headers: { cookie: `nenos=${tokens[who]}`, "next-action": actionId(name), "content-type": "text/plain;charset=UTF-8", accept: "text/x-component", origin: site },
  });
  return JSON.parse(/1:(\{"(?:ok|error)".*)$/m.exec(await res.text())![1]!);
}
/** What is chosen for each person in the list of people below. */
const answers = (html: string) => Object.fromEntries([...html.matchAll(/<legend class="unseen">([^,<]*),.*?<\/fieldset>/gs)].map(([part, name]) => {
  const [keep, empty] = part.match(/<input[^>]*>/g)!.map((i) => /\schecked/.test(i));
  return [name, keep ? "keep" : empty ? "empty" : null];
}));
const signText = async (who: string, message: string) => { const me = north.people.get(who)!; return Buffer.from((await me.signMessages([kit.createSignableMessage(message)]))[0]![me.address]!).toString("base64"); };
async function change(who: string, wanted: object, label?: string) {
  const { id, tx } = (await act(who, "startChange", [org, wanted])).ok;
  const signed = await kit.partiallySignTransaction([north.people.get(who)!.keyPair], kit.getTransactionDecoder().decode(Buffer.from(tx, "base64")));
  assert.equal((await act(who, "submitChange", [org, wanted, id, Buffer.from(kit.getTransactionEncoder().encode(signed)).toString("base64"), label])).error, undefined);
}

test("when a manager's time is over, what waited for them goes to the next one above and nothing is left in their hands", { timeout: 400_000 }, async () => {
  await change("Ines", { kind: "setTerms", seat: 5, limit: "600" }); // room for a load that Tomasz may not sign for alone
  // Tomasz holds a second seat, which ends together with the time of Ines, who is above both.
  const end = Math.floor(Date.now() / 1000) + 90;
  await change("Ines", { kind: "setHolder", seat: 6, holder: north.people.get("Tomasz")!.address, until: end }, "Tomasz Zielinski");
  await change("Priya", { kind: "setTerms", seat: 4, until: end });
  // One more person of hers, without an end.
  await change("Ines", { kind: "createSeat", parent: 4, limit: "20", signMax: "10", canManage: false }, "Intern");
  await change("Ines", { kind: "setHolder", seat: 7, holder: (await kit.generateKeyPairSigner()).address }, "Ivo Lang");
  const request = randomUUID();
  assert.equal((await act("Tomasz", "startLoad", [{ id: request, org, seat: 5, onCard: "250" }])).ok.status, "approval");
  assert.match((await page("Tomasz", `/${org}/card?seat=5`)).text, /waiting for Ines Duarte/);
  assert.match((await page("Ines", `/${org}/approvals`)).text, /Request from Tomasz/);
  assert.match((await page("Tomasz", `/${org}/card?seat=6`)).text, /Your last day in this seat is/);
  assert.ok(Date.now() / 1000 < end - 3, "the test was too slow to see the time before the end");

  await sleep(end * 1000 - Date.now() + 2000);
  assert.match((await page("Tomasz", `/${org}/card?seat=5`)).text, /waiting for Priya Nair/);
  assert.match((await page("Priya", `/${org}/approvals`)).text, /Request from Tomasz/);
  assert.match((await act("Ines", "startApproval", [request])).error, /./);
  for (const path of ["", "/approvals", "/card", "/seats/5"]) assert.ok(!/Tomasz|Northwind/.test((await page("Ines", `/${org}${path}`)).text), `Ines still sees ${path}`);
  assert.equal((await page("Tomasz", `/${org}/card?seat=6`)).status, 404);
  assert.match((await act("Ines", "setFrozen", [org, 5, true])).error, /./);
  const message = (await act("Ines", "confirmRemoval", [org, 5])).ok.message;
  assert.match((await act("Ines", "startRemoval", [org, 5, message, await signText("Ines", message)])).error, /./);

  // The seat is empty for everyone above, and can be filled again with the same terms.
  const seat = (await page("Priya", `/${org}/seats/4`)).text;
  assert.match(seat, /Place someone/);
  assert.match(seat, /Earlier people in this seat/);
  assert.match(seat, /Ines Duarte/);
  assert.ok(!/Remove Ines|Last day of/.test(seat));
  assert.ok((await act("Priya", "startChange", [org, { kind: "setTerms", seat: 4, until: end + 86_400 }])).error);
  await change("Priya", { kind: "setHolder", seat: 4, holder: north.people.get("Ines")!.address }, "Ines Duarte");

  // Filling the seat did not lose the review. Ines is back, so her team starts as "keep".
  assert.match((await page("Priya", `/${org}`)).text, /The time of Ines Duarte in Engineering lead is over\. The team keeps loading\./);
  const review = (await page("Priya", `/${org}/seats/4/remove/1`)).text;
  assert.deepEqual(answers(review), { "Tomasz Zielinski": "keep", "Ivo Lang": "keep" });
  assert.ok((await act("Ines", "endRemoval", [org, 4, 1])).error);

  // The second seat of Tomasz was not filled. Its review opens when Solana is two minutes past the end.
  const notice = /The time of Tomasz Zielinski in Test engineer is over/;
  assert.doesNotMatch((await page("Ines", `/${org}`)).text, notice);
  await sleep(Math.max(0, end * 1000 - Date.now()) + 1000);
  for (let i = 0; i < 40 && !notice.test((await page("Ines", `/${org}`)).text); i++) await sleep(5000);
  assert.ok(Date.now() / 1000 >= end + 119, "too early");
  assert.match((await page("Ines", `/${org}`)).text, notice);
  // Tomasz has no card there, and nobody below.
  const review6 = (await page("Ines", `/${org}/seats/6/remove/1`)).text;
  const known = await (await fetch(`${north.local.api}/orgs/${org}/seats/6/removal/1`, { headers: { authorization: `Bearer ${tokens.Ines}` } })).text();
  assert.match(review6, /There is no virtual card to freeze/, known);
  assert.ok((await act("Tomasz", "endRemoval", [org, 6, 1])).error);
  assert.equal((await act("Ines", "endRemoval", [org, 6, 1])).error, undefined);
  assert.doesNotMatch((await page("Ines", `/${org}`)).text, notice);
});

test("a manager on a fixed term who seats a second wallet of their own: whoever is above is asked about exactly that one", { timeout: 200_000 }, async () => {
  const second = await kit.generateKeyPairSigner();
  north.people.set("Second", second);
  tokens.Second = await north.login(second);
  await change("Maya", { kind: "createSeat", parent: 1, limit: "100", signMax: "50", canManage: true }, "Helper");
  const seat = Number(/seats\/(\d+)"[^>]*>(?:(?!<\/a>).)*Helper/.exec((await page("Priya", `/${org}/seats/1`)).text)![1]);
  await change("Maya", { kind: "setHolder", seat, holder: second.address }, "Harmless Helper");
  const maya = (await (await fetch(`${north.local.api}/orgs/${org}/seats/1/card`, { headers: { authorization: `Bearer ${tokens.Maya}` } })).json()).card;
  const end = Math.floor(Date.now() / 1000) + 40;
  await change("Priya", { kind: "setTerms", seat: 1, until: end });
  await north.local.fake.control("/fault", { method: "POST", path: `/cards/${maya.id}/freeze$`, status: 500, code: "INTERNAL", times: 2 });
  await sleep(end * 1000 - Date.now() + 2000);
  const next = await kit.generateKeyPairSigner();
  await change("Priya", { kind: "setHolder", seat: 1, holder: next.address }, "Nora Falk");

  for (const who of ["Priya", "Owner"]) {
    if (who === "Owner") { north.people.set(who, north.owner); tokens.Owner = await north.login(north.owner); }
    const { text } = await page(who, `/${org}`);
    assert.match(text, /The time of Maya Lindqvist in Sales lead is over/);
    assert.equal(/Check now/.test(text), who === "Priya");
  }
  for (const who of ["Sam", "Second"]) assert.doesNotMatch((await page(who, `/${org}`)).text, /The time of Maya/);
  const url = `/${org}/seats/1/remove/1`;
  let text = (await page("Priya", url)).text;
  assert.deepEqual(answers(text), { "Sam Okoye": "keep", "Dario Conti": "keep", "Harmless Helper": "empty" });
  assert.match(text, /Placed by Maya Lindqvist/);
  assert.match(text, /Still usable/); // the freeze fails
  // Nothing stops the team meanwhile.
  assert.equal((await act("Sam", "startLoad", [{ id: randomUUID(), org, seat: 2, onCard: "20" }])).ok.status, "sign");
  for (const who of ["Second", "Sam"]) {
    assert.equal((await page(who, url)).status, 404);
    assert.ok((await act(who, "endRemoval", [org, 1, 1])).error, who);
  }
  assert.match((await act("Priya", "endRemoval", [org, 1, 1])).error, /still usable/);

  // The answer that was chosen for her: stop and empty that one seat, then finish.
  const message = (await act("Priya", "confirmRemoval", [org, seat])).ok.message;
  assert.equal((await act("Priya", "startRemoval", [org, seat, message, await signText("Priya", message)])).error, undefined);
  await change("Priya", { kind: "setHolder", seat, holder: null });
  for (let i = 0; i < 30 && !/>Frozen</.test(text); i++) { await sleep(3000); text = (await page("Priya", url)).text; }
  assert.equal((await act("Priya", "endRemoval", [org, 1, 1])).error, undefined);
  assert.equal((await page("Priya", url)).status, 307);
  text = (await page("Priya", `/${org}`)).text;
  assert.doesNotMatch(text, /The time of Maya|is not finished/);
  assert.equal((await page("Priya", `/${org}`)).text.match(/Not counted: \$([\d.]+)/)?.[1], Number(maya.balance).toFixed(2));
});

test("an end far beyond any date, set without our site, breaks no page", async () => {
  const priya = north.people.get("Priya")!, rpc = kit.createSolanaRpc(north.env.SOLANA_RPC_URL);
  await north.local.fund(priya.address, { sol: "1" });
  const instruction = await client.setTerms({ authority: priya, org: org as any, seatId: 2, above: [1, 0], signerIndex: 1, until: 2n ** 63n - 1n, limit: null, signMax: null, canManage: null, active: null });
  const { value } = await rpc.getLatestBlockhash().send();
  const tx = await kit.partiallySignTransaction([priya.keyPair], kit.compileTransaction(kit.appendTransactionMessageInstructions([instruction],
    kit.setTransactionMessageLifetimeUsingBlockhash(value, kit.setTransactionMessageFeePayer(priya.address, kit.createTransactionMessage({ version: "legacy" }))))));
  await rpc.sendTransaction(kit.getBase64EncodedWireTransaction(tx), { encoding: "base64" }).send();
  let text = "";
  for (let i = 0; i < 30 && !/Last day of/.test(text); i++) { await sleep(1000); text = (await page("Priya", `/${org}/seats/2`)).text; }
  assert.match(text, /31 Dec 9999/);
  assert.equal((await page("Sam", `/${org}/card`)).status, 200);
});
