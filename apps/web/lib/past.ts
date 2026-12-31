export interface Earlier { seq: number; name: string; badge: string }
/** Everyone who was in this seat before the present person, newest first. */
export const earlierPeople = (seat: { id: number; holder: string | null; holderSeq: number; badge: string }, names: Map<string, string>): Earlier[] =>
  Array.from({ length: seat.holder ? seat.holderSeq - 1 : seat.holderSeq }, (_, i) => i + 1).reverse()
    .map((seq) => ({ seq, name: names.get(`${seat.id}.${seq}`) ?? "Name not known", badge: seat.badge.replace(/\d+$/, String(seq)) }));
