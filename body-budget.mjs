// A shared limit on request bodies that are still arriving.
//
// Every route has a maximum body size, but Next.js holds the body of each non-GET request in memory (twice) for
// as long as the visitor takes to send it, before the proxy or a route can answer. Nothing limited how many of
// those were open at once: a few hundred uploads that stop just before the last byte held gigabytes, and the
// container has no memory limit of its own. So each request reserves the size it declares until it is answered,
// per visitor and in total, and a body has to arrive within two minutes.
//
// Plain ESM on purpose: it runs as-is in the production image, next to the compiled server.
const MIN_COST = 16 * 1024; // a tiny request costs something too: a connection and its buffers
const DEADLINE = 2 * 60 * 1000;
const NO_BODY = new Set(["GET", "HEAD", "OPTIONS"]);

// Caddy sets X-Real-IP itself and is the only way in from outside. One IPv6 connection has a whole /64.
export function visitor(header, fallback) {
  const ip = String((Array.isArray(header) ? header[0] : header) || fallback || "unknown").trim().toLowerCase().slice(0, 64);
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (v4) return v4[1];
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const gap = tail === undefined ? [] : Array(Math.max(0, 8 - left.length - right.length)).fill("0");
  return [...left, ...gap, ...right].slice(0, 4).map((p) => p.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/** maxBody: what a body without a declared length may become. perVisitor and total: bytes open at once. */
export function createBodyBudget({ maxBody, perVisitor, total, deadline = DEADLINE }) {
  const open = new Map();
  let all = 0;

  /** Reserves room for this request's body. False when there is none left; the caller then refuses it. */
  function admit(req, res) {
    if (NO_BODY.has(req.method || "GET")) return true;
    const chunked = req.headers["transfer-encoding"] !== undefined;
    const declared = Number(req.headers["content-length"] || 0);
    if (!chunked && !(declared > 0)) return true;
    const cost = Math.max(MIN_COST, chunked ? maxBody : Math.min(declared, maxBody));
    const who = visitor(req.headers["x-real-ip"], req.socket.remoteAddress);
    const mine = open.get(who) || 0;
    if (mine + cost > perVisitor || all + cost > total) return false;
    open.set(who, mine + cost);
    all += cost;
    const timer = setTimeout(() => {
      if (!req.complete) req.destroy();
    }, deadline);
    timer.unref();
    // "close" comes once, after the answer or when the connection breaks.
    res.once("close", () => {
      clearTimeout(timer);
      all -= cost;
      const left = (open.get(who) || 0) - cost;
      if (left > 0) open.set(who, left);
      else open.delete(who);
    });
    return true;
  }

  /** Answers 429 and closes: the unread body must not be parsed as the next request. */
  function refuse(res) {
    const body = JSON.stringify({ error: "busy", message: "Too many requests at once. Try again in a moment." });
    res.writeHead(429, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Retry-After": "5", Connection: "close" });
    res.end(body, () => res.socket?.destroy());
  }

  return { admit, refuse };
}
