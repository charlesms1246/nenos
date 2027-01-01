import assert from "node:assert/strict";
import { test } from "node:test";
import { keysFrom, locked, NAME, opened } from "../lib/account-lock.ts";

test("only the right name and password open the test keys, and what the server gets does not", async () => {
  const company = { org: "org", people: [{ name: "Zoë", seat: 1, address: "a", key: "secret key" }] };
  const mine = await keysFrom("zoe", "a long password");
  const kept = await locked(company, mine.lock);
  assert.deepEqual(await opened(kept, (await keysFrom("zoe", "a long password")).lock), company);
  for (const [name, password] of [["zoe", "a long passwore"], ["zoe2", "a long password"]]) {
    const other = await keysFrom(name, password);
    assert.notEqual(other.proof, mine.proof);
    await assert.rejects(opened(kept, other.lock));
  }
  assert.ok(!kept.includes(btoa("secret key")) && !kept.includes("secret"));
  const proof = await crypto.subtle.importKey("raw", Uint8Array.from(atob(mine.proof), (c) => c.charCodeAt(0)), "AES-GCM", false, ["decrypt"]);
  await assert.rejects(opened(kept, proof), "the server could open it with what it is sent");
  assert.deepEqual(["zoe", "a.b-c_1", "ab", "Zoe", "-zoe", "zoë", "a".repeat(31)].map((n) => NAME.test(n)), [true, true, false, false, false, false, false]);
});
