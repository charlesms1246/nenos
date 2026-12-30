// Size and compute of the deepest load: 8 levels, two signers.
// Needs a program built with the test-mint feature in target/deploy.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createKeyPairSignerFromPrivateKeyBytes,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  getTransactionEncoder,
  lamports,
  partiallySignTransaction,
  setTransactionMessageFeePayer,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import {
  createSeat,
  fetchSeatPath,
  findConfigPda,
  findLoadRecordPda,
  findOrgPda,
  findUsdcAccount,
  getConfigEncoder,
  getCreateOrgInstructionAsync,
  getLoadRecordDecoder,
  load,
  NENOS_PROGRAM_ADDRESS,
  returnLoad,
  setHolder,
  setTerms,
} from "./src/index.ts";

const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ZERO = address("11111111111111111111111111111111");
const PACKET = 1232;
const ROUNDS = 300; // address searches cost a varying amount, so look at many addresses

const svm = new LiteSVM();
svm.addProgramFromFile(NENOS_PROGRAM_ADDRESS, new URL("../../target/deploy/nenos.so", import.meta.url).pathname);

function put(at: Address, programAddress: Address, data: ReadonlyUint8Array) {
  const space = BigInt(data.length);
  svm.setAccount({ address: at, programAddress, data, space, executable: false, lamports: lamports(svm.minimumBalanceForRentExemption(space)) });
}
function read(at: Address) {
  const account = svm.getAccount(at);
  assert(account.exists);
  return account.data;
}
async function send(instructions: Instruction[], ...signers: KeyPairSigner[]) {
  const message = appendTransactionMessageInstructions(
    instructions,
    svm.setTransactionMessageLifetimeUsingLatestBlockhash(
      setTransactionMessageFeePayer(signers[0].address, createTransactionMessage({ version: "legacy" })),
    ),
  );
  const tx = await partiallySignTransaction(signers.map((s) => s.keyPair), compileTransaction(message));
  const result = svm.sendTransaction(tx);
  if (result instanceof FailedTransactionMetadata) throw new Error(result.meta().logs().join("\n"));
  svm.expireBlockhash();
  return { bytes: getTransactionEncoder().encode(tx).length, units: Number(result.computeUnitsConsumed()) };
}

const mint = (await createKeyPairSignerFromPrivateKeyBytes(createHash("sha256").update("nenos test mint").digest())).address;
const mintData = new Uint8Array(82);
mintData[44] = 6; // decimals
mintData[45] = 1; // initialised
put(mint, TOKEN_PROGRAM, mintData);

const [cardService, owner, member] = await Promise.all([1, 2, 3].map(() => generateKeyPairSigner()));
svm.airdrop(cardService.address, lamports(1_000_000_000_000n));
const [config, bump] = await findConfigPda();
put(config, NENOS_PROGRAM_ADDRESS, getConfigEncoder().encode({ admin: owner.address, pendingAdmin: ZERO, signer: cardService.address, bump }));

const orgId = 7n;
const big = 1_000_000_000n;
const [org] = await findOrgPda({ orgId });
await send([await getCreateOrgInstructionAsync({ owner, payer: cardService, mint, orgId, limit: big, signMax: big, holder: ZERO })], cardService, owner);
let path = [0];
for (let seatId = 1; seatId < 8; seatId++) {
  await send([await createSeat({ authority: owner, payer: cardService, org, seatId, parentPath: path, limit: big, signMax: big, canManage: true })], cardService, owner);
  path = [seatId, ...path];
}
await send([await setHolder({ authority: owner, org, seatId: 7, above: [], holder: member.address })], cardService, owner);

const vault = await findUsdcAccount(org, mint);
const funded = new Uint8Array(read(vault));
new DataView(funded.buffer).setBigUint64(64, big, true);
put(vault, TOKEN_PROGRAM, funded);

// ComputeBudget: SetComputeUnitLimit and SetComputeUnitPrice
const computeBudget: Instruction[] = [new Uint8Array([2, 0, 0, 0, 0]), new Uint8Array([3, 0, 0, 0, 0, 0, 0, 0, 0])].map((data) => ({
  programAddress: address("ComputeBudget111111111111111111111111111111"), data,
}));
new DataView(computeBudget[0].data!.buffer as ArrayBuffer).setUint32(1, 300_000, true);

async function measure(name: string, destinationExists: boolean, extra: Instruction[]) {
  const units: number[] = [];
  let bytes = 0;
  for (let i = 0; i < ROUNDS; i++) {
    const payAddress = (await generateKeyPairSigner()).address;
    if (destinationExists) {
      const data = new Uint8Array(funded);
      data.set(getAddressEncoder().encode(payAddress), 32);
      put(await findUsdcAccount(payAddress, mint), TOKEN_PROGRAM, data);
    }
    const instruction = await load({ cardService, human: member, payer: cardService, org, mint, payAddress, path, amount: 1n, holderSeq: 1, signerIndex: 0 });
    const result = await send([...extra, instruction], cardService, member);
    units.push(result.units);
    bytes = result.bytes;
  }
  units.sort((a, b) => a - b);
  console.log(`${name}: ${bytes} bytes, ${PACKET - bytes} left; compute median ${units[ROUNDS / 2]}, highest ${units.at(-1)} of ${ROUNDS}`);
}

await measure("creates destination             ", false, []);
await measure("destination exists              ", true, []);
await measure("creates destination + 2 budget ix", false, computeBudget);

// Reading the path from the chain, through a stand-in for the RPC.
const rpc = {
  getAccountInfo: (at: Address, { commitment }: { commitment: string }) => ({
    send: async () => {
      assert.equal(commitment, "finalized");
      const account = svm.getAccount(at);
      assert(account.exists);
      const data = [Buffer.from(account.data).toString("base64"), "base64"];
      return { value: { data, executable: false, lamports: account.lamports, owner: account.programAddress, space: account.space } };
    },
  }),
} as unknown as Parameters<typeof fetchSeatPath>[0];
const spent = async () => {
  const seats = await fetchSeatPath(rpc, org, 7);
  assert.deepEqual(seats.map((s) => s.seatId), path);
  return seats.map((s) => s.spent);
};

// Every level was charged for every load, and a return gives it back on every level.
const loaded = BigInt(3 * ROUNDS);
assert.deepEqual(await spent(), path.map(() => loaded));
const payer = await generateKeyPairSigner();
const loadInput = { cardService, human: member, payer: cardService, org, mint, path, holderSeq: 1, signerIndex: 0 };
await send([await load({ ...loadInput, payAddress: payer.address, amount: 5n })], cardService, member);
const [record] = await findLoadRecordPda({ payAddress: payer.address });
const stored = getLoadRecordDecoder().decode(read(record));
assert.deepEqual(stored.path.slice(0, stored.pathLen), path);
const source = await findUsdcAccount(payer.address, mint);
await send([await returnLoad({ sourceAuthority: payer, source, load: record, org, mint, path, amount: 5n })], cardService, payer);
assert.equal(getLoadRecordDecoder().decode(read(record)).amountLeft, 0n);
assert.deepEqual(await spent(), path.map(() => loaded));

// The shared entry point refuses seat 0.
const seatZero = { authority: owner, org, seatId: 0, above: [] };
await assert.rejects(setHolder({ ...seatZero, holder: member.address }), /owner tool/);
await assert.rejects(setTerms({ ...seatZero, limit: 1n, signMax: null, canManage: null, active: null }), /owner tool/);
console.log("client checks passed");
