// Hostile requests to the built site, by HTTP and without a browser. Each test states what must hold; a failing one is an open finding.
// Run `pnpm build` in apps/web first. Ports are moved by 2000. Takes about a minute and a half.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";
import { kit } from "../card-service/modules.ts";
import { startNorthwind } from "../../apps/web/dev/northwind.ts";

const SHIFT = 2000;
const site = `http://127.0.0.1:${3190 + SHIFT}`;
const app = new URL("../../apps/web/", import.meta.url).pathname;
const manifest = JSON.parse(readFileSync(`${app}.next/server/server-reference-manifest.json`, "utf8")).node as Record<string, { exportedName: string }>;
const actionId = (name: string) => Object.entries(manifest).find(([, a]) => a.exportedName === name)![0];

let north: Awaited<ReturnType<typeof startNorthwind>>, web: ChildProcess, output = "";
type Who = NonNullable<ReturnType<typeof north.people.get>>;
const tokens: Record<string, string> = {};
let stranger: Who, org: string;

before(async () => {
  north = await startNorthwind({ shift: SHIFT, fast: true });
  org = north.org;
  web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", `${3190 + SHIFT}`, "-H", "127.0.0.1"], { cwd: app, env: { ...process.env, ...north.env } });
  await new Promise<void>((ready, fail) => {
    for (const s of [web.stdout!, web.stderr!]) s.on("data", (d) => { output += d; if (/Ready/.test(output)) ready(); });
    web.on("exit", () => fail(new Error(`the site did not start\n${output}`)));
  });
  stranger = await kit.generateKeyPairSigner() as Who;
  for (const [name, who] of [...north.people, ["Stranger", stranger] as const]) tokens[name] = await north.login(who);
}, { timeout: 170_000 });
after(async () => { web?.kill(); await north?.stop(); });

const headers = (who: string | null) => (who ? { cookie: `nenos=${tokens[who]}` } : {}) as Record<string, string>;
const page = async (who: string | null, path: string) => {
  const res = await fetch(site + path, { headers: headers(who), redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers };
};
/** Calls a server action the way the browser does, with any arguments. */
async function act(who: string | null, name: string, args: unknown[], extra: Record<string, string> = {}) {
  const res = await fetch(`${site}/`, {
    method: "POST", redirect: "manual", body: JSON.stringify(args),
    headers: { ...headers(who), "next-action": actionId(name), "content-type": "text/plain;charset=UTF-8", accept: "text/x-component", origin: site, ...extra },
  });
  const text = await res.text();
  // Long values come first in lines of their own, without a line end.
  const answer = /1:(\{"(?:ok|error)".*)$/m.exec(text)?.[1];
  return { status: res.status, text, answer: answer ? JSON.parse(answer) : null };
}
const secret = (who: string | null, path: string, body: object, extra: Record<string, string> = { "sec-fetch-site": "same-origin" }) =>
  fetch(`${site}/secret/${path}`, { method: "POST", headers: { ...headers(who), "content-type": "application/json", ...extra }, body: JSON.stringify(body) });
const signTx = async (who: Who, tx: string) => Buffer.from(kit.getTransactionEncoder().encode(
  await kit.partiallySignTransaction([who.keyPair], kit.getTransactionDecoder().decode(Buffer.from(tx, "base64"))))).toString("base64");
const signText = async (who: Who, message: string) => Buffer.from((await who.signMessages([kit.createSignableMessage(message)]))[0]![who.address]!).toString("base64");
const rows = (sql: string, ...args: (string | number)[]) => {
  const db = new DatabaseSync(north.env.NENOS_WEB_DB, { readOnly: true });
  try { return db.prepare(sql).all(...args) as any[]; } finally { db.close(); }
};
/** A whole change to the tree, as the screens make it. `said` is what the browser claims the change was. */
async function change(who: string, wanted: object, label?: string, said: object = wanted) {
  const start = await act(who, "startChange", [org, wanted]);
  assert.ok(start.answer.ok, start.text);
  const { id, tx } = start.answer.ok;
  return (await act(who, "submitChange", [org, said, id, await signTx(north.people.get(who)!, tx), label])).answer;
}
async function stop(who: string, seat: number) {
  const { message } = (await act(who, "confirmRemoval", [org, seat])).answer.ok;
  return (await act(who, "startRemoval", [org, seat, message, await signText(north.people.get(who)!, message)])).answer;
}

describe("web", { concurrency: true }, () => {
  test("a stranger and a visitor learn nothing about a company", async () => {
    for (const path of ["", "/approvals", "/card", "/seats/0", "/seats/2", "/seats/2/remove/1"]) {
      for (const who of ["Stranger", null]) {
        const { status, text } = await page(who, `/${org}${path}`);
        assert.ok([404, 307].includes(status) || !/Northwind|Priya|Okoye|Sales rep/.test(text), `${who} ${path} ${status}`);
        assert.ok(!/Northwind|Priya|Okoye|Sales rep/.test(text), `${who} ${path}`);
      }
    }
  });

  test("a member sees no purchases or approvals that are not theirs", async () => {
    assert.match((await page("Sam", `/${org}/seats/2`)).text, /Uber Trip/);
    const other = (await page("Sam", `/${org}/seats/3`)).text;
    assert.ok(!/Figma/.test(other));
    assert.equal((await page("Sam", `/${org}/card?seat=3`)).status, 404);
    assert.equal((await page("Sam", `/${org}/seats/3/remove/1`)).status, 404);
  });

  test("a request can be approved or declined only by the person it waits for, with the terms that were asked", async () => {
    const id = randomUUID();
    const input = { id, org, seat: 2, onCard: "80" };
    const asked = await act("Sam", "startLoad", [input]);
    assert.equal(asked.answer.ok.status, "approval", asked.text);
    for (const who of ["Stranger", "Sam", "Dario", "Ines", "Priya", null]) {
      for (const name of ["startApproval", "decline"]) assert.ok((await act(who, name, [id])).answer.error, `${who} ${name}`);
    }
    assert.ok((await act("Dario", "startLoad", [{ ...input, onCard: "1" }])).answer.error);
    // The same id with a larger amount must not change what the approver signs.
    await act("Sam", "startLoad", [{ ...input, onCard: "200" }]);
    const row = rows("select on_card, declined_by from request where id = ?", id)[0];
    assert.deepEqual({ ...row }, { on_card: "80", declined_by: null });
    const shown = await act("Maya", "startApproval", [id]);
    assert.equal(shown.answer.ok.price.onCard, "80", shown.text);
    assert.ok((await act("Maya", "decline", [id])).answer.error === undefined);
    assert.ok((await act("Maya", "startApproval", [id])).answer.error);
  });

  test("nobody below, beside or outside can freeze, remove or finish", async () => {
    for (const who of ["Stranger", "Sam", "Ines", null]) {
      assert.ok((await act(who, "setFrozen", [org, 1, true])).answer.error, who!);
      assert.ok((await act(who, "endRemoval", [org, 1, 1])).answer.error, who!);
      assert.ok(!(await act(who, "startChange", [org, { kind: "setHolder", seat: 1, holder: null }])).answer.ok, who!);
    }
    assert.ok((await act("Sam", "setFrozen", [`${org}/seats/1/x?`, 2, true])).answer.error);
    assert.ok((await act("Sam", "setFrozen", [org, "1/freeze#", true])).answer.error);
    assert.equal(rows("select count(*) as n from removal where seat = 1")[0].n, 0);
  });

  test("another site can start nothing in a signed-in browser", async () => {
    const evil = await act("Sam", "setFrozen", [org, 2, true], { origin: "https://evil.example" });
    assert.ok(evil.status >= 400 && !evil.answer, evil.text);
    const { card } = await (await fetch(`${north.local.api}/orgs/${org}/seats/2/card`, { headers: { authorization: `Bearer ${tokens.Sam}` } })).json();
    assert.equal(card.frozen, false);
    const body = { org, seat: 2, action: "reveal" };
    for (const from of [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, {}]) assert.equal((await secret("Sam", "confirm", body, from)).status, 403);
    const { message } = (await act(null, "startSignIn", [stranger.address])).answer.ok;
    const signedIn = await fetch(`${site}/`, {
      method: "POST", body: JSON.stringify([message, await signText(stranger, message)]),
      headers: { "next-action": actionId("finishSignIn"), "content-type": "text/plain;charset=UTF-8", origin: site },
    });
    const cookie = signedIn.headers.get("set-cookie") ?? "";
    for (const part of [/HttpOnly/i, /SameSite=strict/i, /Secure/i]) assert.match(cookie, part);
    const res = await fetch(`${site}/`, { headers: headers("Sam") });
    assert.match(res.headers.get("x-frame-options") ?? "", /DENY/);
  });

  test("card details reach only the answer to the holder's own signature", async () => {
    const at = { org, seat: 2, action: "reveal" };
    const sam = north.people.get("Sam")!;
    const show = async (who: string, signer: Who) => {
      const asked = await (await secret(who, "confirm", at)).json();
      return secret(who, "show", { ...at, message: asked.message, signature: await signText(signer, asked.message) });
    };
    assert.equal((await show("Maya", north.people.get("Maya")!)).status, 403);
    assert.equal((await secret("Sam", "show", at)).status, 400);
    const res = await show("Sam", sam);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const details = await res.json();
    assert.ok(details.number && details.cvv);
    for (const path of ["", "/card", "/seats/2"]) {
      const { text, headers: h } = await page("Sam", `/${org}${path}`);
      assert.ok(!text.includes(details.number), path);
      assert.match(h.get("cache-control") ?? "", /no-store/);
    }
    assert.ok(!output.includes(details.number) && !north.local.log().includes(details.number));
  });

  test("names from people and shops stay text", async () => {
    const bad = `<img src=x onerror=alert(1)>`;
    const cardId = (await (await fetch(`${north.local.api}/orgs/${org}/seats/5/card`, { headers: { authorization: `Bearer ${tokens.Tomasz}` } })).json()).card.id;
    const bought = await fetch(`${north.local.fake.url}/sandbox/cards/${cardId}/transactions`, {
      method: "POST", headers: { authorization: "Bearer vbd_test_local" }, body: JSON.stringify({ merchant: bad, amount_usd: "1.00" }),
    });
    assert.ok(bought.ok);
    assert.equal((await change("Ines", { kind: "createSeat", parent: 4, limit: "10", signMax: "10", canManage: false }, bad)).error, undefined);
    for (const path of ["", "/card", "/seats/5"]) {
      const { text } = await page("Tomasz", `/${org}${path}`);
      assert.ok(text.includes("onerror=alert(1)") && !text.includes(bad), path);
    }
  });

  test("a manager cannot rename a person or seat outside their branch by lying about the change", async () => {
    await change("Priya", { kind: "setTerms", seat: 6, limit: "150" }, "Changed", { kind: "setHolder", seat: 0, holder: north.people.get("Priya")!.address });
    assert.equal(rows("select name from person where seat = 0")[0].name, "Priya Nair");
    await change("Maya", { kind: "setTerms", seat: 2, limit: "300" }, "Changed", { kind: "setHolder", seat: 5, holder: north.people.get("Tomasz")!.address });
    assert.equal(rows("select name from person where seat = 5")[0].name, "Tomasz Zielinski");
  });

  test("a removal can be finished after the next person in the seat was removed too", async () => {
    assert.equal((await stop("Priya", 3)).error, undefined);
    assert.equal((await change("Priya", { kind: "setHolder", seat: 3, holder: null })).error, undefined);
    const next = (await kit.generateKeyPairSigner()).address;
    assert.equal((await change("Priya", { kind: "setHolder", seat: 3, holder: next }, "Next Person")).error, undefined);
    assert.equal((await stop("Priya", 3)).error, undefined);
    assert.equal((await change("Priya", { kind: "setHolder", seat: 3, holder: null })).error, undefined);
    const ended = await act("Priya", "endRemoval", [org, 3, 1]);
    assert.equal(ended.answer.error, undefined);
  });
});

// These change cards and people that the tests above use, so they run after them and one by one.
describe("web, one after another", () => {
  test("a member who froze their own card cannot undo a freeze of the whole branch", async () => {
    assert.equal((await act("Tomasz", "setFrozen", [org, 5, true])).answer.ok.frozen, true);
    const done = await act("Priya", "freezeBranch", [org, 4]);
    assert.equal(done.answer.error, undefined);
    const undone = await act("Tomasz", "setFrozen", [org, 5, false]);
    assert.ok(undone.answer.error, "the card works again, against the manager's freeze");
  });

  test("only someone above a branch can freeze it", async () => {
    for (const who of ["Stranger", "Sam", "Maya", "Ines", null]) assert.ok((await act(who, "freezeBranch", [org, 4])).answer.error, who!);
  });

  test("a seat moves only between places that the person is above", async () => {
    const move = (who: string, seat: number, newParent: number) => act(who, "startChange", [org, { kind: "moveSeat", seat, newParent }]);
    for (const [who, seat, to] of [["Maya", 2, 4], ["Maya", 5, 1], ["Maya", 1, 4], ["Sam", 2, 0], ["Priya", 1, 2], ["Priya", 4, 5], ["Priya", 0, 1]] as const) {
      assert.ok((await move(who, seat, to)).answer.error, `${who} moves ${seat} to ${to}`);
    }
    assert.ok((await move("Priya", 5, 1)).answer.ok);
  });

  test("a company name cannot be put on a company that exists", async () => {
    const terms = { name: "Northwind", code: "NWND", limit: "10", signMax: "10", title: "Top", person: "Me", holder: stranger.address };
    const made = await act("Stranger", "startCompany", [{ ...terms, org }]);
    assert.ok(made.answer.ok.org !== org);
    assert.equal(rows("select count(*) as n from company where org = ?", org)[0].n, 1);
    assert.equal(rows("select name from person where org = ? and seat = 0", org)[0].name, "Priya Nair");
    assert.ok((await act("Stranger", "submitCompany", [org, made.answer.ok.id, await signTx(stranger, made.answer.ok.tx)])).answer.error);
  });

  test("a purchase list as a file is only for those who may see the card", async () => {
    for (const who of ["Stranger", "Dario", "Ines", null]) {
      const { status, text } = await page(who, `/${org}/seats/2/activity.csv`);
      assert.ok(status >= 400 && !/Uber/.test(text), `${who} ${status}`);
    }
    const mine = await page("Sam", `/${org}/seats/2/activity.csv`);
    assert.match(mine.text, /Uber Trip/);
    assert.equal(mine.headers.get("cache-control"), "no-store");
  });

  test("notes and receipts follow the rights of the purchase list, and a receipt is what its first bytes say", async () => {
    const which = async (who: string, seat: number, past = "") => {
      const view = await (await fetch(`${north.local.api}/orgs/${org}/seats/${seat}/card${past}`, { headers: { authorization: `Bearer ${tokens[who]}` } })).json();
      const { card, purchases } = view.cards?.[0] ?? view;
      return { org, seat, seq: 1, card: card.id, purchase: purchases.rows.find((r: any) => r.status === "success" && r.amountUsd.startsWith("-")).id };
    };
    const note = async (who: string | null, w: object, text = "Taxi", category = "Travel") => (await act(who, "saveNote", [w, text, category])).answer;
    const file = (who: string | null, w: any, method = "GET", body?: Uint8Array<ArrayBuffer>, from: Record<string, string> = { "sec-fetch-site": "same-origin" }) =>
      fetch(`${site}/${w.org}/seats/${w.seat}/receipt?${new URLSearchParams({ seq: w.seq, card: w.card, purchase: w.purchase })}`, { method, body, headers: { ...headers(who), ...from } });
    const bytes = (text: string, size = 100) => { const b = Buffer.alloc(size); b.write(text, "latin1"); return new Uint8Array(b); };
    const png = bytes("\x89PNG\r\n\x1a\n");
    const sam = await which("Sam", 2), tomasz = await which("Tomasz", 5);

    for (const who of ["Stranger", "Dario", "Ines", "Maya", "Priya", null]) {
      assert.ok((await note(who, sam)).error, `${who} writes a note`);
      const sent = await file(who, sam, "POST", png);
      assert.ok(sent.status >= 400 && sent.status < 500, `${who} sends a file: ${sent.status}`);
    }
    // Somebody else's purchase, named as if it were on one's own card or in one's own seat.
    for (const w of [{ ...sam, purchase: tomasz.purchase }, { ...sam, card: tomasz.card, purchase: tomasz.purchase }, { ...tomasz, seat: 2 }, { ...sam, seq: 2 }, { ...sam, seq: 0 }, { ...sam, seat: "2" }, { ...sam, card: null }]) {
      assert.ok((await note("Sam", w)).error, JSON.stringify(w));
    }
    assert.ok((await note("Sam", sam, "x", "Not on the list")).error);
    assert.equal(rows("select count(*) as n from bought")[0].n + rows("select count(*) as n from receipt")[0].n, 0);

    assert.equal((await note("Sam", sam, "<b>=Taxi</b> to a client")).error, undefined);
    assert.match((await page("Maya", `/${org}/seats/2`)).text, /&lt;b&gt;=Taxi/);
    assert.match((await page("Sam", `/${org}/seats/2/activity.csv`)).text, /"Travel","<b>=Taxi<\/b> to a client",""/);

    for (const from of [{ "sec-fetch-site": "cross-site" }, {}] as Record<string, string>[]) assert.equal((await file("Sam", sam, "POST", png, from)).status, 403);
    for (const bad of ["<html><script>", "GIF89a", "RIFF1234WAVE", ""]) assert.equal((await file("Sam", sam, "POST", bytes(bad))).status, 415, bad);
    assert.equal((await file("Sam", sam, "POST", bytes("%PDF-", 5 * 1024 * 1024 + 1))).status, 413);
    assert.equal((await file("Sam", sam, "POST", bytes("%PDF-", 12 * 1024 * 1024))).status, 413);
    const two = await Promise.all([file("Sam", sam, "POST", png), file("Sam", sam, "POST", png)]);
    assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]);
    const folder = `${north.env.NENOS_WEB_DB}-receipts`, names = readdirSync(folder);
    assert.equal(names.length, 1);
    assert.equal(statSync(`${folder}/${names[0]}`).mode & 0o777, 0o600);
    assert.equal(statSync(folder).mode & 0o777, 0o700);

    for (const who of ["Sam", "Maya", "Priya"]) {
      const got = await file(who, sam, "GET", undefined, {});
      assert.deepEqual(new Uint8Array(await got.arrayBuffer()), png, who);
      assert.match(got.headers.get("content-disposition")!, /^attachment; filename="receipt-\d{4}-\d\d-\d\d\.png"$/);
      assert.deepEqual([got.headers.get("x-content-type-options"), got.headers.get("cache-control"), got.headers.get("content-type")], ["nosniff", "no-store", "image/png"]);
    }
    for (const who of ["Stranger", "Dario", "Ines", null]) assert.ok((await file(who, sam)).status >= 400, `${who} reads it`);
    for (const who of ["Maya", "Dario"]) assert.ok((await file(who, sam, "DELETE")).status >= 400, `${who} deletes it`);
    assert.equal((await file("Sam", sam, "DELETE")).status, 200);
    assert.equal(readdirSync(folder).length, 0);
    assert.equal((await file("Sam", sam)).status, 404);

    // Dario has left the seat: those above go on, and Dario does not.
    const dario = await which("Priya", 3, "/1");
    assert.ok((await note("Dario", dario)).error);
    assert.equal((await note("Priya", dario, "Design tool", "Software")).error, undefined);
    assert.equal((await file("Priya", dario, "POST", png)).status, 201);
  });

  test("a removal does not end while the card of an earlier person in the seat still works", async () => {
    const { card } = await (await fetch(`${north.local.api}/orgs/${org}/seats/2/card`, { headers: { authorization: `Bearer ${tokens.Sam}` } })).json();
    await north.local.fake.control("/fault", { method: "POST", path: `/cards/${card.id}/freeze$`, status: 500, code: "INTERNAL", times: 10_000 });
    assert.equal((await stop("Priya", 2)).error, undefined);
    assert.equal((await change("Priya", { kind: "setHolder", seat: 2, holder: null })).error, undefined);
    assert.equal((await change("Priya", { kind: "setHolder", seat: 2, holder: (await kit.generateKeyPairSigner()).address }, "Next Person")).error, undefined);
    assert.equal((await stop("Priya", 2)).error, undefined);
    assert.equal((await change("Priya", { kind: "setHolder", seat: 2, holder: null })).error, undefined);
    const state = await (await fetch(`${north.local.fake.url}/cards/${card.id}`, { headers: { authorization: "Bearer vbd_test_local" } })).json();
    assert.equal(state.frozen, false);
    const ended = await act("Priya", "endRemoval", [org, 2, 2]);
    assert.ok(ended.answer.error, "the review ended, and nobody is told that Sam's card still works");
  });

  test("a visitor who opens many ID checks does not stop others from starting one", async () => {
    const start = async () => {
      const res = await fetch(`${site}/check`, { method: "POST", redirect: "manual", body: "[]", headers: { "next-action": actionId("newCheck"), "content-type": "text/plain;charset=UTF-8", origin: site } });
      await res.arrayBuffer();
      return res.headers.get("x-action-redirect") ?? res.headers.get("location") ?? String(res.status);
    };
    assert.match(await start(), /^\/check\/[\w-]{22}/);
    for (let i = 0; i < 2000; i += 20) await Promise.all(Array.from({ length: 20 }, start));
    assert.match(await start(), /^\/check\/[\w-]{22}/);
  });
});
