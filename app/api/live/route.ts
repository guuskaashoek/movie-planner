import { currentActor, getSessionActor } from "@/lib/authz";
import { openLiveStream } from "@/lib/live";

export const dynamic = "force-dynamic";

export async function GET() {
  // Only the signed-in board and film pages listen; anonymous visitors would
  // just hold connections open.
  const actor = await getSessionActor();
  if (!actor) return new Response("Unauthorized", { status: 401 });

  const stream = openLiveStream(actor.userId, async () => (await currentActor(actor)) !== null);
  if (!stream) return new Response("Too many open pages", { status: 429 });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
