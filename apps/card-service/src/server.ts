import { createServer, type IncomingMessage, type Server } from "node:http";
import { address, type Address } from "@solana/kit";
import { isAbove, standing, type Access } from "./access.ts";
import type { Cards } from "./cards.ts";
import { glance, type Chain } from "./chain.ts";
import type { Change, Changes } from "./changes.ts";
import { Refused } from "./limits.ts";
import type { Loads } from "./loads.ts";
import { fromBase, toBase } from "./money.ts";
import type { LoadRequest, Store } from "./store.ts";
import { VibedError } from "./vibed.ts";
import { readWebhook } from "./webhook.ts";

const MAX_BODY = 64 * 1024;
const WORDS = {
  reveal: "show the card details", codes: "show the payment codes", walletLink: "add the card to a phone",
  removal: "remove the person in this seat", identity: "show someone that you hold this seat",
};
type Action = keyof typeof WORDS;

const wrong = (what: string) => new Refused(`${what} is missing or wrong.`, 400);

// ---- reading what came in. Nothing from outside is used before it passes one of these.
function wallet(v: unknown, what = "The wallet"): Address {
  try {
    return address(v as string);
  } catch {
    throw wrong(what);
  }
}
const walletOrNull = (v: unknown) => (v === null || v === undefined ? null : wallet(v));
function usd(v: unknown, what = "The amount"): bigint {
  if (typeof v !== "string" || !/^\d{1,9}(\.\d{1,2})?$/.test(v)) throw wrong(what);
  return toBase(v);
}
const usdOrNull = (v: unknown, what: string) => (v === null || v === undefined ? null : usd(v, what));
function seatId(v: unknown): number {
  if (!/^\d{1,9}$/.test(String(v))) throw wrong("The seat");
  return Number(v);
}
function bool(v: unknown, what: string): boolean {
  if (typeof v !== "boolean") throw wrong(what);
  return v;
}
const boolOrNull = (v: unknown, what: string) => (v === null || v === undefined ? null : bool(v, what));
/** Of the year 9999. Later dates cannot be shown. */
const LAST_SECOND = 253_402_300_799;
/** The second at which someone's time ends. Zero takes the end away. */
function untilOrNull(v: unknown): bigint | null {
  if (v === null || v === undefined) return null;
  if (!Number.isSafeInteger(v) || (v as number) < 0 || (v as number) > LAST_SECOND) throw wrong("The last day");
  if (v !== 0 && (v as number) * 1000 <= Date.now()) throw new Refused("The last day must not be in the past.", 400);
  return BigInt(v as number);
}
function bytes(v: unknown, what: string): Uint8Array {
  if (typeof v !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) throw wrong(what);
  return new Uint8Array(Buffer.from(v, "base64"));
}
function uuid(v: unknown): string {
  if (typeof v !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v)) throw wrong("The request id");
  return v;
}
function action(v: unknown): Action {
  if (typeof v !== "string" || !Object.hasOwn(WORDS, v)) throw wrong("The action");
  return v as Action;
}
function newCard(v: any) {
  if (v === undefined || v === null) return undefined;
  if (v.type !== "standard" && v.type !== "online") throw wrong("The card type");
  if (v.phone !== undefined && !/^\+[1-9]\d{6,14}$/.test(v.phone)) throw wrong("The phone number");
  return { type: v.type as "standard" | "online", phone: v.phone as string | undefined };
}
function change(b: any): Change {
  const org = () => wallet(b.org, "The organisation");
  switch (b.kind) {
    case "createOrg":
      return { kind: b.kind, limit: usd(b.limit, "The limit"), signMax: usd(b.signMax, "The signing limit"), holder: walletOrNull(b.holder) };
    case "createSeat":
      return {
        kind: b.kind, org: org(), parent: seatId(b.parent), limit: usd(b.limit, "The limit"),
        signMax: usd(b.signMax, "The signing limit"), canManage: bool(b.canManage, "canManage"),
      };
    case "setHolder":
      if (b.holder === undefined) throw wrong("The wallet");
      return { kind: b.kind, org: org(), seat: seatId(b.seat), holder: walletOrNull(b.holder), until: untilOrNull(b.until) };
    case "setTerms":
      return {
        kind: b.kind, org: org(), seat: seatId(b.seat), limit: usdOrNull(b.limit, "The limit"),
        signMax: usdOrNull(b.signMax, "The signing limit"), canManage: boolOrNull(b.canManage, "canManage"), active: boolOrNull(b.active, "active"), until: untilOrNull(b.until),
      };
    case "moveSeat":
      return { kind: b.kind, org: org(), seat: seatId(b.seat), newParent: seatId(b.newParent) };
    default:
      throw wrong("The kind of change");
  }
}

async function read(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY) throw new Refused("This request is too large.", 413);
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const base64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const showLoad = (r: LoadRequest) => ({
  id: r.id, org: r.org, seat: r.seat, kind: r.kind, onCard: fromBase(r.onCard), total: fromBase(r.total), state: r.state, signature: r.signature, signerSeat: r.signerSeat,
});

export function createService(d: {
  access: Access; loads: Loads; cards: Cards; changes: Changes; store: Store; chain: Chain; webhookSecret: string;
  log: (line: string) => void;
}): Server {
  const { access, loads, cards, changes, store } = d;
  const shown = glance(d.chain);

  async function route(req: IncomingMessage): Promise<unknown> {
    // Every name in our addresses is plain, so nothing needs decoding.
    const path = req.url!.split("?")[0]!.split("/").slice(1);
    if (path.some((p) => !/^[\w-]*$/.test(p))) throw wrong("The address");
    const call = `${req.method} ${path[0]}`;
    const raw = await read(req);

    if (call === "POST webhooks" && path[1] === "vibed") {
      const event = readWebhook(raw, req.headers["x-vibed-signature"] as string | undefined, d.webhookSecret);
      if (!event) throw new Refused("Bad signature.", 401);
      // The event only tells us that now is a good moment to look.
      void loads.sweep(true);
      return {};
    }

    let body: any = {};
    if (raw.length) {
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        throw wrong("The request");
      }
      if (typeof body !== "object" || body === null) throw wrong("The request");
    }

    if (call === "POST signin") {
      if (path[1] === "challenge") return { message: access.ask(wallet(body.wallet), "signin", "sign in") };
      if (path.length === 1) return access.open(await access.confirm(String(body.message), bytes(body.signature, "The signature"), "signin"));
    }

    // For the site's notices, which go out when nobody is signed in. The id is random, and only the state is told.
    if (call === "GET loads" && path[2] === "state") {
      const r = store.request(uuid(path[1]));
      if (!r) throw new Refused("Unknown request.", 404);
      return { state: r.state };
    }

    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
    const me = access.wallet(token);

    if (call === "GET session") return { wallet: me };
    if (call === "DELETE session") return access.close(token), {};

    if (call === "POST loads" && path.length === 1) {
      const p = await loads.prepare({
        id: uuid(body.id), org: wallet(body.org, "The organisation"), seat: seatId(body.seat), human: me,
        onCard: usd(body.onCard), newCard: newCard(body.newCard),
      });
      if (p.status === "approval") return { ...p, total: fromBase(p.total) };
      const { onCard, cardPrice, vibedFee, ourFee } = p.quote;
      return {
        status: p.status, tx: base64(p.tx), total: fromBase(p.total),
        price: { onCard: fromBase(onCard), cardPrice: fromBase(cardPrice), vibedFee: fromBase(vibedFee), ourFee: fromBase(ourFee) },
      };
    }
    if (path[0] === "loads" && path[1]) {
      const r = store.request(uuid(path[1]));
      const s = r && (await standing({ chain: shown, store }, r.org as Address, r.seat, me));
      if (!r || !(s!.self || isAbove(s!))) throw new Refused("Unknown request.", 404);
      if (req.method === "GET" && path.length === 2) return showLoad(r);
      if (req.method === "POST" && path[2] === "submit") return showLoad(await loads.submit(r.id, me, bytes(body.tx, "The transaction")));
    }

    if (call === "POST changes" && path.length === 1) {
      const { id, tx, org } = await changes.prepare(change(body), me);
      return { id, tx: base64(tx), org };
    }
    if (call === "POST changes" && path[2] === "submit") return changes.submit(uuid(path[1]), me, bytes(body.tx, "The transaction"));

    if (path[0] === "orgs") {
      const org = wallet(path[1], "The organisation");
      if (req.method === "GET" && path[2] === "owed") {
        // Anyone who is above a debt's seat, or in it, may see it. The owner sees all.
        const owed = [];
        for (const o of store.owed(org)) {
          const s = await standing({ chain: shown, store }, org, o.seat, me);
          if (s.self || isAbove(s)) owed.push({ requestId: o.requestId, seat: o.seat, amount: fromBase(o.amount), reason: o.reason });
        }
        return { owed };
      }
      if (path[2] === "seats" && (path.length === 5 || (path.length === 6 && (path[4] === "removal" || path[4] === "card") && req.method === "GET"))) {
        const seat = seatId(path[3]);
        const what = `${req.method} ${path[4]}`;
        if (what === "GET card") return path[5] === undefined ? cards.view(org, seat, me) : cards.past(org, seat, seatId(path[5]), me);
        if (what === "POST freeze") return cards.setFrozen(org, seat, me, true);
        if (what === "POST unfreeze") return cards.setFrozen(org, seat, me, false);
        if (what === "GET removal") return cards.removal(org, seat, me, path[5] === undefined ? null : seatId(path[5]));
        const purpose = (a: Action) => `${a} ${org} ${seat}`;
        if (what === "POST confirm") {
          const a = action(body.action);
          return { message: access.ask(me, purpose(a), `${WORDS[a]} (seat ${seat}, organisation ${org})`) };
        }
        if (req.method === "POST") {
          const a = action(path[4]);
          const signer = await access.confirm(String(body.message), bytes(body.signature, "The signature"), purpose(a));
          if (signer !== me) throw new Refused("This confirmation belongs to another wallet.", 401);
          if (a === "removal") return cards.remove(org, seat, me);
          if (a === "identity") return cards.identity(org, seat, me);
          return cards.secret(a, org, seat, me);
        }
      }
    }
    throw new Refused("There is nothing here.", 404);
  }

  return createServer({ requestTimeout: 30_000 }, async (req, res) => {
    let status = 200;
    let answer: unknown;
    try {
      answer = await route(req);
    } catch (e) {
      if (e instanceof Refused) {
        status = e.status;
        answer = { error: e.message, ...e.about };
      } else {
        const supplier = e instanceof VibedError;
        status = supplier ? 503 : 500;
        answer = { error: supplier ? "Our card supplier is not answering. Try again soon." : "Something went wrong on our side." };
        // The path has no secrets in it. Bodies and answers can, so they are never logged.
        d.log(`${req.method} ${req.url?.split("?")[0]}: ${supplier ? e.code : (e as Error).message}`);
      }
    }
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(answer));
  });
}
