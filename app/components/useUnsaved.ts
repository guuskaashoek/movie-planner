"use client";

import { useEffect } from "react";
import { guardBack } from "@/lib/back-guard";

let unsaved = 0;

/** True while any part of the page holds text that is not saved yet. */
export function hasUnsaved() {
  return unsaved > 0;
}

const mayLeave = () => confirm("Leave this page? What you typed is not saved yet.");

/** Ask before a link, the Back button, a reload or a closed tab throws typed text away. */
export function useUnsaved(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    unsaved++;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank") return;
      // Other origins and protocols leave the page for real and go through beforeunload.
      if (link.origin !== location.origin || (link.pathname === location.pathname && link.hash)) return;
      if (mayLeave()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const stopGuarding = guardBack(mayLeave);
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      unsaved--;
      stopGuarding();
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);
}
