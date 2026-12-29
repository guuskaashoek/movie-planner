import { redirect } from "next/navigation";
import { getSessionActor, type Actor } from "@/lib/authz";
import { getStats, listFilms, listUsers } from "@/lib/films";
import { AdminClient } from "./AdminClient";

export const metadata = { title: "Admin · Film Calendar" };

/** listFilms gives at most 100 at a time, oldest first: one page would leave out the newest films. */
async function allFilms(actor: Actor) {
  const films = [];
  for (let offset = 0; ; offset += 100) {
    const page = await listFilms(actor, { scope: "all", limit: 100, offset });
    films.push(...page.films);
    if (!page.hasMore) return films;
  }
}

export default async function AdminPage() {
  const actor = await getSessionActor();
  if (!actor) redirect("/");
  if (!actor.isAdmin) redirect("/my-films");

  const [stats, users, films] = await Promise.all([
    getStats(actor),
    listUsers(actor),
    allFilms(actor),
  ]);

  return (
    <div className="page-frame-wide">
    <AdminClient
      currentUserId={actor.userId}
      stats={stats}
      users={users}
      films={films.map((f) => ({
        id: f.id,
        title: f.title,
        date: f.date,
        startTime: f.startTime,
        releaseDate: f.releaseDate,
        ticketsOnSaleDate: f.ticketsOnSaleDate,
        ticketsOnSaleTime: f.ticketsOnSaleTime,
        posterUrl: f.posterUrl,
        createdBy: f.createdBy,
        ownerName: f.creator?.name ?? f.creator?.email ?? "unknown",
        attendeeCount: f.attendeeCount,
        ratingCount: f.ratingCount,
        averageRating: f.averageRating,
        hasPoll: Boolean(f.poll),
      }))}
      total={films.length}
    />
    </div>
  );
}
