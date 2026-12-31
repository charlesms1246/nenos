import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { connect } from "./src/rpc.ts";

test("asks again after 429, and not after another failure", async () => {
  let [asked, status] = [0, 429];
  const node = createServer((_req, res) => {
    asked++;
    if (asked < 3) return res.writeHead(status, { "retry-after": "1" }).end();
    res.writeHead(200, { "content-type": "application/json" }).end('{"jsonrpc":"2.0","id":"1","result":5}');
  });
  await new Promise<void>((done) => node.listen(0, "127.0.0.1", done));
  const rpc = connect(`http://127.0.0.1:${(node.address() as AddressInfo).port}`);
  const started = Date.now();
  assert.equal(await rpc.getSlot().send(), 5n);
  assert.ok(Date.now() - started >= 1900, "it did not wait as long as the node asked");
  assert.equal(asked, 3);
  [asked, status] = [0, 500];
  await assert.rejects(rpc.getSlot().send());
  assert.equal(asked, 1);
  node.close();
  node.closeAllConnections();
});
