import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getSessionActor } from "@/lib/authz";
import { db } from "@/lib/db/client";
import { films } from "@/lib/db/schema";
import { gte, or, isNull, sql } from "drizzle-orm";
import { attendeesByFilm, ratingsByFilm } from "@/lib/film-batch";
import { signPosterUrl } from "@/lib/s3";
import { amsterdamClock, hasScreeningEnded } from "@/lib/screening-time";

const PAGE_SIZE = 20;

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session || !(await getSessionActor())) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  // @ts-expect-error id is added in auth callback
  const currentUserId: number = session.user.id;

  const { searchParams } = new URL(req.url);
  const page = Number(searchParams.get("page") ?? "0");
  const safePage = Number.isSafeInteger(page) && page >= 0 && page <= 10_000 ? page : 0;

  // Filter: Upcoming films (date >= today) or TBA (date is null)
  const today = amsterdamClock(new Date()).date;
  const whereClause = or(isNull(films.date), gte(films.date, today));

  // Get all films
  const pageFilms = await db
    .select()
    .from(films)
    .where(whereClause)
    .orderBy(films.date, films.startTime)
    .limit(PAGE_SIZE)
    .offset(safePage * PAGE_SIZE);

  const filmIds = pageFilms.map((film) => film.id);
  const attendeesOf = await attendeesByFilm(filmIds);
  const ratingsOf = await ratingsByFilm(filmIds);

  // For each film, get attendee information
  const filmsWithAttendees = await Promise.all(
    pageFilms.map(async (film) => {
      const goingUsers = attendeesOf(film.id, "going");
      const interestedUsers = attendeesOf(film.id, "interested");

      const isGoing = goingUsers.some((a) => a.id === currentUserId);
      const isInterested = interestedUsers.some((a) => a.id === currentUserId);
      const signedPosterUrl = await signPosterUrl(film.posterUrl);
      const allRatings = ratingsOf(film.id);

      const ratingCount = allRatings.length;
      const averageRating =
        ratingCount > 0
          ? allRatings.reduce((sum, r) => sum + r.rating, 0) / ratingCount
          : null;
      const myRating =
        allRatings.find((rating) => rating.userId === currentUserId)?.rating ?? null;

      return {
        ...film,
        posterUrl: signedPosterUrl,
        goingUsers,
        interestedUsers,
        isGoing,
        isInterested,
        // legacy fields kept for canRate
        isAttending: isGoing,
        canRate: isGoing && hasScreeningEnded({ date: film.date, startTime: film.startTime, endTime: film.endTime }),
        myRating,
        ratingCount,
        averageRating,
      };
    })
  );

  const [totalCount] = await db
    .select({ count: sql<number>`count(*)` })
    .from(films)
    .where(whereClause);

  const hasMore = (totalCount?.count ?? 0) > (safePage + 1) * PAGE_SIZE;

  return NextResponse.json({
    films: filmsWithAttendees,
    hasMore,
  });
}
