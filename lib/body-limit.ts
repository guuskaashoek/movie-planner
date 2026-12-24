/**
 * Read a request body into memory, giving up past `cap` bytes. Returns null
 * when the body is too large, so a handler can answer 413 before a huge
 * (or endless chunked) body is buffered.
 */
export async function readCappedBody(req: Request, cap: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > cap) return null;
  if (!req.body) return new Uint8Array(0);

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * Largest body a request matched by proxy.ts may carry. Next drains and
 * buffers the body of every matched non-GET request (twice) before the proxy
 * or the route runs, for anonymous visitors too, so this also bounds what an
 * anonymous POST can make the server hold. Keep in sync with
 * experimental.proxyClientMaxBodySize in next.config.ts. The matched routes
 * only take small JSON (largest legit: a film with a 5000-char description).
 */
export const PROXY_BODY_LIMIT = 256 * 1024;

/** True when the request announces a body larger than `cap` bytes. */
export function declaresBodyOver(req: Request, cap: number): boolean {
  const declared = Number(req.headers.get("content-length") ?? "");
  return Number.isFinite(declared) && declared > cap;
}

/** A JSON body as an object. Anything else (broken JSON, null, a list) reads as an empty one, so the field checks answer it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readJsonObject(req: Request): Promise<Record<string, any>> {
  const json: unknown = await req.json().catch(() => null);
  return json && typeof json === "object" && !Array.isArray(json) ? json : {};
}
