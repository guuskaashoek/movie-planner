import { getSessionActor } from "@/lib/authz";

export const dynamic = "force-dynamic";

/** Am I still signed in? Open pages ask this before they refresh themselves. */
export async function GET() {
  const actor = await getSessionActor();
  return new Response(null, { status: actor ? 204 : 401, headers: { "Cache-Control": "no-store" } });
}
