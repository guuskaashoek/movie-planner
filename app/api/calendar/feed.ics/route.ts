import { NextRequest } from "next/server";
import { db } from "@/lib/db/client";
import { films, attendees, boardSettings, pollOptions, pollVotes } from "@/lib/db/schema";
import ical from "ical-generator";
import { eq, inArray } from "drizzle-orm";
import { publicBaseUrl } from "@/lib/films";
import { signPosterUrl } from "@/lib/s3";
import { attendeesByFilm } from "@/lib/film-batch";
import { getPolls } from "@/lib/poll";
import { screeningInterval, shiftWallClock, wallClockDate } from "@/lib/screening-time";

// Comma-separated list of emails that trigger the grape reminder when they are all attending.
const GRAPE_REMINDER_EMAILS = (process.env.GRAPE_REMINDER_EMAILS ?? "")
  .split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

export async function GET(req: NextRequest) {
  // Get user's share ID from query params
  const { searchParams } = new URL(req.url);
  const shareId = searchParams.get("userId");

  if (!shareId) {
    return new Response("Missing userId parameter", { status: 400 });
  }

  // Find user by share ID
  const [userSettings] = await db
    .select()
    .from(boardSettings)
    .where(eq(boardSettings.icsShareId, shareId));

  if (!userSettings) {
    return new Response("Invalid share ID", { status: 404 });
  }

  const calendar = ical({
    name: "My Films",
    timezone: "Europe/Amsterdam",
  });

  const emptyResponse = () =>
    new Response(calendar.toString(), {
      status: 200,
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'attachment; filename="my-films.ics"',
        "Cache-Control": "private, no-store",
      },
    });

  // Calendar apps recognise an event by its id: without a fixed one every sync replaces them all.
  const host = new URL(publicBaseUrl()).host;
  const eventId = (kind: string, filmId: number) => `${kind}-${filmId}@${host}`;

  // Films the user is going to or only liked. A liked film gives its release day and ticket sale, never a screening.
  const userAttendees = await db
    .select({ filmId: attendees.filmId, type: attendees.type })
    .from(attendees)
    .where(eq(attendees.userId, userSettings.userId));

  // Films the user has voted on a poll for
  const userPollFilms = await db
    .select({ filmId: pollOptions.filmId })
    .from(pollVotes)
    .innerJoin(pollOptions, eq(pollVotes.optionId, pollOptions.id))
    .where(eq(pollVotes.userId, userSettings.userId));

  const filmIds = Array.from(
    new Set([
      ...userAttendees.map((a) => a.filmId),
      ...userPollFilms.map((p) => p.filmId),
    ])
  );

  if (filmIds.length === 0) {
    return emptyResponse();
  }

  const userFilms = await db.select().from(films).where(inArray(films.id, filmIds));
  const attendeesOf = await attendeesByFilm(filmIds);
  const polls = await getPolls(userFilms, userSettings.userId);
  const goingFilmIds = new Set(userAttendees.filter((a) => a.type === "going").map((a) => a.filmId));

  for (const film of userFilms) {
    // A ticket sale moment is worth its own reminder, whether or not the
    // screening itself is scheduled yet.
    if (film.ticketsOnSaleDate) {
      const saleTime = film.ticketsOnSaleTime;
      const saleAllDay = !saleTime;
      const saleEnd = saleTime ? shiftWallClock(film.ticketsOnSaleDate, saleTime, 30) : null;

      calendar.createEvent({
        id: eventId("sale", film.id),
        start: saleTime
          ? wallClockDate(film.ticketsOnSaleDate, saleTime)
          : new Date(film.ticketsOnSaleDate),
        end: saleEnd ? wallClockDate(saleEnd.date, saleEnd.time) : undefined,
        allDay: saleAllDay,
        summary: `Tickets on sale: ${film.title}`,
        description: film.ticketsUrl
          ? `Book here: ${film.ticketsUrl}`
          : `Tickets for ${film.title} go on sale now.`,
      });
    }

    const poll = polls.get(film.id);

    // Determine the effective screening date/time and who's attending.
    let date: string | null;
    let startTime: string | null;
    let endTime: string | null;
    let attendeeList: { name: string | null; email: string }[];

    if (poll) {
      // No votes yet → no scheduled time → nothing in the calendar.
      const winner = poll.options.find((o) => o.isWinning);
      if (!winner) continue;
      // Only sync to people who voted for the winning slot.
      if (!winner.votedByMe) continue;
      date = winner.date;
      startTime = winner.startTime;
      endTime = winner.endTime;
      attendeeList = winner.voters.map((v) => ({ name: v.name, email: v.email }));
    } else {
      // Without a poll a planned screening is only for who is going.
      if (film.date && !goingFilmIds.has(film.id)) continue;
      date = film.date;
      startTime = film.startTime;
      endTime = film.endTime;
      attendeeList = attendeesOf(film.id, "going");
    }

    // Determine the event date: Screening/poll Date > Release Date
    const targetDateString = date || film.releaseDate;
    if (!targetDateString) continue;

    const eventDate = new Date(targetDateString);

    let start: Date = eventDate;
    let end: Date | null = null;
    let allDay = true;

    if (date && startTime) {
      allDay = false;
      // End times before the start (21:20–00:25) fall on the next calendar day.
      // Leaving them on the same date makes ical-generator swap DTSTART and DTEND.
      const range = screeningInterval({ date, startTime, endTime });
      start = range.start;
      end = range.end;
    }

    let description = "";

    if (film.formats) {
      description += `Format: ${film.formats}\n`;
    }

    if (film.ticketsUrl) {
      description += `Tickets: ${film.ticketsUrl}\n`;
    }

    if (film.releaseDate && date !== film.releaseDate) {
      description += `Release Date: ${film.releaseDate}\n`;
    }

    if (film.posterUrl) {
      const signedUrl = await signPosterUrl(film.posterUrl, 604800);
      description += `\nPoster: ${signedUrl}`;
    }

    const attendeeNames = attendeeList.map((a) => a.name || a.email).join(", ");
    if (attendeeNames) {
      description += `\n\nAttending: ${attendeeNames}`;
    }

    calendar.createEvent({
      id: eventId("film", film.id),
      start,
      end: end || undefined,
      allDay,
      summary: film.title,
      description: description || undefined,
    });

    // If every configured special attendee is going, add a "don't forget grapes" reminder 30 min before.
    // The emails come from GRAPE_REMINDER_EMAILS; when it is unset the reminder is skipped.
    const attendeeEmails = attendeeList.map((a) => a.email?.toLowerCase() ?? "");
    const bothPresent =
      GRAPE_REMINDER_EMAILS.length > 0 && GRAPE_REMINDER_EMAILS.every((e) => attendeeEmails.includes(e));

    if (bothPresent && !allDay && date && startTime) {
      const reminder = shiftWallClock(date, startTime, -30);
      calendar.createEvent({
        id: eventId("grapes", film.id),
        start: wallClockDate(reminder.date, reminder.time),
        end: wallClockDate(date, startTime),
        summary: "Niet de druiven vergeten!",
        description: `Reminder voor ${film.title}: vergeet de druiven niet mee te nemen!`,
      });
    }
  }

  return new Response(calendar.toString(), {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="my-films.ics"',
      // Secret-URL feed with attendee names/emails and signed poster links: no shared caching.
      "Cache-Control": "private, no-store",
    },
  });
}
