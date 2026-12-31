import { createECDH, createPrivateKey, sign } from "node:crypto";
import { lookup as resolve, type LookupAddress } from "node:dns";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

// Web Push without a body: the browser makers' servers learn only that this browser should wake up.
const HOUR = 3600;
const base64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

export interface PushKey { publicKey: string; /** A mailto: or https: address where a browser maker can reach us. */ contact: string; key: ReturnType<typeof createPrivateKey> }
/** `secret` is a P-256 private key, 32 bytes in base64url. */
export function readPushKey(secret: string, contact: string): PushKey {
  if (!/^(mailto:|https:\/\/)\S+$/.test(contact)) throw new Error("PUSH_CONTACT must start with mailto: or https://");
  const d = Buffer.from(secret, "base64url");
  if (d.length !== 32) throw new Error("PUSH_KEY must be 32 bytes in base64url");
  const pair = createECDH("prime256v1");
  pair.setPrivateKey(d);
  const point = pair.getPublicKey();
  const jwk = { kty: "EC", crv: "P-256", d: base64url(d), x: base64url(point.subarray(1, 33)), y: base64url(point.subarray(33)) };
  return { publicKey: base64url(point), contact, key: createPrivateKey({ key: jwk, format: "jwk" }) };
}

/** Says who sends (VAPID). It is good for this one push service only. */
export function authorization({ publicKey, contact, key }: PushKey, address: string, now = Date.now()) {
  const text = `${base64url('{"typ":"JWT","alg":"ES256"}')}.${base64url(JSON.stringify({ aud: new URL(address).origin, exp: Math.floor(now / 1000) + 12 * HOUR, sub: contact }))}`;
  return `vapid t=${text}.${base64url(sign("sha256", Buffer.from(text), { key, dsaEncoding: "ieee-p1363" }))}, k=${publicKey}`;
}

/** Chrome and most others, Firefox, Safari, Edge. Any other name could be one that never answers and holds up every lookup of this server. */
const SERVICES = /^(fcm\.googleapis\.com|([\w.-]+\.)?push\.services\.mozilla\.com|[\w.-]+\.push\.apple\.com|[\w.-]+\.notify\.windows\.com)$/;
/** A browser gives us this address, so it can be anything. */
export function goodAddress(address: unknown): address is string {
  if (typeof address !== "string" || address.length > 1000 || !URL.canParse(address)) return false;
  const { protocol, hostname, port, username, password } = new URL(address);
  return protocol === "https:" && port === "" && username === "" && password === "" && SERVICES.test(hostname);
}

const v4 = new BlockList(), v6 = new BlockList(), v6Special = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) v4.addSubnet(net, bits, "ipv4");
v6.addSubnet("2000::", 3, "ipv6"); // everything public is in here
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) v6Special.addSubnet(net, bits, "ipv6");
export const isPublic = (ip: string) => (isIP(ip) === 4 ? !v4.check(ip, "ipv4") : isIP(ip) === 6 && v6.check(ip, "ipv6") && !v6Special.check(ip, "ipv6"));

/** Used for the connection itself, so a name cannot point elsewhere between a check and the call. One private address refuses them all. */
export const publicOnly: LookupFunction = (name, options, done) => resolve(name, { ...options, all: true }, (error, found: LookupAddress[]) => {
  if (error) return done(error, []);
  if (!found.length || !found.every((a) => isPublic(a.address))) return done(new Error("this name leads to a private address"), []);
  if (options.all) done(null, found);
  else done(null, found[0].address, found[0].family);
});

/** Answers with the status. Redirects are not followed and nothing of the answer is read. */
export const post = (key: PushKey, address: string, over: https.RequestOptions = {}) => new Promise<number>((done, fail) => {
  const request = https.request(address, {
    method: "POST", lookup: publicOnly, agent: false, signal: AbortSignal.timeout(5000),
    // Waits a day for a browser that is off. A newer one takes the place of one that still waits.
    headers: { authorization: authorization(key, address), ttl: 24 * HOUR, topic: "nenos", "content-length": 0 }, ...over,
  }, (answer) => { answer.destroy(); done(answer.statusCode!); });
  request.on("error", fail);
  request.end();
});
