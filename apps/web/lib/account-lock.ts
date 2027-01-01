// Runs in the browser. The password never leaves it: one half of what is made from it proves who this is, and the other
// half locks the test keys. So our server keeps something that it cannot open.
const ROUNDS = 600_000;
export const NAME = /^[a-z0-9][a-z0-9._-]{2,29}$/;
export const LEAST = 10;

const text = (s: string) => new TextEncoder().encode(s);
const pack = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unpack = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function keysFrom(name: string, password: string) {
  const base = await crypto.subtle.importKey("raw", text(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: text(`nenos account: ${name}`), iterations: ROUNDS }, base, 512));
  return { proof: pack(bits.slice(0, 32)), lock: await crypto.subtle.importKey("raw", bits.slice(32), "AES-GCM", false, ["encrypt", "decrypt"]) };
}
export async function locked(company: object, lock: CryptoKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return `${pack(iv)}.${pack(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, lock, text(JSON.stringify(company)))))}`;
}
export async function opened<T>(keys: string, lock: CryptoKey): Promise<T> {
  const [iv, data] = keys.split(".").map(unpack);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, lock, data)));
}
