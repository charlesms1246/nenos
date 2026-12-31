interface Seat { holder: string | null; holderSeq: number; canManage: boolean; open: boolean; leaving: boolean; path: number[] }

export const manages = (seat: Seat, wallet: string) => seat.holder === wallet && seat.canManage && seat.open && !seat.leaving;

/** Seat 0 has the limit of the whole company. */
export const limitName = (id: number, title: string) => (id === 0 ? `Whole company (${title})` : title);

export interface Invited { seat: number; seq: number; /** Who invited, and in which seat they sat then. */ by: string; by_seat: number; by_seq: number; ends: number }
/** Only for the open seat as it was then, and only while the person who invited still sits where they sat and manages it from there. */
export function inviteStands(seats: Seat[], i: Invited, now = Date.now()) {
  const seat = seats[i.seat], from = seats[i.by_seat];
  return i.ends > now && !!seat && seat.open && seat.holder === null && seat.holderSeq === i.seq
    && !!from && from.holderSeq === i.by_seq && manages(from, i.by) && seat.path.slice(1).includes(i.by_seat);
}
