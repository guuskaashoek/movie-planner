import test from "node:test";
import assert from "node:assert/strict";
import { MAX_STREAMS_PER_MEMBER, MAX_UNREAD, openLiveStream, publishLiveEvent } from "../lib/live.ts";

const read = async (reader) => new TextDecoder().decode((await reader.read()).value);

test("a reader gets the greeting and the updates", async () => {
  const reader = openLiveStream(1).getReader();
  assert.match(await read(reader), /^event: connected\ndata: .*\n\n$/);
  publishLiveEvent({ topic: "film", filmId: 4 });
  assert.match(await read(reader), /^event: update\ndata: \{"topic":"film","filmId":4,/);
  await reader.cancel();
});

test("one member can't open streams without end, and closing one makes room", async () => {
  const open = Array.from({ length: MAX_STREAMS_PER_MEMBER }, () => openLiveStream(2));
  assert.ok(open.every(Boolean));
  assert.equal(openLiveStream(2), null);
  const other = openLiveStream(3);
  assert.ok(other);
  await open[0].cancel();
  const again = openLiveStream(2);
  assert.ok(again);
  await Promise.all([other, again, ...open.slice(1)].map((s) => s.cancel()));
});

test("a stream nobody reads is dropped and gives its place back", async () => {
  const stuck = Array.from({ length: MAX_STREAMS_PER_MEMBER }, () => openLiveStream(5));
  for (let i = 0; i < MAX_UNREAD + 5; i++) publishLiveEvent({ topic: "film" });
  await assert.rejects(stuck[0].getReader().read(), { name: "AbortError" });
  const next = openLiveStream(5);
  assert.ok(next);
  await next.cancel();
});
