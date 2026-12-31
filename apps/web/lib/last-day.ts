const DAY = 86_400_000;
/** Someone may still work on their last day, in UTC. Their time ends when the next one begins. In seconds, zero for no end. */
export const endOf = (day: string) => (day === "" ? 0 : (Date.parse(`${day}T00:00:00Z`) + DAY) / 1000);
/** The last day in words, in UTC, from the end in milliseconds. */
export const lastDayText = (until: number) => new Date(until - 1).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
/** Their last day is today or tomorrow. */
export const endsSoon = (until: number | null, now = Date.now()) => until !== null && until <= (Math.floor(now / DAY) + 2) * DAY;
/** The last day for a date field, from the end in milliseconds. */
export const lastDayOf = (until: number | null) => (until === null ? "" : new Date(until - 1).toISOString().slice(0, 10));
