// Sends made-up dollars on devnet to a wallet, a company, or the vault address that the site shows.
//   node src/give.ts <address> <amount>
import { readFileSync } from "node:fs";
import { address, createKeyPairSignerFromBytes, fetchEncodedAccount, getAddressDecoder } from "@solana/kit";
import { connect, findUsdcAccount } from "@nenos/client";
import { giveMoney, TOKEN } from "@nenos/card-service/test-money";
import { send } from "./send.ts";

const [to, amount] = process.argv.slice(2);
if (!to || !amount) throw new Error("Give an address and an amount, such as 500");
const bank = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(new URL("../../../keys/demo-bank.json", import.meta.url), "utf8"))));
const rpc = connect(process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com");
const mint = address("AE4KE6UtQam7D9Z82vqsa2b5cCY83DcBtGsqkLiuhVRe");
// A vault is a token account. Its owner is the company.
const target = await fetchEncodedAccount(rpc, address(to));
const owner = target.exists && target.programAddress === TOKEN ? getAddressDecoder().decode(target.data, 32) : address(to);
await send(rpc, await giveMoney(bank, mint, owner, { usdc: amount }), [bank], "finalized");
console.log(`$${amount} in test money is now in ${await findUsdcAccount(owner, mint)}`);
