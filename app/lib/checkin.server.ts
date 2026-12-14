import type Database from "better-sqlite3";
import {
  CHECKIN_WINDOW_SECONDS,
  HOST_CHECKIN_LEAD_SECONDS,
  checkinDeadline,
  createDirectNotice,
  createNotice,
  getCheckinRadius,
  getEventHosts,
  isEventEnded,
  markCheckinMissed,
  type Event,
} from "./db.server";

export type LatLng = { lat: number; lng: number };

/** Great-circle distance in metres. */
export function distanceMetres(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function parseLatLng(lat: unknown, lng: unknown): LatLng | null {
  const la = typeof lat === "string" ? parseFloat(lat) : NaN;
  const ln = typeof lng === "string" ? parseFloat(lng) : NaN;
  if (!Number.isFinite(la) || !Number.isFinite(ln) || Math.abs(la) > 90 || Math.abs(ln) > 180) return null;
  return { lat: la, lng: ln };
}

async function photonLookup(query: string): Promise<LatLng | null> {
  try {
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=1&lang=en&lat=53.4084&lon=-2.9916`;
    const res = await fetch(url, { headers: { "User-Agent": "tf-reservation" }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = (await res.json()) as { features?: { geometry?: { coordinates?: [number, number] } }[] };
    const c = data.features?.[0]?.geometry?.coordinates;
    return c ? { lat: c[1], lng: c[0] } : null;
  } catch {
    return null;
  }
}

/**
 * Look up an address's coordinates (OpenStreetMap via Photon, biased to
 * Liverpool). Full addresses often don't match as a whole (e.g. "Wavertree
 * Botanic Gardens, Edge Lane, Innovation Boulevard, Liverpool"), so fall back
 * to "first part, last part" and then the first part alone.
 */
async function geocode(address: string): Promise<LatLng | null> {
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  const candidates = [address, parts.length > 2 ? `${parts[0]}, ${parts[parts.length - 1]}` : null, parts.length > 1 ? parts[0] : null];
  for (const q of new Set(candidates.filter((c): c is string => !!c))) {
    const hit = await photonLookup(q);
    if (hit) return hit;
  }
  return null;
}

/** Who may open check-in right now, and if not, why. */
export function canStartCheckin(
  event: Event,
  opts: { isAdmin: boolean; isHost: boolean; startTimestamp: number }
): { ok: true } | { ok: false; reason: string } {
  if (event.cancelled) return { ok: false, reason: "This event has been cancelled." };
  if (event.checkin_started_at) return { ok: false, reason: "Check-in has already started." };
  if (opts.isAdmin) return { ok: true };
  if (!opts.isHost) return { ok: false, reason: "Only hosts and admins can start check-in." };
  if (isEventEnded(event)) return { ok: false, reason: "This event has ended." };
  const now = Math.floor(Date.now() / 1000);
  if (now < opts.startTimestamp - HOST_CHECKIN_LEAD_SECONDS) {
    return { ok: false, reason: "Hosts can start check-in from an hour before kick-off." };
  }
  return { ok: true };
}

/**
 * Open check-in. The point players must be near is the event's saved
 * coordinates, else its address looked up, else where the starter is standing.
 */
export async function startCheckin(
  db: Database.Database,
  event: Event,
  opts: { userId: number; address: string; starterPoint: LatLng | null }
): Promise<{ ok: true } | { ok: false; reason: string }> {
  let point: LatLng | null =
    event.location_lat != null && event.location_lng != null ? { lat: event.location_lat, lng: event.location_lng } : null;
  if (!point) {
    point = await geocode(opts.address);
    // Cache it so the next check-in (and the map) don't need to look it up again.
    if (point) db.prepare("UPDATE events SET location_lat = ?, location_lng = ? WHERE id = ?").run(point.lat, point.lng, event.id);
  }
  point ??= opts.starterPoint;
  if (!point) {
    return {
      ok: false,
      reason: "Couldn't work out where the event is. Pick the location from search on the edit page, or start check-in with your location turned on.",
    };
  }
  const now = Math.floor(Date.now() / 1000);
  db.transaction(() => {
    db.prepare(
      `UPDATE events SET checkin_started_at = ?, checkin_started_by = ?, checkin_lat = ?, checkin_lng = ?, checkin_processed = 0
       WHERE id = ? AND checkin_started_at IS NULL`
    ).run(now, opts.userId, point.lat, point.lng, event.id);
    // Whoever opens check-in is there (or vouching for themselves).
    db.prepare(
      `UPDATE event_signups SET checkin_status = 'checked_in', checked_in_at = ?, checkin_method = 'host',
         attendance_status = COALESCE(attendance_status, 'attended')
       WHERE event_id = ? AND user_id = ?`
    ).run(now, event.id, opts.userId);
    const deadline = new Date((now + CHECKIN_WINDOW_SECONDS) * 1000).toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Europe/London",
    });
    createNotice(db, {
      eventId: event.id,
      createdBy: opts.userId,
      kind: "checkin",
      message: `Check-in is open! Open the event and tap "Check in" by ${deadline}. If you don't check in, you won't be able to sign up for events for a week.`,
    });
  })();
  return { ok: true };
}

/** Admin undo for a check-in started by mistake (only before the deadline has been processed). */
export function cancelCheckin(db: Database.Database, event: Event): boolean {
  if (!event.checkin_started_at || event.checkin_processed) return false;
  db.transaction(() => {
    db.prepare(
      "UPDATE events SET checkin_started_at = NULL, checkin_started_by = NULL, checkin_lat = NULL, checkin_lng = NULL WHERE id = ?"
    ).run(event.id);
    db.prepare(
      `UPDATE event_signups SET checkin_status = NULL, checked_in_at = NULL, checkin_method = NULL,
         checkin_distance_m = NULL, checkin_requested_at = NULL
       WHERE event_id = ?`
    ).run(event.id);
  })();
  return true;
}

function isOpen(event: Event): boolean {
  const deadline = checkinDeadline(event);
  return !!deadline && !event.checkin_processed && Math.floor(Date.now() / 1000) < deadline;
}

/** A signed-up player checks in with their phone's location. */
export function checkInWithLocation(
  db: Database.Database,
  event: Event,
  userId: number,
  position: LatLng & { accuracy: number }
): { ok: true; distance: number } | { ok: false; reason: string; distance?: number } {
  if (!isOpen(event)) return { ok: false, reason: "Check-in isn't open." };
  if (event.checkin_lat == null || event.checkin_lng == null) return { ok: false, reason: "Check-in isn't open." };
  const signup = db
    .prepare("SELECT checkin_status FROM event_signups WHERE event_id = ? AND user_id = ?")
    .get(event.id, userId) as { checkin_status: string | null } | undefined;
  if (!signup) return { ok: false, reason: "You're not signed up for this event." };
  if (signup.checkin_status === "checked_in") return { ok: true, distance: 0 };

  const radius = getCheckinRadius(db);
  const distance = Math.round(distanceMetres(position, { lat: event.checkin_lat, lng: event.checkin_lng }));
  // Give the benefit of the doubt for GPS fuzziness, but don't let a very vague
  // fix (e.g. city-level) count as being there.
  const slack = Math.min(Math.max(position.accuracy, 0), 150);
  if (distance - slack > radius) {
    return {
      ok: false,
      distance,
      reason: `You're about ${formatDistance(distance)} from the event — you need to be within ${formatDistance(radius)} to check in.`,
    };
  }
  const now = Math.floor(Date.now() / 1000);
  db.prepare(
    `UPDATE event_signups SET checkin_status = 'checked_in', checked_in_at = ?, checkin_method = 'location',
       checkin_distance_m = ?, attendance_status = COALESCE(attendance_status, 'attended')
     WHERE event_id = ? AND user_id = ?`
  ).run(now, distance, event.id, userId);
  return { ok: true, distance };
}

/** Player can't share their location: ask the hosts to confirm they're there. */
export function requestHostVerification(
  db: Database.Database,
  event: Event,
  user: { id: number; username: string; first_name?: string | null; last_name?: string | null }
): { ok: true } | { ok: false; reason: string } {
  if (!isOpen(event)) return { ok: false, reason: "Check-in isn't open." };
  const signup = db
    .prepare("SELECT checkin_status FROM event_signups WHERE event_id = ? AND user_id = ?")
    .get(event.id, user.id) as { checkin_status: string | null } | undefined;
  if (!signup) return { ok: false, reason: "You're not signed up for this event." };
  if (signup.checkin_status === "checked_in" || signup.checkin_status === "pending") return { ok: true };
  db.prepare(
    "UPDATE event_signups SET checkin_status = 'pending', checkin_requested_at = unixepoch() WHERE event_id = ? AND user_id = ?"
  ).run(event.id, user.id);
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || user.username;
  const hostIds = getEventHosts(db, event.id).map((h) => h.id).filter((id) => id !== user.id);
  createDirectNotice(db, {
    userIds: hostIds,
    createdBy: user.id,
    message: `${name} can't share their location and asked you to confirm they've checked in to ${event.title?.trim() || "the event"} (${event.event_date}). Open the event to approve or reject.`,
  });
  return { ok: true };
}

/**
 * A host approves (checks in) or rejects a player. Works for pending requests
 * and as a manual override for anyone signed up. After the deadline, approving
 * lifts a missed-check-in block and rejecting applies one.
 */
export function hostDecideCheckin(
  db: Database.Database,
  event: Event,
  userId: number,
  approve: boolean,
  hostId: number
): void {
  const signup = db
    .prepare("SELECT checkin_status FROM event_signups WHERE event_id = ? AND user_id = ?")
    .get(event.id, userId) as { checkin_status: string | null } | undefined;
  if (!signup) return;
  if (approve) {
    db.transaction(() => {
      db.prepare(
        `UPDATE event_signups SET checkin_status = 'checked_in', checked_in_at = unixepoch(), checkin_method = 'host',
           attendance_status = CASE WHEN attendance_status IS NULL OR attendance_status = 'did_not_attend' THEN 'attended' ELSE attendance_status END
         WHERE event_id = ? AND user_id = ?`
      ).run(event.id, userId);
      if (signup.checkin_status === "missed") {
        // Undo the block this check-in caused (leave other kinds of block alone).
        db.prepare(
          "UPDATE users SET blocked_until = NULL, blocked_reason = NULL WHERE id = ? AND blocked_reason = 'missed_checkin'"
        ).run(userId);
      }
    })();
    return;
  }
  if (event.checkin_processed) {
    if (signup.checkin_status !== "missed") markCheckinMissed(db, event, userId, hostId);
  } else {
    db.prepare("UPDATE event_signups SET checkin_status = 'rejected' WHERE event_id = ? AND user_id = ?").run(event.id, userId);
  }
}

export function formatDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}
