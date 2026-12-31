import "server-only";
import { getCompany } from "./company.ts";
import { arrivedOrOver, dropPush, getAllWaiting, getOnTheWay, getPushes, getRequest, tellOnce } from "./db.ts";
import { demoOn } from "./demo.ts";
import { post, readPushKey, type PushKey } from "./push.ts";
import type { LoadState } from "./service.ts";
import { waitsFor } from "./viewer.ts";

const CARDS = process.env.CARD_SERVICE_URL ?? "http://127.0.0.1:4020";
const LOOK = 5_000;
/** How often to look whether a waiting request has moved up to someone else. */
const MOVED = 60_000;
/** Enough for real work. Someone below could ask again and again. */
const MOST_AN_HOUR = 20;

// Pages and the timer are built apart, so what they share is kept here.
interface State { soon: boolean; sent: Map<string, number[]> }
const kept = globalThis as { nenosNotices?: State };
const state: State = (kept.nenosNotices ??= { soon: true, sent: new Map() });

let key: PushKey | null | undefined;
/** Null when notices are off: without a key, and in the trial, where strangers could make our server call addresses. */
export function pushKey(): PushKey | null {
  const { PUSH_KEY, PUSH_CONTACT } = process.env;
  return (key ??= PUSH_KEY && PUSH_CONTACT && !demoOn() ? readPushKey(PUSH_KEY, PUSH_CONTACT) : null);
}
/** A request was just made. The next look tells its approver. */
export const lookSoon = () => { state.soon = true; };

async function wake(wallet: string) {
  const now = Date.now(), sent = (state.sent.get(wallet) ?? []).filter((at) => at > now - 3_600_000);
  if (sent.length >= MOST_AN_HOUR) return;
  state.sent.set(wallet, [...sent, now]);
  await Promise.all(getPushes(wallet).map(async ({ id, address }) => {
    try {
      const status = await post(pushKey()!, address);
      if (status === 404 || status === 410) dropPush(id); // this browser is gone
      else if (status >= 300) console.error(`a push service answered ${status}`);
    } catch (error) {
      console.error("a notice was not sent:", (error as Error).message);
    }
  }));
}

/** One that fails must not keep the others waiting. */
async function each<T>(items: T[], work: (item: T) => Promise<void>) {
  for (const item of items) await work(item).catch((error: Error) => console.error("notices:", error.message));
}

/** Who gets a notice is read from the chain at that moment, so someone who left gets none. */
const requests = () => each(getAllWaiting(), async (r) => {
  const company = await getCompany(r.org);
  const approver = company && waitsFor(company, r);
  if (approver && tellOnce(r.id, approver)) await wake(approver);
});
const loads = () => each(getOnTheWay(), async (id) => {
  const response = await fetch(`${CARDS}/loads/${id}/state`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
  if (!response.ok) return;
  const { state } = await response.json() as { state: LoadState };
  if (!["completed", "returned", "dropped", "quoted"].includes(state)) return;
  const r = getRequest(id), seat = state === "completed" && r ? (await getCompany(r.org))?.seats[r.seat] : undefined;
  arrivedOrOver(id);
  if (seat?.holder && seat.holderSeq === r!.seq && !seat.leaving) await wake(seat.holder);
});

/** Runs once in the server process. */
export function watchNotices() {
  if (!pushKey()) return;
  let busy = false, looked = 0;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const now = Date.now();
      if (state.soon || now - looked > MOVED) {
        state.soon = false;
        looked = now;
        await requests();
      }
      await loads();
    } catch (error) {
      console.error("notices:", (error as Error).message);
    } finally {
      busy = false;
    }
  }, LOOK).unref();
}
