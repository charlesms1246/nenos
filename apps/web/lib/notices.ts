import "server-only";
import { getCompany } from "./company.ts";
import { arrivedOrOver, dropPush, getAllWaiting, getOnTheWay, getPushes, getRequest, saveOnTheWay, saveTold, wasTold } from "./db.ts";
import { demoOn } from "./demo.ts";
import { post, readPushKey, type PushKey } from "./push.ts";
import type { LoadState } from "./service.ts";
import { waitsFor } from "./viewer.ts";

const CARDS = process.env.CARD_SERVICE_URL ?? "http://127.0.0.1:4020";
const LOOK = 5_000;
/** How often to look at waiting requests again: one may have moved up to someone else, or its notice was put off. */
const AGAIN = 60_000;
/** At most one notice in this time for a person. What comes in between is told after it. */
const PAUSE = 3 * 60_000;
const TRIES = 5;

// Pages and the timer are built apart, so what they share is kept here.
interface State { soon: boolean; key?: PushKey | null; woken: Map<string, { at: number; failed: number }> }
const kept = globalThis as { nenosNotices?: State };
const state: State = (kept.nenosNotices ??= { soon: true, woken: new Map() });

function readKey(): PushKey | null {
  const { PUSH_KEY, PUSH_CONTACT } = process.env;
  if (demoOn() || (!PUSH_KEY && !PUSH_CONTACT)) return null;
  try {
    if (!PUSH_KEY || !PUSH_CONTACT) throw new Error("PUSH_KEY and PUSH_CONTACT are needed together");
    return readPushKey(PUSH_KEY, PUSH_CONTACT);
  } catch (error) {
    console.error("browser notices are off:", (error as Error).message);
    return null;
  }
}
/** Null when notices are off: without a good key, and in the trial, where strangers could make our server call addresses. */
export const pushKey = (): PushKey | null => (state.key === undefined ? (state.key = readKey()) : state.key);
/** A request was just made. The next look tells its approver. */
export const lookSoon = () => { state.soon = true; };
/** Tells the person of this load once it has arrived, failed or been declined. */
export const tellWhenOver = (id: string) => { if (pushKey()) saveOnTheWay(id); };

/** True when nothing is left to do for what this person was to be told: a push service took it, no browser is switched on, or it failed too often. */
async function wake(wallet: string): Promise<boolean> {
  const browsers = getPushes(wallet);
  if (!browsers.length) return true;
  const last = state.woken.get(wallet), now = Date.now();
  if (last && now - last.at < PAUSE) return false;
  const taken = await Promise.all(browsers.map(async ({ id, address }) => {
    try {
      const status = await post(pushKey()!, address);
      if (status === 404 || status === 410) dropPush(id); // this browser is gone
      else if (status >= 300) console.error(`a push service answered ${status}`);
      return status < 300;
    } catch (error) {
      console.error("a notice was not sent:", (error as Error).message);
      return false;
    }
  }));
  const failed = taken.includes(true) ? 0 : (last?.failed ?? 0) + 1;
  state.woken.set(wallet, { at: now, failed: failed % TRIES });
  return failed === 0 || failed === TRIES;
}

/** One that fails must not keep the others waiting. */
async function each<T>(items: Iterable<T>, work: (item: T) => Promise<void>) {
  for (const item of items) await work(item).catch((error: Error) => console.error("notices:", error.message));
}

/** Who gets a notice is read from the chain at that moment, so someone who left gets none. `news` holds how to note down that it was told. */
type News = Map<string, (() => void)[]>;
const add = (news: News, wallet: string, told: () => void) => { news.set(wallet, [...(news.get(wallet) ?? []), told]); };
const requests = (news: News) => each(getAllWaiting(), async (r) => {
  const company = await getCompany(r.org);
  const approver = company && waitsFor(company, r);
  if (approver && !wasTold(r.id, approver)) add(news, approver, () => saveTold(r.id, approver));
});
const loads = (news: News) => each(getOnTheWay(), async (id) => {
  const r = getRequest(id);
  if (r && r.declined_by === null) {
    const response = await fetch(`${CARDS}/loads/${id}/state`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const { state } = await response.json() as { state: LoadState };
    if (!["completed", "returned", "dropped", "quoted"].includes(state)) return;
  }
  const seat = r && (await getCompany(r.org))?.seats[r.seat];
  if (seat?.holder && seat.holderSeq === r!.seq && !seat.leaving) add(news, seat.holder, () => arrivedOrOver(id));
  else arrivedOrOver(id);
});

/** Runs once in the server process. */
export function watchNotices() {
  if (!pushKey()) return;
  let busy = false, looked = 0;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const now = Date.now(), news: News = new Map();
      if (state.soon || now - looked > AGAIN) {
        state.soon = false;
        looked = now;
        await requests(news);
      }
      await loads(news);
      await each(news, async ([wallet, told]) => { if (await wake(wallet)) for (const note of told) note(); });
    } catch (error) {
      console.error("notices:", (error as Error).message);
    } finally {
      busy = false;
    }
  }, LOOK).unref();
}
