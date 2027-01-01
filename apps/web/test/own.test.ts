import assert from "node:assert/strict";
import { test } from "node:test";
import { ownAndTeam } from "../lib/own.ts";

const company = (...rows: [number | null, bigint][]) => rows.map(([parent, spent], id) => ({ id, parent, spent }));

test("a seat's own loads and those of its team are told apart, level by level", () => {
  const seats = company([null, 587n], [0, 317n], [1, 57n], [1, 84n], [0, 207n]);
  assert.deepEqual(ownAndTeam(seats, 1, new Set()), { own: 176n, team: 141n });
  assert.deepEqual(ownAndTeam(seats, 0, new Set()), { own: 63n, team: 524n });
  assert.equal(ownAndTeam(seats, 2, new Set()), null);
});

test("after a move there is no figure for the two seats above, and the others keep theirs", () => {
  // Seat 2 loaded 57 under seat 1, and now sits under seat 4.
  const seats = company([null, 587n], [0, 317n], [4, 57n], [1, 84n], [0, 207n]);
  const moved = new Set([1, 4]);
  assert.equal(ownAndTeam(seats, 1, moved), null);
  assert.equal(ownAndTeam(seats, 4, moved), null);
  assert.deepEqual(ownAndTeam(seats, 0, moved), { own: 63n, team: 524n });
  // A move made with another tool is not known here, but this much shows by itself.
  assert.equal(ownAndTeam(company([null, 90n], [0, 10n], [1, 57n]), 1, new Set()), null);
});
