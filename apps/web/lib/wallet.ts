"use client";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { StandardConnectFeature } from "@wallet-standard/features";
import type { SolanaSignMessageFeature, SolanaSignTransactionFeature } from "@solana/wallet-standard-features";

type SolanaWallet = Wallet & { features: StandardConnectFeature & SolanaSignMessageFeature & SolanaSignTransactionFeature };
const NEEDED = ["standard:connect", "solana:signMessage", "solana:signTransaction"];
const CHAIN = (process.env.NEXT_PUBLIC_SOLANA_CHAIN ?? "solana:devnet") as `solana:${string}`;

export const listWallets = () => getWallets().get().filter((w): w is SolanaWallet => NEEDED.every((f) => f in w.features));
export function watchWallets(changed: () => void) {
  const { on } = getWallets();
  const stop = [on("register", changed), on("unregister", changed)];
  return () => stop.forEach((s) => s());
}

const LAST = "nenos-wallet";
export async function connect(wallet: SolanaWallet) {
  const { accounts } = await wallet.features["standard:connect"].connect();
  if (!accounts[0]) throw new Error("The wallet did not share an address.");
  localStorage.setItem(LAST, wallet.name);
  return accounts[0];
}

/** After a page has loaded, a wallet can take a moment to say that it is there. */
const appears = (name: string) => new Promise<void>((resolve) => {
  const there = () => listWallets().some((w) => w.name === name);
  if (there()) return resolve();
  const end = () => { stop(); clearTimeout(timer); resolve(); };
  const stop = watchWallets(() => { if (there()) end(); });
  const timer = setTimeout(end, 5000);
});

/** Finds the wallet holding the signed-in address again, for example after a reload. */
async function find(address: string): Promise<[SolanaWallet, WalletAccount]> {
  const last = localStorage.getItem(LAST);
  if (last) await appears(last);
  const wallets = listWallets().sort((a, b) => Number(b.name === last) - Number(a.name === last));
  for (const silent of [true, false]) {
    for (const wallet of silent ? wallets : wallets.slice(0, 1)) {
      const { accounts } = await wallet.features["standard:connect"].connect({ silent }).catch(() => ({ accounts: [] as readonly WalletAccount[] }));
      const account = accounts.find((a) => a.address === address);
      if (account) return [wallet, account];
    }
  }
  throw new Error("Open your wallet and choose the address you signed in with, then try again.");
}

const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function signMessage(address: string, message: string) {
  const [wallet, account] = await find(address);
  const [{ signature }] = await wallet.features["solana:signMessage"].signMessage({ account, message: new TextEncoder().encode(message) });
  return toBase64(signature);
}
export async function signTransaction(address: string, tx: string) {
  const [wallet, account] = await find(address);
  const [{ signedTransaction }] = await wallet.features["solana:signTransaction"].signTransaction({ account, transaction: fromBase64(tx), chain: CHAIN });
  return toBase64(signedTransaction);
}

/** Wallets word a refusal in many ways. Say what it means for the person. */
export const walletError = (error: unknown) => {
  const text = error instanceof Error ? error.message : "";
  return /reject|denied|declin|cancel/i.test(text) ? "You did not sign, so nothing happened." : text || "The wallet could not sign.";
};
