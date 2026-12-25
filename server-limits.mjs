// Loaded before Next.js (node --import ./server-limits.mjs …/next start, see package.json): Next makes its own HTTP server
// there, and the body has to be limited before Next starts reading it (see body-budget.mjs).
import http from "node:http";
import { createBodyBudget } from "./body-budget.mjs";

const MB = 1024 * 1024;
// The largest body is a poster upload (10 MB, lib/images.ts).
const budget = createBodyBudget({ maxBody: 10 * MB + 64 * 1024, perVisitor: 32 * MB, total: 128 * MB });

const createServer = http.createServer;
http.createServer = function (...args) {
  const at = args.findIndex((a) => typeof a === "function");
  if (at >= 0) {
    const listener = args[at];
    args[at] = function (req, res) {
      if (!budget.admit(req, res)) return budget.refuse(res);
      return listener.call(this, req, res);
    };
  }
  return createServer.apply(this, args);
};
