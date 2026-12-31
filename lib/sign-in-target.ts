/** Where to go after signing in: the invitation someone came from, or the board. Never an address outside the app. */
export function signInTarget(to: string | null): string {
  return to && /^\/invite\/[A-Za-z0-9_-]{1,200}$/.test(to) ? to : "/board";
}
