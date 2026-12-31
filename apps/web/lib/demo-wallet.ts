"use client";
import { createKeyPairFromPrivateKeyBytes, getAddressEncoder, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction, signBytes, type Address } from "@solana/kit";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { finishSignIn, signOut, startSignIn } from "../app/actions.ts";
import type { DemoCompany, DemoPerson } from "./demo.ts";
import { signMessage } from "./wallet.ts";

// A wallet inside the page, for made-up people with test money. Real people use a wallet of their own: a page that
// holds keys can sign without asking. It is loaded only by the trial.
const NAME = "Nenos test wallet";
const CHAIN = "solana:devnet";
let registered = "";

export function registerDemo(demo: DemoCompany) {
  if (registered === demo.org) return;
  registered = demo.org;
  const accounts: WalletAccount[] = demo.people.map((p) => ({
    address: p.address, publicKey: new Uint8Array(getAddressEncoder().encode(p.address as Address)), chains: [CHAIN], features: ["solana:signMessage", "solana:signTransaction"],
  }));
  const keyOf = (account: WalletAccount) => {
    const person = demo.people.find((p) => p.address === account.address)!;
    return createKeyPairFromPrivateKeyBytes(Uint8Array.from(atob(person.key), (c) => c.charCodeAt(0)));
  };
  getWallets().register({
    version: "1.0.0", name: NAME, icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnLz4=", chains: [CHAIN], accounts,
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts }) },
      "solana:signMessage": {
        version: "1.1.0",
        signMessage: async ({ account, message }: { account: WalletAccount; message: Uint8Array }) =>
          [{ signedMessage: message, signature: await signBytes((await keyOf(account)).privateKey, message) }],
      },
      "solana:signTransaction": {
        version: "1.0.0", supportedTransactionVersions: ["legacy"],
        signTransaction: async ({ account, transaction }: { account: WalletAccount; transaction: Uint8Array }) =>
          [{ signedTransaction: getTransactionEncoder().encode(await partiallySignTransaction([await keyOf(account)], getTransactionDecoder().decode(transaction))) }],
      },
    },
  } as Wallet);
}

/** Signs the present person out and this one in. */
export async function actAs(person: DemoPerson) {
  localStorage.setItem("nenos-wallet", NAME);
  const start = await startSignIn(person.address);
  if (start.error !== undefined) throw new Error(start.error);
  const signature = await signMessage(person.address, start.ok.message);
  await signOut();
  const end = await finishSignIn(start.ok.message, signature);
  if (end.error !== undefined) throw new Error(end.error);
}
