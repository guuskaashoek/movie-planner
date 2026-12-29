"use client";

/** A message that stays in view, whatever part of a long page was clicked. */
export function Notice({ children, onClose }: { children: React.ReactNode; onClose?: () => void }) {
  if (!children) return null;
  return (
    <div
      role="alert"
      className="fixed inset-x-3 z-[55] mx-auto flex max-w-md items-center gap-3 rounded-xl border border-rose-400/40 bg-zinc-950 px-4 py-3 text-sm text-rose-200 shadow-2xl"
      style={{ bottom: "calc(var(--mobile-nav, 0px) + 1rem)" }}
    >
      <span className="flex-1">{children}</span>
      {onClose && (
        <button type="button" onClick={onClose} className="min-h-11 px-2 text-xs font-medium text-zinc-400 hover:text-white">
          Close
        </button>
      )}
    </div>
  );
}
