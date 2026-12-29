import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { cleanUrl, parseCrop, parseSocialLinks, type EventExtras, type SocialLink } from "./eventExtras";

const DB_PATH = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "reservation.db");

let _db: Database.Database | null = null;

function createDb(): Database.Database {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0,
      verification_token TEXT,
      verification_expires INTEGER,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_date TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS event_signups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE(event_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_events_date ON events(event_date);
    CREATE INDEX IF NOT EXISTS idx_signups_event ON event_signups(event_id);
    CREATE INDEX IF NOT EXISTS idx_signups_user ON event_signups(user_id);

    CREATE TABLE IF NOT EXISTS event_hosts (
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (event_id, user_id)
    );

    -- Permanent hosts per regular weekday: copied onto each new event of that day.
    CREATE TABLE IF NOT EXISTS recurring_hosts (
      day TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (day, user_id)
    );

    CREATE TABLE IF NOT EXISTS notices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      created_by INTEGER REFERENCES users(id),
      kind TEXT NOT NULL DEFAULT 'update',
      important INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS notice_recipients (
      notice_id INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (notice_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_notice_recipients_user ON notice_recipients(user_id);
    CREATE TABLE IF NOT EXISTS notice_reads (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      notice_id INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
      read_at INTEGER NOT NULL DEFAULT (unixepoch()),
      PRIMARY KEY (user_id, notice_id)
    );
    CREATE INDEX IF NOT EXISTS idx_notices_event ON notices(event_id);

    CREATE TABLE IF NOT EXISTS organiser_conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS organiser_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL REFERENCES organiser_conversations(id) ON DELETE CASCADE,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_organiser_messages_conversation ON organiser_messages(conversation_id);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Uploaded images (event feature images), kept in the DB so they live on
    -- the same persistent volume as everything else.
    CREATE TABLE IF NOT EXISTS images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mime TEXT NOT NULL,
      data BLOB NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
  `);
  // Migration: fold the older one-way `admin_messages` table (pre-conversations)
  // into a conversation per sender, then drop it — it only ever shipped as a
  // flat inbox, never released with the old shape as the source of truth.
  const hasLegacyAdminMessages = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'admin_messages'")
    .get();
  if (hasLegacyAdminMessages) {
    const legacyRows = db
      .prepare("SELECT id, user_id, message, created_at FROM admin_messages ORDER BY created_at ASC")
      .all() as { id: number; user_id: number; message: string; created_at: number }[];
    const getOrCreateConvo = db.prepare(
      "INSERT INTO organiser_conversations (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING"
    );
    const findConvo = db.prepare("SELECT id FROM organiser_conversations WHERE user_id = ?");
    const insertMsg = db.prepare(
      "INSERT INTO organiser_messages (conversation_id, sender_id, message, created_at) VALUES (?, ?, ?, ?)"
    );
    for (const row of legacyRows) {
      getOrCreateConvo.run(row.user_id);
      const convo = findConvo.get(row.user_id) as { id: number };
      insertMsg.run(convo.id, row.user_id, row.message, row.created_at);
    }
    db.exec("DROP TABLE admin_messages");
  }
  // Migration: add profile_emoji if missing (existing DBs)
  let cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "profile_emoji")) {
    db.exec("ALTER TABLE users ADD COLUMN profile_emoji TEXT");
  }
  if (!cols.some((c) => c.name === "reset_token")) {
    db.exec("ALTER TABLE users ADD COLUMN reset_token TEXT");
  }
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "reset_token_expires")) {
    db.exec("ALTER TABLE users ADD COLUMN reset_token_expires INTEGER");
  }
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "is_admin")) {
    db.exec("ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
  }
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "is_super_admin")) {
    // Super admins are the only ones who can grant/revoke admin status.
    db.exec("ALTER TABLE users ADD COLUMN is_super_admin INTEGER NOT NULL DEFAULT 0");
  }
  // Optional event details (admins can edit)
  let eventCols = db.prepare("PRAGMA table_info(events)").all() as { name: string }[];
  for (const col of ["title", "description", "location", "time"]) {
    if (!eventCols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE events ADD COLUMN ${col} TEXT`);
    }
    eventCols = db.prepare("PRAGMA table_info(events)").all() as { name: string }[];
  }
  eventCols = db.prepare("PRAGMA table_info(events)").all() as { name: string }[];
  if (!eventCols.some((c) => c.name === "cancelled")) {
    db.exec("ALTER TABLE events ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0");
  }
  eventCols = db.prepare("PRAGMA table_info(events)").all() as { name: string }[];
  if (!eventCols.some((c) => c.name === "custom")) {
    // One-off events an admin created directly, as opposed to the auto-generated
    // Saturday/Wednesday recurring ones; exempt from the recurring-day gate.
    db.exec("ALTER TABLE events ADD COLUMN custom INTEGER NOT NULL DEFAULT 0");
  }
  eventCols = db.prepare("PRAGMA table_info(events)").all() as { name: string }[];
  if (!eventCols.some((c) => c.name === "content")) {
    // Longer-form, Markdown-rendered content shown on the event page — separate
    // from the plain-text `description` used in listings/summaries.
    db.exec("ALTER TABLE events ADD COLUMN content TEXT");
  }
  eventCols = db.prepare("PRAGMA table_info(events)").all() as { name: string }[];
  if (!eventCols.some((c) => c.name === "featured")) {
    // Admin-pinned "signature" event, shown as a hero listing at the top of
    // the events page (e.g. a social) until it ends.
    db.exec("ALTER TABLE events ADD COLUMN featured INTEGER NOT NULL DEFAULT 0");
  }
  // Editable event-page extras (previously hardcoded for regular events).
  for (const [col, def] of [
    ["social_links", "TEXT"], // JSON array of { url, label }
    ["whatsapp_link", "TEXT"],
    ["whatsapp_note", "TEXT"],
    ["donation_link", "TEXT"],
    ["donation_label", "TEXT"],
    ["show_banner", "INTEGER NOT NULL DEFAULT 0"],
    ["feature_image_id", "INTEGER"],
    ["feature_image_crop", "TEXT"], // JSON { x, y, w, h } fractions of the original image
    // Coordinates of `location`, saved when it's picked from search or the map.
    ["location_lat", "REAL"],
    ["location_lng", "REAL"],
    // Entry fee in pence; null means free.
    ["entry_fee_pence", "INTEGER"],
    // Check-in: when it was opened and by whom, the point players must be near,
    // and whether the 1-hour deadline has been processed (missed check-ins blocked).
    ["checkin_started_at", "INTEGER"],
    ["checkin_started_by", "INTEGER"],
    ["checkin_lat", "REAL"],
    ["checkin_lng", "REAL"],
    ["checkin_processed", "INTEGER NOT NULL DEFAULT 0"],
  ] as const) {
    eventCols = db.prepare("PRAGMA table_info(events)").all() as { name: string }[];
    if (!eventCols.some((c) => c.name === col)) db.exec(`ALTER TABLE events ADD COLUMN ${col} ${def}`);
  }
  for (const [col, def] of [
    // null (not yet), 'checked_in', 'pending' (asked a host to verify), 'rejected' (host said no), 'missed'.
    ["checkin_status", "TEXT"],
    ["checked_in_at", "INTEGER"],
    ["checkin_method", "TEXT"], // 'location' | 'host'
    ["checkin_distance_m", "INTEGER"],
    ["checkin_requested_at", "INTEGER"],
  ] as const) {
    const signupColsNow = db.prepare("PRAGMA table_info(event_signups)").all() as { name: string }[];
    if (!signupColsNow.some((c) => c.name === col)) db.exec(`ALTER TABLE event_signups ADD COLUMN ${col} ${def}`);
  }
  // Drop the legacy UNIQUE(event_date) constraint so multiple events (e.g. a
  // custom event alongside the regular recurring one) can share a date. SQLite
  // can't drop an inline UNIQUE column constraint via ALTER TABLE, so rebuild
  // the table without it, preserving all rows and columns.
  const eventsTableDef = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'events'")
    .get() as { sql: string } | undefined;
  if (eventsTableDef && /event_date\s+TEXT\s+UNIQUE/i.test(eventsTableDef.sql)) {
    db.exec(`
      CREATE TABLE events_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_date TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        title TEXT,
        description TEXT,
        location TEXT,
        time TEXT,
        cancelled INTEGER NOT NULL DEFAULT 0,
        custom INTEGER NOT NULL DEFAULT 0,
        content TEXT
      );
      INSERT INTO events_new (id, event_date, created_at, title, description, location, time, cancelled, custom, content)
        SELECT id, event_date, created_at, title, description, location, time, cancelled, custom, content FROM events;
      DROP TABLE events;
      ALTER TABLE events_new RENAME TO events;
      CREATE INDEX IF NOT EXISTS idx_events_date ON events(event_date);
    `);
  }
  let signupCols = db.prepare("PRAGMA table_info(event_signups)").all() as { name: string }[];
  if (!signupCols.some((c) => c.name === "guest_count")) {
    db.exec("ALTER TABLE event_signups ADD COLUMN guest_count INTEGER NOT NULL DEFAULT 0");
  }
  signupCols = db.prepare("PRAGMA table_info(event_signups)").all() as { name: string }[];
  if (!signupCols.some((c) => c.name === "attendance_status")) {
    // Admin-only marker: null (default), 'late', 'attended', or 'did_not_attend'.
    db.exec("ALTER TABLE event_signups ADD COLUMN attendance_status TEXT");
  }
  signupCols = db.prepare("PRAGMA table_info(event_signups)").all() as { name: string }[];
  if (!signupCols.some((c) => c.name === "late_ack")) {
    // Whether the user has dismissed the "you were marked late" modal for this
    // signup. Defaults to 1 (acknowledged) so the column doesn't retroactively
    // pop up warnings for signups that were already marked late before this
    // feature existed; it's explicitly reset to 0 when a signup is newly marked late.
    db.exec("ALTER TABLE event_signups ADD COLUMN late_ack INTEGER NOT NULL DEFAULT 1");
  }
  const noticeCols = db.prepare("PRAGMA table_info(notices)").all() as { name: string }[];
  if (!noticeCols.some((c) => c.name === "kind")) {
    // 'update' (admin-written notice) or 'cancelled' (sent when an event is cancelled).
    db.exec("ALTER TABLE notices ADD COLUMN kind TEXT NOT NULL DEFAULT 'update'");
  }
  const noticeEventCol = (
    db.prepare("PRAGMA table_info(notices)").all() as { name: string; notnull: number }[]
  ).find((c) => c.name === "event_id");
  if (noticeEventCol?.notnull) {
    // Direct messages to users aren't tied to an event, so event_id must be
    // nullable. SQLite can't relax NOT NULL via ALTER TABLE, so rebuild the
    // table (keeping ids, so notice_reads still line up). Foreign keys are
    // switched off for the swap so dropping the old table can't cascade.
    const fkWasOn = db.pragma("foreign_keys", { simple: true }) === 1;
    if (fkWasOn) db.pragma("foreign_keys = OFF");
    db.transaction(() => {
      db.exec(`
        CREATE TABLE notices_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
          message TEXT NOT NULL,
          created_at INTEGER NOT NULL DEFAULT (unixepoch()),
          created_by INTEGER REFERENCES users(id),
          kind TEXT NOT NULL DEFAULT 'update',
          important INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO notices_new (id, event_id, message, created_at, created_by, kind)
          SELECT id, event_id, message, created_at, created_by, kind FROM notices;
        DROP TABLE notices;
        ALTER TABLE notices_new RENAME TO notices;
        CREATE INDEX IF NOT EXISTS idx_notices_event ON notices(event_id);
      `);
    })();
    if (fkWasOn) db.pragma("foreign_keys = ON");
  }
  // Notifications used to be dismissible (hidden for good); they're now kept
  // and only marked as read. Carry old dismissals over as reads.
  const hasDismissals = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notice_dismissals'")
    .get();
  if (hasDismissals) {
    db.transaction(() => {
      db.exec("INSERT OR IGNORE INTO notice_reads (user_id, notice_id) SELECT user_id, notice_id FROM notice_dismissals");
      db.exec("DROP TABLE notice_dismissals");
    })();
  }
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "late_count")) {
    // Total number of times this user has been marked late across all events.
    db.exec("ALTER TABLE users ADD COLUMN late_count INTEGER NOT NULL DEFAULT 0");
  }
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "blocked_until")) {
    // Unix seconds until which the user is blocked from signing up for events
    // (set after a repeat late marking); NULL when not blocked.
    db.exec("ALTER TABLE users ADD COLUMN blocked_until INTEGER");
  }
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "first_name")) {
    db.exec("ALTER TABLE users ADD COLUMN first_name TEXT");
  }
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "last_name")) {
    db.exec("ALTER TABLE users ADD COLUMN last_name TEXT");
  }
  // Tracks whether the account has ever completed email verification. Once true
  // it stays true even if the user later changes their email (which resets the
  // per-email `email_verified` flag), so a previously verified user keeps access
  // while re-verifying a new address.
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "ever_verified")) {
    db.exec("ALTER TABLE users ADD COLUMN ever_verified INTEGER NOT NULL DEFAULT 0");
    // Backfill: anyone currently verified has verified at least once.
    db.exec("UPDATE users SET ever_verified = 1 WHERE email_verified = 1");
  }
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "message_banned")) {
    // Admin-only marker: blocks the user from sending new organiser messages
    // without affecting their event sign-ups.
    db.exec("ALTER TABLE users ADD COLUMN message_banned INTEGER NOT NULL DEFAULT 0");
  }
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "deletion_token")) {
    // Self-service account deletion: deletion_token/expires gate the initial
    // email-confirmation step; scheduled_deletion_at (set once confirmed) is
    // the actual 30-day countdown, cleared entirely if the user cancels.
    db.exec("ALTER TABLE users ADD COLUMN deletion_token TEXT");
    db.exec("ALTER TABLE users ADD COLUMN deletion_token_expires INTEGER");
    db.exec("ALTER TABLE users ADD COLUMN scheduled_deletion_at INTEGER");
  }
  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "blocked_reason")) {
    // Why blocked_until is set: 'late' (repeat lateness) or 'missed_checkin'. NULL = legacy (lateness).
    db.exec("ALTER TABLE users ADD COLUMN blocked_reason TEXT");
  }

  cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "session_version")) {
    // Bumped on every password change to sign out sessions issued before it.
    db.exec("ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0");
  }

  // Enforce case-insensitive uniqueness for usernames and emails at the DB level
  // (the app also checks with LOWER(), but these indexes guard against races and
  // direct writes). Wrapped because index creation fails if the existing data
  // already contains case-variant duplicates — in that case they must be
  // reconciled manually before the constraint can apply.
  try {
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON users(username COLLATE NOCASE)"
    );
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_nocase ON users(email COLLATE NOCASE)"
    );
  } catch (err) {
    console.error(
      "[db] Could not create case-insensitive unique indexes (existing case-variant duplicates?):",
      err
    );
  }

  // Bootstrap admins from the ADMIN_USERNAMES env var (comma-separated). Runs on
  // startup so the first admin can be granted with a Railway variable alone —
  // no shell access needed. Idempotent; only promotes existing users, never
  // revokes. Re-applies automatically if the DB is ever recreated.
  // Only while there are no admins at all, so an account that later takes one of
  // these names isn't promoted.
  const adminUsernames = bootstrapAdminUsernames();
  if (adminUsernames.length > 0 && !db.prepare("SELECT 1 FROM users WHERE is_admin = 1").get()) {
    const promote = db.prepare("UPDATE users SET is_admin = 1 WHERE username = ? AND is_admin = 0");
    for (const uname of adminUsernames) {
      const res = promote.run(uname);
      if (res.changes > 0) console.log(`[db] Promoted "${uname}" to admin via ADMIN_USERNAMES`);
    }
  }

  // ArranGravestock is the default super admin: only super admins can grant or
  // revoke admin status. Idempotent and re-applies if the DB is ever recreated.
  const superAdminPromote = db.prepare(
    "UPDATE users SET is_admin = 1, is_super_admin = 1 WHERE LOWER(username) = LOWER(?) AND is_super_admin = 0"
  );
  const hasSuperAdmin = !!db.prepare("SELECT 1 FROM users WHERE is_super_admin = 1").get();
  if (!hasSuperAdmin && superAdminPromote.run(DEFAULT_SUPER_ADMIN).changes > 0) {
    console.log('[db] Promoted "ArranGravestock" to super admin');
  }

  // One-time: regular events used to render their page content from hardcoded
  // markup. Copy that content (now the default template) onto every existing
  // regular event that has none, so they look the same but are editable.
  const backfilled = db.prepare("SELECT 1 FROM app_settings WHERE key = 'regular_extras_backfilled'").get();
  if (!backfilled) {
    const tpl = getRegularEventTemplate(db);
    db.transaction(() => {
      // Events that already had admin-written content showed it above the
      // hardcoded blocks, so keep it and append the template after it.
      db.prepare(
        `UPDATE events SET
           content = CASE WHEN content IS NULL OR TRIM(content) = '' THEN @content
                          ELSE content || char(10) || char(10) || @content END,
           social_links = COALESCE(social_links, @social_links),
           whatsapp_link = COALESCE(whatsapp_link, @whatsapp_link),
           whatsapp_note = COALESCE(whatsapp_note, @whatsapp_note),
           donation_link = COALESCE(donation_link, @donation_link),
           donation_label = COALESCE(donation_label, @donation_label),
           show_banner = @show_banner,
           feature_image_id = COALESCE(feature_image_id, @feature_image_id),
           feature_image_crop = COALESCE(feature_image_crop, @feature_image_crop)
         WHERE custom = 0`
      ).run(extrasToRow(tpl));
      db.prepare("INSERT INTO app_settings (key, value) VALUES ('regular_extras_backfilled', '1')").run();
    })();
  }

  // One-time: two usernames used to host every event implicitly (and couldn't
  // be removed). Write them onto every existing event as ordinary hosts, and make
  // them the permanent hosts of each regular weekday, so nothing changes until
  // an admin edits it.
  const hostsMaterialized = db.prepare("SELECT 1 FROM app_settings WHERE key = 'hosts_materialized'").get();
  if (!hostsMaterialized) {
    db.transaction(() => {
      const legacy = db
        .prepare(
          `SELECT id, LOWER(username) AS uname FROM users
           WHERE LOWER(username) IN (${LEGACY_DEFAULT_HOST_USERNAMES.map(() => "LOWER(?)").join(", ")})`
        )
        .all(...LEGACY_DEFAULT_HOST_USERNAMES) as { id: number; uname: string }[];
      const order = LEGACY_DEFAULT_HOST_USERNAMES.map((u) => u.toLowerCase());
      legacy.sort((a, b) => order.indexOf(a.uname) - order.indexOf(b.uname));
      // Keep any hosts an event already had, after the legacy hosts.
      const events = db.prepare("SELECT id FROM events").all() as { id: number }[];
      const existingHosts = db.prepare("SELECT user_id FROM event_hosts WHERE event_id = ? ORDER BY rowid");
      const del = db.prepare("DELETE FROM event_hosts WHERE event_id = ?");
      const ins = db.prepare("INSERT OR IGNORE INTO event_hosts (event_id, user_id) VALUES (?, ?)");
      for (const e of events) {
        const others = (existingHosts.all(e.id) as { user_id: number }[]).map((r) => r.user_id);
        del.run(e.id);
        for (const uid of [...legacy.map((u) => u.id), ...others]) ins.run(e.id, uid);
      }
      const insRecurring = db.prepare("INSERT OR IGNORE INTO recurring_hosts (day, user_id) VALUES (?, ?)");
      for (const cfg of RECURRING_EVENT_DAYS) for (const u of legacy) insRecurring.run(cfg.label, u.id);
      db.prepare("INSERT INTO app_settings (key, value) VALUES ('hosts_materialized', '1')").run();
    })();
  }

  return db;
}

export type User = {
  id: number;
  username: string;
  email: string;
  password_hash: string;
  email_verified: number;
  ever_verified?: number;
  verification_token: string | null;
  verification_expires: number | null;
  created_at: number;
  profile_emoji?: string | null;
  reset_token?: string | null;
  reset_token_expires?: number | null;
  is_admin?: number;
  is_super_admin?: number;
  first_name?: string | null;
  last_name?: string | null;
  late_count?: number;
  blocked_until?: number | null;
  blocked_reason?: string | null;
  message_banned?: number;
  deletion_token?: string | null;
  deletion_token_expires?: number | null;
  scheduled_deletion_at?: number | null;
};

const DEFAULT_SUPER_ADMIN = "ArranGravestock";

function bootstrapAdminUsernames(): string[] {
  return (process.env.ADMIN_USERNAMES ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Names that are promoted to admin at startup. Once the site has users, nobody
 * can sign up with or rename to one, even if its owner has given it up.
 */
export function isReservedUsername(db: Database.Database, username: string): boolean {
  const name = username.trim().toLowerCase();
  const reserved = [DEFAULT_SUPER_ADMIN, ...bootstrapAdminUsernames()].some((r) => r.toLowerCase() === name);
  return reserved && !!db.prepare("SELECT 1 FROM users LIMIT 1").get();
}

/** True while the user is serving a lateness block (blocked_until is in the future). */
export function isUserBlocked(user: { blocked_until?: number | null }): boolean {
  return !!(user.blocked_until && user.blocked_until > Math.floor(Date.now() / 1000));
}

/** True if an admin has banned this user from sending organiser messages. */
export function isMessageBanned(user: { message_banned?: number }): boolean {
  return !!user.message_banned;
}

export function setUserMessageBanned(db: Database.Database, userId: number, banned: boolean): void {
  db.prepare("UPDATE users SET message_banned = ? WHERE id = ?").run(banned ? 1 : 0, userId);
}

export const ACCOUNT_DELETION_GRACE_SECONDS = 30 * 24 * 60 * 60;

/** Store a fresh deletion-confirmation token (does NOT start the 30-day countdown yet). */
export function setAccountDeletionToken(
  db: Database.Database,
  userId: number,
  token: string,
  expiresUnixSeconds: number
): void {
  db.prepare(
    "UPDATE users SET deletion_token = ?, deletion_token_expires = ? WHERE id = ?"
  ).run(token, expiresUnixSeconds, userId);
}

/** Confirms a pending deletion via the emailed token: clears the token and starts the 30-day countdown. Returns the user id, or null if the token is invalid/expired. */
export function confirmAccountDeletionByToken(db: Database.Database, token: string): number | null {
  const row = db
    .prepare("SELECT id FROM users WHERE deletion_token = ? AND deletion_token_expires > unixepoch()")
    .get(token) as { id: number } | undefined;
  if (!row) return null;
  const scheduledAt = Math.floor(Date.now() / 1000) + ACCOUNT_DELETION_GRACE_SECONDS;
  db.prepare(
    "UPDATE users SET deletion_token = NULL, deletion_token_expires = NULL, scheduled_deletion_at = ? WHERE id = ?"
  ).run(scheduledAt, row.id);
  return row.id;
}

/** Cancels any pending deletion request or confirmed countdown for this user. */
export function cancelAccountDeletion(db: Database.Database, userId: number): void {
  db.prepare(
    "UPDATE users SET deletion_token = NULL, deletion_token_expires = NULL, scheduled_deletion_at = NULL WHERE id = ?"
  ).run(userId);
}

/** Permanently deletes a user and everything they own (foreign keys aren't enforced by SQLite here, so this is done by hand rather than relying on ON DELETE CASCADE). */
export function deleteUserAccount(db: Database.Database, userId: number): void {
  const run = db.transaction((uid: number) => {
    db.prepare("DELETE FROM event_signups WHERE user_id = ?").run(uid);
    db.prepare("DELETE FROM event_hosts WHERE user_id = ?").run(uid);
    db.prepare("DELETE FROM recurring_hosts WHERE user_id = ?").run(uid);
    db.prepare("DELETE FROM notice_reads WHERE user_id = ?").run(uid);
    db.prepare("DELETE FROM notice_recipients WHERE user_id = ?").run(uid);
    db.prepare("UPDATE notices SET created_by = NULL WHERE created_by = ?").run(uid);
    const convo = db.prepare("SELECT id FROM organiser_conversations WHERE user_id = ?").get(uid) as
      | { id: number }
      | undefined;
    if (convo) {
      db.prepare("DELETE FROM organiser_messages WHERE conversation_id = ?").run(convo.id);
      db.prepare("DELETE FROM organiser_conversations WHERE id = ?").run(convo.id);
    }
    // Messages this user sent in anyone else's conversation (e.g. an admin's replies).
    db.prepare("DELETE FROM organiser_messages WHERE sender_id = ?").run(uid);
    db.prepare("DELETE FROM users WHERE id = ?").run(uid);
  });
  run(userId);
}

/** Deletes any account whose 30-day countdown has elapsed. Call periodically — see the throttled call in getDb(). */
export function sweepExpiredAccountDeletions(db: Database.Database): void {
  const due = db
    .prepare("SELECT id FROM users WHERE scheduled_deletion_at IS NOT NULL AND scheduled_deletion_at <= unixepoch()")
    .all() as { id: number }[];
  for (const { id } of due) {
    console.log(`[db] Deleting account ${id} — 30-day deletion grace period elapsed`);
    deleteUserAccount(db, id);
  }
}

export type Event = {
  id: number;
  event_date: string;
  created_at: number;
  title?: string | null;
  description?: string | null;
  location?: string | null;
  time?: string | null;
  cancelled?: number;
  custom?: number;
  content?: string | null;
  featured?: number;
  social_links?: string | null;
  whatsapp_link?: string | null;
  whatsapp_note?: string | null;
  donation_link?: string | null;
  donation_label?: string | null;
  show_banner?: number;
  feature_image_id?: number | null;
  feature_image_crop?: string | null;
  location_lat?: number | null;
  location_lng?: number | null;
  /** Null means free. */
  entry_fee_pence?: number | null;
  checkin_started_at?: number | null;
  checkin_started_by?: number | null;
  checkin_lat?: number | null;
  checkin_lng?: number | null;
  checkin_processed?: number;
};

/** The page content regular (recurring) events had before it became editable — the template's starting point. */
export const DEFAULT_REGULAR_EVENT_EXTRAS: EventExtras = {
  content: `## Key info

- This event: {{time}} at {{location}}
- Everyone is welcome — every skill level, gender, sexuality. Just gotta be over 18!
- No one gets upset if we miss a pass… or the ball altogether. Skills vary from old semi-pro players to never kicked a ball. We weren't fibbing when we said inclusive.
- Hosted at the southern side of Wavertree Botanic Gardens
- Follow us on social media — tons of info on there!

## Join us

Come join us for free football for anyone aged 18+ — open to players of any background and ability. Terrible Football has been running successfully across several venues in London for over 5 years.

We kick off at {{time}} and ask everyone to be there 15 minutes before so we can make teams and such! If you show up late and we've started, you may have to wait until the next game. We usually play at the same location, but the space is occasionally used for other events, so we may move to a different spot in the park at short notice.

## Frequently asked questions

[View our FAQ](/faq)`,
  social_links: [
    { url: "https://www.facebook.com/TerribleFC.", label: "TerribleFC" },
    { url: "https://www.instagram.com/terriblefootballliverpool/", label: "@terriblefootballliverpool" },
    { url: "https://www.youtube.com/@TerribleFootballLiverpool", label: "@TerribleFootballLiverpool" },
  ],
  whatsapp_link: "https://chat.whatsapp.com/",
  whatsapp_note:
    "Due to a bot problem we now require your WhatsApp name to match your fullname. If they do not match you will not be accepted.",
  donation_link: `https://monzo.me/arrangravestock?d=${encodeURIComponent("Terrible Football donation")}`,
  donation_label: "Donate via Monzo",
  show_banner: true,
  feature_image_id: null,
  feature_image_crop: null,
};

/** Read an event row's extras into their structured form. */
export function eventExtras(event: Event): EventExtras {
  return {
    content: event.content ?? null,
    social_links: parseSocialLinks(event.social_links),
    whatsapp_link: event.whatsapp_link ?? null,
    whatsapp_note: event.whatsapp_note ?? null,
    donation_link: event.donation_link ?? null,
    donation_label: event.donation_label ?? null,
    show_banner: !!event.show_banner,
    feature_image_id: event.feature_image_id ?? null,
    feature_image_crop: parseCrop(event.feature_image_crop),
  };
}

function extrasToRow(x: EventExtras) {
  const links: SocialLink[] = x.social_links
    .map((l) => ({ url: cleanUrl(l.url) ?? "", label: l.label.trim() }))
    .filter((l) => l.url);
  return {
    content: x.content?.trim() || null,
    social_links: links.length ? JSON.stringify(links) : null,
    whatsapp_link: cleanUrl(x.whatsapp_link),
    whatsapp_note: x.whatsapp_note?.trim() || null,
    donation_link: cleanUrl(x.donation_link),
    donation_label: x.donation_label?.trim() || null,
    show_banner: x.show_banner ? 1 : 0,
    feature_image_id: x.feature_image_id ?? null,
    // A crop only means something alongside an image.
    feature_image_crop: x.feature_image_id && x.feature_image_crop ? JSON.stringify(x.feature_image_crop) : null,
  };
}

const TEMPLATE_KEY = "regular_event_template";

/** Defaults copied onto each newly generated regular event. Editable in Admin → Configuration. */
export function getRegularEventTemplate(db: Database.Database): EventExtras {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(TEMPLATE_KEY) as
    | { value: string }
    | undefined;
  if (!row) return DEFAULT_REGULAR_EVENT_EXTRAS;
  try {
    const saved = JSON.parse(row.value) as Partial<EventExtras>;
    return {
      ...DEFAULT_REGULAR_EVENT_EXTRAS,
      ...saved,
      social_links: parseSocialLinks(JSON.stringify(saved.social_links ?? [])),
      feature_image_crop: parseCrop(saved.feature_image_crop),
    };
  } catch {
    return DEFAULT_REGULAR_EVENT_EXTRAS;
  }
}

/**
 * Save the regular-event template. With `applyToUpcoming`, also overwrite the
 * extras of every regular event that hasn't ended yet (including ones that
 * were edited individually). Returns how many events were updated.
 */
export function setRegularEventTemplate(
  db: Database.Database,
  template: EventExtras,
  applyToUpcoming: boolean
): number {
  const row = extrasToRow(template);
  const stored: EventExtras = {
    ...row,
    social_links: parseSocialLinks(row.social_links),
    show_banner: !!row.show_banner,
    feature_image_crop: parseCrop(row.feature_image_crop),
  };
  return db.transaction(() => {
    db.prepare(
      "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(TEMPLATE_KEY, JSON.stringify(stored));
    if (!applyToUpcoming) return 0;
    const upcoming = (
      db.prepare("SELECT id, event_date, time FROM events WHERE custom = 0 AND cancelled = 0 AND event_date >= date('now', '-1 day')").all() as Pick<Event, "id" | "event_date" | "time">[]
    ).filter((e) => !isEventEnded(e));
    const update = db.prepare(
      `UPDATE events SET content = @content, social_links = @social_links, whatsapp_link = @whatsapp_link,
         whatsapp_note = @whatsapp_note, donation_link = @donation_link, donation_label = @donation_label,
         show_banner = @show_banner, feature_image_id = @feature_image_id, feature_image_crop = @feature_image_crop
       WHERE id = @id`
    );
    for (const e of upcoming) update.run({ ...row, id: e.id });
    return upcoming.length;
  })();
}

const DEFAULT_EVENT_HOUR = 10;
const DEFAULT_EVENT_MINUTE = 30;
const EVENT_END_HOURS_AFTER_START = 2;

/** Parse time string like "10:30am" or "14:00" to { hour, minute } in 24h. Default 10:30. */
function parseEventTime(timeStr: string | null | undefined): { hour: number; minute: number } {
  if (!timeStr || typeof timeStr !== "string") {
    return { hour: DEFAULT_EVENT_HOUR, minute: DEFAULT_EVENT_MINUTE };
  }
  const trimmed = timeStr.trim();
  const match = trimmed.match(/^(\d{1,2}):?(\d{2})\s*(am|pm)?$/i);
  if (!match) return { hour: DEFAULT_EVENT_HOUR, minute: DEFAULT_EVENT_MINUTE };
  let hour = parseInt(match[1], 10);
  const minute = Math.min(59, Math.max(0, parseInt(match[2], 10) || 0));
  const ampm = (match[3] || "").toLowerCase();
  if (ampm === "pm" && hour < 12) hour += 12;
  if (ampm === "am" && hour === 12) hour = 0;
  return { hour: Math.min(23, Math.max(0, hour)), minute };
}

/** True if the event’s start time + 2 hours is in the past (event has ended). */
/** True if the event start time is in the past (no more sign-ups). */
export function isEventStarted(event: { event_date: string; time?: string | null }): boolean {
  const [y, m, d] = event.event_date.split("-").map(Number);
  if (!y || !m || !d) return false;
  const { hour, minute } = parseEventTime(event.time);
  const start = new Date(y, m - 1, d, hour, minute, 0, 0);
  return Date.now() >= start.getTime();
}

/** Kick-off as unix seconds (server-local time, like the other event time helpers). */
export function eventStartTimestamp(event: { event_date: string; time?: string | null }): number {
  const [y, m, d] = event.event_date.split("-").map(Number);
  const { hour, minute } = parseEventTime(event.time);
  return Math.floor(new Date(y, (m || 1) - 1, d || 1, hour, minute, 0, 0).getTime() / 1000);
}

/** True if the event start time + 2 hours is in the past (event has ended). */
export function isEventEnded(event: { event_date: string; time?: string | null }): boolean {
  const [y, m, d] = event.event_date.split("-").map(Number);
  if (!y || !m || !d) return false;
  const { hour, minute } = parseEventTime(event.time);
  const start = new Date(y, m - 1, d, hour, minute, 0, 0);
  const end = new Date(start.getTime() + EVENT_END_HOURS_AFTER_START * 60 * 60 * 1000);
  return Date.now() > end.getTime();
}

/** True if the given YYYY-MM-DD date falls on a Saturday. */
export function isSaturdayEvent(eventDate: string): boolean {
  const [y, m, d] = eventDate.split("-").map(Number);
  if (!y || !m || !d) return false;
  return new Date(y, m - 1, d, 12, 0, 0, 0).getDay() === 6;
}

export type EventSignup = {
  id: number;
  event_id: number;
  user_id: number;
  created_at: number;
  guest_count?: number;
};

const DELETION_SWEEP_INTERVAL_MS = 15 * 60 * 1000;
let lastDeletionSweepAt = 0;
const CHECKIN_SWEEP_INTERVAL_MS = 30 * 1000;
let lastCheckinSweepAt = 0;

export function getDb(): Database.Database {
  if (!_db) {
    ensureDbDirectory();
    _db = createDb();
  }
  // Lazily sweep expired account deletions — throttled so it only runs the
  // check query at most once per interval, not on every request.
  const now = Date.now();
  if (now - lastDeletionSweepAt > DELETION_SWEEP_INTERVAL_MS) {
    lastDeletionSweepAt = now;
    sweepExpiredAccountDeletions(_db);
  }
  if (now - lastCheckinSweepAt > CHECKIN_SWEEP_INTERVAL_MS) {
    lastCheckinSweepAt = now;
    processCheckinDeadlines(_db);
  }
  return _db;
}

export function ensureDbDirectory() {
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

export function initDb(): Database.Database {
  ensureDbDirectory();
  _db = createDb();
  return _db;
}

// Weekdays that have recurring events, with their default start time.
// day: 0=Sun … 6=Sat. cutoff is the time after which "today" rolls to next week.
const RECURRING_EVENT_DAYS = [
  { day: 6, time: null as string | null, cutoffHour: 12, cutoffMinute: 0, label: "saturday" as const }, // Saturday, 10:30am default
  { day: 3, time: "6:20pm", cutoffHour: 18, cutoffMinute: 20, label: "wednesday" as const }, // Wednesday, 6:20pm
];

// Every day of the week, for the admin configuration UI. Only Saturday and
// Wednesday (above) actually have a schedule wired up to generate events —
// the rest exist so the toggle is future-ready, but flipping them on is a
// no-op today since there's no default time/cutoff configured for them.
export const ALL_WEEKDAYS = [
  { day: 1, label: "monday" as const, name: "Monday" },
  { day: 2, label: "tuesday" as const, name: "Tuesday" },
  { day: 3, label: "wednesday" as const, name: "Wednesday" },
  { day: 4, label: "thursday" as const, name: "Thursday" },
  { day: 5, label: "friday" as const, name: "Friday" },
  { day: 6, label: "saturday" as const, name: "Saturday" },
  { day: 0, label: "sunday" as const, name: "Sunday" },
];

export type RecurringDay = (typeof ALL_WEEKDAYS)[number]["label"];

const FUNCTIONAL_RECURRING_DAYS: RecurringDay[] = RECURRING_EVENT_DAYS.map((cfg) => cfg.label);

export type AutoCreateSetting = { enabled: boolean; pausedFrom: string | null };

/** Auto-creation defaults to on for Saturday/Wednesday, off for every other day. */
function defaultAutoCreateEnabled(day: RecurringDay): boolean {
  return FUNCTIONAL_RECURRING_DAYS.includes(day);
}

function getAutoCreatePausedFrom(db: Database.Database, day: RecurringDay): string | null {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(`auto_create_${day}_from`) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

/** Whether auto-creation of upcoming events is enabled for the given recurring day. */
export function isAutoCreateEnabled(db: Database.Database, day: RecurringDay): boolean {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(`auto_create_${day}`) as
    | { value: string }
    | undefined;
  return row ? row.value === "1" : defaultAutoCreateEnabled(day);
}

export function getAutoCreateSettings(db: Database.Database): Record<RecurringDay, AutoCreateSetting> {
  return Object.fromEntries(
    ALL_WEEKDAYS.map((cfg) => [
      cfg.label,
      { enabled: isAutoCreateEnabled(db, cfg.label), pausedFrom: getAutoCreatePausedFrom(db, cfg.label) },
    ])
  ) as Record<RecurringDay, AutoCreateSetting>;
}

/**
 * Enable/disable auto-creation for a recurring day from a given date onwards.
 * Disabling also deletes any already-created (non-custom) events for that
 * weekday on or after `fromDate`, since they're no longer wanted.
 */
export function setAutoCreateConfig(
  db: Database.Database,
  day: RecurringDay,
  enabled: boolean,
  fromDate: string
) {
  const setSetting = db.prepare(
    "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  );
  setSetting.run(`auto_create_${day}`, enabled ? "1" : "0");
  if (enabled) {
    db.prepare("DELETE FROM app_settings WHERE key = ?").run(`auto_create_${day}_from`);
  } else {
    setSetting.run(`auto_create_${day}_from`, fromDate);
    const weekday = ALL_WEEKDAYS.find((cfg) => cfg.label === day)!.day;
    db.prepare(
      "DELETE FROM events WHERE custom = 0 AND event_date >= ? AND CAST(strftime('%w', event_date) AS INTEGER) = ?"
    ).run(fromDate, weekday);
  }
}

/** Upcoming dates (YYYY-MM-DD) for a given weekday, skipping today if past the cutoff. */
function getNextWeekdayDates(
  count: number,
  targetDay: number,
  cutoffHour: number,
  cutoffMinute: number
): string[] {
  const dates: string[] = [];
  const now = new Date();
  const d = new Date(now);
  const daysUntil = (targetDay - d.getDay() + 7) % 7;
  const pastCutoff =
    now.getHours() > cutoffHour ||
    (now.getHours() === cutoffHour && now.getMinutes() >= cutoffMinute);
  if (daysUntil === 0 && pastCutoff) {
    d.setDate(d.getDate() + 7);
  } else {
    d.setDate(d.getDate() + (daysUntil || 7));
  }
  for (let i = 0; i < count; i++) {
    dates.push(d.toISOString().slice(0, 10));
    d.setDate(d.getDate() + 7);
  }
  return dates;
}

export function getNextSaturdays(count: number): string[] {
  return getNextWeekdayDates(count, 6, 12, 0);
}

/** Ensure the next `count` occurrences of every recurring event day exist. */
export function ensureRecurringEvents(db: Database.Database, count = 12) {
  // event_date is no longer globally unique (custom events can share a date
  // with a recurring one), so dedupe recurring events explicitly by checking
  // for an existing non-custom event on that date instead of relying on a
  // DB-level UNIQUE constraint.
  const existing = db.prepare("SELECT 1 FROM events WHERE event_date = ? AND custom = 0");
  const insert = db.prepare(
    `INSERT INTO events (event_date, time, content, social_links, whatsapp_link, whatsapp_note, donation_link, donation_label, show_banner, feature_image_id, feature_image_crop)
     VALUES (@event_date, @time, @content, @social_links, @whatsapp_link, @whatsapp_note, @donation_link, @donation_label, @show_banner, @feature_image_id, @feature_image_crop)`
  );
  const addHost = db.prepare("INSERT OR IGNORE INTO event_hosts (event_id, user_id) VALUES (?, ?)");
  let templateRow: ReturnType<typeof extrasToRow> | null = null;
  for (const cfg of RECURRING_EVENT_DAYS) {
    const enabled = isAutoCreateEnabled(db, cfg.label);
    const pausedFrom = enabled ? null : getAutoCreatePausedFrom(db, cfg.label);
    const dates = getNextWeekdayDates(count, cfg.day, cfg.cutoffHour, cfg.cutoffMinute);
    for (const date of dates) {
      if (!enabled && (pausedFrom === null || date >= pausedFrom)) continue;
      if (existing.get(date)) continue;
      templateRow ??= extrasToRow(getRegularEventTemplate(db));
      const created = insert.run({ ...templateRow, event_date: date, time: cfg.time });
      for (const uid of getRecurringHostIds(db, cfg.label)) addHost.run(created.lastInsertRowid, uid);
    }
  }
}

/** Back-compat wrapper: ensures all recurring (Saturday + Wednesday) events. */
export function ensureSaturdayEvents(db: Database.Database, count = 12) {
  ensureRecurringEvents(db, count);
}

/** True if the date falls on a recurring event day (Saturday or Wednesday). */
export function isEventDate(eventDate: string): boolean {
  const [y, m, d] = eventDate.split("-").map(Number);
  if (!y || !m || !d) return false;
  const day = new Date(y, m - 1, d, 12, 0, 0, 0).getDay();
  return RECURRING_EVENT_DAYS.some((cfg) => cfg.day === day);
}

export function updateEvent(
  db: Database.Database,
  eventId: number,
  updates: {
    event_date?: string;
    title?: string | null;
    description?: string | null;
    location?: string | null;
    time?: string | null;
    content?: string | null;
    featured?: boolean;
    extras?: EventExtras;
    coords?: { lat: number; lng: number } | null;
    /** Null or 0 means free. */
    entryFeePence?: number | null;
  }
) {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (updates.event_date !== undefined) {
    fields.push("event_date = ?");
    values.push(updates.event_date);
  }
  if (updates.title !== undefined) {
    fields.push("title = ?");
    values.push(updates.title || null);
  }
  if (updates.description !== undefined) {
    fields.push("description = ?");
    values.push(updates.description || null);
  }
  if (updates.location !== undefined) {
    fields.push("location = ?");
    values.push(updates.location || null);
  }
  if (updates.time !== undefined) {
    fields.push("time = ?");
    values.push(updates.time || null);
  }
  if (updates.content !== undefined) {
    fields.push("content = ?");
    values.push(updates.content || null);
  }
  if (updates.featured !== undefined) {
    fields.push("featured = ?");
    values.push(updates.featured ? 1 : 0);
  }
  if (updates.entryFeePence !== undefined) {
    fields.push("entry_fee_pence = ?");
    values.push(updates.entryFeePence && updates.entryFeePence > 0 ? Math.round(updates.entryFeePence) : null);
  }
  if (updates.coords !== undefined) {
    fields.push("location_lat = ?", "location_lng = ?");
    values.push(updates.coords?.lat ?? null, updates.coords?.lng ?? null);
  }
  if (updates.extras !== undefined) {
    // content is part of extras; it wins over a separately passed `content`.
    const row = extrasToRow(updates.extras);
    for (const [col, val] of Object.entries(row)) {
      const i = fields.indexOf(`${col} = ?`);
      if (i !== -1) {
        values[i] = val;
      } else {
        fields.push(`${col} = ?`);
        values.push(val);
      }
    }
  }
  if (fields.length === 0) return;
  values.push(eventId);
  db.prepare(`UPDATE events SET ${fields.join(", ")} WHERE id = ?`).run(...values);
}

/** Create a one-off admin event on any date (not restricted to the recurring Saturday/Wednesday slots). */
export function createCustomEvent(
  db: Database.Database,
  opts: {
    event_date: string;
    title?: string | null;
    description?: string | null;
    location?: string | null;
    time?: string | null;
    content?: string | null;
    featured?: boolean;
    extras?: EventExtras;
    coords?: { lat: number; lng: number } | null;
    /** Null or 0 means free. */
    entryFeePence?: number | null;
  }
): Event {
  const extras = extrasToRow(
    opts.extras ?? {
      content: opts.content ?? null,
      social_links: [],
      whatsapp_link: null,
      whatsapp_note: null,
      donation_link: null,
      donation_label: null,
      show_banner: false,
      feature_image_id: null,
      feature_image_crop: null,
    }
  );
  const run = db
    .prepare(
      `INSERT INTO events (event_date, title, description, location, time, featured, entry_fee_pence, custom,
         content, social_links, whatsapp_link, whatsapp_note, donation_link, donation_label, show_banner, feature_image_id, feature_image_crop)
       VALUES (@event_date, @title, @description, @location, @time, @featured, @entry_fee_pence, 1,
         @content, @social_links, @whatsapp_link, @whatsapp_note, @donation_link, @donation_label, @show_banner, @feature_image_id, @feature_image_crop)`
    )
    .run({
      event_date: opts.event_date,
      title: opts.title || null,
      description: opts.description || null,
      location: opts.location || null,
      time: opts.time || null,
      featured: opts.featured ? 1 : 0,
      entry_fee_pence: opts.entryFeePence && opts.entryFeePence > 0 ? Math.round(opts.entryFeePence) : null,
      ...extras,
    });
  if (opts.coords) {
    db.prepare("UPDATE events SET location_lat = ?, location_lng = ? WHERE id = ?").run(
      opts.coords.lat,
      opts.coords.lng,
      run.lastInsertRowid
    );
  }
  return db.prepare("SELECT * FROM events WHERE id = ?").get(run.lastInsertRowid) as Event;
}

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** Detect a supported image type from its first bytes (never trust the browser-supplied type). */
export function sniffImageMime(bytes: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (ascii(0, 4) === "GIF8") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(8, 12))) return "image/avif";
  return null;
}

export function saveImage(db: Database.Database, mime: string, data: Uint8Array): number {
  return Number(db.prepare("INSERT INTO images (mime, data) VALUES (?, ?)").run(mime, Buffer.from(data)).lastInsertRowid);
}

export function getImage(db: Database.Database, id: number): { mime: string; data: Buffer } | null {
  return (db.prepare("SELECT mime, data FROM images WHERE id = ?").get(id) as { mime: string; data: Buffer } | undefined) ?? null;
}

/** Delete uploaded images that no event and not the regular-event template points at. Call after saving. */
export function deleteUnusedImages(db: Database.Database): void {
  const templateImage = getRegularEventTemplate(db).feature_image_id ?? -1;
  db.prepare(
    `DELETE FROM images
     WHERE id != ? AND id NOT IN (SELECT feature_image_id FROM events WHERE feature_image_id IS NOT NULL)`
  ).run(templateImage);
}

/**
 * Usernames that used to host every event implicitly. Only used by the one-time
 * `hosts_materialized` migration, which turned them into ordinary hosts.
 */
const LEGACY_DEFAULT_HOST_USERNAMES = ["ArranGravestock", "Joel_Okoro"];

export type HostUser = {
  id: number;
  username: string;
  first_name: string | null;
  last_name: string | null;
  profile_emoji: string | null;
};

/** Hosts of an event, in the order they were chosen. */
export function getEventHosts(db: Database.Database, eventId: number): HostUser[] {
  return db
    .prepare(
      `SELECT u.id, u.username, u.first_name, u.last_name, u.profile_emoji
       FROM event_hosts h JOIN users u ON u.id = h.user_id
       WHERE h.event_id = ?
       ORDER BY h.rowid`
    )
    .all(eventId) as HostUser[];
}

export type HostCandidate = HostUser & { is_admin: number };

/** Every user who could host an event, admins first, then alphabetically by name. */
export function getHostCandidates(db: Database.Database): HostCandidate[] {
  return db
    .prepare(
      `SELECT id, username, first_name, last_name, profile_emoji, is_admin FROM users
       WHERE scheduled_deletion_at IS NULL
       ORDER BY is_admin DESC,
         LOWER(COALESCE(NULLIF(TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), ''), username))`
    )
    .all() as HostCandidate[];
}

/** Replace an event's hosts, keeping the given order. Unknown user ids are ignored. */
export function setEventHosts(db: Database.Database, eventId: number, userIds: number[]): void {
  const exists = db.prepare("SELECT 1 FROM users WHERE id = ?");
  const insert = db.prepare("INSERT OR IGNORE INTO event_hosts (event_id, user_id) VALUES (?, ?)");
  db.transaction(() => {
    db.prepare("DELETE FROM event_hosts WHERE event_id = ?").run(eventId);
    for (const uid of new Set(userIds)) {
      if (exists.get(uid)) insert.run(eventId, uid);
    }
  })();
}

/** Permanent hosts of a regular weekday, in the order they were chosen. */
export function getRecurringHostIds(db: Database.Database, day: RecurringDay): number[] {
  return (
    db
      .prepare(
        `SELECT r.user_id FROM recurring_hosts r JOIN users u ON u.id = r.user_id
         WHERE r.day = ? ORDER BY r.rowid`
      )
      .all(day) as { user_id: number }[]
  ).map((r) => r.user_id);
}

/** The regular weekdays that generate events, with their permanent hosts (admin configuration). */
export function getRecurringHostConfig(db: Database.Database): { day: RecurringDay; name: string; hostIds: number[] }[] {
  return RECURRING_EVENT_DAYS.map((cfg) => ({
    day: cfg.label,
    name: ALL_WEEKDAYS.find((d) => d.label === cfg.label)!.name,
    hostIds: getRecurringHostIds(db, cfg.label),
  }));
}

/**
 * Set a regular weekday's permanent hosts. With `applyToUpcoming`, upcoming
 * (not cancelled) events on that weekday get the change too: hosts removed from
 * the list are removed, new ones added, and hosts added to a single event by
 * hand are left alone. Returns how many events changed.
 */
export function setRecurringHosts(
  db: Database.Database,
  day: RecurringDay,
  userIds: number[],
  applyToUpcoming: boolean
): number {
  const weekday = ALL_WEEKDAYS.find((d) => d.label === day)?.day;
  if (weekday === undefined) return 0;
  const exists = db.prepare("SELECT 1 FROM users WHERE id = ?");
  const next = [...new Set(userIds)].filter((uid) => exists.get(uid));
  return db.transaction(() => {
    const previous = getRecurringHostIds(db, day);
    db.prepare("DELETE FROM recurring_hosts WHERE day = ?").run(day);
    const ins = db.prepare("INSERT OR IGNORE INTO recurring_hosts (day, user_id) VALUES (?, ?)");
    for (const uid of next) ins.run(day, uid);
    if (!applyToUpcoming) return 0;

    const removed = previous.filter((uid) => !next.includes(uid));
    const added = next.filter((uid) => !previous.includes(uid));
    if (removed.length === 0 && added.length === 0) return 0;
    const today = new Date().toISOString().slice(0, 10);
    const events = db
      .prepare(
        `SELECT id FROM events
         WHERE custom = 0 AND COALESCE(cancelled, 0) = 0 AND event_date >= ?
           AND CAST(strftime('%w', event_date) AS INTEGER) = ?`
      )
      .all(today, weekday) as { id: number }[];
    const del = db.prepare("DELETE FROM event_hosts WHERE event_id = ? AND user_id = ?");
    const add = db.prepare("INSERT OR IGNORE INTO event_hosts (event_id, user_id) VALUES (?, ?)");
    let changed = 0;
    for (const e of events) {
      let n = 0;
      for (const uid of removed) n += del.run(e.id, uid).changes;
      for (const uid of added) n += add.run(e.id, uid).changes;
      if (n) changed++;
    }
    return changed;
  })();
}

/** True if the user is a host of the event. */
export function isEventHost(db: Database.Database, eventId: number, userId: number): boolean {
  return getEventHosts(db, eventId).some((h) => h.id === userId);
}

/** Add or remove a user as an event host (via the event_hosts table). */
export function setEventHost(
  db: Database.Database,
  eventId: number,
  userId: number,
  isHost: boolean
): void {
  if (isHost) {
    db.prepare(
      "INSERT OR IGNORE INTO event_hosts (event_id, user_id) VALUES (?, ?)"
    ).run(eventId, userId);
  } else {
    db.prepare("DELETE FROM event_hosts WHERE event_id = ? AND user_id = ?").run(eventId, userId);
  }
}

/** 'update' / 'cancelled' are tied to an event; 'message' is sent directly to chosen users. */
/** 'checkin' is sent to everyone signed up when check-in opens, and carries a check-in button. */
export type NoticeKind = "update" | "cancelled" | "message" | "checkin";

export type Notice = {
  id: number;
  /** Null for direct messages. */
  event_id: number | null;
  message: string;
  created_at: number;
  created_by: number | null;
  kind: NoticeKind;
  important: boolean;
};

type NoticeRow = Omit<Notice, "important"> & { important: number };
const NOTICE_COLS = "n.id, n.event_id, n.message, n.created_at, n.created_by, n.kind, n.important";

/**
 * SQL condition: notice `n` is addressed to user @uid — either it's about an
 * event they signed up for, or it was sent to them directly.
 */
const NOTICE_VISIBLE_TO_USER = `(
  EXISTS (SELECT 1 FROM event_signups s WHERE s.event_id = n.event_id AND s.user_id = @uid)
  OR EXISTS (SELECT 1 FROM notice_recipients nr WHERE nr.notice_id = n.id AND nr.user_id = @uid)
)`;

export function createNotice(
  db: Database.Database,
  opts: { eventId: number; message: string; createdBy?: number; kind?: "update" | "cancelled" | "checkin" }
): Notice {
  const run = db
    .prepare("INSERT INTO notices (event_id, message, created_by, kind) VALUES (?, ?, ?, ?)")
    .run(opts.eventId, opts.message.trim(), opts.createdBy ?? null, opts.kind ?? "update");
  const row = db.prepare(`SELECT ${NOTICE_COLS} FROM notices n WHERE n.id = ?`).get(run.lastInsertRowid) as NoticeRow;
  return { ...row, important: row.important === 1 };
}

/**
 * Send an important notification straight to specific users (not tied to an
 * event). Returns how many recipients it went to.
 */
export function createDirectNotice(
  db: Database.Database,
  opts: { userIds: number[]; message: string; createdBy: number }
): number {
  const userIds = [...new Set(opts.userIds)];
  if (userIds.length === 0 || !opts.message.trim()) return 0;
  const existsStmt = db.prepare("SELECT 1 FROM users WHERE id = ?");
  const addRecipient = db.prepare("INSERT OR IGNORE INTO notice_recipients (notice_id, user_id) VALUES (?, ?)");
  return db.transaction(() => {
    const { lastInsertRowid } = db
      .prepare("INSERT INTO notices (event_id, message, created_by, kind, important) VALUES (NULL, ?, ?, 'message', 1)")
      .run(opts.message.trim(), opts.createdBy);
    let sent = 0;
    for (const uid of userIds) {
      if (!existsStmt.get(uid)) continue;
      addRecipient.run(lastInsertRowid, uid);
      sent++;
    }
    return sent;
  })();
}

export const DEFAULT_CANCELLATION_MESSAGE = "This event has been cancelled.";

/**
 * Cancel an event and notify everyone signed up for it via a 'cancelled'
 * notice (shown in their notification panel). Sign-ups are kept so the notice
 * still reaches them.
 */
export function cancelEvent(
  db: Database.Database,
  opts: { eventId: number; reason?: string | null; cancelledBy: number }
): void {
  db.transaction(() => {
    db.prepare("UPDATE events SET cancelled = 1 WHERE id = ?").run(opts.eventId);
    createNotice(db, {
      eventId: opts.eventId,
      message: opts.reason?.trim() || DEFAULT_CANCELLATION_MESSAGE,
      createdBy: opts.cancelledBy,
      kind: "cancelled",
    });
  })();
}

/** Event fields are null for direct messages. */
export type NoticeWithEvent = Notice & { event_date: string | null; event_title: string | null };
export type UserNotice = NoticeWithEvent & { read: boolean };

/**
 * Notifications addressed to the user (events they signed up for, including
 * cancelled ones, plus direct messages), newest first, each flagged
 * read/unread. Capped to the most recent `limit` so the panel stays small.
 */
export function getNoticesForUser(db: Database.Database, userId: number, limit = 50): UserNotice[] {
  const rows = db
    .prepare(
      `SELECT ${NOTICE_COLS}, e.event_date, e.title as event_title, (r.notice_id IS NOT NULL) AS read
       FROM notices n
       LEFT JOIN events e ON e.id = n.event_id
       LEFT JOIN notice_reads r ON r.notice_id = n.id AND r.user_id = @uid
       WHERE ${NOTICE_VISIBLE_TO_USER}
       ORDER BY n.created_at DESC, n.id DESC
       LIMIT @limit`
    )
    .all({ uid: userId, limit }) as (NoticeRow & { event_date: string | null; event_title: string | null; read: number })[];
  return rows.map((r) => ({ ...r, important: r.important === 1, read: r.read === 1 }));
}

export function markNoticeRead(db: Database.Database, userId: number, noticeId: number): void {
  db.prepare("INSERT OR IGNORE INTO notice_reads (user_id, notice_id) VALUES (?, ?)").run(userId, noticeId);
}

/** Mark every notification addressed to the user as read. */
export function markAllNoticesRead(db: Database.Database, userId: number): void {
  db.prepare(
    `INSERT OR IGNORE INTO notice_reads (user_id, notice_id)
     SELECT @uid, n.id FROM notices n WHERE ${NOTICE_VISIBLE_TO_USER}`
  ).run({ uid: userId });
}

/** True if the notice is addressed to the user (see NOTICE_VISIBLE_TO_USER). */
export function isNoticeForUser(db: Database.Database, noticeId: number, userId: number): boolean {
  return !!db
    .prepare(`SELECT 1 FROM notices n WHERE n.id = @id AND ${NOTICE_VISIBLE_TO_USER}`)
    .get({ id: noticeId, uid: userId });
}

/** Single notice by id with event info, or null */
export function getNoticeById(
  db: Database.Database,
  noticeId: number
): (NoticeWithEvent & { event_cancelled: boolean }) | null {
  const row = db
    .prepare(
      `SELECT ${NOTICE_COLS}, e.event_date, e.title as event_title, e.cancelled as event_cancelled
       FROM notices n
       LEFT JOIN events e ON e.id = n.event_id
       WHERE n.id = ?`
    )
    .get(noticeId) as
    | (NoticeRow & { event_date: string | null; event_title: string | null; event_cancelled: number | null })
    | undefined;
  return row ? { ...row, important: row.important === 1, event_cancelled: row.event_cancelled === 1 } : null;
}

/** All notices with event info and direct-message recipients, newest first (admin listing). */
export function getNoticesList(
  db: Database.Database
): (NoticeWithEvent & { recipient_count: number; recipient_names: string | null })[] {
  const rows = db
    .prepare(
      `SELECT ${NOTICE_COLS}, e.event_date, e.title as event_title,
         (SELECT COUNT(*) FROM notice_recipients nr WHERE nr.notice_id = n.id) AS recipient_count,
         (SELECT GROUP_CONCAT(username, ', ') FROM (
            SELECT u.username FROM notice_recipients nr JOIN users u ON u.id = nr.user_id
            WHERE nr.notice_id = n.id ORDER BY u.username LIMIT 3
         )) AS recipient_names
       FROM notices n
       LEFT JOIN events e ON e.id = n.event_id
       ORDER BY n.created_at DESC, n.id DESC`
    )
    .all() as (NoticeRow & {
    event_date: string | null;
    event_title: string | null;
    recipient_count: number;
    recipient_names: string | null;
  })[];
  return rows.map((r) => ({ ...r, important: r.important === 1 }));
}

export type OrganiserConversation = {
  id: number;
  user_id: number;
  created_at: number;
};

export type OrganiserMessage = {
  id: number;
  conversation_id: number;
  sender_id: number;
  message: string;
  created_at: number;
};

/** Get the member's single ongoing conversation with the organisers, creating it if needed. */
export function getOrCreateConversation(db: Database.Database, userId: number): OrganiserConversation {
  db.prepare(
    "INSERT INTO organiser_conversations (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING"
  ).run(userId);
  return db
    .prepare("SELECT id, user_id, created_at FROM organiser_conversations WHERE user_id = ?")
    .get(userId) as OrganiserConversation;
}

export function getConversationById(db: Database.Database, conversationId: number): OrganiserConversation | null {
  const row = db
    .prepare("SELECT id, user_id, created_at FROM organiser_conversations WHERE id = ?")
    .get(conversationId) as OrganiserConversation | undefined;
  return row ?? null;
}

export function addConversationMessage(
  db: Database.Database,
  opts: { conversationId: number; senderId: number; message: string }
): OrganiserMessage {
  const run = db
    .prepare("INSERT INTO organiser_messages (conversation_id, sender_id, message) VALUES (?, ?, ?)")
    .run(opts.conversationId, opts.senderId, opts.message.trim());
  const row = db
    .prepare("SELECT id, conversation_id, sender_id, message, created_at FROM organiser_messages WHERE id = ?")
    .get(run.lastInsertRowid) as OrganiserMessage;
  return row;
}

/** All messages in a conversation, oldest first, with sender info for rendering the thread. */
export function getConversationMessages(
  db: Database.Database,
  conversationId: number
): (OrganiserMessage & { username: string; is_admin: number; profile_emoji: string | null })[] {
  return db
    .prepare(
      `SELECT m.id, m.conversation_id, m.sender_id, m.message, m.created_at, u.username, u.is_admin, u.profile_emoji
       FROM organiser_messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.conversation_id = ?
       ORDER BY m.created_at ASC`
    )
    .all(conversationId) as (OrganiserMessage & { username: string; is_admin: number; profile_emoji: string | null })[];
}

/** Every conversation with the starting member's info and a preview of the latest message (for the admin list). */
export function getConversationsList(
  db: Database.Database
): {
  id: number;
  user_id: number;
  username: string;
  email: string;
  message_banned: number;
  last_message: string;
  last_message_at: number;
}[] {
  return db
    .prepare(
      `SELECT c.id, c.user_id, u.username, u.email, u.message_banned, m.message as last_message, m.created_at as last_message_at
       FROM organiser_conversations c
       JOIN users u ON u.id = c.user_id
       JOIN organiser_messages m ON m.id = (
         SELECT id FROM organiser_messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1
       )
       ORDER BY m.created_at DESC`
    )
    .all() as {
    id: number;
    user_id: number;
    username: string;
    email: string;
    message_banned: number;
    last_message: string;
    last_message_at: number;
  }[];
}

/** Everyone with admin access, for notifying them of a new message. */
export function getAdminRecipients(db: Database.Database): { id: number; username: string; email: string }[] {
  return db
    .prepare("SELECT id, username, email FROM users WHERE is_admin = 1")
    .all() as { id: number; username: string; email: string }[];
}

export const LATE_BLOCK_SECONDS = 7 * 24 * 60 * 60;

export type LateWarning = {
  signupId: number;
  eventId: number;
  eventDate: string;
  eventTitle: string | null;
  blocked: boolean;
  blockedUntil: number | null;
};

/** Most recent not-yet-dismissed "you were marked late" warning for the user, or null. */
export function getLateWarningForUser(db: Database.Database, userId: number): LateWarning | null {
  const row = db
    .prepare(
      `SELECT s.id as signupId, s.event_id as eventId, e.event_date as eventDate, e.title as eventTitle
       FROM event_signups s
       JOIN events e ON e.id = s.event_id
       WHERE s.user_id = ? AND s.attendance_status = 'late' AND s.late_ack = 0
       ORDER BY s.created_at DESC
       LIMIT 1`
    )
    .get(userId) as { signupId: number; eventId: number; eventDate: string; eventTitle: string | null } | undefined;
  if (!row) return null;
  const user = db.prepare("SELECT blocked_until FROM users WHERE id = ?").get(userId) as
    | { blocked_until: number | null }
    | undefined;
  return {
    ...row,
    blocked: isUserBlocked({ blocked_until: user?.blocked_until ?? null }),
    blockedUntil: user?.blocked_until ?? null,
  };
}

export function acknowledgeLateWarning(db: Database.Database, userId: number, signupId: number): void {
  db.prepare("UPDATE event_signups SET late_ack = 1 WHERE id = ? AND user_id = ?").run(signupId, userId);
}


// ---------------------------------------------------------------------------
// Check-in
// ---------------------------------------------------------------------------

/** Players have this long after check-in opens to check in. */
export const CHECKIN_WINDOW_SECONDS = 60 * 60;
/** Missing check-in blocks sign-ups for this long. */
export const CHECKIN_BLOCK_SECONDS = 7 * 24 * 60 * 60;
/** Hosts (not just admins) may open check-in from this long before kick-off. */
export const HOST_CHECKIN_LEAD_SECONDS = 60 * 60;
export const DEFAULT_CHECKIN_RADIUS_M = 300;

export type CheckinStatus = "checked_in" | "pending" | "rejected" | "missed";

export function getCheckinRadius(db: Database.Database): number {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'checkin_radius_m'").get() as
    | { value: string }
    | undefined;
  const n = row ? parseInt(row.value, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_CHECKIN_RADIUS_M;
}

export function setCheckinRadius(db: Database.Database, metres: number): void {
  db.prepare(
    "INSERT INTO app_settings (key, value) VALUES ('checkin_radius_m', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(String(Math.round(metres)));
}

/** Unix seconds by which players must have checked in, or null if check-in hasn't opened. */
export function checkinDeadline(event: Pick<Event, "checkin_started_at">): number | null {
  return event.checkin_started_at ? event.checkin_started_at + CHECKIN_WINDOW_SECONDS : null;
}

/** Block a user from signing up for a week (never shortens an existing, longer block). */
function blockForMissedCheckin(db: Database.Database, userId: number, now: number) {
  db.prepare(
    `UPDATE users SET blocked_until = ?, blocked_reason = 'missed_checkin'
     WHERE id = ? AND (blocked_until IS NULL OR blocked_until < ?)`
  ).run(now + CHECKIN_BLOCK_SECONDS, userId, now + CHECKIN_BLOCK_SECONDS);
}

/**
 * Mark a signup as missed: no check-in by the deadline (or a host rejected it
 * afterwards). Blocks the user for a week and tells them why.
 */
export function markCheckinMissed(db: Database.Database, event: Event, userId: number, notifyFrom: number): void {
  const now = Math.floor(Date.now() / 1000);
  db.prepare(
    `UPDATE event_signups SET checkin_status = 'missed',
       attendance_status = COALESCE(attendance_status, 'did_not_attend')
     WHERE event_id = ? AND user_id = ?`
  ).run(event.id, userId);
  blockForMissedCheckin(db, userId, now);
  const until = new Date((now + CHECKIN_BLOCK_SECONDS) * 1000).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  createDirectNotice(db, {
    userIds: [userId],
    createdBy: notifyFrom,
    message: `You didn't check in to ${event.title?.trim() || "the event"} on ${event.event_date}, so you can't sign up for events until ${until}.`,
  });
}

/**
 * Close any check-ins whose hour is up: everyone signed up who hasn't checked
 * in (and isn't waiting on a host) is marked missed and blocked. Idempotent.
 */
export function processCheckinDeadlines(db: Database.Database): void {
  const now = Math.floor(Date.now() / 1000);
  const due = db
    .prepare(
      `SELECT * FROM events
       WHERE checkin_started_at IS NOT NULL AND checkin_processed = 0 AND cancelled = 0
         AND checkin_started_at + ? <= ?`
    )
    .all(CHECKIN_WINDOW_SECONDS, now) as Event[];
  for (const event of due) {
    db.transaction(() => {
      const missed = db
        .prepare(
          `SELECT user_id FROM event_signups
           WHERE event_id = ? AND (checkin_status IS NULL OR checkin_status = 'rejected')`
        )
        .all(event.id) as { user_id: number }[];
      for (const { user_id } of missed) markCheckinMissed(db, event, user_id, event.checkin_started_by ?? user_id);
      db.prepare("UPDATE events SET checkin_processed = 1 WHERE id = ?").run(event.id);
    })();
    console.log(`[checkin] Closed check-in for event ${event.id}`);
  }
}

/** A player's live check-in state for one event, for check-in buttons outside the event page. */
export type UserCheckinState = {
  eventId: number;
  open: boolean;
  deadline: number | null;
  status: CheckinStatus | null;
};

/** Check-in state for this user across the given events (only events they're signed up for). */
export function getCheckinStatesForUser(
  db: Database.Database,
  userId: number,
  eventIds: number[]
): Record<number, UserCheckinState> {
  const ids = [...new Set(eventIds)];
  if (ids.length === 0) return {};
  const rows = db
    .prepare(
      `SELECT e.id, e.checkin_started_at, e.checkin_processed, e.cancelled, s.checkin_status
       FROM events e JOIN event_signups s ON s.event_id = e.id AND s.user_id = ?
       WHERE e.id IN (${ids.map(() => "?").join(",")})`
    )
    .all(userId, ...ids) as {
    id: number;
    checkin_started_at: number | null;
    checkin_processed: number;
    cancelled: number;
    checkin_status: CheckinStatus | null;
  }[];
  const now = Math.floor(Date.now() / 1000);
  return Object.fromEntries(
    rows.map((r) => {
      const deadline = r.checkin_started_at ? r.checkin_started_at + CHECKIN_WINDOW_SECONDS : null;
      return [
        r.id,
        {
          eventId: r.id,
          deadline,
          open: !!deadline && !r.checkin_processed && !r.cancelled && now < deadline,
          status: r.checkin_status,
        },
      ];
    })
  );
}
