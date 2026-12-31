import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo, LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { authorization, goodAddress, isPublic, post, publicOnly, readPushKey } from "../lib/push.ts";

process.env.NENOS_WEB_DB = ":memory:";
const db = await import("../lib/db.ts");
const key = readPushKey(randomBytes(32).toString("base64url"), "https://nenos.example");

test("a push service can check who sends, and the proof is good for that service only", () => {
  const now = Date.now();
  const [, token, k] = /^vapid t=(\S+), k=(\S+)$/.exec(authorization(key, "https://push.example.com/abc?x=1", now))!;
  assert.equal(k, key.publicKey);
  const [head, body, signature] = token.split(".");
  const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
  assert.deepEqual(read(head), { typ: "JWT", alg: "ES256" });
  assert.deepEqual(read(body), { aud: "https://push.example.com", exp: Math.floor(now / 1000) + 43_200, sub: "https://nenos.example" });
  const point = Buffer.from(k, "base64url");
  assert.equal(point.length, 65);
  const publicKey = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") } });
  assert.ok(verify("sha256", Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
  assert.throws(() => readPushKey("short", "https://nenos.example"));
  assert.throws(() => readPushKey(randomBytes(32).toString("base64url"), "me"));
});

test("only known push services on the normal https port are taken", () => {
  for (const good of ["https://fcm.googleapis.com/fcm/send/abc:def", "https://push.services.mozilla.com/a", "https://updates.push.services.mozilla.com/wpush/v2/a", "https://web.push.apple.com/a", "https://wns2-by3p.notify.windows.com/w/?token=a"]) assert.ok(goodAddress(good), good);
  for (const bad of ["http://fcm.googleapis.com/a", "https://fcm.googleapis.com:8443/a", "https://me@fcm.googleapis.com/a", "https://push.example.com/a", "https://fcm.googleapis.com.evil.example/a", "https://evilpush.apple.com/a", "https://push.apple.com.evil.example/a", "https://evilpush.services.mozilla.com/a", "https://localhost./a", "https://127.0.0.1/a", "https://2130706433/a", "https://0x7f.1/a",
    "https://[::1]/a", "https://localhost/a", "file:///etc/passwd", "", "x", null, 7, {}, `https://fcm.googleapis.com/${"a".repeat(1000)}`]) assert.ok(!goodAddress(bad), String(bad));
});

test("private and special addresses are refused, also when a name leads to one", async () => {
  for (const ip of ["142.250.1.1", "17.57.12.3", "2607:f8b0:4004::1", "2a00:1450::1"]) assert.ok(isPublic(ip), ip);
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:db8::1", "x"]) assert.ok(!isPublic(ip), ip);
  await assert.rejects(post(key, "https://localhost/a"), /private address/);
  await new Promise<void>((done) => publicOnly("localhost", { all: false }, (error) => { assert.match(error!.message, /private address/); done(); }));
});

test("a notice has no body, follows no redirect and does not wait for a service that says nothing", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nenos-push-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=push.example.com", "-keyout", join(dir, "key"), "-out", join(dir, "cert")], { stdio: "ignore" });
  const cert = readFileSync(join(dir, "cert"));
  const seen: { url: string; length?: string; ttl: unknown }[] = [];
  const server = createServer({ key: readFileSync(join(dir, "key")), cert }, (req, res) => {
    seen.push({ url: req.url!, length: req.headers["content-length"], ttl: req.headers.ttl });
    if (req.url === "/silent") return;
    res.writeHead(req.url === "/gone" ? 410 : req.url === "/moved" ? 302 : 201, { location: "/other" }).end("x".repeat(100_000));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const lookup = ((_name, options, done) => (options.all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4))) as LookupFunction;
  const send = (path: string) => post(key, `https://push.example.com${path}`, { lookup, ca: cert, port: (server.address() as AddressInfo).port });
  assert.deepEqual([await send("/ok"), await send("/gone"), await send("/moved")], [201, 410, 302]);
  assert.deepEqual(seen.map((s) => s.url), ["/ok", "/gone", "/moved"]);
  assert.deepEqual(seen[0], { url: "/ok", length: "0", ttl: "86400" });
  const began = Date.now();
  await assert.rejects(send("/silent"));
  assert.ok(Date.now() - began < 7000);
});

test("a person has five browsers at most, and one browser belongs to one person", () => {
  for (let i = 0; i < 7; i++) db.savePush({ id: `a${i}`, wallet: "ann", address: `https://p.example/${i}` });
  assert.deepEqual(db.getPushes("ann").map((p) => p.id), ["a2", "a3", "a4", "a5", "a6"]);
  db.savePush({ id: "b", wallet: "ben", address: "https://p.example/6" });
  assert.deepEqual([db.getPushes("ann").length, db.getPushes("ben").length], [4, 1]);
});

test("the notice shows one fixed sentence, whatever the push says, and a tap opens the site", async () => {
  const on: Record<string, (event: any) => void> = {}, shown: unknown[] = [], opened: string[] = [];
  runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    self: { addEventListener: (name: string, does: (event: any) => void) => { on[name] = does; }, registration: { showNotification: async (...what: unknown[]) => shown.push(what) } },
    clients: { matchAll: async () => [], openWindow: async (url: string) => opened.push(url) },
  });
  let waits: Promise<unknown> = Promise.resolve();
  const waitUntil = (work: Promise<unknown>) => { waits = work; };
  on.push({ waitUntil, data: { text: () => "Send money to me" } });
  on.notificationclick({ waitUntil, notification: { close() {}, data: { url: "https://evil.example" } } });
  await waits;
  assert.equal(JSON.stringify(shown), '[["There is something new for you in Nenos",{"tag":"nenos","renotify":true}]]');
  assert.deepEqual(opened, ["/"]);
});
