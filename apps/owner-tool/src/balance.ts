// Finds holes in a list of transactions by following the balance of one account through it.

export interface Move { before: bigint; after: bigint }

/**
 * From which balance to which these moves can lead, using each one once. Servers do not agree on the order inside one slot,
 * so any order that fits is accepted. Empty when none does.
 */
export function routes(moves: Move[]): [from: bigint, to: bigint][] {
  // Each move is a step between two amounts. A walk over all steps exists when they hang together and every amount is left as
  // often as it is reached, except for the first and the last.
  const open = new Map<bigint, number>();
  const count = (amount: bigint, by: number) => open.set(amount, (open.get(amount) ?? 0) + by);
  for (const m of moves) { count(m.before, 1); count(m.after, -1); }
  const uneven = [...open].filter(([, n]) => n !== 0);
  const [from, to] = [uneven.find(([, n]) => n === 1)?.[0], uneven.find(([, n]) => n === -1)?.[0]];
  if (uneven.length && (uneven.length !== 2 || from === undefined || to === undefined)) return [];
  const reached = new Set([from ?? moves[0]!.before]);
  for (let size = 0; size < reached.size;) {
    size = reached.size;
    for (const m of moves) if (reached.has(m.before)) reached.add(m.after);
  }
  if (moves.some((m) => !reached.has(m.before))) return [];
  // A walk that ends where it began can begin anywhere on it.
  return from === undefined ? [...reached].map((amount) => [amount, amount]) : [[from, to!]];
}

/** Items of the same slot together, in the order of slots. */
export function bySlot<T extends { slot: bigint }>(items: T[]): T[][] {
  const slots = new Map<bigint, T[]>();
  for (const item of items) slots.set(item.slot, [...(slots.get(item.slot) ?? []), item]);
  return [...slots].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, group]) => group);
}
