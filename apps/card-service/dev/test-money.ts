// Making and handing out test USDC. Only for a mint whose authority is ours.
import { AccountRole, address, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import { findUsdcAccount } from "@nenos/client";
import { toBase } from "../src/money.ts";

export const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM = address("11111111111111111111111111111111");

function amount(tag: number[], value: bigint) {
  const data = new Uint8Array(tag.length + 8);
  data.set(tag);
  new DataView(data.buffer).setBigUint64(tag.length, value, true);
  return data;
}

export async function giveMoney(bank: TransactionSigner, mint: Address, wallet: Address, { usdc = "0", sol = "0" }): Promise<Instruction[]> {
  const account = await findUsdcAccount(wallet, mint);
  const payer = { address: bank.address, role: AccountRole.WRITABLE_SIGNER, signer: bank };
  const instructions: Instruction[] = [];
  // SOL has 9 decimals and toBase counts in 6.
  if (toBase(sol) > 0n) {
    instructions.push({ programAddress: SYSTEM, data: amount([2, 0, 0, 0], toBase(sol) * 1000n), accounts: [payer, { address: wallet, role: AccountRole.WRITABLE }] });
  }
  if (toBase(usdc) > 0n) {
    instructions.push(
      { programAddress: ATA, data: new Uint8Array([1]), accounts: [
        payer, { address: account, role: AccountRole.WRITABLE }, { address: wallet, role: AccountRole.READONLY },
        { address: mint, role: AccountRole.READONLY }, { address: SYSTEM, role: AccountRole.READONLY }, { address: TOKEN, role: AccountRole.READONLY },
      ] },
      { programAddress: TOKEN, data: amount([7], toBase(usdc)), accounts: [
        { address: mint, role: AccountRole.WRITABLE }, { address: account, role: AccountRole.WRITABLE }, { ...payer, role: AccountRole.READONLY_SIGNER },
      ] },
    );
  }
  return instructions;
}
