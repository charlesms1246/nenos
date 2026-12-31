import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createQueue } from "../src/queue.ts";

test("requests reach the sandbox one after another, and a broken one does not stop the rest", async () => {
  let [now, most] = [0, 0];
  const sandbox = createServer(async (req, res) => {
    most = Math.max(most, ++now);
    await sleep(20);
    now--;
    if (req.url === "/broken") return void req.socket.destroy();
    res.writeHead(201).end(JSON.stringify({ url: req.url, key: req.headers.authorization, id: req.headers["idempotency-key"], body: Buffer.concat(await req.toArray()).toString() }));
  });
  const open = async (s: ReturnType<typeof createServer>) => { await new Promise<void>((done) => s.listen(0, "127.0.0.1", done)); return `http://127.0.0.1:${(s.address() as AddressInfo).port}`; };
  const queue = createQueue(await open(sandbox));
  const at = await open(queue);
  try {
    const send = (path: string, method = "GET") => fetch(at + path, { method, headers: { authorization: "Bearer k", "idempotency-key": path }, ...(method === "POST" && { body: "{}" }) });
    const all = await Promise.all([send("/a", "POST"), send("/broken"), send("/b"), send("/c?x=1", "POST")]);
    assert.deepEqual(all.map((r) => r.status), [201, 502, 201, 201]);
    assert.deepEqual(await all[3]!.json(), { url: "/c?x=1", key: "Bearer k", id: "/c?x=1", body: "{}" });
    assert.equal(most, 1);
  } finally {
    for (const s of [queue, sandbox]) { s.close(); s.closeAllConnections(); }
  }
});
