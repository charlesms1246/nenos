/**
 * What a seat loaded itself this month, and what the seats below it did. Null when nobody is below, or when it cannot be told:
 * what a seat loaded stays with the seat that was above it then, so a move makes the sum wrong for the old one above and the new one.
 */
export function ownAndTeam(seats: { id: number; parent: number | null; spent: bigint }[], id: number, moved: Set<number>) {
  const below = seats.filter((s) => s.parent === id);
  const team = below.reduce((sum, s) => sum + s.spent, 0n), own = seats[id].spent - team;
  return below.length === 0 || moved.has(id) || own < 0n ? null : { own, team };
}
