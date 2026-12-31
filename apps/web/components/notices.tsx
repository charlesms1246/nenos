import { cookies } from "next/headers";
import { getPush } from "../lib/db.ts";
import { pushKey } from "../lib/notices.ts";
import { PUSH_COOKIE } from "../lib/service.ts";
import { NoticeButton } from "./notice-button.tsx";

export async function Notices({ org, wallet }: { org: string; wallet: string }) {
  const key = pushKey();
  if (!key) return null;
  const id = (await cookies()).get(PUSH_COOKIE)?.value;
  return <NoticeButton org={org} publicKey={key.publicKey} on={!!id && getPush(id)?.wallet === wallet} />;
}
