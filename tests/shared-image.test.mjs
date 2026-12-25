import test from "node:test";
import assert from "node:assert/strict";
import { createImageCache, streamBytes } from "../lib/shared-image.ts";

const image = (size) => ({ bytes: new Uint8Array(size).fill(7), contentType: "image/png" });

test("visitors asking for the same image share one read", async () => {
  let reads = 0;
  const get = createImageCache(async () => { reads++; return image(10); }, 100);
  const all = await Promise.all([get("a"), get("a"), get("a")]);
  assert.equal(reads, 1);
  assert.equal(all[0].bytes, all[2].bytes);
  await get("a");
  assert.equal(reads, 1);
});

test("the least recently used image makes room", async () => {
  const reads = [];
  const get = createImageCache(async (key) => { reads.push(key); return image(40); }, 100);
  await get("a"); await get("b"); await get("a"); await get("c");
  await get("a");
  assert.deepEqual(reads, ["a", "b", "c"]);
  await get("b");
  assert.deepEqual(reads, ["a", "b", "c", "b"]);
});

test("a failed read is not remembered", async () => {
  let reads = 0;
  const get = createImageCache(async () => { if (++reads === 1) throw new Error("storage"); return image(1); }, 100);
  await assert.rejects(get("a"));
  assert.equal((await get("a")).bytes.length, 1);
});

test("the stream delivers every byte", async () => {
  for (const size of [0, 1, 65536, 200_000]) {
    const sent = new Uint8Array(await new Response(streamBytes(image(size).bytes)).arrayBuffer());
    assert.equal(sent.length, size);
    assert.ok(sent.every((b) => b === 7));
  }
});
