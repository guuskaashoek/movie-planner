"use client";

export const SIGNED_OUT = "You are signed out. Copy what you typed, then sign in again.";

/**
 * fetch() for something the visitor wants saved. Throws an Error whose message can be shown as it is:
 * no connection, signed out and a server that is restarting each need something else from the visitor.
 */
export async function send(url: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error("Not saved: there is no connection. Try again in a moment.");
  }
  if (res.ok) return res;
  if (res.status === 401) throw new Error(`Not saved. ${SIGNED_OUT}`);
  // Below 500 the server explains itself in plain text; anything else is a proxy page or a crash.
  const said = res.status < 500 ? (await res.text().catch(() => "")).trim() : "";
  throw new Error(said && said.length < 300 && !said.startsWith("<") ? said : "Not saved: the server did not answer. Try again in a moment.");
}

export function sendJson(url: string, method: "POST" | "PUT", body: unknown) {
  return send(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

export function messageOf(err: unknown) {
  return err instanceof Error && err.message ? err.message : "Something went wrong. Please try again.";
}
