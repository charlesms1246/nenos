"use client";
import { logOut } from "../app/account/actions.ts";
import { forgetAccount } from "../lib/demo-store.ts";

export const SignOut = () => <button className="link" onClick={async () => { await logOut(); forgetAccount(); location.assign("/"); }}>Sign out</button>;
