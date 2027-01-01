"use client";

import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameMonth, isSameDay, isToday, addMonths, subMonths } from "date-fns";
import classNames from "classnames";
import { PostCreditBadge } from "@/app/components/PostCreditBadge";
import { messageOf, send, sendJson } from "@/app/components/request";
import { useUnsaved } from "@/app/components/useUnsaved";
import { Notice } from "@/app/components/Notice";
import { dayDate } from "@/lib/dates";
import { amsterdamClock } from "@/lib/screening-time";
import { POST_CREDIT_NOTE_MAX, type PostCreditStatus } from "@/lib/post-credits";

const FORMAT_OPTIONS = ["IMAX", "4DX", "ScreenX", "3D", "2D", "Dolby Cinema", "Laser Ultra"];

const POST_CREDIT_CHOICES: { value: PostCreditStatus; label: string }[] = [
  { value: "unknown", label: "Unknown" },
  { value: "none", label: "None" },
  { value: "yes", label: "Yes" },
];

function formCreditCount(value: string): number | null {
  if (value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

type Attendee = {
  id: number;
  name: string | null;
  email: string;
  image: string | null;
};

// Fields the edit form may send to PUT /api/films/[id]; only changed ones are included.
type FilmUpdateBody = {
  title?: string;
  releaseDate?: string | null;
  date?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  formats?: string | null;
  ticketsOnSaleDate?: string | null;
  ticketsOnSaleTime?: string | null;
  ticketsUrl?: string | null;
  posterUrl?: string | null;
  postCreditStatus?: string | null;
  midCreditCount?: number | null;
  endCreditCount?: number | null;
  postCreditNote?: string | null;
  poll?: { allowMultiVote: boolean; options: PollOptionPayload[]; knownIds: number[] };
};

type PollOptionPayload = { id?: number; date: string; startTime: string | null; endTime: string | null };

type Film = {
  id: number;
  title: string;
  description: string | null;
  date: string | null; // Screening date (Nullable)
  releaseDate: string | null;
  startTime: string | null;
  endTime: string | null;
  posterUrl: string | null;
  formats: string | null;
  ticketsOnSaleDate: string | null;
  ticketsOnSaleTime: string | null;
  ticketsUrl: string | null;
  postCreditStatus: string;
  midCreditCount: number | null;
  endCreditCount: number | null;
  postCreditNote: string | null;
  createdBy: number;
  creator?: { name: string | null; email: string; image: string | null } | null;
  attendees: Attendee[];
  attendeeCount: number;
  isAttending: boolean;
  allowMultiVote: boolean;
  pollOptions: PollOptionDraft[];
};

type PollOptionDraft = {
  id?: number;
  date: string;
  startTime: string | null;
  endTime: string | null;
};

type InitialData = {
  films: Film[];
  currentUserId: number;
  /** Admins may edit and delete every member's film, not just their own. */
  isAdmin: boolean;
};

// --- CUSTOM DATE PICKER COMPONENT ---
function CustomDatePicker({
  label,
  value, // YYYY-MM-DD string
  onChange,
  optional = false,
  description,
}: {
  label: string;
  value: string;
  onChange: (date: string) => void;
  optional?: boolean;
  description?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Parse current value or default to today
  const currentDate = value ? dayDate(value) : null;
  const [viewDate, setViewDate] = useState(currentDate || new Date());

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const days = eachDayOfInterval({
    start: startOfMonth(viewDate),
    end: endOfMonth(viewDate),
  });

  // Add padding days at start
  const startDay = startOfMonth(viewDate).getDay(); // 0 = Sun, 1 = Mon, etc.
  // Fix for Monday start if needed, but standard US/JS is Sunday start (0)
  const paddingDays = Array.from({ length: startDay });

  const handleSelect = (day: Date) => {
    onChange(format(day, "yyyy-MM-dd"));
    setIsOpen(false);
  };

  const togglePicker = () => {
    // Open on the month of the chosen day, also after another film was loaded into the form.
    if (!isOpen) setViewDate(currentDate ?? new Date());
    setIsOpen(!isOpen);
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange("");
  };

  return (
    <div className="space-y-2" ref={containerRef}>
      <label className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
        {label} {optional && <span className="text-zinc-600">(Optional)</span>}
      </label>
      <div className="relative">
        <div
          role="button"
          tabIndex={0}
          aria-expanded={isOpen}
          aria-label={`${label}: ${value ? format(dayDate(value), "MMMM d, yyyy") : "select date"}`}
          onClick={togglePicker}
          onKeyDown={(e) => {
            // The clear button inside has its own Enter.
            if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ") || e.repeat) return;
            e.preventDefault();
            togglePicker();
          }}
          className={classNames(
            "flex w-full cursor-pointer items-center justify-between rounded-lg border bg-zinc-950 px-4 py-3 text-sm transition-all hover:bg-zinc-900",
            isOpen ? "border-blue-500 ring-1 ring-blue-500" : "border-zinc-700"
          )}
        >
          <span className={value ? "text-zinc-100" : "text-zinc-500"}>
            {value ? format(dayDate(value), "MMMM d, yyyy") : "Select date..."}
          </span>
          <div className="flex items-center gap-2">
            {value && optional && (
              <button
                type="button"
                onClick={handleClear}
                className="rounded-full p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
            <svg className="h-4 w-4 text-zinc-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
          </div>
        </div>

        {isOpen && (
          <div className="absolute left-0 top-full z-50 mt-2 w-72 rounded-xl border border-zinc-800 bg-zinc-900 p-4 shadow-xl backdrop-blur-xl">
            {/* Header */}
            <div className="mb-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setViewDate(subMonths(viewDate, 1))}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
              </button>
              <span className="text-sm font-semibold text-zinc-200">
                {format(viewDate, "MMMM yyyy")}
              </span>
              <button
                type="button"
                onClick={() => setViewDate(addMonths(viewDate, 1))}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
              </button>
            </div>

            {/* Days Grid */}
            <div className="grid grid-cols-7 gap-1 text-center">
              {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map(d => (
                <div key={d} className="text-[10px] font-medium text-zinc-500">{d}</div>
              ))}

              {paddingDays.map((_, i) => <div key={`pad-${i}`} />)}

              {days.map(day => {
                const isSelected = value ? isSameDay(day, dayDate(value)) : false;
                const isViewMonth = isSameMonth(day, viewDate);
                const isCurrent = isToday(day);

                return (
                  <button
                    key={day.toISOString()}
                    type="button"
                    onClick={() => handleSelect(day)}
                    className={classNames(
                      "flex h-8 w-8 items-center justify-center rounded-full text-sm transition-all",
                      !isViewMonth && "text-zinc-600 opacity-50",
                      isSelected
                        ? "bg-blue-600 font-bold text-white shadow-lg shadow-blue-500/20"
                        : "text-zinc-300 hover:bg-zinc-800",
                      !isSelected && isCurrent && "ring-1 ring-blue-500"
                    )}
                  >
                    {format(day, "d")}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
      {description && <p className="text-[10px] text-zinc-500">{description}</p>}
    </div>
  );
}

// --- CUSTOM TIME PICKER COMPONENT ---
function CustomTimePicker({
  label,
  value, // HH:mm
  onChange,
}: {
  label: string;
  value: string;
  onChange: (time: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const hours = Array.from({ length: 24 }, (_, i) => i.toString().padStart(2, '0'));
  const minutes = ["00", "15", "30", "45"];

  const handleSelect = (time: string) => {
    onChange(time);
    setIsOpen(false);
  };

  return (
    <div className="space-y-1" ref={containerRef}>
      <label className="text-[10px] text-zinc-400">{label}</label>
      <div className="relative">
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className={classNames(
            "flex w-full items-center justify-between rounded-lg border bg-zinc-950 px-3 py-2 text-sm text-zinc-100 transition-all hover:bg-zinc-900",
            isOpen ? "border-blue-500 ring-1 ring-blue-500" : "border-zinc-700"
          )}
        >
          <span>{value || "--:--"}</span>
          <svg className="h-3.5 w-3.5 text-zinc-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </button>

        {isOpen && (
          <div className="absolute left-0 top-full z-50 mt-2 grid max-h-48 w-48 grid-cols-2 overflow-auto rounded-xl border border-zinc-800 bg-zinc-900 p-2 shadow-xl">
            <div className="col-span-2 mb-2 border-b border-zinc-800 pb-1 text-center text-[10px] uppercase text-zinc-500">Pick Time</div>
            {/* Simplified selection for common times */}
            {hours.slice(12, 24).concat(hours.slice(0, 12)).map(h => (
              minutes.map(m => {
                const time = `${h}:${m}`;
                return (
                  <button
                    key={time}
                    type="button"
                    onClick={() => handleSelect(time)}
                    className={classNames(
                      "rounded px-2 py-1 text-center text-xs hover:bg-zinc-800",
                      time === value ? "bg-blue-600 text-white" : "text-zinc-300"
                    )}
                  >
                    {time}
                  </button>
                )
              })
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function FilmRow({
  film,
  onEdit,
  onDelete,
  isPast = false,
  ownedByOther = false,
}: {
  film: Film;
  onEdit: (film: Film) => void;
  onDelete: (id: number) => void;
  isPast?: boolean;
  /** Only an admin sees rows they do not own; the badge says whose film it is. */
  ownedByOther?: boolean;
}) {
  return (
    <div
      className={classNames(
        "group flex gap-4 overflow-hidden rounded-xl border p-1 transition-all hover:border-zinc-700 hover:bg-zinc-900/50 hover:shadow-md",
        isPast
          ? "border-zinc-800/50 bg-zinc-900/20 opacity-70 hover:opacity-100"
          : "border-zinc-800 bg-zinc-900/30"
      )}
    >
      <div className="relative aspect-[2/3] w-20 flex-none overflow-hidden rounded-lg bg-zinc-950">
        {film.posterUrl ? (
          <img
            src={film.posterUrl}
            alt={film.title}
            className={classNames(
              "h-full w-full object-cover transition-transform duration-500 group-hover:scale-110",
              isPast ? "grayscale-[0.4] group-hover:grayscale-0" : ""
            )}
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-zinc-800">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between py-2 pr-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-semibold text-zinc-200">{film.title}</h4>
            {ownedByOther && (
              <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                {film.creator?.name ?? film.creator?.email ?? "other member"}
              </span>
            )}
          </div>
          <div className="space-y-0.5">
            {film.date ? (
              <p className="text-xs text-zinc-500">
                Screening: {format(dayDate(film.date), "dd MMM yyyy")}
              </p>
            ) : film.releaseDate ? (
              <p className="text-xs text-zinc-500">
                Released: {format(dayDate(film.releaseDate), "dd MMM yyyy")}
              </p>
            ) : (
              <p className="text-xs text-zinc-500">Date TBD</p>
            )}
            {film.ticketsOnSaleDate && (
              <p className="text-xs text-amber-400/80">
                Tickets: {format(dayDate(film.ticketsOnSaleDate), "dd MMM yyyy")}
                {film.ticketsOnSaleTime ? ` · ${film.ticketsOnSaleTime}` : ""}
              </p>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1">
            {film.formats && film.formats.split(",").map(f => (
              <span key={f} className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400 uppercase tracking-wide border border-zinc-700/50">{f}</span>
            ))}
            <PostCreditBadge film={film} />
          </div>
        </div>

        <div className="flex gap-4">
          <button
            onClick={() => onEdit(film)}
            className="text-xs font-semibold text-blue-400 hover:text-blue-300 hover:underline"
          >
            Edit
          </button>
          <button
            onClick={() => onDelete(film.id)}
            className="text-xs font-semibold text-zinc-600 hover:text-red-400 hover:underline"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

export function MyFilmsClient({ initial }: { initial: InitialData }) {
  const router = useRouter();
  const [films, setFilms] = useState<Film[]>(initial.films);
  const [loading, setLoading] = useState(false);
  const [isEditing, setIsEditing] = useState<number | null>(null);
  const [showPastManaged, setShowPastManaged] = useState(false);

  useEffect(() => {
    // Keep the list in step with a server refresh. Same pattern as the board.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFilms(initial.films);
  }, [initial.films]);

  type PollDraft = { date: string; startTime: string; endTime: string; id?: number };

  type FormState = {
    title: string;
    date: string;
    releaseDate: string;
    startTime: string;
    endTime: string;
    posterFile: File | null;
    currentPosterUrl: string | null;
    selectedFormats: string[];
    ticketsOnSaleDate: string;
    ticketsOnSaleTime: string;
    ticketsUrl: string;
    postCreditStatus: PostCreditStatus;
    midCreditCount: string;
    endCreditCount: string;
    postCreditNote: string;
    pollEnabled: boolean;
    allowMultiVote: boolean;
    pollOptions: PollDraft[];
  };

  const initialFormState: FormState = {
    title: "",
    date: "",
    releaseDate: "",
    startTime: "",
    endTime: "",
    posterFile: null,
    currentPosterUrl: null,
    selectedFormats: [],
    ticketsOnSaleDate: "",
    ticketsOnSaleTime: "",
    ticketsUrl: "",
    postCreditStatus: "unknown",
    midCreditCount: "",
    endCreditCount: "",
    postCreditNote: "",
    pollEnabled: false,
    allowMultiVote: false,
    pollOptions: [],
  };

  const [form, setForm] = useState<FormState>(initialFormState);
  // Track original state to detect changes
  const [originalForm, setOriginalForm] = useState<FormState>(initialFormState);

  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const isDirty = !!form.posterFile || JSON.stringify(form) !== JSON.stringify(originalForm);
  useUnsaved(isDirty);
  // What a retry needs: the poster that is already uploaded, and the id of the request that got no answer.
  const uploaded = useRef<{ file: File; url: string } | null>(null);
  const attempt = useRef<{ body: string; requestId: string } | null>(null);

  const mayDrop = () => !isDirty || confirm("Drop what you typed? It is not saved yet.");

  const today = amsterdamClock(new Date()).date;

  // Films I may manage: my own, or every film when I am an admin.
  const allMyFilms = films.filter(
    (f) => initial.isAdmin || f.createdBy === initial.currentUserId
  );

  // A film is "past" if its screening date has passed, or (no screening date but release date has passed)
  const isPastFilm = (f: Film) =>
    (f.date && f.date < today) || (!f.date && f.releaseDate && f.releaseDate < today);

  const pastManagedFilms = allMyFilms
    .filter(isPastFilm)
    .sort((a, b) => {
      const aKey = a.date ?? a.releaseDate ?? "";
      const bKey = b.date ?? b.releaseDate ?? "";
      return bKey.localeCompare(aKey); // newest first
    });

  const myManagedFilms = allMyFilms
    .filter((f) => !isPastFilm(f))
    .sort((a, b) => {
      const aKey = a.date ?? a.releaseDate ?? "9999";
      const bKey = b.date ?? b.releaseDate ?? "9999";
      return aKey.localeCompare(bKey); // soonest first, TBA last
    });

  function addPollOption() {
    setForm((prev) => ({
      ...prev,
      pollOptions: [...prev.pollOptions, { date: "", startTime: "", endTime: "" }],
    }));
  }

  function updatePollOption(index: number, patch: Partial<PollDraft>) {
    setForm((prev) => ({
      ...prev,
      pollOptions: prev.pollOptions.map((o, i) => (i === index ? { ...o, ...patch } : o)),
    }));
  }

  function removePollOption(index: number) {
    setForm((prev) => ({
      ...prev,
      pollOptions: prev.pollOptions.filter((_, i) => i !== index),
    }));
  }

  function toggleFormat(fmt: string) {
    setForm((prev) => {
      if (prev.selectedFormats.includes(fmt)) {
        return { ...prev, selectedFormats: prev.selectedFormats.filter((f) => f !== fmt) };
      }
      return { ...prev, selectedFormats: [...prev.selectedFormats, fmt] };
    });
  }

  // Helper to check if a field is modified
  function isModified(field: keyof FormState) {
    if (!isEditing) return false;

    if (field === 'selectedFormats') {
      const sortedA = [...form.selectedFormats].sort().join(',');
      const sortedB = [...originalForm.selectedFormats].sort().join(',');
      return sortedA !== sortedB;
    }

    // Poster file change is always a modification
    if (field === 'posterFile') {
      return !!form.posterFile;
    }

    return form[field] !== originalForm[field];
  }

  // Helper class for modified inputs
  const getFieldClass = (field: keyof FormState, baseClass: string) => {
    return classNames(
      baseClass,
      isModified(field) ? "border-amber-500/50 ring-1 ring-amber-500/20 bg-amber-500/5" : ""
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    setSaved(null);
    if (form.pollEnabled && form.pollOptions.filter((o) => o.date).length === 0) {
      setError("Add at least one date option to your poll.");
      return;
    }

    // A poll replaces the fixed screening date/time.
    const slot = ({ id, date, startTime, endTime }: PollDraft): PollOptionPayload => ({
      id,
      date,
      startTime: startTime || null,
      endTime: endTime || null,
    });
    const pollOptions = form.pollEnabled ? form.pollOptions.filter((o) => o.date).map(slot) : [];
    const oldOptions = originalForm.pollOptions.map(slot);
    const pollChanged =
      JSON.stringify(pollOptions) !== JSON.stringify(oldOptions) ||
      (form.pollEnabled && form.allowMultiVote !== originalForm.allowMultiVote);
    const kept = new Set(pollOptions.map((o) => JSON.stringify(o)));
    if (
      oldOptions.some((o) => !kept.has(JSON.stringify(o))) &&
      !confirm("Votes on poll times you removed or changed will be deleted. Save?")
    ) {
      return;
    }

    setError(null);
    setLoading(true);
    try {
      let posterUrl = form.currentPosterUrl;
      let posterChanged = false;

      // Upload new poster if selected
      if (form.posterFile) {
        if (uploaded.current?.file !== form.posterFile) {
          const fd = new FormData();
          fd.append("file", form.posterFile);
          const uploadRes = await send("/api/upload", { method: "POST", body: fd });
          uploaded.current = { file: form.posterFile, url: ((await uploadRes.json()) as { url: string }).url };
        }
        posterUrl = uploaded.current.url;
        posterChanged = true;
      } else if (form.currentPosterUrl !== originalForm.currentPosterUrl) {
        // Poster was removed or changed without upload (e.g. if we supported selecting from library)
        posterChanged = true;
      }

      if (isEditing) {
        // UPDATE existing film - Only send changed fields
        const body: FilmUpdateBody = {};

        if (isModified('title')) body.title = form.title;
        if (isModified('releaseDate')) body.releaseDate = form.releaseDate || null;

        // Only what changed: a poll someone else added a time to, or voted on, stays as it is.
        if (pollChanged) {
          body.poll = {
            allowMultiVote: form.allowMultiVote,
            options: pollOptions,
            knownIds: oldOptions.flatMap((o) => o.id ?? []),
          };
        }

        if (form.pollEnabled && pollChanged) {
          // Poll drives scheduling, so clear any fixed date/time.
          body.date = null;
          body.startTime = null;
          body.endTime = null;
        } else if (!form.pollEnabled) {
          if (isModified('date')) body.date = form.date || null;
          if (isModified('startTime') || isModified('date')) body.startTime = form.date ? (form.startTime || null) : null;
          if (isModified('endTime') || isModified('date')) body.endTime = form.date ? (form.endTime || null) : null;
        }

        if (isModified('selectedFormats')) {
          body.formats = form.selectedFormats.length > 0 ? form.selectedFormats.join(",") : null;
        }

        if (isModified('ticketsOnSaleDate')) {
          body.ticketsOnSaleDate = form.ticketsOnSaleDate || null;
        }
        if (isModified('ticketsOnSaleTime') || isModified('ticketsOnSaleDate')) {
          // A time without a date means nothing, so it clears with the date.
          body.ticketsOnSaleTime = form.ticketsOnSaleDate
            ? form.ticketsOnSaleTime || null
            : null;
        }
        if (isModified('ticketsUrl')) {
          body.ticketsUrl = form.ticketsUrl.trim() || null;
        }

        if (
          isModified("postCreditStatus") ||
          isModified("midCreditCount") ||
          isModified("endCreditCount") ||
          isModified("postCreditNote")
        ) {
          body.postCreditStatus = form.postCreditStatus;
          body.midCreditCount = form.postCreditStatus === "yes" ? formCreditCount(form.midCreditCount) : null;
          body.endCreditCount = form.postCreditStatus === "yes" ? formCreditCount(form.endCreditCount) : null;
          body.postCreditNote = form.postCreditNote.trim() || null;
        }

        if (posterChanged) {
          body.posterUrl = posterUrl ?? null;
        }

        if (Object.keys(body).length > 0) {
          await sendJson(`/api/films/${isEditing}`, "PUT", body);
        }
      } else {
        // CREATE new film - Send all fields
        const body = {
          title: form.title,
          date: form.pollEnabled ? null : form.date || null,
          releaseDate: form.releaseDate || null,
          startTime: form.pollEnabled ? null : form.date ? (form.startTime || null) : null,
          endTime: form.pollEnabled ? null : form.date ? (form.endTime || null) : null,
          posterUrl: posterUrl ?? null,
          formats: form.selectedFormats.length > 0 ? form.selectedFormats.join(",") : null,
          ticketsOnSaleDate: form.ticketsOnSaleDate || null,
          ticketsOnSaleTime: form.ticketsOnSaleDate
            ? form.ticketsOnSaleTime || null
            : null,
          ticketsUrl: form.ticketsUrl.trim() || null,
          postCreditStatus: form.postCreditStatus,
          midCreditCount: form.postCreditStatus === "yes" ? formCreditCount(form.midCreditCount) : null,
          endCreditCount: form.postCreditStatus === "yes" ? formCreditCount(form.endCreditCount) : null,
          postCreditNote: form.postCreditNote.trim() || null,
          allowMultiVote: form.pollEnabled && form.allowMultiVote,
          pollOptions,
        };

        // The answer can get lost after the film was made. The same film sent again keeps its id, so it is made once.
        const unsent = JSON.stringify(body);
        if (attempt.current?.body !== unsent) attempt.current = { body: unsent, requestId: crypto.randomUUID() };
        await sendJson("/api/films", "POST", { ...body, requestId: attempt.current.requestId });
        attempt.current = null;
      }

      setSaved(`${isEditing ? "Saved" : "Added"}: ${form.title}`);
      router.refresh();
      resetForm();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete(id: number) {
    const film = films.find((f) => f.id === id);
    if (!confirm(`Delete "${film?.title}" for everyone? Its poll, comments and ratings go with it.`)) return;
    setError(null);
    try {
      await send(`/api/films/${id}`, { method: "DELETE" });
      router.refresh();
      setFilms((prev) => prev.filter((f) => f.id !== id));
      // The form would otherwise keep offering to save a film that is gone.
      if (isEditing === id) resetForm();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  function handleEdit(film: Film) {
    if (!mayDrop()) return;
    setError(null);
    setSaved(null);
    setIsEditing(film.id);
    const draftOptions: PollDraft[] = (film.pollOptions ?? []).map((o) => ({
      id: o.id,
      date: o.date,
      startTime: o.startTime || "",
      endTime: o.endTime || "",
    }));
    const newFormState: FormState = {
      title: film.title,
      date: film.date || "",
      releaseDate: film.releaseDate || "",
      startTime: film.startTime || "",
      endTime: film.endTime || "",
      posterFile: null,
      currentPosterUrl: film.posterUrl,
      selectedFormats: film.formats ? film.formats.split(",") : [],
      ticketsOnSaleDate: film.ticketsOnSaleDate || "",
      ticketsOnSaleTime: film.ticketsOnSaleTime || "",
      ticketsUrl: film.ticketsUrl || "",
      postCreditStatus: film.postCreditStatus === "yes" || film.postCreditStatus === "none" ? film.postCreditStatus : "unknown",
      midCreditCount: film.midCreditCount == null ? "" : String(film.midCreditCount),
      endCreditCount: film.endCreditCount == null ? "" : String(film.endCreditCount),
      postCreditNote: film.postCreditNote || "",
      pollEnabled: draftOptions.length > 0,
      allowMultiVote: film.allowMultiVote,
      pollOptions: draftOptions,
    };
    setForm(newFormState);
    setOriginalForm(newFormState);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function resetForm() {
    setIsEditing(null);
    setForm(initialFormState);
    setOriginalForm(initialFormState);
  }

  // Deep link from the admin overview: /my-films?edit=<id> opens that film in
  // the editor once, then drops the parameter again.
  const openedFromUrl = useRef(false);
  useEffect(() => {
    if (openedFromUrl.current) return;
    const requested = Number(new URLSearchParams(window.location.search).get("edit"));
    if (!requested) return;
    const film = films.find((f) => f.id === requested);
    if (!film) return;
    openedFromUrl.current = true;
    // Open the editor from ?edit= once. The setter lives in handleEdit.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    handleEdit(film);
    window.history.replaceState(null, "", "/my-films");
    // handleEdit is stable for the lifetime of this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [films]);

  return (
    <div className="page-frame space-y-12">
      <Notice onClose={() => setError(null)}>{error}</Notice>
      {/* --- FORM SECTION --- */}
      <section className="relative overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/40 p-6 backdrop-blur-sm transition-all hover:bg-zinc-900/60 sm:p-8">
        <div className="mb-8">
          <h2 className="text-xl font-bold text-zinc-100">
            {isEditing ? "Edit Film" : "Add New Film"}
          </h2>
          <p className="mt-1 text-sm text-zinc-400">
            {isEditing
              ? "Update the details for this screening."
              : "Plan a new screening for the group."}
          </p>
        </div>

        <form onSubmit={handleSubmit}>
          {/* Locked while saving: the form is emptied afterwards. */}
          <fieldset disabled={loading} className="min-w-0 space-y-6">
          <div className="space-y-2">
            <label className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-zinc-500">
              <span>Film Title <span className="text-red-400">*</span></span>
              {isEditing && isModified("title") && <span className="text-amber-500">Modified</span>}
            </label>
            <input
              required
              placeholder="e.g. Inception"
              className={getFieldClass("title", "w-full rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-3 text-zinc-100 placeholder-zinc-600 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 transition-all")}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </div>

          <div className="space-y-3">
            <label className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-zinc-500">
              <span>Experience / Formats</span>
              {isEditing && isModified("selectedFormats") && <span className="text-amber-500">Modified</span>}
            </label>
            <div className={classNames("flex flex-wrap gap-2 p-2 rounded-lg border border-transparent transition-all", isEditing && isModified("selectedFormats") ? "border-amber-500/30 bg-amber-500/5" : "")}>
              {FORMAT_OPTIONS.map((fmt) => {
                const isSelected = form.selectedFormats.includes(fmt);
                return (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => toggleFormat(fmt)}
                    className={classNames(
                      "rounded-full px-3 py-1.5 text-xs font-medium transition-all border",
                      isSelected
                        ? "border-blue-500 bg-blue-600 text-white shadow-lg shadow-blue-500/20"
                        : "border-zinc-700 bg-zinc-900 text-zinc-400 hover:border-zinc-500 hover:text-zinc-200"
                    )}
                  >
                    {fmt}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-zinc-200">Post-credit scenes</p>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Unknown until someone checks. None means there is no scene during or after the credits.
                </p>
              </div>
              {isEditing && (isModified("postCreditStatus") || isModified("midCreditCount") || isModified("endCreditCount") || isModified("postCreditNote")) && (
                <span className="text-xs text-amber-500">Modified</span>
              )}
            </div>
            <div className="mt-4 flex gap-2" role="group" aria-label="Post-credit scenes">
              {POST_CREDIT_CHOICES.map((choice) => (
                <button
                  key={choice.value}
                  type="button"
                  aria-pressed={form.postCreditStatus === choice.value}
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      postCreditStatus: choice.value,
                      ...(choice.value === "yes" ? {} : { midCreditCount: "", endCreditCount: "" }),
                    }))
                  }
                  className={classNames(
                    "flex-1 rounded-lg border px-3 py-2 text-sm font-semibold transition-all",
                    form.postCreditStatus === choice.value
                      ? "border-blue-500 bg-blue-600/15 text-blue-300"
                      : "border-zinc-700 bg-zinc-900 text-zinc-400 hover:border-zinc-500"
                  )}
                >
                  {choice.label}
                </button>
              ))}
            </div>
            {form.postCreditStatus === "yes" && (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    Mid-credit <span className="text-zinc-600">(optional)</span>
                  </span>
                  <input
                    inputMode="numeric"
                    value={form.midCreditCount}
                    onChange={(e) =>
                      setForm({ ...form, midCreditCount: e.target.value.replace(/\D/g, "").slice(0, 2) })
                    }
                    placeholder="0"
                    aria-label="Number of mid-credit scenes"
                    className={getFieldClass(
                      "midCreditCount",
                      "w-full rounded-lg border border-zinc-800 bg-black px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                    )}
                  />
                  <span className="mt-1 block text-[10px] text-zinc-500">During the credits</span>
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    End-credit <span className="text-zinc-600">(optional)</span>
                  </span>
                  <input
                    inputMode="numeric"
                    value={form.endCreditCount}
                    onChange={(e) =>
                      setForm({ ...form, endCreditCount: e.target.value.replace(/\D/g, "").slice(0, 2) })
                    }
                    placeholder="0"
                    aria-label="Number of end-credit scenes"
                    className={getFieldClass(
                      "endCreditCount",
                      "w-full rounded-lg border border-zinc-800 bg-black px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                    )}
                  />
                  <span className="mt-1 block text-[10px] text-zinc-500">After the credits</span>
                </label>
              </div>
            )}
            <label className="mt-4 block">
              <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-500">
                Note <span className="text-zinc-600">(optional)</span>
              </span>
              <textarea
                value={form.postCreditNote}
                maxLength={POST_CREDIT_NOTE_MAX}
                rows={2}
                onChange={(e) => setForm({ ...form, postCreditNote: e.target.value })}
                placeholder="e.g. short joke after the credits"
                className={getFieldClass(
                  "postCreditNote",
                  "w-full resize-y rounded-lg border border-zinc-800 bg-black px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                )}
              />
            </label>
          </div>

          <div className="grid gap-6 sm:grid-cols-2">
            {!form.pollEnabled && (
              <div className={isEditing && isModified("date") ? "rounded-lg p-1 ring-1 ring-amber-500/30 bg-amber-500/5" : ""}>
                <CustomDatePicker
                  label="Screening Date"
                  value={form.date}
                  onChange={(date) => setForm({ ...form, date })}
                  optional
                  description="When are we watching?"
                />
              </div>
            )}

            <div className={isEditing && isModified("releaseDate") ? "rounded-lg p-1 ring-1 ring-amber-500/30 bg-amber-500/5" : ""}>
              <CustomDatePicker
                label="Release Date"
                value={form.releaseDate}
                onChange={(date) => setForm({ ...form, releaseDate: date })}
                optional
                description="Original cinema release"
              />
            </div>
          </div>

          {/* --- TICKETS ON SALE --- */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-zinc-200">Tickets on sale</p>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Note when tickets are released so nobody misses the pre-sale.
                </p>
              </div>
              {form.ticketsOnSaleDate && (
                <button
                  type="button"
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      ticketsOnSaleDate: "",
                      ticketsOnSaleTime: "",
                    }))
                  }
                  className="flex-none rounded-md border border-zinc-700 px-2 py-1 text-[11px] text-zinc-400 transition-colors hover:border-zinc-500 hover:text-zinc-200"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div className={isEditing && isModified("ticketsOnSaleDate") ? "rounded-lg p-1 ring-1 ring-amber-500/30 bg-amber-500/5" : ""}>
                <CustomDatePicker
                  label="Sale Date"
                  value={form.ticketsOnSaleDate}
                  onChange={(date) => setForm({ ...form, ticketsOnSaleDate: date })}
                  optional
                  description="When can we book?"
                />
              </div>
              {form.ticketsOnSaleDate && (
                <div className={isEditing && isModified("ticketsOnSaleTime") ? "rounded-lg p-1 ring-1 ring-amber-500/30 bg-amber-500/5" : ""}>
                  <CustomTimePicker
                    label="Sale Time"
                    value={form.ticketsOnSaleTime}
                    onChange={(time) => setForm({ ...form, ticketsOnSaleTime: time })}
                  />
                </div>
              )}
            </div>

            <div className="mt-4">
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-500">
                Ticket link <span className="text-zinc-600">(optional)</span>
              </label>
              <input
                type="url"
                inputMode="url"
                value={form.ticketsUrl}
                onChange={(e) => setForm({ ...form, ticketsUrl: e.target.value })}
                placeholder="https://tickets.example.com/..."
                className={getFieldClass(
                  "ticketsUrl",
                  "w-full rounded-lg border border-zinc-800 bg-black px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                )}
              />
            </div>
          </div>

          {/* Time fields - ONLY show if a screening date is selected and no poll */}
          {!form.pollEnabled && form.date && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/50 p-4 transition-all animate-in fade-in slide-in-from-top-4">
              <h4 className="mb-3 text-xs font-semibold uppercase text-zinc-500">Screening Time</h4>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className={isEditing && isModified("startTime") ? "rounded-lg p-1 ring-1 ring-amber-500/30 bg-amber-500/5" : ""}>
                  <CustomTimePicker
                    label="Start Time"
                    value={form.startTime}
                    onChange={(time) => setForm({ ...form, startTime: time })}
                  />
                </div>
                <div className={isEditing && isModified("endTime") ? "rounded-lg p-1 ring-1 ring-amber-500/30 bg-amber-500/5" : ""}>
                  <CustomTimePicker
                    label="End Time"
                    value={form.endTime}
                    onChange={(time) => setForm({ ...form, endTime: time })}
                  />
                </div>
              </div>
            </div>
          )}

          {/* --- POLL SECTION --- */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-zinc-200">Let people vote on the time</p>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Add several date/time options. The most-voted one gets scheduled and synced to calendars.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={form.pollEnabled}
                onClick={() => setForm((prev) => ({
                  ...prev,
                  pollEnabled: !prev.pollEnabled,
                  pollOptions: !prev.pollEnabled && prev.pollOptions.length === 0
                    ? [{ date: "", startTime: "", endTime: "" }]
                    : prev.pollOptions,
                }))}
                className={classNames(
                  "relative inline-flex h-6 w-11 flex-none items-center rounded-full transition-colors",
                  form.pollEnabled ? "bg-blue-600" : "bg-zinc-700"
                )}
              >
                <span
                  className={classNames(
                    "inline-block h-4 w-4 transform rounded-full bg-white transition-transform",
                    form.pollEnabled ? "translate-x-6" : "translate-x-1"
                  )}
                />
              </button>
            </div>

            {form.pollEnabled && (
              <div className="mt-4 space-y-4 animate-in fade-in slide-in-from-top-2">
                {/* Single vs multiple choice */}
                <div className="flex gap-2">
                  {[
                    { value: false, label: "Pick one", hint: "Single choice" },
                    { value: true, label: "Pick any", hint: "Multiple choice" },
                  ].map((opt) => (
                    <button
                      key={String(opt.value)}
                      type="button"
                      onClick={() => setForm({ ...form, allowMultiVote: opt.value })}
                      className={classNames(
                        "flex-1 rounded-lg border px-3 py-2 text-center transition-all",
                        form.allowMultiVote === opt.value
                          ? "border-blue-500 bg-blue-600/15 text-blue-300"
                          : "border-zinc-700 bg-zinc-900 text-zinc-400 hover:border-zinc-500"
                      )}
                    >
                      <span className="block text-sm font-semibold">{opt.label}</span>
                      <span className="block text-[10px] uppercase tracking-wider opacity-70">{opt.hint}</span>
                    </button>
                  ))}
                </div>

                {/* Option rows */}
                <div className="space-y-3">
                  {form.pollOptions.map((option, i) => (
                    <div key={i} className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                          Option {i + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => removePollOption(i)}
                          className="rounded-md px-2 py-0.5 text-xs text-red-400 hover:bg-red-500/10 hover:text-red-300"
                        >
                          Remove
                        </button>
                      </div>
                      <div className="space-y-3">
                        <CustomDatePicker
                          label="Date"
                          value={option.date}
                          onChange={(date) => updatePollOption(i, { date })}
                        />
                        <div className="grid gap-4 sm:grid-cols-2">
                          <CustomTimePicker
                            label="Start Time"
                            value={option.startTime}
                            onChange={(time) => updatePollOption(i, { startTime: time })}
                          />
                          <CustomTimePicker
                            label="End Time"
                            value={option.endTime}
                            onChange={(time) => updatePollOption(i, { endTime: time })}
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={addPollOption}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-zinc-700 bg-zinc-900/40 px-4 py-2.5 text-sm font-semibold text-zinc-400 transition-all hover:border-zinc-500 hover:text-zinc-200"
                >
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                  </svg>
                  Add another time option
                </button>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <label className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-zinc-500">
              <span>Poster Image</span>
              {isEditing && (isModified("posterFile") || isModified("currentPosterUrl")) && <span className="text-amber-500">Modified</span>}
            </label>

            {/* Current Poster Preview */}
            {form.currentPosterUrl && !form.posterFile && (
              <div className="mb-3 flex items-center gap-4 rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                <img
                  src={form.currentPosterUrl}
                  alt="Current poster"
                  className="h-16 w-12 rounded object-cover shadow-sm"
                  referrerPolicy="no-referrer"
                />
                <div className="text-sm text-zinc-400">Current poster</div>
                <button
                  type="button"
                  onClick={() => setForm({ ...form, currentPosterUrl: null })}
                  className="ml-auto rounded-md px-2 py-1 text-xs text-red-400 hover:bg-red-500/10 hover:text-red-300 transition-colors"
                >
                  Remove
                </button>
              </div>
            )}

            <label className={classNames(
              "group flex cursor-pointer flex-col items-center gap-3 rounded-xl border border-dashed transition-all",
              isEditing && (isModified("posterFile") || (!form.currentPosterUrl && originalForm.currentPosterUrl))
                ? "border-amber-500/50 bg-amber-500/5"
                : "border-zinc-700 bg-zinc-950/50 hover:border-zinc-500 hover:bg-zinc-900",
              "py-10"
            )}>
              <div className={classNames("rounded-full p-3 transition-colors",
                isEditing && isModified("posterFile") ? "bg-amber-500/20 text-amber-500" : "bg-zinc-900 text-zinc-500 group-hover:text-zinc-300"
              )}>
                <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
              </div>
              <span className={classNames("text-sm group-hover:text-zinc-200", isEditing && isModified("posterFile") ? "text-amber-500" : "text-zinc-400")}>
                {form.posterFile
                  ? form.posterFile.name
                  : "Click to upload poster image"}
              </span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                className="hidden"
                // Emptied first: choosing the same file again after Cancel is otherwise no change.
                onClick={(e) => {
                  e.currentTarget.value = "";
                }}
                onChange={(e) => {
                  const posterFile = e.target.files?.[0];
                  if (posterFile) setForm({ ...form, posterFile });
                }}
              />
            </label>
            {form.posterFile && (
              <button
                type="button"
                onClick={() => setForm({ ...form, posterFile: null })}
                className="min-h-11 text-xs text-zinc-500 underline underline-offset-4 hover:text-zinc-200"
              >
                Remove the chosen file
              </button>
            )}
          </div>

          <div className="flex gap-3 pt-2">
            {isEditing && (
              <button
                type="button"
                onClick={() => mayDrop() && resetForm()}
                className="flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm font-semibold text-zinc-300 hover:bg-zinc-800 hover:text-white transition-all shadow-sm"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={loading}
              className="flex-1 rounded-lg bg-blue-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-blue-500/20 hover:bg-blue-500 hover:shadow-blue-500/40 disabled:opacity-50 transition-all"
            >
              {loading
                ? isEditing
                  ? "Saving..."
                  : "Adding..."
                : isEditing
                  ? "Save Changes"
                  : "Add Film"}
            </button>
          </div>
          <p role="status" className="text-sm text-lime-200">{saved}</p>
          </fieldset>
        </form>
      </section>

      {/* ... */}

      {/* --- MANAGED FILMS LIST --- */}
      <section className="space-y-6">
        <h3 className="text-lg font-bold text-zinc-100">Managed by You</h3>

        {myManagedFilms.length === 0 && pastManagedFilms.length === 0 ? (
          <p className="text-center text-sm text-zinc-500 py-8 italic">You haven&apos;t added any films yet.</p>
        ) : (
          <div className="space-y-4">
            {myManagedFilms.map((film) => (
              <FilmRow
                key={film.id}
                film={film}
                onEdit={handleEdit}
                onDelete={handleDelete}
                ownedByOther={film.createdBy !== initial.currentUserId}
              />
            ))}

            {/* PAST MANAGED FILMS */}
            {pastManagedFilms.length > 0 && (
              <div className="pt-2">
                <button
                  onClick={() => setShowPastManaged(!showPastManaged)}
                  className="flex w-full items-center justify-between rounded-xl border border-zinc-800 bg-zinc-900/30 px-4 py-3 text-left transition-all hover:bg-zinc-900/50"
                >
                  <div className="flex items-center gap-3">
                    <div className={`flex h-8 w-8 items-center justify-center rounded-full border border-zinc-700 bg-zinc-800 text-zinc-400 transition-transform ${showPastManaged ? "rotate-90" : ""}`}>
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-zinc-200">Past Films</h4>
                      <p className="text-xs text-zinc-500">{pastManagedFilms.length} {pastManagedFilms.length === 1 ? "film" : "films"} already shown or released</p>
                    </div>
                  </div>
                </button>

                {showPastManaged && (
                  <div className="mt-4 space-y-3 animate-in slide-in-from-top-4 fade-in duration-300">
                    {pastManagedFilms.map((film) => (
                      <FilmRow
                        key={film.id}
                        film={film}
                        onEdit={handleEdit}
                        onDelete={handleDelete}
                        ownedByOther={film.createdBy !== initial.currentUserId}
                        isPast
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
