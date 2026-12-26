import test from "node:test";
import assert from "node:assert/strict";
import { groupBy, inChunks, shortCache } from "../lib/batch.ts";

test("inChunks asks for every id once and keeps the order", async () => {
  const asked = [];
  const rows = await inChunks([1, 2, 3, 4, 5], async (ids) => (asked.push(ids), ids.map((id) => id * 10)), 2);
  assert.deepEqual(asked, [[1, 2], [3, 4], [5]]);
  assert.deepEqual(rows, [10, 20, 30, 40, 50]);
  assert.deepEqual(await inChunks([], async () => assert.fail("no query without ids")), []);
});

test("groupBy keeps the order within a group", () => {
  const groups = groupBy([[1, "a"], [2, "b"], [1, "c"]], (row) => row[0]);
  assert.deepEqual([...groups], [[1, [[1, "a"], [1, "c"]]], [2, [[2, "b"]]]]);
});

test("shortCache forgets after its time and drops the oldest key when full", () => {
  let now = 0;
  const cache = shortCache(100, 2, () => now);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  assert.deepEqual([cache.get("a"), cache.get("b"), cache.get("c")], [undefined, 2, 3]);
  now = 100;
  assert.equal(cache.get("c"), undefined);
});
