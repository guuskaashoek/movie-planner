import { amsterdamClock, screeningEndDate } from "./screening-time.ts";

/** Ticket images are visible only to someone attending the fixed screening or
 * to someone who voted for the winning slot of a date poll. */
export function mayViewAdmissionTickets(input: {
  isDirectlyGoing: boolean;
  votedForWinningPollOption: boolean;
}) {
  return input.isDirectlyGoing || input.votedForWinningPollOption;
}

/** Admission tickets stay in the wallet from the moment they are added until
 * the screening's end time in Amsterdam. After that they disappear.
 * An end time earlier than the start falls on the next calendar day. */
export function ticketWindowOpen(
  input: { date: string | null; startTime?: string | null; endTime: string | null },
  now: Date
) {
  if (!input.date) return true;
  const clock = amsterdamClock(now);
  const endDate = screeningEndDate(input.date, input.startTime, input.endTime);
  if (endDate > clock.date) return true;
  if (endDate < clock.date) return false;
  return (input.endTime || "23:59") >= clock.time;
}

export type WalletTicketRow = {
  id: number;
  label: string;
  hasQr: boolean;
  filmId: number;
  title: string;
  date: string | null;
  startTime: string | null;
  endTime: string | null;
  formats: string | null;
  posterUrl: string | null;
  isDirectlyGoing: boolean;
  votedForWinningPollOption: boolean;
};

export type WalletGroup = {
  filmId: number;
  title: string;
  date: string | null;
  startTime: string | null;
  endTime: string | null;
  formats: string | null;
  posterUrl: string | null;
  tickets: { id: number; label: string; hasQr: boolean }[];
};

function byScreening(a: WalletGroup, b: WalletGroup) {
  return (a.date || "9999").localeCompare(b.date || "9999") || a.filmId - b.filmId;
}

/** Group live admission tickets by film. Screenings that have ended are omitted. */
export function buildTicketWallet(rows: WalletTicketRow[], now: Date) {
  const groups = new Map<number, WalletGroup>();
  for (const row of rows) {
    if (!mayViewAdmissionTickets({
      isDirectlyGoing: row.isDirectlyGoing,
      votedForWinningPollOption: row.votedForWinningPollOption,
    })) continue;
    if (!ticketWindowOpen(row, now)) continue;
    const existing = groups.get(row.filmId);
    if (existing) {
      existing.tickets.push({ id: row.id, label: row.label, hasQr: row.hasQr });
      continue;
    }
    groups.set(row.filmId, {
      filmId: row.filmId,
      title: row.title,
      date: row.date,
      startTime: row.startTime,
      endTime: row.endTime,
      formats: row.formats,
      posterUrl: row.posterUrl,
      tickets: [{ id: row.id, label: row.label, hasQr: row.hasQr }],
    });
  }
  const upcoming = [...groups.values()].sort(byScreening);
  return { upcoming, past: [] as WalletGroup[] };
}
