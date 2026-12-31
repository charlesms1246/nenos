/** Lets everything that asks for the same thing within a moment use one read. A failed read is not kept. */
export function share<T>(read: (key: string) => Promise<T>, ms: number, now = Date.now) {
  const kept = new Map<string, { value: Promise<T>; until: number }>();
  return {
    get(key: string): Promise<T> {
      for (const [k, e] of kept) if (e.until <= now()) kept.delete(k);
      const found = kept.get(key);
      if (found) return found.value;
      const entry = { value: read(key), until: Infinity };
      kept.set(key, entry);
      entry.value.then(() => { entry.until = now() + ms; }, () => { if (kept.get(key) === entry) kept.delete(key); });
      return entry.value;
    },
    /** After a change. A read that is still running may have missed it, so that one goes too. */
    forget: (key: string) => void kept.delete(key),
  };
}
