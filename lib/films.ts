import { db } from "@/lib/db/client";
import {
  attendees,
  boardSettings,
  comments,
  filmRatings,
  filmTickets,
  films,
  pollOptions,
  pollVotes,
  users,
} from "@/lib/db/schema";
import { and, eq, gte, inArray, isNull, like, or, sql, desc } from "drizzle-orm";
import { createHash, randomBytes } from "crypto";
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { BUCKET_NAME, s3, signPosterUrl } from "@/lib/s3";
import { importPosterFromUrl, isOwnStorageUrl, PosterImportError } from "@/lib/images";
import { storageKey } from "@/lib/storage-url";
import { isCalendarDate } from "@/lib/dates";
import { amsterdamClock, hasScreeningEnded } from "@/lib/screening-time";
import { getPollData, getPolls } from "@/lib/poll";
import { attendeesByFilm, ratingsByFilm } from "@/lib/film-batch";
import { groupBy } from "@/lib/batch";
import { getComments } from "@/lib/comments";
import { publishLiveEvent } from "@/lib/live";
import { buildTicketWallet, mayViewAdmissionTickets, ticketWindowOpen } from "@/lib/ticket-access";
import { decodeQrPayload, qrSvg } from "@/lib/ticket-qr";
import { type Actor, canManageFilm, canManageComment, currentActor, resolveRole } from "@/lib/authz";
import {
  DEFAULT_POST_CREDIT,
  PostCreditError,
  applyPostCreditPatch,
  type PostCreditPatch,
  type PostCreditRecord,
} from "@/lib/post-credits";

/**
 * Everything in this module is written against an Actor rather than a session,
 * so the web routes and the MCP server share one set of permission rules:
 * an admin may manage every film, a normal user only their own.
 */
export class ServiceError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function assertDate(value: string | null | undefined, field: string) {
  if (value != null && value !== "" && !isCalendarDate(value)) {
    throw new ServiceError(`${field} must be formatted as YYYY-MM-DD`, 400);
  }
}

function assertTime(value: string | null | undefined, field: string) {
  if (value != null && value !== "" && !TIME_RE.test(value)) {
    throw new ServiceError(`${field} must be formatted as HH:mm (24h)`, 400);
  }
}

/** Ticket links are shown to people, so only real web links are accepted. */
function assertTicketsUrl(value: string | null | undefined) {
  if (value == null) return;
  if (typeof value !== "string") throw new ServiceError("ticketsUrl must be text", 400);
  if (value.trim() === "") return;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ServiceError("ticketsUrl must be a full URL, e.g. https://...", 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ServiceError("ticketsUrl must start with http:// or https://", 400);
  }
}

/** Film text is shown on every board, feed and public invite page, so keep it bounded. */
const MAX_LENGTH = { title: 200, description: 5000, formats: 200, ticketsUrl: 2048 } as const;

function assertLengths(input: Partial<Record<keyof typeof MAX_LENGTH, unknown>>) {
  for (const [field, max] of Object.entries(MAX_LENGTH)) {
    const value = input[field as keyof typeof MAX_LENGTH];
    if (typeof value === "string" && value.trim().length > max) {
      throw new ServiceError(`${field} may be at most ${max} characters`, 400);
    }
  }
}

function today(): string {
  return amsterdamClock(new Date()).date;
}

/**
 * Import an image, refusing to re-use the bucket key of an admission ticket.
 * Every stored image is signed by its key alone, so pointing a poster,
 * backdrop or new ticket at a ticket photo's key would hand out that photo
 * without the attendance and time-window checks. A key that already is a
 * poster or backdrop is visible to every member anyway and may be reused.
 */
async function importImage(rawUrl: string) {
  let imported: Awaited<ReturnType<typeof importPosterFromUrl>>;
  try {
    imported = await importPosterFromUrl(rawUrl);
  } catch (err) {
    // Only the import's own explanations reach the caller; storage/SDK errors stay in the log.
    if (err instanceof PosterImportError) throw new ServiceError(err.message, 400);
    throw err;
  }
  if (!imported.reused) return imported;

  const key = storageKey(imported.url);
  if (!key) throw new ServiceError("That image URL has no file name", 400);
  const tickets = await db.select({ imageUrl: filmTickets.imageUrl }).from(filmTickets);
  if (!tickets.some((t) => storageKey(t.imageUrl) === key)) return imported;

  const shown = await db
    .select({ posterUrl: films.posterUrl, backdropUrl: films.backdropUrl })
    .from(films);
  if (shown.some((f) => storageKey(f.posterUrl) === key || storageKey(f.backdropUrl) === key)) {
    return imported;
  }
  throw new ServiceError("That image cannot be reused here; upload it again", 400);
}

/**
 * Remove the bucket objects of deleted admission tickets once nothing points
 * at them any more. Left behind, a deleted ticket photo stays in the bucket
 * and its key stops being blocked by importImage (no ticket row has it), so
 * anyone who once saw the ticket could make it a poster for every member.
 * Keys still used by another ticket, poster or backdrop are kept. Failures
 * are logged and never undo the deletion itself.
 */
async function discardTicketImages(imageUrls: Array<string | null | undefined>) {
  if (!BUCKET_NAME) return;
  const keys = new Set<string>();
  for (const url of imageUrls) {
    if (!isOwnStorageUrl(url)) continue;
    const key = storageKey(url);
    if (key) keys.add(key);
  }
  if (keys.size === 0) return;
  const tickets = await db.select({ imageUrl: filmTickets.imageUrl }).from(filmTickets);
  const shown = await db.select({ posterUrl: films.posterUrl, backdropUrl: films.backdropUrl }).from(films);
  const inUse = new Set<string | null>([
    ...tickets.map((t) => storageKey(t.imageUrl)),
    ...shown.flatMap((f) => [storageKey(f.posterUrl), storageKey(f.backdropUrl)]),
  ]);
  for (const key of keys) {
    if (inUse.has(key)) continue;
    try {
      await s3.send(new DeleteObjectCommand({ Bucket: BUCKET_NAME, Key: key }));
    } catch (error) {
      console.error("Could not delete a removed ticket image:", error);
    }
  }
}

async function loadFilm(filmId: number) {
  if (!Number.isInteger(filmId)) {
    throw new ServiceError("filmId must be an integer", 400);
  }
  const [film] = await db.select().from(films).where(eq(films.id, filmId)).limit(1);
  if (!film) throw new ServiceError(`No film with id ${filmId}`, 404);
  return film;
}

/** Load a film and confirm the actor is allowed to change it. */
async function loadManageableFilm(actor: Actor, filmId: number) {
  const film = await loadFilm(filmId);
  if (!canManageFilm(actor, film)) {
    throw new ServiceError(
      "You can only manage films you created. Ask an admin if you need to change this one.",
      403
    );
  }
  return film;
}

/** Fetching an image can take minutes. Whoever lost their rights in that time may not write any more. */
async function actorAfterImport(actor: Actor): Promise<Actor> {
  const now = await currentActor(actor);
  if (!now) throw new ServiceError("Your access was removed while the image was being fetched", 401);
  return now;
}

function requireAdmin(actor: Actor) {
  if (!actor.isAdmin) {
    throw new ServiceError("This action requires an admin account", 403);
  }
}

async function resolveUserRef(ref: string | number): Promise<{
  id: number;
  email: string;
  name: string | null;
  role: string;
}> {
  const rows =
    typeof ref === "number" || /^\d+$/.test(String(ref))
      ? await db
          .select({ id: users.id, email: users.email, name: users.name, role: users.role })
          .from(users)
          .where(eq(users.id, Number(ref)))
          .limit(1)
      : await db
          .select({ id: users.id, email: users.email, name: users.name, role: users.role })
          .from(users)
          .where(eq(users.email, String(ref).trim().toLowerCase()))
          .limit(1);

  if (!rows[0]) throw new ServiceError(`No user matching "${ref}"`, 404);
  return rows[0];
}

// ---------------------------------------------------------------------------
// Reading films
// ---------------------------------------------------------------------------

type FilmRow = typeof films.$inferSelect;

/** The views of a list of films, with one query per kind of data for the whole list. */
async function buildFilmViews(rows: FilmRow[], actor: Actor) {
  const ids = rows.map((film) => film.id);
  const creatorIds = [...new Set(rows.map((film) => film.createdBy))];
  const creators = await db
    .select({ id: users.id, name: users.name, email: users.email, image: users.image })
    .from(users)
    .where(inArray(users.id, creatorIds));
  const attendeesOf = await attendeesByFilm(ids);
  const ratingsOf = await ratingsByFilm(ids);
  const polls = await getPolls(rows, actor.userId);
  const ticketRows = await db
    .select({
      filmId: filmTickets.filmId,
      ticket: {
        id: filmTickets.id,
        label: filmTickets.label,
        hasQr: sql<boolean>`${filmTickets.qrPayload} is not null`,
      },
    })
    .from(filmTickets)
    .where(inArray(filmTickets.filmId, ids))
    .orderBy(filmTickets.id);
  const tickets = groupBy(ticketRows, (row) => row.filmId);

  return Promise.all(
    rows.map((film) =>
      filmView(film, actor, {
        creator: creators.find((user) => user.id === film.createdBy) ?? null,
        going: attendeesOf(film.id, "going").map((user) => ({ ...user, type: "going" })),
        interested: attendeesOf(film.id, "interested").map((user) => ({ ...user, type: "interested" })),
        ratingRows: ratingsOf(film.id),
        poll: polls.get(film.id) ?? null,
        allTickets: (tickets.get(film.id) ?? []).map((row) => row.ticket),
      })
    )
  );
}

type Person = { id: number; name: string | null; email: string; image: string | null };

async function filmView(
  film: FilmRow,
  actor: Actor,
  data: {
    creator: Person | null;
    going: (Person & { type: string })[];
    interested: (Person & { type: string })[];
    ratingRows: { rating: number; userId: number }[];
    poll: Awaited<ReturnType<typeof getPollData>>;
    /** Every ticket of the film; only shown to who may open them. */
    allTickets: { id: number; label: string; hasQr: boolean }[];
  }
) {
  const { creator, going, interested, ratingRows, poll } = data;

  const ratingCount = ratingRows.length;
  const averageRating =
    ratingCount > 0
      ? Math.round((ratingRows.reduce((s, r) => s + r.rating, 0) / ratingCount) * 100) / 100
      : null;

  const winner = poll?.options.find((option) => option.isWinning) ?? null;
  // A poll is scheduled by its winning slot, which may end after midnight.
  const screening = poll
    ? { date: winner?.date ?? null, startTime: winner?.startTime ?? null, endTime: winner?.endTime ?? null }
    : { date: film.date, startTime: film.startTime, endTime: film.endTime };
  const posterUrl = await signPosterUrl(film.posterUrl);
  const maySeeTickets = mayViewAdmissionTickets({
    isDirectlyGoing: going.some((a) => a.id === actor.userId),
    votedForWinningPollOption:
      poll?.options.some((option) => option.isWinning && option.votedByMe) ?? false,
  });
  const ticketRows = maySeeTickets ? data.allTickets : [];

  return {
    id: film.id,
    title: film.title,
    description: film.description,
    date: film.date,
    releaseDate: film.releaseDate,
    startTime: film.startTime,
    endTime: film.endTime,
    formats: film.formats,
    ticketsOnSaleDate: film.ticketsOnSaleDate,
    ticketsOnSaleTime: film.ticketsOnSaleTime,
    ticketsUrl: film.ticketsUrl,
    ticketsOnSaleAt: film.ticketsOnSaleDate
      ? `${film.ticketsOnSaleDate}${film.ticketsOnSaleTime ? `T${film.ticketsOnSaleTime}` : ""}`
      : null,
    posterUrl,
    backdropUrl: await signPosterUrl(film.backdropUrl),
    isMajorRelease: film.isMajorRelease,
    postCreditStatus: storedPostCredit(film).postCreditStatus,
    midCreditCount: film.midCreditCount,
    endCreditCount: film.endCreditCount,
    postCreditNote: film.postCreditNote,
    posterStoredUrl: film.posterUrl,
    inviteToken: film.inviteToken,
    allowMultiVote: film.allowMultiVote,
    createdAt: Number(film.createdAt),
    createdBy: film.createdBy,
    creator,
    goingUsers: going,
    interestedUsers: interested,
    attendeeCount: going.length,
    isGoing: going.some((a) => a.id === actor.userId),
    isInterested: interested.some((a) => a.id === actor.userId),
    myRating: ratingRows.find((r) => r.userId === actor.userId)?.rating ?? null,
    ratingCount,
    averageRating,
    hasEnded: hasScreeningEnded(screening),
    poll,
    tickets: ticketRows,
    canManage: canManageFilm(actor, film),
  };
}

export type ListFilmsOptions = {
  /** "all" (default), "upcoming", "past", or "mine". */
  scope?: "all" | "upcoming" | "past" | "mine";
  /** Case-insensitive match on title/description. */
  query?: string | null;
  /** Restrict to films created by this user (id or email). Admin-friendly. */
  owner?: string | number | null;
  limit?: number;
  offset?: number;
};

export async function listFilms(actor: Actor, options: ListFilmsOptions = {}) {
  const { scope = "all", query, owner } = options;
  // Query strings can carry NaN/Infinity/fractions; SQLite refuses those (500).
  const rawLimit = Number.isFinite(options.limit) ? Math.trunc(options.limit as number) : 25;
  const rawOffset = Number.isFinite(options.offset) ? Math.trunc(options.offset as number) : 0;
  const limit = Math.min(Math.max(rawLimit, 1), 100);
  const offset = Math.min(Math.max(rawOffset, 0), 1_000_000);

  const conditions = [];

  if (scope === "upcoming") {
    conditions.push(or(isNull(films.date), gte(films.date, today())));
  } else if (scope === "past") {
    conditions.push(and(sql`${films.date} is not null`, sql`${films.date} < ${today()}`));
  } else if (scope === "mine") {
    conditions.push(eq(films.createdBy, actor.userId));
  }

  if (owner != null && owner !== "") {
    const target = await resolveUserRef(owner);
    conditions.push(eq(films.createdBy, target.id));
  }

  if (query && query.trim()) {
    // SQLite refuses very long search patterns with an error of its own.
    if (query.trim().length > MAX_LENGTH.title) {
      throw new ServiceError(`query may be at most ${MAX_LENGTH.title} characters`, 400);
    }
    const needle = `%${query.trim().toLowerCase()}%`;
    conditions.push(
      or(
        like(sql`lower(${films.title})`, needle),
        like(sql`lower(coalesce(${films.description}, ''))`, needle)
      )
    );
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select()
    .from(films)
    .where(where)
    .orderBy(films.date, films.startTime, films.id)
    .limit(limit)
    .offset(offset);

  const [count] = await db
    .select({ total: sql<number>`count(*)` })
    .from(films)
    .where(where);

  const items = rows.length > 0 ? await buildFilmViews(rows, actor) : [];

  return {
    films: items,
    total: Number(count?.total ?? 0),
    limit,
    offset,
    hasMore: offset + rows.length < Number(count?.total ?? 0),
  };
}

export async function getFilm(actor: Actor, filmId: number) {
  const film = await loadFilm(filmId);
  const [view] = await buildFilmViews([film], actor);
  return { ...view, comments: await getComments(film.id) };
}

// ---------------------------------------------------------------------------
// Writing films
// ---------------------------------------------------------------------------

export type PollOptionInput = {
  id?: number;
  date: string;
  startTime?: string | null;
  endTime?: string | null;
};

export type CreateFilmInput = {
  title: string;
  description?: string | null;
  date?: string | null;
  releaseDate?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  formats?: string | null;
  /** When tickets go on sale: YYYY-MM-DD plus an optional HH:mm. */
  ticketsOnSaleDate?: string | null;
  ticketsOnSaleTime?: string | null;
  ticketsUrl?: string | null;
  /** Any public image URL; it is downloaded and re-hosted in our bucket. */
  posterUrl?: string | null;
  /** Wide cinematic image, imported through the same safe image pipeline. */
  backdropUrl?: string | null;
  /** Prioritize this film in the home spotlight while it is upcoming. */
  isMajorRelease?: boolean;
  /** "unknown" (default), "none", or "yes". Empty or "unknown" resets it. */
  postCreditStatus?: string | null;
  /** Mid-credit scenes. Only stored when postCreditStatus is "yes". */
  midCreditCount?: number | string | null;
  /** End-credit scenes. Only stored when postCreditStatus is "yes". */
  endCreditCount?: number | string | null;
  /** Short free-text note. Empty string clears it. */
  postCreditNote?: string | null;
  allowMultiVote?: boolean;
  pollOptions?: PollOptionInput[];
  /** Chosen by the sender; sending the same one again gives the film that was already made. */
  requestId?: unknown;
  /** Admin only: create the film on behalf of another user (id or email). */
  ownerRef?: string | number | null;
};

function normalise(value: string | null | undefined): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw new ServiceError("Text fields must be text", 400);
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function storedPostCredit(film: {
  postCreditStatus: string;
  midCreditCount: number | null;
  endCreditCount: number | null;
  postCreditNote: string | null;
}): PostCreditRecord {
  return {
    postCreditStatus:
      film.postCreditStatus === "yes" || film.postCreditStatus === "none"
        ? film.postCreditStatus
        : "unknown",
    midCreditCount: film.midCreditCount,
    endCreditCount: film.endCreditCount,
    postCreditNote: film.postCreditNote,
  };
}

function hasPostCreditPatch(patch: PostCreditPatch): boolean {
  return (
    patch.postCreditStatus !== undefined ||
    patch.midCreditCount !== undefined ||
    patch.endCreditCount !== undefined ||
    patch.postCreditNote !== undefined
  );
}

function readPostCredit(current: PostCreditRecord, patch: PostCreditPatch): PostCreditRecord {
  try {
    return applyPostCreditPatch(current, patch);
  } catch (err) {
    if (err instanceof PostCreditError) throw new ServiceError(err.message, 400);
    throw err;
  }
}

export async function createFilm(actor: Actor, input: CreateFilmInput) {
  const title = normalise(input.title);
  if (!title) throw new ServiceError("title is required", 400);

  assertDate(input.date, "date");
  assertDate(input.releaseDate, "releaseDate");
  assertDate(input.ticketsOnSaleDate, "ticketsOnSaleDate");
  assertTime(input.startTime, "startTime");
  assertTime(input.endTime, "endTime");
  assertTime(input.ticketsOnSaleTime, "ticketsOnSaleTime");
  assertTicketsUrl(input.ticketsUrl);
  assertLengths(input);
  if (input.isMajorRelease !== undefined && typeof input.isMajorRelease !== "boolean") {
    throw new ServiceError("isMajorRelease must be a boolean", 400);
  }
  const credits = readPostCredit(DEFAULT_POST_CREDIT, input);
  const poll = input.pollOptions ?? [];
  assertPollOptions(poll);
  if (input.requestId !== undefined && !UUID_RE.test(String(input.requestId))) {
    throw new ServiceError("requestId must be a UUID", 400);
  }

  let createdBy = actor.userId;
  if (input.ownerRef != null && input.ownerRef !== "") {
    requireAdmin(actor);
    createdBy = (await resolveUserRef(input.ownerRef)).id;
  }

  let posterUrl: string | null = null;
  if (normalise(input.posterUrl)) {
    posterUrl = (await importImage(input.posterUrl!)).url;
  }

  const backdropUrl = normalise(input.backdropUrl)
    ? (await importImage(input.backdropUrl!)).url : null;

  if (posterUrl || backdropUrl) {
    const now = await actorAfterImport(actor);
    if (createdBy !== now.userId) requireAdmin(now);
  }

  // The invite token is unique, so one made from the request id lets the same request count only once.
  const inviteToken = input.requestId
    ? createHash("sha256").update(`${actor.userId}:${input.requestId}`).digest("hex").slice(0, 32)
    : randomBytes(16).toString("hex");

  // All or nothing: a film without its poll looks like a failed save, and a retry then made a second film.
  const filmId = db.transaction((tx) => {
    const [inserted] = tx
      .insert(films)
      .values({
        title,
        description: normalise(input.description),
        date: normalise(input.date),
        releaseDate: normalise(input.releaseDate),
        startTime: normalise(input.startTime),
        endTime: normalise(input.endTime),
        formats: normalise(input.formats),
        ticketsOnSaleDate: normalise(input.ticketsOnSaleDate),
        ticketsOnSaleTime: normalise(input.ticketsOnSaleTime),
        ticketsUrl: normalise(input.ticketsUrl),
        posterUrl,
        backdropUrl,
        isMajorRelease: input.isMajorRelease ?? false,
        postCreditStatus: credits.postCreditStatus,
        midCreditCount: credits.midCreditCount,
        endCreditCount: credits.endCreditCount,
        postCreditNote: credits.postCreditNote,
        allowMultiVote: input.allowMultiVote ?? false,
        createdBy,
        inviteToken,
      })
      .onConflictDoNothing({ target: films.inviteToken })
      .returning({ id: films.id })
      .all();
    if (!inserted) {
      return tx.select({ id: films.id }).from(films).where(eq(films.inviteToken, inviteToken)).get()!.id;
    }
    if (normalise(input.date) && normalise(input.startTime)) {
      tx.insert(attendees).values({ filmId: inserted.id, userId: createdBy, type: "going" }).run();
    }
    if (poll.length > 0) writePollOptions(tx, inserted.id, poll, input.allowMultiVote ?? false);
    return inserted.id;
  });

  publishLiveEvent({ topic: "film", filmId });
  return getFilm(actor, filmId);
}

export type UpdateFilmInput = Partial<
  Pick<
    CreateFilmInput,
    | "title"
    | "description"
    | "date"
    | "releaseDate"
    | "startTime"
    | "endTime"
    | "formats"
    | "ticketsOnSaleDate"
    | "ticketsOnSaleTime"
    | "ticketsUrl"
    | "posterUrl"
    | "backdropUrl"
    | "isMajorRelease"
    | "postCreditStatus"
    | "midCreditCount"
    | "endCreditCount"
    | "postCreditNote"
    | "allowMultiVote"
  >
> & {
  /** Replaces the poll in the same save. `knownIds`: see writePollOptions. */
  poll?: { allowMultiVote: boolean; options: PollOptionInput[]; knownIds: number[] };
};

export async function updateFilm(actor: Actor, filmId: number, patch: UpdateFilmInput) {
  await loadManageableFilm(actor, filmId);

  assertDate(patch.date, "date");
  assertDate(patch.releaseDate, "releaseDate");
  assertDate(patch.ticketsOnSaleDate, "ticketsOnSaleDate");
  assertTime(patch.startTime, "startTime");
  assertTime(patch.endTime, "endTime");
  assertTime(patch.ticketsOnSaleTime, "ticketsOnSaleTime");
  assertTicketsUrl(patch.ticketsUrl);
  assertLengths(patch);
  if (patch.poll) assertPollOptions(patch.poll.options);

  const update: Record<string, unknown> = {};
  if (patch.isMajorRelease !== undefined) {
    if (typeof patch.isMajorRelease !== "boolean") throw new ServiceError("isMajorRelease must be a boolean", 400);
    update.isMajorRelease = patch.isMajorRelease;
  }
  // Images first: whatever is read or checked after them is still true when the film is written.
  if (patch.backdropUrl !== undefined) {
    const raw = normalise(patch.backdropUrl);
    update.backdropUrl = raw ? (await importImage(raw)).url : null;
  }
  if (patch.posterUrl !== undefined) {
    const raw = normalise(patch.posterUrl);
    update.posterUrl = raw ? (await importImage(raw)).url : null;
  }
  const existing = await loadManageableFilm(
    update.backdropUrl || update.posterUrl ? await actorAfterImport(actor) : actor,
    filmId
  );

  if (patch.title !== undefined) {
    const title = normalise(patch.title);
    if (!title) throw new ServiceError("title cannot be empty", 400);
    update.title = title;
  }
  if (patch.description !== undefined) update.description = normalise(patch.description);
  if (patch.date !== undefined) update.date = normalise(patch.date);
  if (patch.releaseDate !== undefined) update.releaseDate = normalise(patch.releaseDate);
  if (patch.startTime !== undefined) update.startTime = normalise(patch.startTime);
  if (patch.endTime !== undefined) update.endTime = normalise(patch.endTime);
  if (patch.formats !== undefined) update.formats = normalise(patch.formats);
  if (patch.ticketsOnSaleDate !== undefined) {
    update.ticketsOnSaleDate = normalise(patch.ticketsOnSaleDate);
  }
  if (patch.ticketsOnSaleTime !== undefined) {
    update.ticketsOnSaleTime = normalise(patch.ticketsOnSaleTime);
  }
  if (patch.ticketsUrl !== undefined) update.ticketsUrl = normalise(patch.ticketsUrl);
  if (patch.allowMultiVote !== undefined) update.allowMultiVote = patch.allowMultiVote;
  if (hasPostCreditPatch(patch)) {
    const credits = readPostCredit(storedPostCredit(existing), patch);
    update.postCreditStatus = credits.postCreditStatus;
    update.midCreditCount = credits.midCreditCount;
    update.endCreditCount = credits.endCreditCount;
    update.postCreditNote = credits.postCreditNote;
  }

  const { poll } = patch;
  if (Object.keys(update).length === 0 && !poll) {
    throw new ServiceError("No fields to update were provided", 400);
  }

  db.transaction((tx) => {
    if (poll) writePollOptions(tx, filmId, poll.options, poll.allowMultiVote, poll.knownIds);
    if (Object.keys(update).length > 0) tx.update(films).set(update).where(eq(films.id, filmId)).run();
  });

  publishLiveEvent({ topic: "film", filmId });
  return getFilm(actor, filmId);
}

export async function setFilmPoster(actor: Actor, filmId: number, url: string) {
  await loadManageableFilm(actor, filmId);
  const imported = await importImage(url);
  await loadManageableFilm(await actorAfterImport(actor), filmId);
  await db.update(films).set({ posterUrl: imported.url }).where(eq(films.id, filmId));
  publishLiveEvent({ topic: "film", filmId });
  return {
    filmId,
    storedUrl: imported.url,
    contentType: imported.contentType,
    bytes: imported.bytes,
    reused: imported.reused,
    viewUrl: await signPosterUrl(imported.url),
  };
}

/** Bounds that keep one member (or a leaked MCP key) from growing a film without limit. */
const MAX_TICKETS_PER_FILM = 50;
const MAX_COMMENTS_PER_FILM = 1000;

async function assertRoomForTicket(filmId: number) {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)` })
    .from(filmTickets)
    .where(eq(filmTickets.filmId, filmId));
  if (Number(n) >= MAX_TICKETS_PER_FILM) {
    throw new ServiceError(`A film can hold at most ${MAX_TICKETS_PER_FILM} tickets. Delete one first.`, 400);
  }
}

export async function addFilmTicket(
  actor: Actor,
  filmId: number,
  input: { label?: string | null; imageUrl: string; qrPayload?: string | null }
) {
  await loadManageableFilm(actor, filmId);
  const label = normalise(input.label) ?? "Cinema ticket";
  if (label.length > 80) throw new ServiceError("Ticket label may be at most 80 characters", 400);
  const rawUrl = normalise(input.imageUrl);
  if (!rawUrl) throw new ServiceError("imageUrl is required", 400);
  const supplied = normalise(input.qrPayload);
  if (supplied && supplied.length > 2048) {
    throw new ServiceError("qrPayload may be at most 2048 characters", 400);
  }
  await assertRoomForTicket(filmId);
  const imported = await importImage(rawUrl);
  const scanned = imported.body ? await decodeQrPayload(imported.body) : null;
  try {
    await loadManageableFilm(await actorAfterImport(actor), filmId);
    await assertRoomForTicket(filmId);
  } catch (err) {
    // No ticket will point at this photo, so it must not stay in the bucket.
    if (!imported.reused) await discardTicketImages([imported.url]);
    throw err;
  }
  const qrPayload = scanned ?? supplied ?? null;
  const [ticket] = await db
    .insert(filmTickets)
    .values({ filmId, label, imageUrl: imported.url, qrPayload, createdBy: actor.userId })
    .returning({ id: filmTickets.id, label: filmTickets.label });
  publishLiveEvent({ topic: "film", filmId });
  return { ...ticket, filmId, stored: true, qrFound: Boolean(qrPayload), qrSource: scanned ? "image" : qrPayload ? "argument" : null };
}

export async function deleteFilmTicket(actor: Actor, filmId: number, ticketId: number) {
  await loadManageableFilm(actor, filmId);
  const [ticket] = await db
    .select({ id: filmTickets.id, label: filmTickets.label, imageUrl: filmTickets.imageUrl })
    .from(filmTickets)
    .where(and(eq(filmTickets.id, ticketId), eq(filmTickets.filmId, filmId)))
    .limit(1);
  if (!ticket) throw new ServiceError(`Film ${filmId} has no ticket ${ticketId}`, 404);
  await db.delete(filmTickets).where(eq(filmTickets.id, ticketId));
  await discardTicketImages([ticket.imageUrl]);
  publishLiveEvent({ topic: "film", filmId });
  return { deleted: true, filmId, ticketId, label: ticket.label };
}

/** Resolve the protected image only after checking current attendance. */
export async function getFilmTicketForViewer(actor: Actor, filmId: number, ticketId: number) {
  const film = await loadFilm(filmId);
  const [directAttendance] = await db
    .select({ id: attendees.id })
    .from(attendees)
    .where(and(eq(attendees.filmId, filmId), eq(attendees.userId, actor.userId), eq(attendees.type, "going")))
    .limit(1);
  const poll = await getPollData(filmId, film.allowMultiVote, actor.userId);
  const votedForWinner = poll?.options.some((option) => option.isWinning && option.votedByMe) ?? false;
  if (!mayViewAdmissionTickets({
    isDirectlyGoing: Boolean(directAttendance),
    votedForWinningPollOption: votedForWinner,
  })) {
    throw new ServiceError("Mark yourself as going before opening tickets", 403);
  }
  const winner = poll?.options.find((option) => option.isWinning) ?? null;
  if (!ticketWindowOpen({
    date: winner?.date ?? film.date,
    startTime: winner?.startTime ?? film.startTime,
    endTime: winner?.endTime ?? film.endTime,
  }, new Date())) {
    throw new ServiceError("This ticket is no longer available", 410);
  }
  const [ticket] = await db
    .select({
      id: filmTickets.id,
      label: filmTickets.label,
      imageUrl: filmTickets.imageUrl,
      qrPayload: filmTickets.qrPayload,
    })
    .from(filmTickets)
    .where(and(eq(filmTickets.id, ticketId), eq(filmTickets.filmId, filmId)))
    .limit(1);
  if (!ticket) throw new ServiceError(`Film ${filmId} has no ticket ${ticketId}`, 404);
  return { ...ticket, signedUrl: await signPosterUrl(ticket.imageUrl) };
}

/** Draw a fresh QR from the stored payload, or fall back to the original photo. */
export async function getFilmTicketQrForViewer(actor: Actor, filmId: number, ticketId: number) {
  const ticket = await getFilmTicketForViewer(actor, filmId, ticketId);
  if (ticket.qrPayload) {
    try {
      return { kind: "svg" as const, body: await qrSvg(ticket.qrPayload) };
    } catch {
      // More data than a QR code holds (accents count double): show the photo.
    }
  }
  if (!ticket.signedUrl) throw new ServiceError("Ticket image unavailable", 404);
  return { kind: "image" as const, url: ticket.signedUrl };
}

/** Admission tickets the current member is allowed to open. Image URLs stay off this list. */
export async function listMyTickets(actor: Actor) {
  const rows = await db
    .select({
      id: filmTickets.id,
      label: filmTickets.label,
      hasQr: sql<boolean>`${filmTickets.qrPayload} is not null`,
      filmId: films.id,
      title: films.title,
      date: films.date,
      startTime: films.startTime,
      endTime: films.endTime,
      formats: films.formats,
      posterUrl: films.posterUrl,
      allowMultiVote: films.allowMultiVote,
    })
    .from(filmTickets)
    .innerJoin(films, eq(filmTickets.filmId, films.id))
    .orderBy(filmTickets.id);

  const goingRows = await db
    .select({ filmId: attendees.filmId })
    .from(attendees)
    .where(and(eq(attendees.userId, actor.userId), eq(attendees.type, "going")));
  const going = new Set(goingRows.map((row) => row.filmId));

  const pollByFilm = await getPolls(
    rows.map((row) => ({ id: row.filmId, allowMultiVote: row.allowMultiVote })),
    actor.userId
  );
  const walletRows = [];
  for (const row of rows) {
    const poll = pollByFilm.get(row.filmId) ?? null;
    const winner = poll?.options.find((option) => option.isWinning) ?? null;
    walletRows.push({
      id: row.id,
      label: row.label,
      hasQr: Boolean(row.hasQr),
      filmId: row.filmId,
      title: row.title,
      date: winner?.date ?? row.date,
      startTime: winner?.startTime ?? row.startTime,
      endTime: winner?.endTime ?? row.endTime,
      formats: row.formats,
      posterUrl: row.posterUrl,
      isDirectlyGoing: going.has(row.filmId),
      votedForWinningPollOption: winner?.votedByMe ?? false,
    });
  }

  const wallet = buildTicketWallet(walletRows, new Date());
  for (const group of [...wallet.upcoming, ...wallet.past]) {
    group.posterUrl = await signPosterUrl(group.posterUrl);
  }
  return wallet;
}

export async function deleteFilm(actor: Actor, filmId: number) {
  const film = await loadManageableFilm(actor, filmId);
  const tickets = await db
    .select({ imageUrl: filmTickets.imageUrl })
    .from(filmTickets)
    .where(eq(filmTickets.filmId, filmId));
  await db.delete(films).where(eq(films.id, filmId));
  await discardTicketImages(tickets.map((t) => t.imageUrl));
  publishLiveEvent({ topic: "film", filmId });
  return { deleted: true, filmId, title: film.title };
}

/** Admin only: hand a film over to a different owner. */
export async function transferFilm(actor: Actor, filmId: number, ownerRef: string | number) {
  requireAdmin(actor);
  await loadFilm(filmId);
  const target = await resolveUserRef(ownerRef);
  await db.update(films).set({ createdBy: target.id }).where(eq(films.id, filmId));
  publishLiveEvent({ topic: "film", filmId });
  return getFilm(actor, filmId);
}

// ---------------------------------------------------------------------------
// Polls
// ---------------------------------------------------------------------------

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function assertPollOptions(options: PollOptionInput[]) {
  if (options.length > 20) {
    throw new ServiceError("A poll can hold at most 20 options", 400);
  }
  for (const opt of options) {
    if (!opt || !isCalendarDate(opt.date)) {
      throw new ServiceError("Each poll option needs a date formatted as YYYY-MM-DD", 400);
    }
    assertTime(opt.startTime, "poll option startTime");
    assertTime(opt.endTime, "poll option endTime");
  }
}

/**
 * Replace the poll of a film. better-sqlite3 transactions are synchronous, so this runs in one go and
 * two saves can never mix. Call assertPollOptions() first.
 *
 * `knownIds` are the options the sender had on screen. An option that is not among them was added by
 * someone else in the meantime: leaving it out is then no wish to delete it, so the save is refused.
 */
function writePollOptions(
  tx: Tx,
  filmId: number,
  options: PollOptionInput[],
  allowMultiVote: boolean,
  knownIds?: number[]
) {
  const existing = tx.select().from(pollOptions).where(eq(pollOptions.filmId, filmId)).all();
  const existingById = new Map(existing.map((o) => [o.id, o]));
  let wanted = options;

  if (knownIds) {
    const known = new Set(knownIds);
    const unknown = existing.filter((o) => !known.has(o.id));
    wanted = options.map((opt) => {
      if (opt.id != null) return opt;
      // The same slot is already there: the answer to an earlier save got lost and this is the retry.
      const at = unknown.findIndex(
        (o) => o.date === opt.date && o.startTime === normalise(opt.startTime) && o.endTime === normalise(opt.endTime)
      );
      return at < 0 ? opt : { ...opt, id: unknown.splice(at, 1)[0].id };
    });
    if (unknown.length > 0) {
      throw new ServiceError(
        "Not saved: someone else added a time to this poll. Reload the page to see it, then change the poll again.",
        409
      );
    }
  }

  const keepIds = new Set(wanted.map((o) => o.id));
  const toDelete = existing.filter((o) => !keepIds.has(o.id)).map((o) => o.id);
  if (toDelete.length > 0) tx.delete(pollOptions).where(inArray(pollOptions.id, toDelete)).run();

  wanted.forEach((opt, sortOrder) => {
    const slot = { date: opt.date, startTime: normalise(opt.startTime), endTime: normalise(opt.endTime) };
    const prev = opt.id == null ? undefined : existingById.get(opt.id);
    if (!prev) {
      tx.insert(pollOptions).values({ filmId, ...slot, sortOrder }).run();
      return;
    }
    // Moving a slot invalidates the votes cast for the old one.
    if (prev.date !== slot.date || prev.startTime !== slot.startTime || prev.endTime !== slot.endTime) {
      tx.delete(pollVotes).where(eq(pollVotes.optionId, prev.id)).run();
    }
    tx.update(pollOptions).set({ ...slot, sortOrder }).where(eq(pollOptions.id, prev.id)).run();
  });

  tx.update(films).set({ allowMultiVote }).where(eq(films.id, filmId)).run();
}

export async function setPoll(
  actor: Actor,
  filmId: number,
  input: { allowMultiVote: boolean; options: PollOptionInput[] }
) {
  assertPollOptions(input.options);
  await loadManageableFilm(actor, filmId);
  db.transaction((tx) => writePollOptions(tx, filmId, input.options, input.allowMultiVote));
  publishLiveEvent({ topic: "poll", filmId });
  return getPollData(filmId, input.allowMultiVote, actor.userId);
}

export async function voteOnPoll(
  actor: Actor,
  filmId: number,
  optionId: number,
  opts: { remove?: boolean; asUserRef?: string | number | null } = {}
) {
  const film = await loadFilm(filmId);

  let voterId = actor.userId;
  if (opts.asUserRef != null && opts.asUserRef !== "") {
    requireAdmin(actor);
    voterId = (await resolveUserRef(opts.asUserRef)).id;
  }

  const [option] = await db
    .select()
    .from(pollOptions)
    .where(and(eq(pollOptions.id, optionId), eq(pollOptions.filmId, filmId)))
    .limit(1);
  if (!option) throw new ServiceError(`Film ${filmId} has no poll option ${optionId}`, 404);

  if (opts.remove) {
    await db
      .delete(pollVotes)
      .where(and(eq(pollVotes.optionId, optionId), eq(pollVotes.userId, voterId)));
  } else {
    if (!film.allowMultiVote) {
      // Single-choice poll: replace any earlier vote on this film.
      const ids = (
        await db
          .select({ id: pollOptions.id })
          .from(pollOptions)
          .where(eq(pollOptions.filmId, filmId))
      ).map((o) => o.id);
      if (ids.length > 0) {
        await db
          .delete(pollVotes)
          .where(and(inArray(pollVotes.optionId, ids), eq(pollVotes.userId, voterId)));
      }
    }
    try {
      await db.insert(pollVotes).values({ optionId, userId: voterId });
    } catch {
      // Unique constraint: the vote already exists.
    }
  }

  publishLiveEvent({ topic: "poll", filmId });
  return getPollData(filmId, film.allowMultiVote, actor.userId);
}

// ---------------------------------------------------------------------------
// Attendance, comments, ratings
// ---------------------------------------------------------------------------

export async function setAttendance(
  actor: Actor,
  filmId: number,
  input: {
    type?: "going" | "interested";
    attending: boolean;
    asUserRef?: string | number | null;
  }
) {
  const film = await loadFilm(filmId);
  const type = input.type === "interested" ? "interested" : "going";

  let targetUserId = actor.userId;
  if (input.asUserRef != null && input.asUserRef !== "") {
    requireAdmin(actor);
    targetUserId = (await resolveUserRef(input.asUserRef)).id;
  }

  if (type === "going" && input.attending) {
    const poll = await getPollData(filmId, film.allowMultiVote, targetUserId);
    const winner = poll?.options.find((option) => option.isWinning) ?? null;
    const date = winner?.date ?? film.date;
    const startTime = winner?.startTime ?? film.startTime;
    if (!date || !startTime) {
      throw new ServiceError("Set a screening date and time before marking going", 400);
    }
  }

  if (input.attending) {
    const existing = await db
      .select({ id: attendees.id })
      .from(attendees)
      .where(
        and(
          eq(attendees.filmId, filmId),
          eq(attendees.userId, targetUserId),
          eq(attendees.type, type)
        )
      )
      .limit(1);
    if (existing.length === 0) {
      await db.insert(attendees).values({ filmId, userId: targetUserId, type });
    }
  } else {
    await db
      .delete(attendees)
      .where(
        and(
          eq(attendees.filmId, filmId),
          eq(attendees.userId, targetUserId),
          eq(attendees.type, type)
        )
      );
  }

  publishLiveEvent({ topic: "attendance", filmId });

  // `image` matters: the web clients drop this list straight into the avatar
  // rows they render after a Going/Interested click.
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      image: users.image,
      type: attendees.type,
    })
    .from(attendees)
    .innerJoin(users, eq(attendees.userId, users.id))
    .where(eq(attendees.filmId, filmId));

  return {
    filmId,
    type,
    attending: input.attending,
    goingUsers: rows.filter((r) => r.type === "going"),
    interestedUsers: rows.filter((r) => r.type === "interested"),
  };
}

export async function addComment(actor: Actor, filmId: number, body: string) {
  await loadFilm(filmId);
  const text = body?.trim();
  if (!text) throw new ServiceError("Comment body cannot be empty", 400);
  if (text.length > 2000) throw new ServiceError("Comment is longer than 2000 characters", 400);
  const [{ n: commentCount }] = await db
    .select({ n: sql<number>`count(*)` })
    .from(comments)
    .where(eq(comments.filmId, filmId));
  if (Number(commentCount) >= MAX_COMMENTS_PER_FILM) {
    throw new ServiceError(`A film can hold at most ${MAX_COMMENTS_PER_FILM} comments`, 400);
  }

  // Someone whose answer got lost presses again: the same words straight after each other are one comment.
  const added = db.transaction((tx) => {
    const last = tx
      .select({ userId: comments.userId, body: comments.body, createdAt: comments.createdAt })
      .from(comments)
      .where(eq(comments.filmId, filmId))
      .orderBy(desc(comments.id))
      .limit(1)
      .get();
    if (last?.userId === actor.userId && last.body === text && Date.now() - last.createdAt.getTime() < 5 * 60_000) return false;
    tx.insert(comments).values({ filmId, userId: actor.userId, body: text }).run();
    return true;
  });
  if (added) publishLiveEvent({ topic: "comment", filmId });
  return getComments(filmId);
}

export async function deleteComment(actor: Actor, filmId: number, commentId: number) {
  const film = await loadFilm(filmId);
  const [comment] = await db
    .select()
    .from(comments)
    .where(and(eq(comments.id, commentId), eq(comments.filmId, filmId)))
    .limit(1);
  if (!comment) throw new ServiceError(`No comment ${commentId} on film ${filmId}`, 404);

  if (!canManageComment(actor, comment, film)) {
    throw new ServiceError("You may only delete your own comments", 403);
  }

  await db.delete(comments).where(eq(comments.id, commentId));
  publishLiveEvent({ topic: "comment", filmId });
  return getComments(filmId);
}

export async function rateFilm(
  actor: Actor,
  filmId: number,
  rating: number,
  opts: { asUserRef?: string | number | null } = {}
) {
  const film = await loadFilm(filmId);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new ServiceError("rating must be a whole number from 1 to 5", 400);
  }

  let raterId = actor.userId;
  if (opts.asUserRef != null && opts.asUserRef !== "") {
    requireAdmin(actor);
    raterId = (await resolveUserRef(opts.asUserRef)).id;
  }

  // Admins may correct ratings at any time; everyone else must have attended a
  // screening that has already finished.
  if (!actor.isAdmin) {
    // Same rule as the film page (canRate) and the ticket wallet: "going", or a
    // vote for the winning poll option. "Interested" is not attending.
    const [attendance] = await db
      .select({ id: attendees.id })
      .from(attendees)
      .where(and(eq(attendees.filmId, filmId), eq(attendees.userId, raterId), eq(attendees.type, "going")))
      .limit(1);
    const poll = await getPollData(filmId, film.allowMultiVote, raterId);
    const winner = poll?.options.find((option) => option.isWinning) ?? null;
    if (!attendance && !winner?.votedByMe) {
      throw new ServiceError("Only attendees can rate this film", 403);
    }
    // Poll films are scheduled by their winning option only (as on the film page).
    const date = poll ? winner?.date ?? null : film.date;
    const startTime = poll ? winner?.startTime ?? null : film.startTime;
    const endTime = poll ? winner?.endTime ?? null : film.endTime;
    if (!hasScreeningEnded({ date, startTime, endTime })) {
      throw new ServiceError("You can rate a film after the screening has ended", 400);
    }
  }

  await db
    .insert(filmRatings)
    .values({ filmId, userId: raterId, rating })
    .onConflictDoUpdate({
      target: [filmRatings.filmId, filmRatings.userId],
      set: { rating },
    });

  const [stats] = await db
    .select({
      averageRating: sql<number | null>`avg(${filmRatings.rating})`,
      ratingCount: sql<number>`count(*)`,
    })
    .from(filmRatings)
    .where(eq(filmRatings.filmId, filmId));

  publishLiveEvent({ topic: "rating", filmId });
  return {
    filmId,
    rating,
    averageRating: stats?.averageRating ?? null,
    ratingCount: Number(stats?.ratingCount ?? 0),
  };
}

// ---------------------------------------------------------------------------
// Users (admin)
// ---------------------------------------------------------------------------

export async function listUsers(actor: Actor) {
  requireAdmin(actor);

  // Counted with a join rather than a correlated subquery: inside a raw sql
  // template drizzle renders users.id unqualified, which SQLite would resolve
  // against the inner table.
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      image: users.image,
      role: users.role,
      createdAt: users.createdAt,
      filmCount: sql<number>`count(${films.id})`,
    })
    .from(users)
    .leftJoin(films, eq(films.createdBy, users.id))
    .groupBy(users.id)
    .orderBy(desc(users.createdAt));

  return rows.map((u) => ({
    ...u,
    createdAt: Number(u.createdAt),
    filmCount: Number(u.filmCount),
    role: resolveRole(u.email, u.role),
    isBootstrapAdmin: resolveRole(u.email, "user") === "admin",
  }));
}

export async function setUserRole(
  actor: Actor,
  userRef: string | number,
  role: "user" | "admin"
) {
  requireAdmin(actor);
  if (role !== "user" && role !== "admin") {
    throw new ServiceError('role must be "user" or "admin"', 400);
  }

  const target = await resolveUserRef(userRef);

  if (target.id === actor.userId && role === "user") {
    throw new ServiceError("You cannot remove your own admin rights", 400);
  }

  await db.update(users).set({ role }).where(eq(users.id, target.id));

  const effective = resolveRole(target.email, role);
  return {
    userId: target.id,
    email: target.email,
    name: target.name,
    role: effective,
    // ADMIN_EMAILS wins over the stored role, so say so rather than lying.
    note:
      effective !== role
        ? "This user stays an admin because their email is listed in ADMIN_EMAILS."
        : undefined,
  };
}

/** A compact overview for admins: counts plus the busiest owners. */
export async function getStats(actor: Actor) {
  requireAdmin(actor);

  const [counts] = await db
    .select({
      films: sql<number>`(select count(*) from films)`,
      users: sql<number>`(select count(*) from users)`,
      comments: sql<number>`(select count(*) from comments)`,
      votes: sql<number>`(select count(*) from poll_votes)`,
      ratings: sql<number>`(select count(*) from film_ratings)`,
      upcoming: sql<number>`(select count(*) from films where date is null or date >= ${today()})`,
    })
    .from(sql`(select 1)`);

  const byOwner = await db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      filmCount: sql<number>`count(${films.id})`,
    })
    .from(users)
    .leftJoin(films, eq(films.createdBy, users.id))
    .groupBy(users.id)
    .orderBy(desc(sql`count(${films.id})`));

  return {
    totals: {
      films: Number(counts?.films ?? 0),
      users: Number(counts?.users ?? 0),
      comments: Number(counts?.comments ?? 0),
      votes: Number(counts?.votes ?? 0),
      ratings: Number(counts?.ratings ?? 0),
      upcomingFilms: Number(counts?.upcoming ?? 0),
    },
    filmsByOwner: byOwner.map((o) => ({ ...o, filmCount: Number(o.filmCount) })),
  };
}

// ---------------------------------------------------------------------------
// Calendar feed
// ---------------------------------------------------------------------------

/** Public base URL of this deployment, used to build shareable links. */
export function publicBaseUrl(): string {
  const base =
    process.env.NEXTAUTH_URL ?? process.env.AUTH_URL ?? "http://localhost:3000";
  return base.replace(/\/$/, "");
}

/**
 * The personal `.ics` subscription URL, creating the share id on first use so
 * an MCP client can hand it to the user without them opening the board first.
 */
export async function getCalendarFeed(actor: Actor) {
  let [settings] = await db
    .select()
    .from(boardSettings)
    .where(eq(boardSettings.userId, actor.userId))
    .limit(1);

  if (!settings) {
    [settings] = await db
      .insert(boardSettings)
      .values({
        userId: actor.userId,
        name: `${actor.name || actor.email}'s Calendar`,
        icsShareId: randomBytes(16).toString("hex"),
      })
      .returning();
  }

  return {
    name: settings.name,
    icsUrl: `${publicBaseUrl()}/api/calendar/feed.ics?userId=${settings.icsShareId}`,
    boardUrl: `${publicBaseUrl()}/board`,
  };
}

/**
 * Replace the member's calendar share id. The feed URL is a bearer link (it
 * ends up in calendar apps and sometimes in a shared calendar), so a member
 * who leaked it needs a way to make the old one stop working.
 */
export async function rotateCalendarFeed(actor: Actor) {
  await getCalendarFeed(actor);
  await db
    .update(boardSettings)
    .set({ icsShareId: randomBytes(16).toString("hex") })
    .where(eq(boardSettings.userId, actor.userId));
  return getCalendarFeed(actor);
}
