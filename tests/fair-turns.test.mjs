import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { createFairTurns } from "../fair-turns.mjs";

const request = (ip, remoteAddress = "172.18.0.2") => ({ headers: { "x-real-ip": ip }, socket: { remoteAddress } });
const response = () => Object.assign(new EventEmitter(), { end() {}, write() {}, getHeader() {} });
const tick = () => new Promise((r) => setImmediate(() => setImmediate(r)));

test("works on a few requests per visitor and keeps the order", async () => {
  const turns = createFairTurns({ atOnce: 2 });
  const started = [];
  const answers = Array.from({ length: 5 }, response);
  answers.forEach((res, i) => turns.run(request("192.0.2.1"), res, () => started.push(i)));
  assert.deepEqual(started, [0, 1]);
  answers[0].end();
  await tick();
  assert.deepEqual(started, [0, 1, 2]);
  for (const res of answers) {
    res.end();
    await tick();
  }
  assert.deepEqual(started, [0, 1, 2, 3, 4]);
  assert.equal(turns.size(), 0);
});

test("does not let one visitor's line delay another visitor", () => {
  const turns = createFairTurns({ atOnce: 1 });
  let other = false;
  for (let i = 0; i < 10; i++) turns.run(request("192.0.2.1"), response(), () => {});
  turns.run(request("192.0.2.2"), response(), () => (other = true));
  assert.equal(other, true);
});

test("skips a visitor who left while waiting, and frees the turn of one who left while busy", async () => {
  const turns = createFairTurns({ atOnce: 1 });
  const started = [];
  const [a, b, c] = [response(), response(), response()];
  turns.run(request("192.0.2.1"), a, () => started.push("a"));
  turns.run(request("192.0.2.1"), b, () => started.push("b"));
  turns.run(request("192.0.2.1"), c, () => started.push("c"));
  b.emit("close");
  a.emit("close");
  await tick();
  assert.deepEqual(started, ["a", "c"]);
  c.emit("close");
  await tick();
  assert.equal(turns.size(), 0);
});

test("ends a turn after holdMs, so a stalled answer does not block the rest", async () => {
  const turns = createFairTurns({ atOnce: 1, holdMs: 20 });
  let second = false;
  turns.run(request("192.0.2.1"), response(), () => {});
  turns.run(request("192.0.2.1"), response(), () => (second = true));
  assert.equal(second, false);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(second, true);
});

test("starts a waiting request in its own async context, not in that of the request before it", async () => {
  const turns = createFairTurns({ atOnce: 1 });
  const context = new AsyncLocalStorage();
  const seen = [];
  const [a, b] = [response(), response()];
  turns.run(request("192.0.2.1"), a, () => context.run("a", () => setImmediate(() => a.end())));
  turns.run(request("192.0.2.1"), b, () => seen.push(context.getStore()));
  await tick();
  await tick();
  assert.deepEqual(seen, [undefined]);
});

test("never makes a request from the server to itself wait: the outer request depends on it", () => {
  const turns = createFairTurns({ atOnce: 1 });
  const started = [];
  turns.run(request("192.0.2.1"), response(), () => started.push("outer"));
  turns.run(request("192.0.2.1", "::ffff:127.0.0.1"), response(), () => started.push("inner"));
  turns.run(request("192.0.2.1"), response(), () => started.push("next"));
  assert.deepEqual(started, ["outer", "inner"]);
});

test("a file or live stream gives its turn back once it has started, a page only when it is complete", async () => {
  const turns = createFairTurns({ atOnce: 1 });
  let second = false;
  const live = Object.assign(response(), { getHeader: () => "text/event-stream" });
  turns.run(request("192.0.2.1"), live, () => {});
  turns.run(request("192.0.2.1"), response(), () => (second = true));
  live.write("event: connected");
  await tick();
  assert.equal(second, true);
  const pages = createFairTurns({ atOnce: 1 });
  let third = false;
  const page = Object.assign(response(), { getHeader: () => "text/html; charset=utf-8" });
  pages.run(request("192.0.2.3"), page, () => {});
  pages.run(request("192.0.2.3"), response(), () => (third = true));
  page.write("<!DOCTYPE html>");
  await tick();
  assert.equal(third, false);
  page.end();
  await tick();
  assert.equal(third, true);
});

test("starts nothing for a visitor who leaves with a full line", async () => {
  const turns = createFairTurns({ atOnce: 2 });
  const started = [];
  const answers = Array.from({ length: 20 }, response);
  answers.forEach((res, i) => turns.run(request("192.0.2.1"), res, () => started.push(i)));
  for (const res of answers) res.emit("close");
  await tick();
  assert.deepEqual(started, [0, 1]);
  assert.equal(turns.size(), 0);
});

test("a visitor with a line lets the request of somebody else finish first, for a moment", async () => {
  const turns = createFairTurns({ atOnce: 1, yieldMs: 40 });
  const started = [];
  const [a, b, c, other] = Array.from({ length: 4 }, response);
  turns.run(request("192.0.2.1"), a, () => started.push("a"));
  turns.run(request("192.0.2.1"), b, () => started.push("b"));
  turns.run(request("192.0.2.1"), c, () => started.push("c"));
  turns.run(request("192.0.2.2"), other, () => started.push("other"));
  a.end();
  await tick();
  assert.deepEqual(started, ["a", "other"]);
  await new Promise((r) => setTimeout(r, 90));
  assert.deepEqual(started, ["a", "other", "b"]); // not longer than yieldMs
  other.end();
  b.end();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(started, ["a", "other", "b", "c"]);
});
