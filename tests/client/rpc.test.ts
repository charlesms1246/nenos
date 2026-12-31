import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { connect } from "../../packages/client/src/rpc.ts";

test("a node that gives the time to come back as a date is not asked five times at once", async () => {
  let asked = 0;
  const node = createServer((_req, res) => {
    asked++;
    res.writeHead(429, { "retry-after": new Date(Date.now() + 2000).toUTCString() }).end();
  });
  await new Promise<void>((done) => node.listen(0, "127.0.0.1", done));
  const started = Date.now();
  await assert.rejects(connect(`http://127.0.0.1:${(node.address() as AddressInfo).port}`).getSlot().send());
  const took = Date.now() - started;
  node.close();
  node.closeAllConnections();
  assert.ok(asked === 1 || took > 200, `${asked} requests in ${took} ms`);
});
