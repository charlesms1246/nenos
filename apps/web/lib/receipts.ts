import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DB_FILE, dropReceipt, reserveReceipt, type ReceiptRow } from "./db.ts";

export const LARGEST = 5 * 1024 * 1024;
const starts = (file: Uint8Array, text: string, at = 0) => Buffer.from(file.subarray(at, at + text.length)).toString("latin1") === text;
/** What a file is by its first bytes. The name and the type that a browser gives can be anything. */
export function typeOf(file: Uint8Array): ReceiptRow["type"] | null {
  if (starts(file, "\xff\xd8\xff")) return "jpg";
  if (starts(file, "\x89PNG\r\n\x1a\n")) return "png";
  if (starts(file, "RIFF") && starts(file, "WEBP", 8)) return "webp";
  if (starts(file, "%PDF-")) return "pdf";
  return null;
}
export const MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", pdf: "application/pdf" };

// Beside the database, which the site does not serve.
const folder = () => {
  const path = `${DB_FILE}-receipts`;
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
};
/** Reads at most `most` bytes. Null when there is more. */
export async function readUpTo(body: ReadableStream<Uint8Array> | null, most = LARGEST): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of body ?? []) {
    size += part.length;
    if (size > most) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** "taken" when the purchase has one already, "full" when the company has no room left. */
export async function keepReceipt(at: { org: string; card: string; purchase: string; added_by: string }, type: ReceiptRow["type"], file: Uint8Array): Promise<true | "taken" | "full"> {
  const id = randomUUID();
  const answer = reserveReceipt({ ...at, id, type, size: file.length });
  if (answer !== true) return answer;
  try {
    await writeFile(join(folder(), id), file, { mode: 0o600, flag: "wx" });
  } catch (error) {
    await rm(join(folder(), id), { force: true }).catch(() => {});
    dropReceipt(id);
    throw error;
  }
  return true;
}
export const readReceipt = (r: ReceiptRow) => readFile(join(folder(), r.id));
export async function deleteReceipt(r: ReceiptRow) {
  await rm(join(folder(), r.id), { force: true });
  dropReceipt(r.id);
}
