"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { hasUnsaved } from "./useUnsaved";

/**
 * Keep the page in step with what others do. Returns true once the visitor turns out to be signed out
 * while the page still holds unsaved text.
 *
 * router.refresh() is only safe when the server answers: without a connection, or during a deploy, Next.js
 * falls back to loading the page for real, and a browser error page replaces it with everything typed on it.
 */
export function useLiveRefresh(enabled = true): boolean {
  const router = useRouter();
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [signedOut, setSignedOut] = useState(false);

  const refresh = useCallback(() => {
    if (pending.current) return;
    pending.current = setTimeout(async () => {
      try {
        const res = await fetch("/api/session", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
        const out = res.status === 401;
        // Signed out with nothing to lose: the refresh leads to the sign-in page.
        if (res.ok || (out && !hasUnsaved())) router.refresh();
        setSignedOut(out);
      } catch {
        // No connection, or a silent one: without the limit no later round would run. The next event, focus or 30-second round tries again.
      } finally {
        pending.current = null;
      }
    }, 350);
  }, [router]);

  useLiveUpdates(refresh, enabled);
  return signedOut;
}

function useLiveUpdates(onUpdate: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    let src: EventSource | null = null;
    let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;

    const update = () => onUpdate();

    const connect = () => {
      src?.close();
      src = new EventSource("/api/live");
      src.addEventListener("update", update);
      src.onerror = () => {
        // Force a clean reconnect path when the stream stalls.
        src?.close();
      };
    };

    const ensureConnected = () => {
      if (src?.readyState === EventSource.CLOSED) {
        connect();
      }
    };

    connect();

    // Fallback: if SSE gets stuck in some environments, force periodic refresh.
    const pollFallback = setInterval(() => onUpdate(), 30000);
    // Also guard against silently closed streams.
    reconnectTimeout = setInterval(ensureConnected, 5000);

    const onVisible = () => {
      if (document.visibilityState === "visible") {
        ensureConnected();
        onUpdate();
      }
    };
    window.addEventListener("focus", onUpdate);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      if (reconnectTimeout) clearInterval(reconnectTimeout);
      clearInterval(pollFallback);
      window.removeEventListener("focus", onUpdate);
      document.removeEventListener("visibilitychange", onVisible);
      if (src) {
        src.removeEventListener("update", update);
        src.close();
      }
    };
  }, [onUpdate, enabled]);
}
