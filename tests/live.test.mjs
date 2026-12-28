import test from "node:test";
import assert from "node:assert/strict";
import { MAX_STREAMS_PER_MEMBER, MAX_UNREAD, openLiveStream, publishLiveEvent } from "../lib/live.ts";

const member = async () => true;
const read = async (reader) => new TextDecoder().decode((await reader.read()).value);

test("a reader gets the greeting and the updates", async () => {
  const reader = openLiveStream(1, member).getReader();
  assert.match(await read(reader), /^event: connected\ndata: .*\n\n$/);
  publishLiveEvent({ topic: "film", filmId: 4 });
  assert.match(await read(reader), /^event: update\ndata: \{"topic":"film","filmId":4,/);
  await reader.cancel();
});

test("one member can't open streams without end, and closing one makes room", async () => {
  const open = Array.from({ length: MAX_STREAMS_PER_MEMBER }, () => openLiveStream(2, member));
  assert.ok(open.every(Boolean));
  assert.equal(openLiveStream(2, member), null);
  const other = openLiveStream(3, member);
  assert.ok(other);
  await open[0].cancel();
  const again = openLiveStream(2, member);
  assert.ok(again);
  await Promise.all([other, again, ...open.slice(1)].map((s) => s.cancel()));
});

test("a stream nobody reads is dropped and gives its place back", async () => {
  const stuck = Array.from({ length: MAX_STREAMS_PER_MEMBER }, () => openLiveStream(5, member));
  for (let i = 0; i < MAX_UNREAD + 5; i++) publishLiveEvent({ topic: "film" });
  await assert.rejects(stuck[0].getReader().read(), { name: "AbortError" });
  const next = openLiveStream(5, member);
  assert.ok(next);
  await next.cancel();
});

test("the stream of a removed member ends at the next ping and gives its place back", async () => {
  let inDatabase = true;
  const reader = openLiveStream(6, async () => inDatabase, 10).getReader();
  assert.match(await read(reader), /^event: connected/);
  assert.match(await read(reader), /^event: ping/);
  inDatabase = false;
  let last;
  do last = await reader.read(); while (!last.done);
  const all = Array.from({ length: MAX_STREAMS_PER_MEMBER }, () => openLiveStream(6, member));
  assert.ok(all.every(Boolean));
  await Promise.all(all.map((s) => s.cancel()));
});

test("a failing database does not drop the streams", async () => {
  const reader = openLiveStream(7, async () => { throw new Error("busy"); }, 10).getReader();
  await read(reader);
  assert.match(await read(reader), /^event: ping/);
  await reader.cancel();
});
