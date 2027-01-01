/**
 * A held Enter key presses the button under it again and again: "Join screening" signed up and off a dozen times.
 * Only the first press counts on anything that does something. In a textarea a held Enter still makes lines.
 */
export function installHeldEnterGuard(): void {
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" || !event.repeat || !(event.target instanceof Element)) return;
      if (event.target.closest("button, a[href], input, select, summary, [role='button']")) event.preventDefault();
    },
    true
  );
}
