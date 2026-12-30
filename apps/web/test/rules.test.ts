import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const files = ["app", "components", "lib"].flatMap((dir) =>
  readdirSync(new URL(dir, root), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => `${f.parentPath}/${f.name}`));
const source = files.map((f) => [f, readFileSync(f, "utf8")] as const);

test("the site cannot build owner transactions", () => {
  assert.ok(source.length > 10);
  for (const [file, text] of source) {
    assert.doesNotMatch(text, /@nenos\/client\/owner|client\/src/, file);
    assert.doesNotMatch(text, /get(Withdraw|ProposeOwner|AcceptOwner|SetHolder|SetTerms)Instruction(Async)?\b|setSeatZero/, file);
  }
});

test("no embedded wallet can come in with a dependency", () => {
  // An embedded wallet appears only if the site ships its code. Add to this list only after checking for one.
  const { dependencies } = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
  assert.deepEqual(Object.keys(dependencies).sort(), ["@nenos/client", "@solana/kit", "@wallet-standard/app", "next", "react", "react-dom"]);
});

test("the browser never talks to the card service", () => {
  for (const [file, text] of source) if (/^"use client"/.test(text)) assert.doesNotMatch(text, /CARD_SERVICE_URL|lib\/(service|db|company)\.ts/, file);
});

test("every screen says test money and virtual card", () => {
  const read = (name: string) => source.find(([f]) => f.endsWith(name))![1];
  assert.match(read("shell.tsx"), /Test money/);
  assert.match(read("card/page.tsx"), /virtual card/);
  for (const [file, text] of source) assert.doesNotMatch(text, /\b(guaranteed|protected|totally safe)\b/i, file);
});
