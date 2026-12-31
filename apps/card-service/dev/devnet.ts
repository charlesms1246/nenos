// Prepares devnet after the program has been deployed there: the test mint, our settings account and the card service's key.
// Can be run again. Needs target/deploy/nenos.so built with the test-mint feature.
//   node dev/devnet.ts <bank key file> <card service key file, made if missing>
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  AccountRole, address, appendTransactionMessageInstructions, assertIsSendableTransaction, compileTransaction, createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes, createTransactionMessage, fetchEncodedAccount, getAddressEncoder,
  getBase64EncodedWireTransaction, getProgramDerivedAddress, getSignatureFromTransaction, partiallySignTransaction,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Address, type Instruction, type KeyPairSigner,
} from "@solana/kit";
import { connect, fetchMaybeConfig, findConfigPda, findUsdcAccount, NENOS_PROGRAM_ADDRESS } from "@nenos/client";
import { getInitConfigInstructionAsync } from "@nenos/client/owner";
import { newKey } from "./new-key.ts";
import { giveMoney, TOKEN } from "./test-money.ts";

const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const SYSTEM = address("11111111111111111111111111111111");
const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");

const rpc = connect(process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com");
if ((await rpc.getGenesisHash().send()) !== DEVNET) throw new Error("This is not devnet");
const read = async (file: string) => createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(file, "utf8"))));
const [bankFile, serviceFile] = process.argv.slice(2);
if (!bankFile || !serviceFile) throw new Error("Name the two key files");
const bank = await read(bankFile);
if (!existsSync(serviceFile)) writeFileSync(serviceFile, JSON.stringify(await newKey()), { mode: 0o600, flag: "wx" });
const service = await read(serviceFile);

async function send(what: string, instructions: Instruction[], ...others: KeyPairSigner[]) {
  const { value } = await rpc.getLatestBlockhash().send();
  const tx = await partiallySignTransaction([bank, ...others].map((s) => s.keyPair), compileTransaction(appendTransactionMessageInstructions(instructions,
    setTransactionMessageLifetimeUsingBlockhash(value, setTransactionMessageFeePayer(bank.address, createTransactionMessage({ version: "legacy" }))))));
  assertIsSendableTransaction(tx);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64" }).send();
  const signature = getSignatureFromTransaction(tx);
  for (let i = 0; i < 90; i++) {
    const { value: [status] } = await rpc.getSignatureStatuses([signature]).send();
    if (status?.err) throw new Error(`${what} was refused`);
    if (status?.confirmationStatus === "finalized") return console.log(`${what}: ${signature}`);
    await new Promise((done) => setTimeout(done, 1000));
  }
  throw new Error(`${what} was not confirmed. Run this again`);
}

// The same mint as on the local chain. Its key only matters for creating it: the bank is the authority.
const mint = await createKeyPairSignerFromPrivateKeyBytes(createHash("sha256").update("nenos test mint").digest());
const mintAccount = await fetchEncodedAccount(rpc, mint.address);
if (!mintAccount.exists) {
  const create = Buffer.alloc(52);
  create.writeBigUInt64LE(await rpc.getMinimumBalanceForRentExemption(82n).send(), 4);
  create.writeBigUInt64LE(82n, 12);
  create.set(getAddressEncoder().encode(TOKEN), 20);
  await send("test mint", [
    { programAddress: SYSTEM, data: create, accounts: [
      { address: bank.address, role: AccountRole.WRITABLE_SIGNER }, { address: mint.address, role: AccountRole.WRITABLE_SIGNER },
    ] },
    // 6 decimals, the bank as authority, nobody who can freeze.
    { programAddress: TOKEN, data: new Uint8Array([20, 6, ...getAddressEncoder().encode(bank.address), 0]), accounts: [{ address: mint.address, role: AccountRole.WRITABLE }] },
  ], mint);
} else if (!Buffer.from(mintAccount.data.subarray(4, 36)).equals(Buffer.from(getAddressEncoder().encode(bank.address)))) {
  throw new Error("The test mint belongs to another key");
}

const config = await fetchMaybeConfig(rpc, (await findConfigPda())[0]);
if (!config.exists) {
  const [programData] = await getProgramDerivedAddress({ programAddress: LOADER, seeds: [getAddressEncoder().encode(NENOS_PROGRAM_ADDRESS)] });
  await send("settings", [await getInitConfigInstructionAsync({ upgradeAuthority: bank, payer: bank, programData, admin: bank.address, signer: service.address })]);
} else if (config.data.signer !== service.address) throw new Error(`The program expects the signer ${config.data.signer}, not ${service.address}`);

// The card service pays network fees and rent, and holds a float for returning failed loads.
const sol = (await rpc.getBalance(service.address).send()).value;
const float: Address = await findUsdcAccount(service.address, mint.address);
const top = { sol: sol < 300_000_000n ? "0.5" : "0", usdc: (await fetchEncodedAccount(rpc, float)).exists ? "0" : "1000" };
if (top.sol !== "0" || top.usdc !== "0") await send("card service money", await giveMoney(bank, mint.address, service.address, top));
console.log(`Ready on devnet\n  program  ${NENOS_PROGRAM_ADDRESS}\n  mint     ${mint.address}\n  signer   ${service.address}`);
