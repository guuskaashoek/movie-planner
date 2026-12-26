// A limit on requests that are being answered, or whose answer the visitor has not taken yet.
//
// A page stays in memory until the visitor has read it. Nothing limited how many one visitor could have open: 40,000 requests for the home page, stacked
// on 2,000 connections from one address without an account, stopped the site for everybody. A page here loads a few dozen
// files and posters, so PER_VISITOR leaves room for several tabs or people behind one address. When the server
// as a whole is busy, only visitors who already have a lot open are refused.
//
// The number alone is not enough, because one answer can be large. So what a
// visitor leaves unread is counted too, over all their connections and for everybody together. One answer always fits.
//
// Plain ESM on purpose: it runs as-is in the production image, next to the compiled server.
import { visitor } from "./body-budget.mjs";

const MB = 1024 * 1024;

export function createOpenAnswers({ perVisitor = 200, busy = 600, whenBusy = 70, stall = 5 * 60_000, sweep = 15_000, unreadPerVisitor = 64 * MB, unreadTotal = 512 * MB } = {}) {
  const count = new Map(); // open answers per visitor
  const open = new Map(); // answer -> unread bytes at the last sweep, and since when that has not changed

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [res, seen] of open) {
      const unread = res.writableLength;
      if (unread === 0 || unread !== seen.unread) {
        seen.unread = unread;
        seen.since = now;
      } else if (now - seen.since >= stall) {
        // Nothing taken for five minutes: the reader is gone or does not want it. Not shorter: the count only moves
        // when a whole chunk has left, so a slow but honest reader of a large file stands still for a while too.
        res.destroy();
      }
    }
  }, sweep);
  timer.unref();

  /** After a write: ends answers when too much is left unread. Anything under 1 MB is never looked at. */
  function checkUnread(res, who) {
    if (res.writableLength < MB || res.destroyed) return;
    const held = new Map();
    let all = 0;
    for (const [other, seen] of open) {
      held.set(seen.who, (held.get(seen.who) ?? 0) + other.writableLength);
      all += other.writableLength;
    }
    if (held.get(who) > unreadPerVisitor && held.get(who) > res.writableLength) return void res.destroy();
    if (all <= unreadTotal) return;
    // Full: whoever leaves the most unread makes room, not whoever happens to ask now.
    const [most] = [...held].reduce((a, b) => (b[1] > a[1] ? b : a));
    for (const [other, seen] of [...open]) if (seen.who === most && other.writableLength >= MB) other.destroy();
  }

  /** False when this visitor has too much open; the caller then refuses the request. */
  function admit(req, res) {
    const who = visitor(req.headers["x-real-ip"], req.socket.remoteAddress);
    const mine = count.get(who) ?? 0;
    if (mine >= perVisitor || (open.size >= busy && mine >= whenBusy)) return false;
    count.set(who, mine + 1);
    open.set(res, { who, unread: 0, since: Date.now() });
    for (const name of ["write", "end"]) {
      const original = res[name];
      res[name] = function (...args) {
        const out = original.apply(this, args);
        checkUnread(res, who);
        return out;
      };
    }
    res.once("close", () => {
      open.delete(res);
      const left = (count.get(who) ?? 1) - 1;
      if (left > 0) count.set(who, left);
      else count.delete(who);
    });
    return true;
  }

  return { admit, size: () => open.size };
}
