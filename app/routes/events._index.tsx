import { Form, Link, useLoaderData, useActionData } from "react-router";
import { useState, useEffect } from "react";
import type { Route } from "./+types/events._index";
import { requireVerifiedUser, isAdmin } from "~/lib/auth.server";
import { getDb, ensureSaturdayEvents, isEventEnded, isEventStarted, isUserBlocked, type Event } from "~/lib/db.server";
import { DEFAULT_PROFILE_EMOJI } from "~/lib/emoji";
import { blockedMessage } from "~/lib/blocks";
import { SessionImage } from "~/components/SessionImage";
import { imageUrl, parseCrop, formatEntryFee } from "~/lib/eventExtras";
import { CroppedImage, FEATURE_FRAME_MIN_HEIGHT } from "~/components/CroppedImage";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Events – Terrible Football Liverpool" }];
}

const LOCATION = "Wavertree Botanic Gardens, Edge Lane, Innovation Boulevard, Liverpool";
const TIME = "10:30am";

type EventWithSignups = Event & { signup_count: number };

/** Group events by month (YYYY-MM), keeping the input order of events and months. */
function groupByMonth(events: EventWithSignups[]) {
  const byMonth = new Map<string, EventWithSignups[]>();
  for (const e of events) {
    const monthKey = e.event_date.slice(0, 7);
    if (!byMonth.has(monthKey)) byMonth.set(monthKey, []);
    byMonth.get(monthKey)!.push(e);
  }
  return [...byMonth.entries()].map(([monthKey, monthEvents]) => ({
    monthKey,
    monthLabel: new Date(monthKey + "-01T12:00:00").toLocaleDateString("en-GB", { month: "long", year: "numeric" }),
    events: monthEvents,
  }));
}

export async function loader({ request }: { request: Request }) {
  const user = await requireVerifiedUser(request);
  const db = getDb();
  ensureSaturdayEvents(db, 12);
  const rows = db.prepare(
    `SELECT e.id, e.event_date, e.created_at, e.title, e.description, e.location, e.time, e.custom, e.cancelled, e.featured, e.feature_image_id, e.feature_image_crop, e.entry_fee_pence,
       COUNT(s.id) + COALESCE(SUM(s.guest_count), 0) as signup_count
     FROM events e
     LEFT JOIN event_signups s ON s.event_id = e.id
     WHERE (strftime('%w', e.event_date) IN ('6', '3') OR e.custom = 1)
     GROUP BY e.id
     ORDER BY e.event_date ASC`
  ).all() as (Event & { signup_count: number | string })[];
  const allEvents: EventWithSignups[] = rows.map((r) => ({
    ...r,
    signup_count: Number(r.signup_count),
  }));
  const events = allEvents.filter((e) => !isEventEnded(e));
  // Pinned "signature" events: upcoming, not cancelled, soonest first.
  const featuredEvents = events.filter((e) => e.featured && !e.cancelled);
  // Archive: ended events, most recent first.
  const pastEvents = allEvents.filter((e) => isEventEnded(e)).reverse();

  const months = groupByMonth(events);
  const archiveMonths = groupByMonth(pastEvents);

  const userSignedUpEventIds = db
    .prepare("SELECT event_id FROM event_signups WHERE user_id = ?")
    .all(user.id) as { event_id: number }[];
  const userSignedUpSet = new Set(userSignedUpEventIds.map((r) => r.event_id));

  const signupRows = db
    .prepare(
      `SELECT s.event_id, u.profile_emoji FROM event_signups s
       JOIN users u ON u.id = s.user_id
       ORDER BY s.event_id, s.created_at ASC`
    )
    .all() as { event_id: number; profile_emoji: string | null }[];
  const signupEmojiPreview: Record<number, { emojis: string[]; userCount: number }> = {};
  for (const row of signupRows) {
    if (!signupEmojiPreview[row.event_id]) {
      signupEmojiPreview[row.event_id] = { emojis: [], userCount: 0 };
    }
    signupEmojiPreview[row.event_id].userCount++;
    if (signupEmojiPreview[row.event_id].emojis.length < 3) {
      signupEmojiPreview[row.event_id].emojis.push(row.profile_emoji || DEFAULT_PROFILE_EMOJI);
    }
  }

  return {
    months,
    featuredEvents,
    archiveMonths,
    archiveCount: pastEvents.length,
    location: LOCATION,
    time: TIME,
    userSignedUpEventIds: [...userSignedUpSet],
    signupEmojiPreview,
    blockedUntil: isUserBlocked(user) ? user.blocked_until! : null,
    blockedReason: user.blocked_reason ?? null,
    isAdmin: isAdmin(user),
  };
}

export async function action({ request }: { request: Request }) {
  if (request.method !== "POST") return null;
  const user = await requireVerifiedUser(request);
  const formData = await request.formData();
  const intent = formData.get("intent");
  const db = getDb();

  if (intent === "bulk_unsignup") {
    const rawIds = formData.getAll("eventId");
    const eventIds = rawIds
      .map((id) => parseInt(String(id), 10))
      .filter((n) => !Number.isNaN(n));
    let removed = 0;
    for (const eventId of eventIds) {
      const r = db
        .prepare(
          // Never drop sign-ups to cancelled events: they keep the cancellation notification visible.
          "DELETE FROM event_signups WHERE event_id = ? AND user_id = ? AND event_id NOT IN (SELECT id FROM events WHERE cancelled = 1)"
        )
        .run(eventId, user.id);
      if (r.changes > 0) removed++;
    }
    return { bulkUnsignup: true, removed };
  }

  if (intent === "bulk_save") {
    const signupRaw = formData.get("signupEventIds");
    const unsignupRaw = formData.get("unsignupEventIds");
    const blocked = isUserBlocked(user);
    const signupIds = blocked
      ? []
      : typeof signupRaw === "string" && signupRaw.trim()
        ? signupRaw.split(",").map((id) => parseInt(id.trim(), 10)).filter((n) => !Number.isNaN(n))
        : [];
    const unsignupIds =
      typeof unsignupRaw === "string" && unsignupRaw.trim()
        ? unsignupRaw.split(",").map((id) => parseInt(id.trim(), 10)).filter((n) => !Number.isNaN(n))
        : [];
    let signedUp = 0;
    for (const eventId of signupIds) {
      const event = db.prepare("SELECT id, event_date, time, cancelled FROM events WHERE id = ?").get(eventId) as
        | { id: number; event_date: string; time: string | null; cancelled: number }
        | undefined;
      if (!event || event.cancelled || isEventStarted(event)) continue;
      const existing = db.prepare("SELECT 1 FROM event_signups WHERE event_id = ? AND user_id = ?").get(eventId, user.id);
      if (existing) continue;
      try {
        db.prepare("INSERT INTO event_signups (event_id, user_id, guest_count) VALUES (?, ?, 0)").run(eventId, user.id);
        signedUp++;
      } catch {
        // ignore duplicate
      }
    }
    let removed = 0;
    for (const eventId of unsignupIds) {
      const r = db
        .prepare(
          // Never drop sign-ups to cancelled events: they keep the cancellation notification visible.
          "DELETE FROM event_signups WHERE event_id = ? AND user_id = ? AND event_id NOT IN (SELECT id FROM events WHERE cancelled = 1)"
        )
        .run(eventId, user.id);
      if (r.changes > 0) removed++;
    }
    return {
      bulkSave: true,
      signedUp,
      removed,
      ...(blocked && { error: blockedMessage(user.blocked_until!, user.blocked_reason) }),
    };
  }

  if (intent !== "bulk_signup") return null;
  if (isUserBlocked(user)) {
    return { error: blockedMessage(user.blocked_until!, user.blocked_reason) };
  }
  const rawIds = formData.getAll("eventId");
  const eventIds = rawIds
    .map((id) => parseInt(String(id), 10))
    .filter((n) => !Number.isNaN(n));
  let signedUp = 0;
  for (const eventId of eventIds) {
    const event = db.prepare("SELECT id, event_date, time, cancelled FROM events WHERE id = ?").get(eventId) as
      | { id: number; event_date: string; time: string | null; cancelled: number }
      | undefined;
    if (!event || event.cancelled || isEventStarted(event)) continue;
    const existing = db.prepare("SELECT 1 FROM event_signups WHERE event_id = ? AND user_id = ?").get(eventId, user.id);
    if (existing) continue;
    try {
      db.prepare("INSERT INTO event_signups (event_id, user_id, guest_count) VALUES (?, ?, 0)").run(eventId, user.id);
      signedUp++;
    } catch {
      // ignore duplicate
    }
  }
  return { bulkSignup: true, signedUp };
}

function formatDate(isoDate: string) {
  const d = new Date(isoDate + "T12:00:00");
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

function formatBlockedDate(unixSeconds: number) {
  return new Date(unixSeconds * 1000).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

/** "Free" or the fee, as a small pill on event cards. */
function EntryFeeBadge({ pence }: { pence: number | null | undefined }) {
  const free = !pence || pence <= 0;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[12px] font-semibold ${
        free
          ? "bg-green-500/15 text-green-700 dark:text-green-300"
          : "bg-[#f56772]/15 text-[#d94452] dark:text-[#ff8a93]"
      }`}
    >
      {free ? "Free" : `${formatEntryFee(pence)} entry`}
    </span>
  );
}

export default function EventsIndex() {
  const { months, featuredEvents, archiveMonths, archiveCount, location, time, userSignedUpEventIds, signupEmojiPreview, blockedUntil, blockedReason, isAdmin } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [showBulkSuccessToast, setShowBulkSuccessToast] = useState(false);
  const [blockedToast, setBlockedToast] = useState<string | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const userSignedUpSet = new Set(userSignedUpEventIds ?? []);
  // Outside bulk mode, featured events live in the hero instead of the grid.
  const featuredIds = new Set(featuredEvents.map((e) => e.id));
  const gridMonths = bulkMode
    ? months
    : months
        .map((m) => ({ ...m, events: m.events.filter((e) => !featuredIds.has(e.id)) }))
        .filter((m) => m.events.length > 0);
  const idsToUnsignup = (userSignedUpEventIds ?? []).filter((id) => !selectedIds.has(id));

  useEffect(() => {
    const errorMessage = actionData && "error" in actionData ? actionData.error : null;
    const bulkSuccess =
      actionData && ("bulkSignup" in actionData || "bulkUnsignup" in actionData || "bulkSave" in actionData);
    if (errorMessage || bulkSuccess) {
      setBulkMode(false);
      setSelectedIds(new Set());
    }
    if (errorMessage) {
      setBlockedToast(errorMessage);
      const t = setTimeout(() => setBlockedToast(null), 6000);
      return () => clearTimeout(t);
    }
    if (bulkSuccess) {
      setShowBulkSuccessToast(true);
      const t = setTimeout(() => setShowBulkSuccessToast(false), 3000);
      return () => clearTimeout(t);
    }
  }, [actionData]);

  function toggleSelect(eventId: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(eventId)) next.delete(eventId);
      else next.add(eventId);
      return next;
    });
  }

  const cardContent = (event: EventWithSignups, past = false) => {
    const cancelled = !!event.cancelled;
    return (
    <>
      <div className="w-full aspect-[21/9] shrink-0 rounded-t-2xl overflow-hidden bg-neutral-200/80 dark:bg-neutral-700/60 flex items-center justify-center relative">
        {bulkMode && !cancelled && (
          <div
            className="absolute top-2 left-2 z-10 flex items-center gap-2 rounded-full bg-white px-2.5 py-1.5 shadow-sm"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              type="checkbox"
              checked={selectedIds.has(event.id)}
              onChange={() => toggleSelect(event.id)}
              className="rounded border-neutral-300 text-[#f56772] focus:ring-[#f56772]"
              aria-label={`Select ${formatDate(event.event_date)}`}
            />
            <span className="text-[13px] font-medium text-neutral-700">Sign up</span>
          </div>
        )}
        {!bulkMode && !cancelled && userSignedUpSet.has(event.id) && (
          <span className="absolute top-2 left-2 z-10 inline-flex items-center rounded-full bg-green-500/90 px-2.5 py-0.5 text-[12px] font-medium text-white shadow-sm">
            {past ? "Signed up" : "Attending"}
          </span>
        )}
        {cancelled ? (
          <span className="absolute top-2 right-2 z-10 inline-flex items-center rounded-full bg-red-600/90 px-2.5 py-0.5 text-[12px] font-medium text-white shadow-sm">
            Cancelled
          </span>
        ) : past ? (
          <span className="absolute top-2 right-2 z-10 inline-flex items-center rounded-full bg-neutral-800/80 dark:bg-neutral-900/80 px-2.5 py-0.5 text-[12px] font-medium text-white shadow-sm">
            Ended
          </span>
        ) : null}
        {event.feature_image_id ? (
          <CroppedImage
            src={imageUrl(event.feature_image_id)}
            crop={parseCrop(event.feature_image_crop)}
            loading="lazy"
            className={cancelled ? "opacity-40 grayscale" : ""}
          />
        ) : !event.custom && (
          <SessionImage
            seed={event.id}
            className={`h-full w-full text-neutral-500 dark:text-neutral-400 ${cancelled ? "opacity-40 grayscale" : ""}`}
          />
        )}
      </div>
      {/* flex-1 + mt-auto on the sign-ups row keep that row aligned along the
          bottom of every card in a grid row, whatever the title/location length. */}
      <div className="p-4 flex flex-1 flex-col gap-1">
        <span className="text-[17px] font-semibold text-neutral-900 dark:text-white line-clamp-2">
          {event.title?.trim() || "Terrible Football Liverpool"}
        </span>
        <span className="text-[15px] text-neutral-600 dark:text-neutral-300">
          {formatDate(event.event_date)} at {event.time?.trim() || time}
        </span>
        <span>
          <EntryFeeBadge pence={event.entry_fee_pence} />
        </span>
        <span
          className="text-[13px] text-neutral-500 dark:text-neutral-400 line-clamp-2"
          title={event.location?.trim() || location}
        >
          {event.location?.trim() || location}
        </span>
        <span className="text-[13px] text-neutral-500 dark:text-neutral-400 mt-auto pt-1.5 flex items-center justify-end gap-2 flex-wrap">
          <span>
            {event.signup_count === 0
              ? past ? "No one signed up" : "No one signed up yet"
              : `${event.signup_count} registered`}
          </span>
          {signupEmojiPreview?.[event.id]?.emojis?.length ? (
            <span className="flex items-center -space-x-1.5 shrink-0">
              {signupEmojiPreview[event.id].emojis.map((emoji, i) => (
                <span
                  key={i}
                  className="inline-grid shrink-0 place-items-center rounded-full bg-white dark:bg-neutral-700 border-2 border-white dark:border-neutral-900 text-[10px] ring-1 ring-neutral-200/80 dark:ring-neutral-600/80 overflow-hidden leading-none"
                  style={{ width: 20, height: 20, minWidth: 20, minHeight: 20, padding: 0, boxSizing: "border-box" }}
                >
                  {emoji}
                </span>
              ))}
              {signupEmojiPreview[event.id].userCount > 3 && (
                <span
                  className="inline-grid shrink-0 place-items-center rounded-full border-2 border-neutral-200 dark:border-neutral-600 text-[10px] font-semibold tabular-nums leading-none text-neutral-700 dark:text-neutral-200 ring-1 ring-neutral-200/80 dark:ring-neutral-600/80 overflow-hidden bg-neutral-200 dark:bg-neutral-600"
                  style={{ width: 20, height: 20, minWidth: 20, minHeight: 20, padding: 0, boxSizing: 'border-box' }}
                >
                  +{signupEmojiPreview[event.id].userCount - 3}
                </span>
              )}
            </span>
          ) : null}
        </span>
      </div>
    </>
    );
  };

  const renderMonths = (list: typeof months, past = false) => (
    <div className="space-y-8">
      {list.map(({ monthKey, monthLabel, events }) => (
        <section key={monthKey}>
          <h2 className="text-[17px] font-semibold text-neutral-700 dark:text-neutral-300 mb-3">
            {monthLabel}
          </h2>
          <ul className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            {events.map((event) => (
              <li key={event.id}>
                {bulkMode && event.cancelled ? (
                  <div
                    aria-disabled="true"
                    className="flex flex-col h-full rounded-2xl border overflow-hidden opacity-60 cursor-not-allowed bg-white dark:bg-neutral-800/80 border-neutral-200/80 dark:border-neutral-700/60"
                  >
                    {cardContent(event, past)}
                  </div>
                ) : bulkMode ? (
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => toggleSelect(event.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleSelect(event.id);
                      }
                    }}
                    className={`flex flex-col h-full rounded-2xl border overflow-hidden cursor-pointer transition-colors hover:bg-neutral-50 dark:hover:bg-neutral-700/80 focus:outline-none focus:ring-2 focus:ring-[#f56772] focus:ring-offset-2 dark:focus:ring-offset-neutral-900 ${
                      selectedIds.has(event.id)
                        ? "bg-[#f56772]/10 dark:bg-[#f56772]/15 border-[#f56772]/40 dark:border-[#f56772]/30"
                        : "bg-white dark:bg-neutral-800/80 border-neutral-200/80 dark:border-neutral-700/60"
                    }`}
                  >
                    {cardContent(event)}
                  </div>
                ) : (
                  <Link
                    to={`/events/${event.id}`}
                    className="flex flex-col h-full rounded-2xl bg-white dark:bg-neutral-800/80 border border-neutral-200/80 dark:border-neutral-700/60 overflow-hidden active:bg-neutral-50 dark:active:bg-neutral-700/80 transition-colors"
                  >
                    {cardContent(event, past)}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );

  return (
    <main className={`min-h-screen bg-[#f5f5f7] dark:bg-[#1c1c1e] p-6 ${bulkMode ? "pb-28" : "pb-12"}`}>
      {showBulkSuccessToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 rounded-xl bg-neutral-800 dark:bg-neutral-700 text-white pl-5 pr-2 py-3 text-[15px] font-medium shadow-lg border border-neutral-700/80"
        >
          <span>Successfully saved</span>
          <button
            type="button"
            onClick={() => setShowBulkSuccessToast(false)}
            className="rounded-lg p-1.5 hover:bg-white/10 active:bg-white/20 transition-colors"
            aria-label="Dismiss"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
      {blockedToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 rounded-xl bg-amber-600 dark:bg-amber-600 text-white pl-5 pr-2 py-3 text-[15px] font-medium shadow-lg border border-amber-500/80 max-w-[calc(100vw-2rem)]"
        >
          <span>{blockedToast}</span>
          <button
            type="button"
            onClick={() => setBlockedToast(null)}
            className="rounded-lg p-1.5 hover:bg-white/10 active:bg-white/20 transition-colors shrink-0"
            aria-label="Dismiss"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
      <div className="max-w-2xl lg:max-w-5xl mx-auto">
        {blockedUntil && (
          <div className="rounded-2xl bg-amber-500/10 dark:bg-amber-500/15 text-amber-700 dark:text-amber-400 px-4 py-3 mb-4 text-[15px]">
            {blockedMessage(blockedUntil, blockedReason)}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <h1 className="text-[28px] font-semibold text-neutral-900 dark:text-white">
            Events
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && (
              <Link
                to="/events/create"
                className="rounded-xl border border-neutral-300 dark:border-neutral-600 px-4 py-2.5 text-[15px] font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700/50 transition-colors"
              >
                Create event
              </Link>
            )}
            <button
              type="button"
              onClick={() => {
                if (bulkMode) {
                  setSelectedIds(new Set());
                } else {
                  setSelectedIds(new Set(userSignedUpEventIds ?? []));
                }
                setBulkMode((b) => !b);
              }}
              className="rounded-xl border border-neutral-300 dark:border-neutral-600 px-4 py-2.5 text-[15px] font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700/50 transition-colors"
            >
              {bulkMode ? "Cancel bulk sign up" : "Bulk sign up"}
            </button>
          </div>
        </div>
        <p className="text-[15px] text-neutral-500 dark:text-neutral-400 mb-4">
          Pick an event to sign up. New events are created automatically every Saturday and Wednesday.
        </p>
        {actionData?.bulkUnsignup && (
          <p className="rounded-2xl bg-neutral-200/80 dark:bg-neutral-700/50 text-neutral-800 dark:text-neutral-200 px-4 py-3 mb-4 text-[15px]">
            Removed from {actionData.removed} {actionData.removed === 1 ? "event" : "events"}.
          </p>
        )}
        {!bulkMode &&
          featuredEvents.map((event) => {
            const going = userSignedUpSet.has(event.id);
            const preview = signupEmojiPreview?.[event.id];
            return (
              // Wrapper so the glow can spill outside the card, which clips its own contents.
              <div key={event.id} className="featured-glow relative mb-8">
                <div aria-hidden="true" className="featured-glow-ring" />
              <Link
                to={`/events/${event.id}`}
                // isolate + explicit z-indexes: photo, then tint, then glow, then text.
                className={`group relative z-[1] isolate flex flex-col justify-end overflow-hidden rounded-3xl bg-gradient-to-br from-[#f56772] via-[#f0718f] to-[#8b5cf6] text-white shadow-lg shadow-[#f56772]/20 dark:shadow-none transition-transform active:scale-[0.99] ${
                  event.feature_image_id ? FEATURE_FRAME_MIN_HEIGHT : ""
                }`}
              >
                {event.feature_image_id && (
                  <>
                    <div className="absolute inset-0 z-0 bg-neutral-900">
                      <CroppedImage
                        src={imageUrl(event.feature_image_id)}
                        crop={parseCrop(event.feature_image_crop)}
                        className="transition-transform duration-700 group-hover:scale-105"
                      />
                    </div>
                    {/* Keeps the text readable over any photo while tinting it with the brand colours. */}
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 z-[1] bg-gradient-to-t from-black/80 via-black/35 to-[#f56772]/25"
                    />
                  </>
                )}
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute z-[2] -top-16 -right-10 h-56 w-56 rounded-full blur-3xl ${
                    event.feature_image_id ? "bg-white/10" : "bg-white/20"
                  }`}
                  style={{ animation: "float-slow 14s ease-in-out infinite" }}
                />
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute z-[2] -bottom-20 -left-10 h-56 w-56 rounded-full blur-3xl ${
                    event.feature_image_id ? "bg-[#f56772]/25" : "bg-amber-300/30"
                  }`}
                  style={{ animation: "float-slow-alt 18s ease-in-out infinite" }}
                />
                <div className="relative z-10 p-6 md:p-8 flex flex-col md:flex-row md:items-end md:justify-between gap-6">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-3">
                      <span className="inline-flex items-center gap-1 rounded-full bg-white/20 backdrop-blur-sm px-3 py-1 text-[12px] font-semibold uppercase tracking-wide">
                        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <path d="M12 2l2.9 6.6 7.1.6-5.4 4.7 1.6 7.1L12 17.3 5.8 21l1.6-7.1L2 9.2l7.1-.6z" />
                        </svg>
                        Featured event
                      </span>
                      {going && (
                        <span className="inline-flex items-center rounded-full bg-white text-[#e0475a] px-3 py-1 text-[12px] font-semibold">
                          You&apos;re going
                        </span>
                      )}
                    </div>
                    <h2 className="text-[26px] md:text-[32px] font-bold leading-tight break-words">
                      {event.title?.trim() || "Terrible Football Liverpool"}
                    </h2>
                    {event.description?.trim() && (
                      <p className="mt-2 text-[16px] text-white/90 max-w-xl">{event.description}</p>
                    )}
                    <div className="mt-4 flex flex-col gap-1 text-[15px] text-white/90">
                      <span className="flex flex-wrap items-center gap-2">
                        {formatDate(event.event_date)} at {event.time?.trim() || time}
                        <span className="inline-flex items-center rounded-full bg-white/20 backdrop-blur-sm px-2.5 py-0.5 text-[13px] font-semibold text-white">
                          {formatEntryFee(event.entry_fee_pence)}
                        </span>
                      </span>
                      <span className="text-white/75">{event.location?.trim() || location}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-4 md:flex-col md:items-end shrink-0">
                    <div className="flex items-center gap-2 text-[14px] text-white/90">
                      {preview?.emojis?.length ? (
                        <span className="flex items-center -space-x-1.5">
                          {preview.emojis.map((emoji, i) => (
                            <span
                              key={i}
                              className="inline-grid place-items-center rounded-full bg-white border-2 border-white/60 text-[12px] leading-none"
                              style={{ width: 24, height: 24 }}
                            >
                              {emoji}
                            </span>
                          ))}
                        </span>
                      ) : null}
                      <span>
                        {event.signup_count === 0 ? "Be the first to sign up" : `${event.signup_count} going`}
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-xl bg-white px-5 py-2.5 text-[15px] font-semibold text-[#e0475a] shadow-sm group-hover:bg-white/90 transition-colors">
                      {going ? "View event" : "Sign up"}
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                      </svg>
                    </span>
                  </div>
                </div>
              </Link>
              </div>
            );
          })}
        {renderMonths(gridMonths)}

        {!bulkMode && archiveCount > 0 && (
          <section className="mt-10">
            <button
              type="button"
              onClick={() => setShowArchive((v) => !v)}
              aria-expanded={showArchive}
              aria-controls="past-events"
              className="group flex w-full items-center gap-4 text-[15px] font-medium text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors"
            >
              <span className="h-px flex-1 bg-neutral-300 dark:bg-neutral-700" aria-hidden="true" />
              <span className="flex items-center gap-1.5">
                Past events {archiveCount}
                <svg
                  className={`w-4 h-4 transition-transform ${showArchive ? "rotate-180" : ""}`}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                  aria-hidden="true"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </span>
              <span className="h-px flex-1 bg-neutral-300 dark:bg-neutral-700" aria-hidden="true" />
            </button>
            {showArchive && (
              <div id="past-events" className="mt-6">
                {renderMonths(archiveMonths, true)}
              </div>
            )}
          </section>
        )}
      </div>

      {bulkMode && (
        <footer className="fixed bottom-0 left-0 right-0 z-10 border-t border-neutral-200/80 dark:border-neutral-700/60 bg-white dark:bg-neutral-800/95 backdrop-blur-sm">
          <div className="max-w-2xl lg:max-w-5xl mx-auto px-6 py-4 flex flex-wrap items-center justify-end gap-4">
            <span className="text-[15px] text-neutral-700 dark:text-neutral-300">
              Sign up to {selectedIds.size} event{selectedIds.size !== 1 ? "s" : ""}
              {idsToUnsignup.length > 0 && ` · Remove from ${idsToUnsignup.length}`}
            </span>
            <Form method="post" className="flex items-center gap-2">
              <input type="hidden" name="intent" value="bulk_save" />
              <input type="hidden" name="signupEventIds" value={[...selectedIds].join(",")} />
              <input type="hidden" name="unsignupEventIds" value={idsToUnsignup.join(",")} />
              <button
                type="submit"
                className="rounded-xl bg-[#f56772] px-5 py-2.5 text-[15px] font-medium text-white hover:opacity-90 active:opacity-80 transition-opacity"
              >
                Save
              </button>
            </Form>
          </div>
        </footer>
      )}
    </main>
  );
}
