// Fair turns: how many pages of one visitor the server works on at the same time.
//
// Pages and database queries all run on the one Node thread, so requests are answered in order of arrival. One
// visitor who kept 200 pages open put everybody else behind those 200.
// Here each visitor has a few requests in progress and the rest of theirs wait in their own line. Nobody is refused,
// and a single visitor is served just as fast, because the thread does one thing at a time anyway.
//
// Plain ESM on purpose: it runs as-is in the production image, next to the compiled server.
import { AsyncResource } from "node:async_hooks";
import { visitor } from "./body-budget.mjs";

// Next answers some server actions and redirects by sending itself a request, with the visitor's own headers. The outer
// request waits for that one, so it must not stand in line behind it. Only the server itself connects over loopback:
// visitors come in through Caddy, from another container.
const LOOPBACK = /^(::1$|(::ffff:)?127\.)/;

const PAGE = /^text\/(html|x-component)/;

/**
 * atOnce: requests in progress per visitor. holdMs: a slow sender or a stalled answer keeps a turn at most this long.
 * yieldMs: how long the next request of a visitor with a line lets the requests of others go first.
 */
export function createFairTurns({ atOnce = 4, holdMs = 10_000, yieldMs = 50 } = {}) {
  const lines = new Map(); // visitor -> { busy, handing, waiting }

  const othersBusy = (line) => {
    for (const other of lines.values()) if (other !== line && other.busy > 0 && other.waiting.size === 0) return true;
    return false;
  };

  // A turn that came free goes to the next in line, but not at once, for two reasons:
  // - When a visitor leaves with 200 requests waiting, their connections close one by one. Starting the next request on
  //   each of those would start all 200, for nobody. A moment later the ones that are gone have left the line.
  // - Short requests, one straight after the other, take every gap that a page for somebody else needs to get finished.
  function handOver(who, line) {
    line.handing++;
    const since = Date.now();
    const go = () => {
      if (line.waiting.size > 0 && Date.now() - since < yieldMs && othersBusy(line)) return void setTimeout(go, 5);
      line.handing--;
      const [start] = line.waiting;
      if (start) {
        line.waiting.delete(start);
        start();
      } else if (line.busy === 0 && line.handing === 0) lines.delete(who);
    };
    setImmediate(go);
  }

  /** Calls `work` when it is this visitor's turn; never if the visitor has left by then. */
  function run(req, res, work) {
    if (LOOPBACK.test(req.socket.remoteAddress ?? "")) return void work();
    const who = visitor(req.headers["x-real-ip"], req.socket.remoteAddress);
    let line = lines.get(who);
    if (!line) lines.set(who, (line = { busy: 0, handing: 0, waiting: new Set() }));

    let timer;
    let busy = false;
    const done = () => {
      if (!busy) return;
      busy = false;
      clearTimeout(timer);
      line.busy--;
      handOver(who, line);
    };
    // Bound to this request: a turn is handed on from inside the previous request, and Next keeps the current
    // visitor's cookies in the async context. Without this the next request would start with those of the previous one.
    const start = AsyncResource.bind(() => {
      line.busy++;
      busy = true;
      timer = setTimeout(done, holdMs);
      timer.unref();
      // The turn ends when the answer is complete, not when the visitor has read it.
      const end = res.end;
      res.end = function (...args) {
        const out = end.apply(this, args);
        setImmediate(done);
        return out;
      };
      // Anything but a page is ready once it starts: what is left of a file or a live stream is waiting for the visitor.
      const write = res.write;
      res.write = function (...args) {
        if (busy && !PAGE.test(String(res.getHeader("content-type")))) setImmediate(done);
        return write.apply(this, args);
      };
      work();
    });
    // Whoever waits is started by a turn that comes free, so there is nothing to do when one of those leaves.
    res.once("close", () => {
      if (!line.waiting.delete(start)) done();
    });
    if (line.busy + line.handing < atOnce) start();
    else line.waiting.add(start);
  }

  return { run, size: () => lines.size };
}
