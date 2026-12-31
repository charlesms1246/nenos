import { isOffCurveAddress, type Address, type TransactionPartialSigner } from "@solana/kit";
import { MAX_LEVELS, monthOf, type Seat } from "@nenos/client";
import { buildClose, buildLoad, buildReturn, coSign, isGone, type Chain, STALE } from "./chain.ts";
import { Quota, Refused } from "./limits.ts";
import { fromBase, has, needs } from "./money.ts";
import type { LoadRequest, Store, CardRow } from "./store.ts";
import { checkPayment, partnerFee, quote, VibedError, type CardType, type Quote, type Vibed } from "./vibed.ts";

export { Refused };

const EMPTY = "11111111111111111111111111111111";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LATE = 90 * MINUTE;
/** Never sign for a payment that is about to expire. */
const MIN_PAYMENT_LEFT = HOUR;
/** The program keeps a load record this long. A little more allows for clock differences. */
const RECORD_AGE = 48 * HOUR + 10 * MINUTE;

export interface LoadInput {
  id: string;
  org: Address;
  seat: number;
  human: Address;
  onCard: bigint;
  /** Set to order a new card. Leave out to load the card the person has. */
  newCard?: { type: CardType; phone?: string };
}

export type Prepared =
  | { status: "sign"; tx: Uint8Array; quote: Quote; total: bigint }
  | { status: "approval"; seat: number; total: bigint };

export interface Deps {
  store: Store;
  vibed: Vibed;
  chain: Chain;
  signer: TransactionPartialSigner;
  mint: Address;
  partnerFeeBps: number;
  /** Test money: settle Vibed's sandbox payment after our own test transfer. */
  sandbox: boolean;
  now?: () => number;
  /** Something a person has to look at. */
  page: (what: string, id: string) => void;
}

/** The place in the path from which this wallet may sign for the amount, or -1. */
function signerPlace(path: Seat[], human: Address, total: bigint): number {
  return path.findIndex((s, i) =>
    s.holder === human && (i === 0 || s.canManage) && path.slice(i).every((above) => total <= above.signMax));
}

function refuseOverLimit(path: Seat[], total: bigint, month: number) {
  for (const s of path) {
    const left = s.limit - (s.month === month ? s.spent : 0n);
    if (total > left) throw new Refused(`Seat ${s.seatId} has ${has(left > 0n ? left : 0n)} left this month. This needs ${needs(total)}.`, 409, { org: s.org, seat: s.seatId });
  }
}

const TOO_OLD = "This request is too old. Start a new one.", ON_ITS_WAY = "This load is already on its way.";

export class Loads {
  #d: Deps;
  #now: () => number;
  #sweeping = false;
  /** A full sweep was asked for during another one. The next one makes up for it. */
  #fullDue = false;
  #busy = new Map<string, Promise<unknown>>();
  /** Leavers' cards to look at once more, and when. */
  #again = new Map<string, number>();
  #quotes: Quota;

  constructor(deps: Deps) {
    this.#d = deps;
    this.#now = deps.now ?? Date.now;
    this.#quotes = new Quota(HOUR, this.#now);
  }

  /** Prepares a load, or prepares it again after its transaction died. Repeating a call is safe. */
  async prepare(input: LoadInput): Promise<Prepared> {
    const { store, vibed, chain, signer, mint, partnerFeeBps } = this.#d;
    const old = store.request(input.id);
    if (old && (old.org !== input.org || old.seat !== input.seat || old.onCard !== input.onCard || (old.kind === "card") !== !!input.newCard || (input.newCard && old.cardType !== input.newCard.type))) {
      throw new Refused("This request was already used for something else.");
    }
    if (old?.state === "dropped") throw new Refused(TOO_OLD);
    if (old && old.state !== "quoted") throw new Refused(ON_ITS_WAY);

    const org = await chain.org(input.org);
    if (!org || input.seat >= org.nextSeat) throw new Refused("There is no such seat.", 404);
    const path = await chain.seatPath(input.org, input.seat);
    const target = path[0]!;
    if (target.holder === EMPTY) throw new Refused("Nobody is in this seat.");
    if (old && old.holderSeq !== target.holderSeq) throw new Refused("The person in this seat has changed.");
    if (path.some((s) => !s.active)) throw new Refused("This branch is closed.");
    if (path.length > MAX_LEVELS) throw new Refused(`This seat is more than ${MAX_LEVELS} levels deep. Someone above has to move its team up first.`);
    if (!path.some((s, i) => s.holder === input.human && (i === 0 || s.canManage))) {
      throw new Refused("You are not allowed to load this card.", 403);
    }
    this.#refuseIfLeaving(input.org, target);

    this.#refuseIfBusy({ id: input.id, org: input.org, seat: input.seat, holderSeq: target.holderSeq });
    const card = this.#cardFor(input, target);
    const type = input.newCard?.type ?? card!.type;
    const q = this.#quote(await vibed.pricing(), type, input.onCard, !!input.newCard);

    // Before anyone is asked: no signature can make such a load valid.
    refuseOverLimit(path, q.total, monthOf(this.#now()));
    const place = signerPlace(path, input.human, q.total);
    if (place < 0) {
      const approver = path.findIndex((s, i) => i > 0 && s.holder !== EMPTY && s.canManage && path.slice(i).every((a) => q.total <= a.signMax));
      if (approver < 0) throw new Refused(`Nobody above can approve ${needs(q.total)}.`);
      return { status: "approval", seat: path[approver]!.seatId, total: q.total };
    }
    this.#refuseIfLeaving(input.org, path[place]!);

    // Asked before Vibed is: an order that nobody can pay for could count against all our customers.
    const inVault = await chain.usdc(input.org);
    if (q.total > inVault) throw new Refused(`The company account holds ${has(inVault)}. This needs ${needs(q.total)}.`);
    if (!old) this.#quotes.take(`${input.org} ${input.seat} ${target.holderSeq}`, 10, "Too many requests. Try again in an hour.");

    const payment = old
      ? await vibed.payment(old.paymentId!)
      : await this.#createPayment(input, target, type, card?.id);
    try {
      checkPayment(payment, q, card?.id ?? null, partnerFeeBps);
    } catch (e) {
      const refused = old && await this.#drop(old);
      throw payment.status === "expired" && refused ? refused : e;
    }
    if (payment.expiresAt! - this.#now() < MIN_PAYMENT_LEFT) {
      throw (old && await this.#drop(old)) ?? new Refused(TOO_OLD);
    }
    const total = payment.payAmount!;
    refuseOverLimit(path, total, monthOf(this.#now()));
    if (path.slice(place).some((s) => total > s.signMax)) throw new Refused("The price changed. Try again.");

    const lifetime = await chain.lifetime();
    const payAddress = payment.payAddress! as Address;
    // Money sent to a program's own address would be stuck for good.
    if (isOffCurveAddress(payAddress)) throw new Error("the payment address is not a wallet address");
    const tx = await buildLoad({
      service: signer.address, human: input.human, org: input.org, mint, payAddress, path: path.map((s) => s.seatId),
      amount: total, holderSeq: target.holderSeq, signerIndex: place, lifetime,
    });
    const signing = { tx, lastValidHeight: lifetime.lastValidBlockHeight, signerSeat: path[place]!.seatId, holder: target.holder };
    if (old) {
      if (!store.move(old.id, "quoted", "quoted", signing)) throw new Refused(ON_ITS_WAY);
    } else {
      store.addRequest({
        id: input.id, org: input.org, seat: input.seat, holderSeq: target.holderSeq, kind: input.newCard ? "card" : "topup",
        cardType: type, onCard: input.onCard, total, paymentId: payment.id, payAddress, cardId: card?.id ?? null,
        state: "quoted", signature: null, createdAt: this.#now(), recordClosed: false, ...signing,
      });
    }
    return { status: "sign", tx, quote: { ...q, vibedFee: total - q.onCard - q.cardPrice - q.ourFee }, total };
  }

  /** Takes the transaction back from the wallet, adds our signature and sends it. */
  async submit(id: string, human: Address, returned: Uint8Array): Promise<LoadRequest> {
    const { store, vibed, chain, signer } = this.#d;
    const r = store.request(id);
    if (!r) throw new Refused("Unknown request.", 404);
    if (r.state !== "quoted") return r;

    let signed;
    try {
      signed = await coSign(r.tx!, returned, human, signer);
    } catch (e) {
      throw new Refused(`Not sent: ${(e as Error).message}.`);
    }

    // Everything that may have changed while the person was looking at their wallet.
    const path = await chain.seatPath(r.org as Address, r.seat);
    if (path[0]!.holderSeq !== r.holderSeq || path[0]!.holder !== r.holder) throw new Refused("The person in this seat has changed.");
    const payment = await vibed.payment(r.paymentId!);
    if (payment.status !== "waiting" || payment.expiresAt! - this.#now() < MIN_PAYMENT_LEFT) {
      throw new Refused(TOO_OLD);
    }

    // No waiting between these checks and the saved state, so nothing can slip in between.
    this.#refuseIfLeaving(r.org, path[0]!);
    const signerSeat = path.find((s) => s.seatId === r.signerSeat);
    if (signerSeat) this.#refuseIfLeaving(r.org, signerSeat);
    if (r.kind === "topup" && !store.cards({ id: r.cardId! }).some((c) => !c.left && !c.frozenBy)) {
      throw new Refused("This card is frozen.");
    }
    this.#refuseIfBusy(r);
    if (r.kind === "card") {
      if (store.cards({ org: r.org, seat: r.seat, holder: r.holder }).some((c) => c.holderSeq === r.holderSeq && !c.left)) {
        throw new Refused("This person already has a card.");
      }
      this.#refuseIfPaused(r.cardType);
    }
    // The height goes with the transaction that was signed. Another prepare may have changed the row meanwhile.
    if (!store.move(id, "quoted", "sent", { ...signed, lastValidHeight: r.lastValidHeight })) return store.request(id)!;

    // Saved before it is sent: if we stop here, the sweep finds it and sends it again.
    await chain.send(signed.tx).catch(() => {});
    return store.request(id)!;
  }

  /**
   * Moves every unfinished request one step on. Safe to run at any time and after any crash.
   * A quick sweep looks only at recent requests, where someone is probably waiting.
   */
  async sweep(quick = false): Promise<void> {
    this.#fullDue ||= !quick;
    if (this.#sweeping) return;
    this.#sweeping = true;
    quick = !this.#fullDue;
    this.#fullDue = false;
    try {
      for (const r of this.#d.store.requestsIn("quoted", "sent", "landed", "switching", "owed", "completed", "returned")) {
        if (quick && this.#now() - r.createdAt > 5 * MINUTE) continue;
        try {
          await this.#step(r);
        } catch (e) {
          // One stuck request must not hold up the others.
          if (e instanceof VibedError && e.code === "ACCOUNT_PAUSED") this.#d.page("Vibed has paused our account", r.id);
          else this.#d.page(`sweep failed in state ${r.state}: ${(e as Error).message}`, r.id);
        }
      }
      if (quick) return;
      if ((await this.#d.chain.age().catch(() => 0)) > STALE) this.#d.page("the Solana node is behind, so people who left may not be noticed", "sweep");
      for (const check of [() => this.#findUnknownLoads(), () => this.#findLeavers(), () => this.freezeLeavers(), () => this.#matchLedger()]) {
        await check().catch((e: Error) => this.#d.page(`a check failed: ${e.message}`, "sweep"));
      }
    } finally {
      this.#sweeping = false;
    }
  }

  /** Gives up on a request, unless the chain shows that it was paid after all. Answers with what to tell the person. */
  async #drop(r: LoadRequest) {
    const paid = await this.#d.chain.record(r.payAddress as Address);
    this.#d.store.move(r.id, "quoted", paid ? "landed" : "dropped");
    return new Refused(paid ? ON_ITS_WAY : TOO_OLD);
  }

  /** Loads on chain that we have no request for, or think are unpaid. Only a restore from an old backup can cause this. */
  async #findUnknownLoads() {
    for (const record of await this.#d.chain.records()) {
      const r = this.#d.store.requestByAddress(record.payAddress);
      if (r?.state === "dropped" || r?.state === "quoted") this.#d.store.move(r.id, r.state, "landed");
      if (!r) {
        this.#d.page(`a load of $${fromBase(record.amountLeft)} from seat ${record.seatId} is on chain but not in our records`, record.payAddress);
      }
    }
  }

  /** We pay a failed load back from our own float. This checks that Vibed gave us that money, as its ledger should say. */
  async #matchLedger() {
    const { store, vibed, page } = this.#d;
    const open = store.uncredited();
    if (!open.length) return;
    // Every payment comes in and goes out again to the card. Only what is left over is money that we got back.
    const net = new Map<string, number>();
    for (const r of await vibed.ledger()) if (r.clientRef) net.set(r.clientRef, (net.get(r.clientRef) ?? 0) + Number(r.amountUsd));
    for (const { requestId, amount, onCard, at } of open) {
      // Our own fee is not part of it. We pay that back from our own money.
      const fee = partnerFee(onCard, this.#d.partnerFeeBps);
      if ((net.get(requestId) ?? 0) * 1e6 >= Number(amount - fee) - 5_000) store.credited(requestId);
      else if (this.#now() - at > 15 * MINUTE) page("Vibed's ledger does not show all the money of this failed load", requestId);
    }
  }

  /** Our clock, corrected to the last final block. */
  async #blockTime() {
    const age = await this.#d.chain.age().catch(() => Infinity);
    return this.#now() - age; // our clock after the answer, not before it
  }

  /** Writes down that someone left without a removal, such as when their time ended. Twice changes nothing. The sweep freezes their card. */
  async noteGone(org: Address, seat: number, holderSeq: number) {
    const { store, chain } = this.#d;
    if (holderSeq < 1 || store.removing(org, seat, holderSeq)) return;
    const blockTime = await this.#blockTime();
    const now = await chain.seat(org, seat);
    if (now.holderSeq < holderSeq || (now.holderSeq === holderSeq && !isGone(now, blockTime))) return;
    const own = store.cards({ org, seat }).filter((c) => c.holderSeq === holderSeq);
    store.startRemoval(org, seat, holderSeq, own[0]?.holder ?? EMPTY, own.map((c) => c.id));
  }

  /**
   * Marks the cards of people who were taken out of their seat without going through us.
   */
  async #findLeavers() {
    const { store, chain, page } = this.#d;
    const leave = (card: CardRow) => store.startRemoval(card.org, card.seat, card.holderSeq, card.holder, [card.id]);
    const held: CardRow[] = [];
    for (const card of store.cards({})) {
      if (card.left) continue;
      if (store.removing(card.org, card.seat, card.holderSeq)) leave(card);
      else held.push(card);
    }
    const blockTime = await this.#blockTime();
    const seats = await chain.someSeats(held.map((card) => ({ org: card.org as Address, seat: card.seat })));
    held.forEach((card, i) => {
      const seat = seats[i];
      if (!seat) return page("cannot check who holds this card: its seat was not found", card.id);
      // This cannot be undone, and a node that is behind may show an earlier holder. The number only grows.
      if (seat.holderSeq > card.holderSeq || (seat.holderSeq === card.holderSeq && isGone(seat, blockTime))) leave(card);
    });
  }

  /** Runs one freeze or unfreeze of a card at a time, so that the last one asked for is the one that counts. */
  exclusive<T>(cardId: string, fn: () => Promise<T>): Promise<T> {
    const mine = (this.#busy.get(cardId) ?? Promise.resolve()).then(fn, fn);
    this.#busy.set(cardId, mine);
    const done = () => { if (this.#busy.get(cardId) === mine) this.#busy.delete(cardId); };
    mine.then(done, done);
    return mine;
  }

  isBusy = (cardId: string) => this.#busy.has(cardId);

  /** Tries again until it works. Until then the card is shown as still usable. */
  async freezeLeavers(): Promise<void> {
    for (const [id, at] of this.#again) {
      if (at > this.#now()) continue;
      // An unfreeze that timed out on our side may have taken effect late.
      const frozen = await this.#d.vibed.card(id).then((c) => c.frozen, () => null);
      if (frozen === null) continue;
      this.#again.delete(id);
      if (!frozen) this.#d.store.setFrozenBy(id, null);
    }
    for (const id of this.#d.store.leaversToFreeze()) {
      try {
        await this.exclusive(id, async () => {
          // Always sent, even if the card looks frozen: an unfreeze whose answer was lost may still take effect.
          await this.#d.vibed.setFrozen(id, true).catch(async (e) => {
            if (!(await this.#d.vibed.card(id)).frozen) throw e;
          });
          this.#d.store.setFrozenBy(id, "removal");
          this.#again.set(id, this.#now() + 5 * MINUTE);
        });
      } catch (e) {
        this.#d.page(`a leaver's card is still usable: ${(e as Error).message}`, id);
      }
    }
  }

  async #step(r: LoadRequest): Promise<void> {
    const { store, vibed, chain, signer, mint, sandbox, page } = this.#d;
    const payAddress = r.payAddress as Address;
    const age = this.#now() - r.createdAt;
    switch (r.state) {
      case "quoted":
        if (age > 24 * HOUR) await this.#drop(r);
        return;

      case "sent": {
        const outcome = await chain.outcome(payAddress, r.lastValidHeight!);
        if (outcome === "landed") store.move(r.id, "sent", "landed");
        else if (outcome === "dead") store.move(r.id, "sent", "quoted"); // keeps its signature, which tells it from one that was never signed
        else await chain.send(r.tx!).catch(() => {}); // refused when the node already has it. The outcome is what counts
        return;
      }

      case "landed": {
        let p = await vibed.payment(r.paymentId!);
        if (sandbox && p.status === "waiting") {
          await vibed.sandboxPay(p.id);
          p = await vibed.payment(p.id);
        }
        if (p.status === "failed" || p.status === "underpaid") {
          store.owe(r.id, "landed", r.total, p.status, this.#now());
        } else if (p.status === "completed") {
          await this.#arrived(r, r.cardId ?? p.cardId!);
        } else if (p.status === "expired") {
          page("Vibed says expired, but we paid", r.id);
        } else if (age > LATE && (await this.#recordAge(payAddress))! > LATE) {
          page("load is delayed", r.id);
        }
        return;
      }

      case "switching": {
        // Vibed can still cancel the card and give the money back, even after "completed".
        const [p, card] = [await vibed.payment(r.paymentId!), await vibed.card(r.cardId!)];
        if (p.status === "failed" || card.status === "failed") {
          store.closeCard(r.cardId!);
          store.owe(r.id, "switching", r.total, "card did not switch on", this.#now());
        } else if (!card.activationPending) {
          store.move(r.id, "switching", "completed");
        } else if (age > LATE && (await this.#recordAge(payAddress))! > LATE) {
          page("card is not switching on", r.id);
        }
        return;
      }

      case "owed": {
        const record = await chain.record(payAddress);
        if (!record) return page("money is owed but its load record is gone", r.id);
        if (record.amountLeft === 0n) {
          store.clearDebt(r.id, this.#now());
          return;
        }
        if ((await chain.usdc(signer.address)) < record.amountLeft) return page("float is too low to return a load", r.id);
        // Sending twice is harmless: the program refuses more than what is left on the record.
        const back = await buildReturn(record, record.amountLeft, mint, signer, await chain.lifetime());
        await chain.send(back.tx);
        return;
      }

      case "completed":
      case "returned": {
        if (age <= RECORD_AGE) return;
        const onChain = await this.#recordAge(payAddress);
        if (onChain === null) store.move(r.id, r.state, r.state, { recordClosed: true });
        else if (onChain > RECORD_AGE) await chain.send((await buildClose(payAddress, signer, await chain.lifetime())).tx);
        return;
      }
    }
  }

  /** Time since the load landed. A request can be much older than its load. */
  async #recordAge(payAddress: Address): Promise<number | null> {
    const record = await this.#d.chain.record(payAddress);
    return record && this.#now() - Number(record.createdAt) * 1000;
  }

  /** The money reached a card. */
  async #arrived(r: LoadRequest, cardId: string) {
    const { store, chain } = this.#d;
    if (r.kind === "card") {
      store.addCard({
        id: cardId, org: r.org, seat: r.seat, holderSeq: r.holderSeq, holder: r.holder, type: r.cardType, frozenBy: null, left: false,
      });
    }
    const seat = await chain.seat(r.org as Address, r.seat);
    // Someone whose time ran out is left to #findLeavers, which makes sure of it.
    const gone = seat.holderSeq !== r.holderSeq || (seat.holder !== r.holder && seat.until === 0n) || store.removing(r.org, r.seat, r.holderSeq);
    if (gone) store.markLeaver(cardId); // the end of the sweep freezes it
    const next = r.kind === "card" && r.cardType === "standard" ? "switching" : "completed";
    store.move(r.id, "landed", next, { cardId });
  }

  #refuseIfLeaving(org: string, seat: Seat) {
    if (this.#d.store.removing(org, seat.seatId, seat.holderSeq)) throw new Refused("This person is being removed.");
  }

  #cardFor(input: LoadInput, target: Seat) {
    const { store } = this.#d;
    const card = store.cards({ org: input.org, seat: input.seat, holder: target.holder }).find((c) => c.holderSeq === target.holderSeq && !c.left);
    if (input.newCard) {
      if (card) throw new Refused("This person already has a card.");
      this.#refuseIfPaused(input.newCard.type);
      return undefined;
    }
    if (!card) throw new Refused("This person has no card yet.");
    if (card.frozenBy) throw new Refused("This card is frozen.");
    return card;
  }

  /** One load at a time for a person. A second one while the first is unsettled could pay twice. */
  #refuseIfBusy(r: Pick<LoadRequest, "id" | "org" | "seat" | "holderSeq">) {
    for (const other of this.#d.store.requestsOf(r.org, r.seat, r.holderSeq)) {
      if (other.id === r.id) continue;
      if (other.state === "switching") throw new Refused("This card is still switching on.");
      if (other.state === "sent" || other.state === "landed") throw new Refused("Another load is still on its way. Wait until it has arrived.");
    }
  }

  /** Vibed pauses a card type for all our customers after 3 refusals in 10 minutes or 5 in 6 hours. */
  #refuseIfPaused(type: CardType) {
    const { store } = this.#d;
    if (store.refusedOrders(type, this.#now() - 10 * MINUTE) >= 2 || store.refusedOrders(type, this.#now() - 6 * HOUR) >= 4) {
      throw new Refused("New cards of this type are paused for a while. Try again later.");
    }
  }

  #quote(...args: [Parameters<typeof quote>[0], CardType, bigint, boolean]): Quote {
    try {
      return quote(...args, this.#d.partnerFeeBps);
    } catch (e) {
      throw new Refused((e as Error).message);
    }
  }

  async #createPayment(input: LoadInput, target: Seat, type: CardType, cardId: string | undefined) {
    const { store, vibed } = this.#d;
    // The request id says nothing about the person, and lets us match Vibed's ledger to a request.
    const clientRef = input.id;
    try {
      const made = cardId
        ? await vibed.createTopup(input.id, cardId, input.onCard, clientRef)
        : await vibed.createCard(input.id, type, input.onCard, clientRef, input.newCard!.phone);
      // A repeated call answers with the payment as it first was, so look again.
      return await vibed.payment(made.id);
    } catch (e) {
      if (!(e instanceof VibedError)) throw e;
      if (e.code === "CARD_RETIRED") {
        store.closeCard(cardId!);
        throw new Refused("Our card supplier has retired this card. Order a new one.");
      }
      if (e.code === "PHONE_REQUIRED" || e.code === "BAD_PHONE") throw new Refused("A working mobile number is needed for this card.");
      if (e.code === "RATE_LIMITED") throw new Refused("New cards are paused for a while. Try again later.");
      if (e.code === "ACCOUNT_PAUSED") throw new Refused("Loads are paused by our card supplier.");
      throw e;
    }
  }
}
