"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { finishSignIn, startSignIn } from "../app/actions.ts";
import { connect, listWallets, signMessage, walletError, watchWallets } from "../lib/wallet.ts";

export function SignIn() {
  const router = useRouter();
  const [wallets, setWallets] = useState<ReturnType<typeof listWallets> | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const read = () => setWallets(listWallets());
    read();
    return watchWallets(read);
  }, []);

  async function signIn(wallet: ReturnType<typeof listWallets>[number]) {
    setBusy(wallet.name);
    setError("");
    try {
      const { address } = await connect(wallet);
      const start = await startSignIn(address);
      if (start.error !== undefined) return setError(start.error);
      const end = await finishSignIn(start.ok.message, await signMessage(address, start.ok.message));
      if (end.error !== undefined) return setError(end.error);
      router.refresh();
    } catch (e) {
      setError(walletError(e));
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="wallets">
      {wallets?.map((w) => (
        <button key={w.name} className="button wide" disabled={busy !== ""} onClick={() => signIn(w)}>
          <img src={w.icon} alt="" width={20} height={20} />{busy === w.name ? "Waiting for your wallet" : `Sign in with ${w.name}`}
        </button>
      ))}
      {wallets?.length === 0 && <p>No Solana wallet was found in this browser. Install one, such as Phantom or Solflare, then reload this page. On a phone, open this page in your wallet’s own browser.</p>}
      {error && <p className="bad" role="alert">{error}</p>}
      <p className="muted">Signing in is a message, not a payment. It moves nothing.</p>
    </div>
  );
}
