import { EventEmitter } from "node:events";

export type LiveEvent = {
  topic: string;
  filmId?: number;
  at: number;
};

const liveEmitter = new EventEmitter();
// Every open stream listens; the limit per member below keeps this bounded.
liveEmitter.setMaxListeners(0);

export function publishLiveEvent(event: Omit<LiveEvent, "at">) {
  liveEmitter.emit("event", { ...event, at: Date.now() } satisfies LiveEvent);
}

export function subscribeLiveEvents(listener: (event: LiveEvent) => void) {
  liveEmitter.on("event", listener);
  return () => liveEmitter.off("event", listener);
}

/** Tabs and devices one member can have listening at once; pages refresh by themselves without it. */
export const MAX_STREAMS_PER_MEMBER = 30;
/** Messages that may wait for a reader before its stream is dropped (the page reconnects). */
export const MAX_UNREAD = 100;

const openStreams = new Map<number, number>();

/**
 * A server-sent event stream for one member, or null when that member has too many open.
 * `stillMember` is asked at every ping: a stream can stay open for days, a membership may not.
 */
export function openLiveStream(
  userId: number,
  stillMember: () => Promise<boolean>,
  pingMs = 15000
): ReadableStream<Uint8Array> | null {
  if ((openStreams.get(userId) ?? 0) >= MAX_STREAMS_PER_MEMBER) return null;
  openStreams.set(userId, (openStreams.get(userId) ?? 0) + 1);

  let ping: ReturnType<typeof setInterval> | undefined;
  let unsubscribe: (() => void) | undefined;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    unsubscribe?.();
    const left = (openStreams.get(userId) ?? 1) - 1;
    if (left > 0) openStreams.set(userId, left);
    else openStreams.delete(userId);
  };

  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (data: unknown, event: string) => {
        if (closed) return;
        // Someone who stopped reading would otherwise collect every event in memory.
        if ((controller.desiredSize ?? 0) < -MAX_UNREAD) {
          cleanup();
          controller.error(new DOMException("The reader fell behind", "AbortError"));
          return;
        }
        try {
          controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };

      send({ ok: true }, "connected");
      ping = setInterval(async () => {
        // A database that fails for a moment is no reason to drop everybody.
        if (await stillMember().catch(() => true)) return send({ t: Date.now() }, "ping");
        if (closed) return;
        cleanup();
        controller.close();
      }, pingMs);
      unsubscribe = subscribeLiveEvents((event) => send(event, "update"));
    },
    cancel() {
      cleanup();
    },
  });
}
