import type { Address } from "@solana/kit";
import {
  getSetHolderInstruction,
  getSetTermsInstruction,
  type SetHolderInput,
  type SetTermsInput,
} from "./generated/instructions/index.ts";
import { findSeatPda } from "./seats.ts";

export { getAcceptAdminInstructionAsync } from "./generated/instructions/acceptAdmin.ts";
export { getAcceptOwnerInstruction } from "./generated/instructions/acceptOwner.ts";
export { getInitConfigInstructionAsync } from "./generated/instructions/initConfig.ts";
export { getProposeAdminInstructionAsync } from "./generated/instructions/proposeAdmin.ts";
export { getProposeOwnerInstruction } from "./generated/instructions/proposeOwner.ts";
export { getSetSignerInstructionAsync } from "./generated/instructions/setSigner.ts";
export { getWithdrawInstructionAsync } from "./generated/instructions/withdraw.ts";

export { NenosInstruction, parseNenosInstruction } from "./generated/programs/index.ts";

type OnSeatZero<T> = Omit<T, "org" | "seat" | "signerIndex"> & { org: Address };

export async function setSeatZeroHolder(input: OnSeatZero<SetHolderInput>) {
  return getSetHolderInstruction({ ...input, seat: await findSeatPda(input.org, 0), signerIndex: 0 });
}

/** A null field stays as it is. */
export async function setSeatZeroTerms(input: OnSeatZero<SetTermsInput>) {
  return getSetTermsInstruction({ ...input, seat: await findSeatPda(input.org, 0), signerIndex: 0 });
}
