/**
 * Screening times are Amsterdam wall-clock values (YYYY-MM-DD and HH:mm).
 * A later clock time that is numerically earlier than the start — 21:20 to
 * 00:25 — ends on the next calendar day, including across a month or year.
 *
 * The calendar feed labels those wall-clock components with Europe/Amsterdam
 * (see ical-generator, which reads the Date's local fields and stamps the
 * calendar zone on them). Adding a calendar day, rather than 24 hours of
 * absolute time, keeps the same clock time through CET/CEST changes.
 */

const MINUTES_PER_DAY = 24 * 60;
const DEFAULT_RUNTIME_MINUTES = 120;

export function amsterdamClock(now: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Amsterdam",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)!.value;
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    time: `${part("hour")}:${part("minute")}`,
  };
}

/** HH:mm strings from the database are zero-padded, so lexical order is chronological. */
export function crossesMidnight(
  startTime: string | null | undefined,
  endTime: string | null | undefined,
): boolean {
  if (!startTime || !endTime) return false;
  return endTime < startTime;
}

export function addCalendarDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const d = String(utc.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function screeningEndDate(
  date: string,
  startTime: string | null | undefined,
  endTime: string | null | undefined,
): string {
  return crossesMidnight(startTime, endTime) ? addCalendarDays(date, 1) : date;
}

export function shiftWallClock(
  date: string,
  time: string,
  minutes: number,
): { date: string; time: string } {
  const [hour, minute] = time.split(":").map(Number);
  const total = hour * 60 + minute + minutes;
  const dayDelta = Math.floor(total / MINUTES_PER_DAY);
  const wrapped = ((total % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return {
    date: addCalendarDays(date, dayDelta),
    time: `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`,
  };
}

/**
 * A Date whose local year/month/day/hour/minute equal the given wall clock.
 * ical-generator prints those local fields and tags them with the calendar's
 * Europe/Amsterdam zone, so the result does not depend on the server's timezone.
 */
export function wallClockDate(date: string, time: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

/** Start and end for a timed screening. Without an end time the film runs two hours. */
export function screeningInterval(input: {
  date: string;
  startTime: string;
  endTime?: string | null;
}): { start: Date; end: Date } {
  const start = wallClockDate(input.date, input.startTime);
  if (input.endTime) {
    return {
      start,
      end: wallClockDate(
        screeningEndDate(input.date, input.startTime, input.endTime),
        input.endTime,
      ),
    };
  }
  const end = shiftWallClock(input.date, input.startTime, DEFAULT_RUNTIME_MINUTES);
  return { start, end: wallClockDate(end.date, end.time) };
}

export function hasScreeningEnded(
  input: { date: string | null; startTime?: string | null; endTime: string | null },
  now: Date = new Date(),
): boolean {
  if (!input.date) return false;
  const clock = amsterdamClock(now);
  if (!input.endTime) return input.date < clock.date;
  const endDate = screeningEndDate(input.date, input.startTime, input.endTime);
  if (endDate < clock.date) return true;
  if (endDate > clock.date) return false;
  return input.endTime <= clock.time;
}

/** Still on the board: no screening date yet, or the Amsterdam end is still ahead. */
export function screeningIsUpcoming(
  film: {
    date: string | null;
    releaseDate?: string | null;
    startTime?: string | null;
    endTime: string | null;
  },
  now: Date,
): boolean {
  const clock = amsterdamClock(now);
  if (!film.date) return !film.releaseDate || film.releaseDate >= clock.date;
  if (!film.endTime) return film.date >= clock.date;
  const endDate = screeningEndDate(film.date, film.startTime, film.endTime);
  if (endDate > clock.date) return true;
  if (endDate < clock.date) return false;
  return film.endTime > clock.time;
}
