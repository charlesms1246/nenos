/** A new Solana key as the 64 numbers of a key file. */
export async function newKey(): Promise<number[]> {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const seed = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).slice(-32);
  return [...seed, ...new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))];
}
