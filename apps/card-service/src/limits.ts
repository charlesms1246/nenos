/** A refusal the person can read. Anything else is an internal error. */
export class Refused extends Error {
  status: number;
  /** The seat that the sentence names by number. The website knows its title. */
  about?: { org: string; seat: number };
  constructor(message: string, status = 409, about?: { org: string; seat: number }) {
    super(message);
    this.status = status;
    this.about = about;
  }
}

/** A map whose entries disappear after a while. When someone has too many, their own oldest goes first. */
export class Expiring<T> {
  #map = new Map<string, { value: T; owner: string; until: number }>();
  #life: number;
  #each: number;
  #now: () => number;
  constructor(life: number, each: number, now: () => number) {
    this.#life = life;
    this.#each = each;
    this.#now = now;
  }
  set(key: string, value: T, owner: string): number {
    const now = this.#now();
    // Entries are in order of age, because all live equally long.
    for (const [k, e] of this.#map) {
      if (e.until > now) break;
      this.#map.delete(k);
    }
    const own = [...this.#map].filter(([, e]) => e.owner === owner);
    if (own.length >= this.#each) this.#map.delete(own[0]![0]);
    const until = now + this.#life;
    this.#map.set(key, { value, owner, until });
    return until;
  }
  get(key: string): T | undefined {
    const e = this.#map.get(key);
    return e && e.until > this.#now() ? e.value : undefined;
  }
  delete(key: string) {
    this.#map.delete(key);
  }
}

/** Counts uses for each key in fixed windows. Kept in memory, so a restart starts the count again. */
export class Quota {
  #used = new Map<string, number>();
  #window = 0;
  #length: number;
  #now: () => number;
  constructor(length: number, now: () => number) {
    this.#length = length;
    this.#now = now;
  }
  take(key: string, max: number, message: string) {
    const window = Math.floor(this.#now() / this.#length);
    if (window !== this.#window) this.#used.clear();
    this.#window = window;
    const count = (this.#used.get(key) ?? 0) + 1;
    if (count > max) throw new Refused(message, 429);
    this.#used.set(key, count);
  }
}
