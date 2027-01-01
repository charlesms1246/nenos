"use client";
import { useEffect, useState } from "react";
import { changeLock, deleteAccount, logIn, logOut, signUp } from "../app/account/actions.ts";
import { takeDemo } from "../app/demo/actions.ts";
import { keysFrom, LEAST, locked, NAME, opened } from "../lib/account-lock.ts";
import { canRunDemo, clearDemo, forgetAccount, readDemo, writeDemo } from "../lib/demo-store.ts";
import type { DemoCompany } from "../lib/demo.ts";

class Shown extends Error {}
function must<T>(answer: { ok?: T; error?: string }): T {
  if (answer.error !== undefined) throw new Shown(answer.error);
  return answer.ok!;
}

/** Runs one form. Only sentences that were written for people are shown. */
function useWork() {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const run = (work: (say: (what: string) => void) => Promise<void>) => async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    setBusy("One moment");
    try {
      await work(setBusy);
    } catch (e) {
      if (!(e instanceof Shown)) console.error(e);
      setError(e instanceof Shown ? e.message : "This did not work. Try again in a moment.");
      setBusy("");
    }
  };
  return { busy, error, setBusy, run };
}

/** The company whose keys this browser holds. */
function present() {
  const company = readDemo();
  if (!company) throw new Shown("This browser does not have your test keys any more. Log out and in, then try again.");
  return company;
}

/** Signs in as the first person of the company. The bar below changes to anyone else. */
async function play(company: DemoCompany) {
  const { actAs, registerDemo } = await import("../lib/demo-wallet.ts");
  registerDemo(company);
  await actAs(company.people[0]);
}

function Password({ value, set, name = "Password", fresh = false }: { value: string; set: (v: string) => void; name?: string; /** With the rule for a new one. */ fresh?: boolean }) {
  return <label>{name}<input type="password" required minLength={fresh ? LEAST : undefined} maxLength={200} autoComplete={fresh || name.endsWith("again") ? "new-password" : "current-password"} value={value} onChange={(e) => set(e.target.value)} />{fresh && <small>At least {LEAST} characters</small>}</label>;
}

export function AccountForm({ fresh }: { fresh: boolean }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [kept, setKept] = useState(false);
  const [able, setAble] = useState<boolean | null>(null);
  const { busy, error, run } = useWork();
  useEffect(() => { setKept(readDemo() !== null); void canRunDemo().then(setAble); }, []);
  const submit = run(async (say) => {
    const id = name.trim().toLowerCase();
    if (fresh && !NAME.test(id)) throw new Shown("A name has 3 to 30 letters, digits, dots or dashes, and starts with a letter or a digit.");
    if (fresh && password !== again) throw new Shown("The two passwords are not the same.");
    say("Checking");
    const { proof, lock } = await keysFrom(id, password);
    let company: DemoCompany;
    if (fresh) {
      const old = readDemo();
      say("Getting your company ready");
      company = old ?? must(await takeDemo());
      if (!old) writeDemo(company); // not lost if the name turns out to be taken
      say("Saving your account");
      must(await signUp(id, proof, await locked(company, lock)));
    } else company = await opened<DemoCompany>(must(await logIn(id, proof)), lock);
    writeDemo(company, true);
    say("Opening your dashboard");
    await play(company);
    location.assign("/dashboard");
  });
  return (
    <form onSubmit={submit}>
      <label>Name<input required maxLength={30} autoComplete="username" autoCapitalize="none" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />{fresh && <small>A made-up one is best. Only you see it</small>}</label>
      <Password value={password} set={setPassword} fresh={fresh} />
      {fresh && <Password name="Password again" value={again} set={setAgain} />}
      {fresh && <p className="muted">There is no way back in without the password. Only it opens your test keys, so we cannot reset it.</p>}
      {fresh && kept && <p className="muted" role="status">The test company you are playing comes along.</p>}
      <button className="button primary big" disabled={busy !== "" || !able}>{busy || (fresh ? "Sign up" : "Log in")}</button>
      {able === false && <p className="bad" role="status">This browser cannot sign for the made-up people. Use a current version of Chrome, Edge, Firefox or Safari.</p>}
      {error && <p className="bad" role="alert">{error}</p>}
    </form>
  );
}

/** Logged in, but nobody is signed in: the card service forgets that after twelve hours. */
export function Resume() {
  const [failed, setFailed] = useState("");
  useEffect(() => {
    const company = readDemo();
    if (!company) return setFailed("This browser does not have your test keys any more. Log in again to get them back.");
    play(company).then(() => location.reload(), (e) => { console.error(e); setFailed("You could not be signed in. Try again in a moment, or log in again."); });
  }, []);
  return (
    <div className="door">
      <h1>{failed ? "Please log in again" : "Opening your company"}</h1>
      {failed && <><p role="alert">{failed}</p><button className="button primary" onClick={async () => { await logOut(); forgetAccount(); location.assign("/login"); }}>Log in again</button></>}
    </div>
  );
}

export function ChangePassword({ name }: { name: string }) {
  const [old, setOld] = useState(""), [next, setNext] = useState(""), [again, setAgain] = useState(""), [done, setDone] = useState(false);
  const { busy, error, setBusy, run } = useWork();
  return (
    <form onSubmit={run(async () => {
      setDone(false);
      if (next !== again) throw new Shown("The two new passwords are not the same.");
      const company = present();
      const [was, will] = await Promise.all([keysFrom(name, old), keysFrom(name, next)]);
      must(await changeLock(was.proof, will.proof, await locked(company, will.lock)));
      for (const set of [setOld, setNext, setAgain, setBusy]) set("");
      setDone(true);
    })}>
      <Password name="Present password" value={old} set={setOld} />
      <Password name="New password" value={next} set={setNext} fresh />
      <Password name="New password again" value={again} set={setAgain} />
      <div className="row"><button className="button" disabled={busy !== ""}>{busy || "Change the password"}</button></div>
      {done && <p className="good" role="status">The password was changed. Everyone else who was logged in is out.</p>}
      {error && <p className="bad" role="alert">{error}</p>}
    </form>
  );
}

/** A step that cannot be taken back, so it asks for the password. */
function Final({ label, children, onDone }: { label: string; children: React.ReactNode; onDone: (password: string, say: (what: string) => void) => Promise<void> }) {
  const [password, setPassword] = useState("");
  const { busy, error, run } = useWork();
  return (
    <details>
      <summary>{label}</summary>
      <form onSubmit={run((say) => onDone(password, say))}>
        <p>{children}</p>
        <Password value={password} set={setPassword} />
        <div className="row"><button className="button" disabled={busy !== ""}>{busy || label}</button></div>
        {error && <p className="bad" role="alert">{error}</p>}
      </form>
    </details>
  );
}
export const NewCompany = ({ name }: { name: string }) => (
  <Final label="Start with a new test company" onDone={async (password, say) => {
    const { proof, lock } = await keysFrom(name, password);
    must(await changeLock(proof, proof, await locked(present(), lock))); // is the password right? Asked before a company is used up
    say("Getting your company ready");
    const company = must(await takeDemo());
    must(await changeLock(proof, proof, await locked(company, lock)));
    writeDemo(company, true);
    await play(company);
    location.assign("/dashboard");
  }}>You get a fresh company with test money in it. The one you have now cannot be opened again.</Final>
);
export const DeleteAccount = ({ name }: { name: string }) => (
  <Final label="Delete this account" onDone={async (password) => {
    must(await deleteAccount((await keysFrom(name, password)).proof));
    clearDemo();
    location.assign("/");
  }}>Your name, the password check and your locked test keys are deleted. The test company cannot be opened again. What is on Solana stays there.</Final>
);
