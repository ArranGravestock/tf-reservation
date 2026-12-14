import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import { DEFAULT_PROFILE_EMOJI } from "~/lib/emoji";

export type CheckinRow = {
  userId: number;
  username: string;
  first_name: string | null;
  last_name: string | null;
  profile_emoji: string | null;
  status: "checked_in" | "pending" | "rejected" | "missed" | null;
  method: "location" | "host" | null;
  distance: number | null;
};

export type CheckinView = {
  startedAt: number | null;
  /** Unix seconds; null until check-in has started. */
  deadline: number | null;
  /** The deadline has passed and missed check-ins have been blocked. */
  processed: boolean;
  radius: number;
  signedUp: boolean;
  myStatus: string | null;
  canManage: boolean;
  canStart: boolean;
  startBlockedReason: string | null;
  canCancel: boolean;
  /** Everyone signed up, for hosts/admins only. */
  rows: CheckinRow[];
};

type ActionResult = {
  checkinError?: string;
  checkedIn?: boolean;
  checkinRequested?: boolean;
  checkinStarted?: boolean;
  checkinCancelled?: boolean;
  checkinDecided?: boolean;
};

function name(r: Pick<CheckinRow, "first_name" | "last_name" | "username">) {
  return [r.first_name, r.last_name].filter(Boolean).join(" ").trim() || r.username;
}

function clock(unixSeconds: number) {
  return new Date(unixSeconds * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

/** Re-render every 15s so "minutes left" and open/closed stay current. */
function useNow() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

type Position = { lat: number; lng: number; accuracy: number };

function getPosition(timeoutMs: number): Promise<Position> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(new Error("unsupported"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      (err) => reject(err),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 }
    );
  });
}

export function EventCheckin({ view }: { view: CheckinView }) {
  const now = useNow();
  const open = !!view.deadline && !view.processed && now < view.deadline;
  return (
    <div className="space-y-4 mb-6">
      {view.signedUp && view.startedAt && <PlayerCheckin view={view} open={open} now={now} />}
      {view.canManage && <HostCheckinPanel view={view} open={open} now={now} />}
    </div>
  );
}

function PlayerCheckin({ view, open, now }: { view: CheckinView; open: boolean; now: number }) {
  const fetcher = useFetcher<ActionResult>();
  const [locating, setLocating] = useState(false);
  const [locationFailed, setLocationFailed] = useState<string | null>(null);
  const busy = locating || fetcher.state !== "idle";
  const error = locationFailed ? null : fetcher.data?.checkinError;

  async function checkIn() {
    setLocationFailed(null);
    setLocating(true);
    try {
      const pos = await getPosition(15_000);
      fetcher.submit(
        { intent: "checkin_location", lat: String(pos.lat), lng: String(pos.lng), accuracy: String(pos.accuracy) },
        { method: "post" }
      );
    } catch (err) {
      const code = (err as GeolocationPositionError)?.code;
      setLocationFailed(
        code === 1
          ? "Location access is turned off for this site."
          : code === 3
            ? "Finding your location took too long."
            : "We couldn't get your location."
      );
    } finally {
      setLocating(false);
    }
  }

  function askHost() {
    setLocationFailed(null);
    fetcher.submit({ intent: "checkin_request" }, { method: "post" });
  }

  if (view.myStatus === "checked_in") {
    return (
      <Card tone="green" title="You're checked in">
        Enjoy the game!
      </Card>
    );
  }
  if (view.myStatus === "missed") {
    return (
      <Card tone="red" title="You missed check-in">
        You didn&apos;t check in within the hour, so you can&apos;t sign up for events for a week. If you were there, ask a
        host to check you in.
      </Card>
    );
  }
  if (view.myStatus === "pending") {
    return (
      <Card tone="amber" title="Waiting for a host">
        You&apos;ve asked a host to confirm you&apos;re here. You&apos;ll be checked in once they approve.
        {open && (
          <button type="button" onClick={checkIn} disabled={busy} className="mt-3 block text-[14px] font-medium underline">
            {locating ? "Finding you…" : "Try with my location instead"}
          </button>
        )}
      </Card>
    );
  }
  if (!open) return null;

  const minutesLeft = Math.max(1, Math.ceil((view.deadline! - now) / 60));
  return (
    <Card tone="brand" title="Check-in is open">
      <p>
        Check in by <strong>{clock(view.deadline!)}</strong> ({minutesLeft} min left). You need to be within{" "}
        {view.radius} m of the event. If you don&apos;t check in, you won&apos;t be able to sign up for events for a week.
      </p>
      {view.myStatus === "rejected" && (
        <p className="mt-2 font-medium">A host couldn&apos;t confirm you were here — please check in with your location.</p>
      )}
      <button
        type="button"
        onClick={checkIn}
        disabled={busy}
        className="mt-4 inline-flex items-center gap-2 rounded-xl bg-[#f56772] px-5 py-3 text-[16px] font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-60"
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
          <circle cx="12" cy="9.5" r="2.5" />
        </svg>
        {locating ? "Finding your location…" : fetcher.state !== "idle" ? "Checking in…" : "Check in"}
      </button>
      {error && <p role="alert" className="mt-3 font-medium text-red-600 dark:text-red-400">{error}</p>}
      {/* Always offered: location can be off, unavailable, or inaccurate. Hidden when the
          location-failed box below is showing, since that has its own button. */}
      {!locationFailed && (
        <p className="mt-3 text-[14px]">
          Can&apos;t use your location?{" "}
          <button
            type="button"
            onClick={askHost}
            disabled={busy}
            className="font-medium underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
          >
            Ask a host to verify you
          </button>
        </p>
      )}
      {locationFailed && (
        <div role="alert" className="mt-3 rounded-xl bg-white/70 dark:bg-neutral-900/40 p-3">
          <p className="font-medium">{locationFailed}</p>
          <p className="mt-1">
            Turn on location for this site and try again, or ask a host to confirm you&apos;re here.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={checkIn} disabled={busy} className="rounded-lg border border-current px-3 py-1.5 text-[14px] font-medium">
              Try again
            </button>
            <button
              type="button"
              onClick={askHost}
              disabled={busy}
              className="rounded-lg bg-neutral-900 dark:bg-white px-3 py-1.5 text-[14px] font-medium text-white dark:text-neutral-900"
            >
              Ask a host to verify me
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}

function HostCheckinPanel({ view, open, now }: { view: CheckinView; open: boolean; now: number }) {
  const fetcher = useFetcher<ActionResult>();
  const [confirming, setConfirming] = useState(false);
  const [locating, setLocating] = useState(false);
  const busy = locating || fetcher.state !== "idle";
  const [managing, setManaging] = useState<Tab | null>(null);

  async function start() {
    setLocating(true);
    // Your location is only a fallback if the event's address can't be found.
    let pos: Position | null = null;
    try {
      pos = await getPosition(8_000);
    } catch {
      pos = null;
    }
    setLocating(false);
    setConfirming(false);
    fetcher.submit(
      { intent: "checkin_start", ...(pos && { lat: String(pos.lat), lng: String(pos.lng) }) },
      { method: "post" }
    );
  }

  if (!view.startedAt) {
    if (!view.canStart && !view.startBlockedReason) return null;
    return (
      <section className="rounded-2xl border border-neutral-200/80 dark:border-neutral-700/60 bg-white dark:bg-neutral-800/80 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-neutral-900 dark:text-white">Check-in</h2>
            <p className="text-[13px] text-neutral-500 dark:text-neutral-400">
              {view.canStart ? "Players get an hour to check in once you start it." : view.startBlockedReason}
            </p>
          </div>
          {view.canStart && (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="rounded-xl bg-neutral-900 dark:bg-white px-4 py-2.5 text-[15px] font-medium text-white dark:text-neutral-900 hover:opacity-90"
            >
              Start check-in
            </button>
          )}
        </div>
        {fetcher.data?.checkinError && <p role="alert" className="mt-3 text-[14px] text-red-600 dark:text-red-400">{fetcher.data.checkinError}</p>}
        {confirming && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" role="dialog" aria-modal="true" aria-labelledby="checkin-start-title">
            <div className="bg-white dark:bg-neutral-800 rounded-3xl shadow-xl max-w-md w-full p-6 border border-neutral-200/80 dark:border-neutral-700/60">
              <h3 id="checkin-start-title" className="text-[17px] font-semibold text-neutral-900 dark:text-white mb-2">
                Start check-in now?
              </h3>
              <p className="text-[15px] text-neutral-600 dark:text-neutral-300 mb-5">
                Everyone signed up is notified and has <strong>1 hour</strong> to check in from within {view.radius} m of the
                event. Anyone who doesn&apos;t is blocked from signing up for a week.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setConfirming(false)}
                  className="flex-1 rounded-xl border border-neutral-300 dark:border-neutral-600 px-4 py-2.5 text-[15px] font-medium text-neutral-700 dark:text-neutral-300"
                >
                  Not yet
                </button>
                <button
                  type="button"
                  onClick={start}
                  disabled={busy}
                  className="flex-1 rounded-xl bg-[#f56772] px-4 py-2.5 text-[15px] font-medium text-white hover:opacity-90 disabled:opacity-60"
                >
                  {locating ? "Getting location…" : "Start check-in"}
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    );
  }

  const rows = view.rows;
  const checkedIn = rows.filter((r) => r.status === "checked_in");
  const pending = rows.filter((r) => r.status === "pending");
  const missed = rows.filter((r) => r.status === "missed");
  const progress = rows.length ? Math.round((checkedIn.length / rows.length) * 100) : 0;

  return (
    <section className="rounded-2xl border border-neutral-200/80 dark:border-neutral-700/60 bg-white dark:bg-neutral-800/80 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-neutral-900 dark:text-white">
            Check-in {open ? "open" : "closed"}
          </h2>
          <p className="text-[13px] text-neutral-500 dark:text-neutral-400">
            {open
              ? `Until ${clock(view.deadline!)} · ${Math.max(1, Math.ceil((view.deadline! - now) / 60))} min left`
              : view.processed
                ? `Closed at ${clock(view.deadline!)}. ${missed.length} missed and blocked for a week.`
                : "Closing…"}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[22px] font-semibold tabular-nums text-neutral-900 dark:text-white">
            {checkedIn.length}/{rows.length}
          </p>
          <p className="text-[12px] text-neutral-500 dark:text-neutral-400">checked in</p>
        </div>
      </div>
      <div className="mt-3 h-1.5 rounded-full bg-neutral-100 dark:bg-neutral-700 overflow-hidden" aria-hidden="true">
        <div className="h-full rounded-full bg-green-500 transition-[width]" style={{ width: `${progress}%` }} />
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {pending.length > 0 && (
          <button
            type="button"
            onClick={() => setManaging("pending")}
            className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-[15px] font-medium text-white hover:bg-amber-600"
          >
            <span className="grid h-5 min-w-5 place-items-center rounded-full bg-white/25 px-1.5 text-[12px] font-semibold tabular-nums">
              {pending.length}
            </span>
            waiting for you to verify
          </button>
        )}
        <button
          type="button"
          onClick={() => setManaging(pending.length ? "pending" : view.processed && missed.length ? "missed" : "waiting")}
          className="rounded-xl border border-neutral-300 dark:border-neutral-600 px-4 py-2.5 text-[15px] font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/50"
        >
          Manage check-in
        </button>
      </div>
      {managing && (
        <CheckinModal view={view} open={open} now={now} initialTab={managing} onClose={() => setManaging(null)} />
      )}
    </section>
  );
}

type Tab = "pending" | "waiting" | "missed" | "checked_in";

function CheckinModal({
  view,
  open,
  now,
  initialTab,
  onClose,
}: {
  view: CheckinView;
  open: boolean;
  now: number;
  initialTab: Tab;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [query, setQuery] = useState("");
  const cancelFetcher = useFetcher<ActionResult>();

  // Lock page scroll and close on Escape while open.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const groups: Record<Tab, CheckinRow[]> = {
    pending: view.rows.filter((r) => r.status === "pending"),
    waiting: view.rows.filter((r) => r.status === null || r.status === "rejected"),
    missed: view.rows.filter((r) => r.status === "missed"),
    checked_in: view.rows.filter((r) => r.status === "checked_in"),
  };
  const tabs: { key: Tab; label: string; show: boolean }[] = [
    { key: "pending", label: "To verify", show: groups.pending.length > 0 || tab === "pending" },
    { key: "waiting", label: "Not checked in", show: !view.processed || groups.waiting.length > 0 },
    { key: "missed", label: "Missed", show: view.processed },
    { key: "checked_in", label: "Checked in", show: true },
  ];
  const q = query.trim().toLowerCase();
  const list = groups[tab].filter((r) => !q || name(r).toLowerCase().includes(q) || r.username.toLowerCase().includes(q));
  const empty: Record<Tab, string> = {
    pending: "No one is waiting for you to verify them.",
    waiting: "Everyone has checked in.",
    missed: "No one missed check-in.",
    checked_in: "No one has checked in yet.",
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/50"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="checkin-modal-title"
    >
      <div
        className="flex w-full sm:max-w-lg max-h-[92vh] sm:max-h-[85vh] flex-col rounded-t-3xl sm:rounded-3xl bg-white dark:bg-neutral-800 shadow-xl border border-neutral-200/80 dark:border-neutral-700/60"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 p-5 pb-3">
          <div>
            <h3 id="checkin-modal-title" className="text-[17px] font-semibold text-neutral-900 dark:text-white">
              Check-in · {groups.checked_in.length}/{view.rows.length}
            </h3>
            <p className="text-[13px] text-neutral-500 dark:text-neutral-400">
              {open
                ? `Open until ${clock(view.deadline!)} · ${Math.max(1, Math.ceil((view.deadline! - now) / 60))} min left`
                : `Closed at ${clock(view.deadline!)}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-700"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
              <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div className="px-5 space-y-3">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search players…"
            aria-label="Search players"
            className="w-full rounded-xl bg-neutral-100 dark:bg-neutral-700/60 border-0 px-3 py-2 text-[15px] text-neutral-900 dark:text-white placeholder-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#f56772]"
          />
          <div role="tablist" className="flex gap-1 overflow-x-auto rounded-xl bg-neutral-100 dark:bg-neutral-700/60 p-1">
            {tabs
              .filter((t) => t.show)
              .map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  onClick={() => setTab(t.key)}
                  className={`flex-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                    tab === t.key
                      ? "bg-white dark:bg-neutral-600 text-neutral-900 dark:text-white shadow-sm"
                      : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200"
                  }`}
                >
                  {t.label} <span className="tabular-nums opacity-70">{groups[t.key].length}</span>
                </button>
              ))}
          </div>
          {tab === "missed" && (
            <p className="text-[13px] text-neutral-500 dark:text-neutral-400">
              These players are blocked from signing up for a week. &ldquo;They were here&rdquo; checks them in and lifts the block.
            </p>
          )}
        </div>

        <ul className="mt-2 flex-1 overflow-y-auto overscroll-contain px-5 divide-y divide-neutral-100 dark:divide-neutral-700/60">
          {list.length === 0 && (
            <li className="py-8 text-center text-[14px] text-neutral-500 dark:text-neutral-400">
              {q ? "No players match." : empty[tab]}
            </li>
          )}
          {list.map((r) => (
            <PlayerRow key={r.userId} row={r} processed={view.processed} />
          ))}
        </ul>

        <div className="flex items-center justify-between gap-3 border-t border-neutral-200/80 dark:border-neutral-700/60 px-5 py-3">
          {view.canCancel ? (
            <cancelFetcher.Form
              method="post"
              onSubmit={(e) => {
                if (!confirm("Cancel check-in? Everyone's check-in status for this event is cleared.")) e.preventDefault();
              }}
            >
              <input type="hidden" name="intent" value="checkin_cancel" />
              <button type="submit" className="text-[13px] font-medium text-red-600 dark:text-red-400 hover:underline">
                Cancel check-in (admin)
              </button>
            </cancelFetcher.Form>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-neutral-900 dark:bg-white px-4 py-2 text-[15px] font-medium text-white dark:text-neutral-900"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

/** One player in the modal, with its own request so hosts can approve several in quick succession. */
function PlayerRow({ row, processed }: { row: CheckinRow; processed: boolean }) {
  const fetcher = useFetcher<ActionResult>();
  const sending = fetcher.state !== "idle";
  const sentDecision = fetcher.formData?.get("decision");

  function decide(approve: boolean) {
    fetcher.submit(
      { intent: "checkin_decide", userId: String(row.userId), decision: approve ? "approve" : "reject" },
      { method: "post" }
    );
  }

  const note =
    row.status === "checked_in"
      ? row.method === "location"
        ? row.distance != null
          ? `Checked in · ${row.distance} m away`
          : "Checked in by location"
        : "Checked in by a host"
      : row.status === "rejected"
        ? "Rejected"
        : row.status === "pending"
          ? "Can't share location"
          : undefined;

  return (
    <Row row={row} note={fetcher.data?.checkinError ?? note}>
      {sending ? (
        <span className="text-[13px] text-neutral-500 dark:text-neutral-400">
          {sentDecision === "approve" ? "Checking in…" : "Rejecting…"}
        </span>
      ) : row.status === "pending" ? (
        <>
          <SmallButton onClick={() => decide(false)}>Reject</SmallButton>
          <SmallButton onClick={() => decide(true)} primary>
            Approve
          </SmallButton>
        </>
      ) : row.status === "missed" ? (
        <SmallButton onClick={() => decide(true)}>They were here</SmallButton>
      ) : row.status === null || row.status === "rejected" ? (
        <SmallButton onClick={() => decide(true)}>{processed ? "They were here" : "Check in"}</SmallButton>
      ) : null}
    </Row>
  );
}

const tones = {
  brand: "bg-[#f56772]/10 dark:bg-[#f56772]/15 border-[#f56772]/30 text-neutral-800 dark:text-neutral-100",
  green: "bg-green-500/10 border-green-500/30 text-green-800 dark:text-green-300",
  amber: "bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-200",
  red: "bg-red-500/10 border-red-500/30 text-red-800 dark:text-red-300",
};

function Card({ tone, title, children }: { tone: keyof typeof tones; title: string; children: React.ReactNode }) {
  return (
    <section className={`rounded-2xl border p-4 text-[15px] ${tones[tone]}`} aria-live="polite">
      <h2 className="text-[17px] font-semibold mb-1">{title}</h2>
      <div>{children}</div>
    </section>
  );
}

function Row({ row, note, children }: { row: CheckinRow; note?: string; children?: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2.5 py-2">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-neutral-100 dark:bg-neutral-700 text-[14px] leading-none">
        {row.profile_emoji || DEFAULT_PROFILE_EMOJI}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] text-neutral-900 dark:text-white">{name(row)}</span>
        {note && <span className="block text-[12px] text-neutral-500 dark:text-neutral-400">{note}</span>}
      </span>
      {children && <span className="flex shrink-0 gap-1.5">{children}</span>}
    </li>
  );
}

function SmallButton({
  onClick,
  disabled,
  primary,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-lg px-3 py-1.5 text-[13px] font-medium disabled:opacity-50 ${
        primary
          ? "bg-[#f56772] text-white hover:opacity-90"
          : "border border-neutral-300 dark:border-neutral-600 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
      }`}
    >
      {children}
    </button>
  );
}

/** A player's check-in state for one event (matches UserCheckinState on the server). */
export type CheckinQuickState = {
  eventId: number;
  open: boolean;
  deadline: number | null;
  status: "checked_in" | "pending" | "rejected" | "missed" | null;
};

/**
 * Compact check-in controls for use outside the event page (e.g. in the
 * "Check-in is open" notification). Posts to the event page's own action.
 */
export function CheckinQuickAction({ state }: { state: CheckinQuickState }) {
  const fetcher = useFetcher<ActionResult>();
  const [locating, setLocating] = useState(false);
  const [locationFailed, setLocationFailed] = useState<string | null>(null);
  const busy = locating || fetcher.state !== "idle";
  const action = `/events/${state.eventId}`;

  // Reflect a successful request straight away; the loader catches up on revalidation.
  const status: CheckinQuickState["status"] = fetcher.data?.checkedIn
    ? "checked_in"
    : fetcher.data?.checkinRequested
      ? "pending"
      : state.status;

  async function checkIn() {
    setLocationFailed(null);
    setLocating(true);
    try {
      const pos = await getPosition(15_000);
      fetcher.submit(
        { intent: "checkin_location", lat: String(pos.lat), lng: String(pos.lng), accuracy: String(pos.accuracy) },
        { method: "post", action }
      );
    } catch (err) {
      const code = (err as GeolocationPositionError)?.code;
      setLocationFailed(code === 1 ? "Location is turned off for this site." : "Couldn't get your location.");
    } finally {
      setLocating(false);
    }
  }

  function askHost() {
    setLocationFailed(null);
    fetcher.submit({ intent: "checkin_request" }, { method: "post", action });
  }

  const pill = "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-medium";
  if (status === "checked_in") {
    return <span className={`${pill} bg-green-500/15 text-green-700 dark:text-green-300`}>✓ You&apos;re checked in</span>;
  }
  if (status === "pending") {
    return <span className={`${pill} bg-amber-500/15 text-amber-700 dark:text-amber-300`}>Waiting for a host to verify you</span>;
  }
  if (status === "missed") {
    return <span className={`${pill} bg-red-500/15 text-red-700 dark:text-red-300`}>You missed check-in</span>;
  }
  if (!state.open) {
    return <span className={`${pill} bg-neutral-500/15 text-neutral-600 dark:text-neutral-300`}>Check-in has closed</span>;
  }

  const error = locationFailed ?? fetcher.data?.checkinError;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={checkIn}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#f56772] px-3 py-1.5 text-[13px] font-semibold text-white hover:opacity-90 disabled:opacity-60"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
            <circle cx="12" cy="9.5" r="2.5" />
          </svg>
          {locating ? "Finding you…" : fetcher.state !== "idle" ? "Checking in…" : "Check in"}
        </button>
        <button
          type="button"
          onClick={askHost}
          disabled={busy}
          className="rounded-lg border border-neutral-300 dark:border-neutral-600 px-3 py-1.5 text-[13px] font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 disabled:opacity-60"
        >
          Ask a host
        </button>
        {state.deadline && (
          <span className="text-[12px] text-neutral-500 dark:text-neutral-400">by {clock(state.deadline)}</span>
        )}
      </div>
      {error && (
        <p role="alert" className="text-[13px] text-red-600 dark:text-red-400">
          {error}
          {locationFailed && " Try again, or ask a host to verify you."}
        </p>
      )}
    </div>
  );
}
