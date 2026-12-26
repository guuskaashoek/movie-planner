import { redirect } from "next/navigation";
import Link from "next/link";
import { auth, signOut } from "@/lib/auth";
import { getSessionActor } from "@/lib/authz";
import { MyFilmsClient } from "./MyFilmsClient";
import { db } from "@/lib/db/client";
import { films, users, pollOptions } from "@/lib/db/schema";
import { groupBy } from "@/lib/batch";
import { attendeesByFilm } from "@/lib/film-batch";
import { signPosterUrl } from "@/lib/s3";

export default async function MyFilmsPage() {
  const session = await auth();

  // The JWT outlives a removed member, so the DB row decides.
  const actor = await getSessionActor();
  if (!session?.user || !actor) {
    redirect("/");
  }

  // @ts-expect-error id is added in auth callback
  const userId: number = session.user.id;

  if (!userId) {
    return (
      <div className="flex h-[50vh] flex-col items-center justify-center gap-4">
        <p className="text-zinc-400">Session error: User ID missing. Please sign out.</p>
        <form
          action={async () => {
            "use server";
            await signOut();
          }}
        >
          <button
            type="submit"
            className="rounded-md bg-white px-4 py-2 text-sm font-medium text-black"
          >
            Sign out
          </button>
        </form>
      </div>
    );
  }

  // Fetch all films directly from database
  const allFilms = await db
    .select({
      id: films.id,
      title: films.title,
      description: films.description,
      date: films.date,
      releaseDate: films.releaseDate,
      startTime: films.startTime,
      endTime: films.endTime,
      posterUrl: films.posterUrl,
      formats: films.formats,
      ticketsOnSaleDate: films.ticketsOnSaleDate,
      ticketsOnSaleTime: films.ticketsOnSaleTime,
      ticketsUrl: films.ticketsUrl,
      postCreditStatus: films.postCreditStatus,
      midCreditCount: films.midCreditCount,
      endCreditCount: films.endCreditCount,
      postCreditNote: films.postCreditNote,
      createdBy: films.createdBy,
      createdAt: films.createdAt,
      allowMultiVote: films.allowMultiVote,
    })
    .from(films)
    .orderBy(films.date, films.startTime);

  const filmIds = allFilms.map((film) => film.id);
  const attendeesOf = await attendeesByFilm(filmIds);
  const creators = new Map(
    (
      await db.select({ id: users.id, name: users.name, email: users.email, image: users.image }).from(users)
    ).map(({ id, ...creator }) => [id, creator])
  );
  const optionRows = await db
    .select({
      filmId: pollOptions.filmId,
      option: {
        id: pollOptions.id,
        date: pollOptions.date,
        startTime: pollOptions.startTime,
        endTime: pollOptions.endTime,
      },
    })
    .from(pollOptions)
    .orderBy(pollOptions.sortOrder, pollOptions.id);
  const optionsByFilm = new Map(
    [...groupBy(optionRows, (row) => row.filmId)].map(([filmId, rows]) => [filmId, rows.map((row) => row.option)])
  );

  // For each film, get attendee information and creator info
  const filmsWithDetails = await Promise.all(
    allFilms.map(async (film) => {
      const creator = creators.get(film.createdBy)!;

      const filmAttendees = attendeesOf(film.id);

      const isAttending = filmAttendees.some((a) => a.id === userId);
      const signedPosterUrl = await signPosterUrl(film.posterUrl);

      const options = optionsByFilm.get(film.id) ?? [];

      return {
        ...film,
        posterUrl: signedPosterUrl,
        creator,
        attendees: filmAttendees,
        attendeeCount: filmAttendees.length,
        isAttending,
        pollOptions: options,
      };
    })
  );

  const isAdmin = actor.isAdmin;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          {session.user.image && (
            <img
              src={session.user.image}
              alt={session.user.name || session.user.email || "User"}
              className="h-10 w-10 rounded-full border border-zinc-700"
              referrerPolicy="no-referrer"
            />
          )}
          <div>
            <p className="text-xs text-zinc-400">Signed in as</p>
            <p className="text-sm font-medium text-zinc-100">
              {session.user.name ?? session.user.email}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isAdmin && (
            <Link
              href="/admin"
              className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
            >
              Admin
            </Link>
          )}
          <form
            action={async () => {
              "use server";
              await signOut();
            }}
          >
            <button
              type="submit"
              className="rounded-md border border-zinc-700 px-3 py-1 text-xs text-zinc-300 hover:border-zinc-600 hover:bg-zinc-900"
            >
              Sign out
            </button>
          </form>
        </div>
      </div>
      <MyFilmsClient
        initial={{ films: filmsWithDetails, currentUserId: userId, isAdmin }}
      />
    </div>
  );
}
