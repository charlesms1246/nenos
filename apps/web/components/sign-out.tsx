"use client";
import { signOut } from "../app/actions.ts";

export const SignOut = () => <button className="link" onClick={async () => { await signOut(); location.assign("/"); }}>Sign out</button>;
