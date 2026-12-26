import { db } from "@/lib/db/client";
import { attendees, filmRatings, users } from "@/lib/db/schema";
import { eq, inArray } from "drizzle-orm";
import { groupBy, inChunks } from "@/lib/batch";

/**
 * What a list of films needs, in one query per kind instead of one per film.
 * SQLite answers on the server's only thread, so a board that asked six
 * questions per film kept everybody else waiting for as long as it took.
 */
export async function attendeesByFilm(filmIds: number[]) {
  const rows = await inChunks(filmIds, (ids) =>
    db
      .select({
        filmId: attendees.filmId,
        type: attendees.type,
        user: { id: users.id, name: users.name, email: users.email, image: users.image },
      })
      .from(attendees)
      .innerJoin(users, eq(attendees.userId, users.id))
      .where(inArray(attendees.filmId, ids))
      .orderBy(attendees.id)
  );
  const byFilm = groupBy(rows, (row) => row.filmId);
  return (filmId: number, type?: "going" | "interested") =>
    (byFilm.get(filmId) ?? []).filter((row) => !type || row.type === type).map((row) => row.user);
}

export async function ratingsByFilm(filmIds: number[]) {
  const rows = await inChunks(filmIds, (ids) =>
    db
      .select({ filmId: filmRatings.filmId, rating: filmRatings.rating, userId: filmRatings.userId })
      .from(filmRatings)
      .where(inArray(filmRatings.filmId, ids))
  );
  const byFilm = groupBy(rows, (row) => row.filmId);
  return (filmId: number) => byFilm.get(filmId) ?? [];
}
