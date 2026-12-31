const REPEAT = 60 * 60_000;

/** Tells a person about a problem: in the log, and at `url` when that is set. The same text at most once an hour, unless it did not get through. */
export function createPager(url: string | undefined, label: string, log: (line: string) => void): (text: string) => void {
  const paged = new Map<string, number>();
  return (text) => {
    if (Date.now() - (paged.get(text) ?? 0) < REPEAT) return;
    paged.set(text, Date.now());
    log(`${label} ${text}`);
    if (!url) return;
    fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(10_000) })
      .then((r) => { if (!r.ok) throw new Error(`answered ${r.status}`); })
      .catch((e: Error) => {
        paged.delete(text); // the next round finds the same problem and tries again
        log(`PAGER FAILED ${e.message}`);
      });
  };
}
