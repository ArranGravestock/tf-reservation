import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { redirect } from "react-router";
import { getDb, isReservedUsername, type User } from "./db.server";
import { getSession, commitSession, destroySession } from "./session.server";
import { isEmailConfigured, sendPasswordResetEmail } from "./email.server";
import { validatePassword } from "./password";
import { clearHits, clientIp, isLimited, recordHit } from "./rateLimit.server";

const SALT_ROUNDS = 10;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, SALT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function getUserId(request: Request): Promise<number | null> {
  const session = await getSession(request);
  const raw = session.get("userId");
  const userId = typeof raw === "string" ? parseInt(raw, 10) : raw;
  if (typeof userId !== "number" || !userId) return null;
  // Changing a password bumps session_version, which signs out every older session.
  // Sessions from before this check carry no version and count as 0.
  const row = getDb().prepare("SELECT session_version FROM users WHERE id = ?").get(userId) as
    | { session_version: number }
    | undefined;
  if (!row || row.session_version !== (session.get("sessionVersion") ?? 0)) return null;
  return userId;
}

/** Cookie for a session that is valid for the user's current session_version. */
async function sessionHeaders(request: Request, userId: number): Promise<Headers> {
  const row = getDb().prepare("SELECT session_version FROM users WHERE id = ?").get(userId) as { session_version: number };
  const session = await getSession(request);
  session.set("userId", userId);
  session.set("sessionVersion", row.session_version);
  const headers = new Headers();
  headers.set("Set-Cookie", await commitSession(session));
  return headers;
}

/** Keep this device signed in after a password change has signed out the others. */
export const refreshSession = sessionHeaders;

export async function getUser(request: Request): Promise<User | null> {
  const userId = await getUserId(request);
  if (!userId) return null;
  const db = getDb();
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as User | undefined;
  return row ?? null;
}

export async function requireUserId(request: Request): Promise<number> {
  const userId = await getUserId(request);
  if (!userId) throw redirect("/login");
  return userId;
}

export async function requireVerifiedUser(request: Request): Promise<User> {
  const user = await getUser(request);
  if (!user) throw redirect("/login");
  // Allow access once the account has ever been verified. Changing email resets
  // `email_verified` (and triggers a re-verification email) but must not lock a
  // previously verified user out of browsing or signing up.
  if (!user.email_verified && !(user as { ever_verified?: number }).ever_verified) {
    throw redirect("/verify-email");
  }
  return user;
}

export function isAdmin(user: User): boolean {
  return !!(user as { is_admin?: number }).is_admin;
}

export async function requireAdmin(request: Request): Promise<User> {
  const user = await requireVerifiedUser(request);
  if (!isAdmin(user)) throw new Response("Forbidden", { status: 403 });
  return user;
}

/** Super admins are the only ones who can grant or revoke admin status. */
export function isSuperAdmin(user: User): boolean {
  return !!(user as { is_super_admin?: number }).is_super_admin;
}

export async function requireSuperAdmin(request: Request): Promise<User> {
  const user = await requireVerifiedUser(request);
  if (!isSuperAdmin(user)) throw new Response("Forbidden", { status: 403 });
  return user;
}

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
// Compared against when the user doesn't exist, so response time doesn't reveal which accounts do.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), SALT_ROUNDS);

export async function login(
  request: Request,
  identifier: string,
  password: string
): Promise<{ error: string } | { headers: Headers }> {
  const db = getDb();
  // Accept either a username or an email address (both case-insensitive).
  const normalized = identifier.trim().toLowerCase();
  const ip = clientIp(request);
  const ipKey = `login:ip:${ip}`;
  const pairKey = `login:pair:${ip}:${normalized}`;
  if (isLimited(pairKey, 8, LOGIN_WINDOW_MS) || isLimited(ipKey, 40, LOGIN_WINDOW_MS)) {
    return { error: "Too many attempts. Please wait 15 minutes and try again." };
  }
  // Count the attempt before the (slow) password check so parallel guesses can't slip through.
  recordHit(ipKey);
  recordHit(pairKey);
  const user = db
    .prepare("SELECT * FROM users WHERE LOWER(username) = ? OR LOWER(email) = ?")
    .get(normalized, normalized) as User | undefined;
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) return { error: "Invalid username or password" };
  clearHits(pairKey);
  return { headers: await sessionHeaders(request, user.id) };
}

export async function logout(request: Request): Promise<Headers> {
  const session = await getSession(request);
  const headers = new Headers();
  headers.set("Set-Cookie", await destroySession(session));
  return headers;
}

export function createVerificationToken(): { token: string; expires: number } {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = Date.now() + 24 * 60 * 60 * 1000; // 24h
  return { token, expires };
}

const RESET_TOKEN_EXPIRY_MS = 60 * 60 * 1000; // 1 hour

export function createPasswordResetToken(): { token: string; expires: number } {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = Date.now() + RESET_TOKEN_EXPIRY_MS;
  return { token, expires };
}

export function createAccountDeletionToken(): { token: string; expires: number } {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = Date.now() + 24 * 60 * 60 * 1000; // 24h
  return { token, expires };
}

/** Request password reset: find user by email, set token, and send reset link. In dev, logs link to console. */
export async function requestPasswordReset(request: Request, email: string): Promise<{ error?: string; ok?: true }> {
  const db = getDb();
  const normalized = String(email).trim().toLowerCase();
  if (!normalized) return { error: "Please enter your email address." };
  const ipKey = `reset:ip:${clientIp(request)}`;
  const emailKey = `reset:email:${normalized}`;
  const hour = 60 * 60 * 1000;
  // Same answer as a successful request, so this doesn't reveal anything either.
  if (isLimited(ipKey, 10, hour) || isLimited(emailKey, 3, hour)) return { ok: true };
  recordHit(ipKey);
  recordHit(emailKey);
  const user = db.prepare("SELECT id, email FROM users WHERE email = ?").get(normalized) as
    | { id: number; email: string }
    | undefined;
  if (!user) {
    // Don't reveal whether the email exists
    return { ok: true };
  }
  const { token, expires } = createPasswordResetToken();
  db.prepare("UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?").run(
    token,
    expires,
    user.id
  );
  const baseUrl = process.env.ORIGIN ?? "http://localhost:5173";
  const resetUrl = `${baseUrl}/reset-password?token=${token}`;
  if (isEmailConfigured()) {
    try {
      await sendPasswordResetEmail(user.email, resetUrl);
    } catch (err) {
      // Log but still return ok so we don't reveal the address exists or 500 the page.
      console.error(`[auth] Failed to send password reset email to ${user.email}:`, err);
    }
  } else {
    console.log("[dev] Password reset link:", resetUrl);
  }
  return { ok: true };
}

/** Validate reset token and set new password. Returns error message or null on success. */
export async function resetPasswordWithToken(
  token: string,
  newPassword: string
): Promise<{ error: string } | null> {
  const t = String(token).trim();
  if (!t) return { error: "Invalid or expired reset link." };
  const db = getDb();
  const user = db
    .prepare(
      "SELECT id, username, email FROM users WHERE reset_token = ? AND reset_token_expires > ?"
    )
    .get(t, Date.now()) as { id: number; username: string; email: string } | undefined;
  if (!user) return { error: "Invalid or expired reset link. Please request a new one." };
  const pwError = validatePassword(newPassword, { username: user.username, email: user.email });
  if (pwError) return { error: pwError };
  const hash = await hashPassword(newPassword);
  // Clicking a reset link delivered to the user's inbox proves they control the
  // email address, so treat the account as verified on a successful reset.
  db.prepare(
    "UPDATE users SET password_hash = ?, session_version = session_version + 1, reset_token = NULL, reset_token_expires = NULL, email_verified = 1, ever_verified = 1, verification_token = NULL, verification_expires = NULL WHERE id = ?"
  ).run(hash, user.id);
  return null;
}

export async function updateUserProfile(
  userId: number,
  options: {
    firstName?: string | null;
    lastName?: string | null;
    username?: string;
    email?: string;
    profileEmoji?: string | null;
    currentPassword?: string;
    newPassword?: string;
  }
): Promise<{ error: string } | null> {
  const db = getDb();
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as User | undefined;
  if (!user) return { error: "User not found" };

  const emailChanging =
    options.email !== undefined && options.email.trim().toLowerCase() !== (user.email ?? "");
  const passwordChanging =
    options.newPassword !== undefined && options.newPassword.length > 0;
  const needsVerification = emailChanging || passwordChanging;
  if (needsVerification) {
    if (!options.currentPassword || options.currentPassword.trim() === "") {
      return { error: "Current password is required to change email or password." };
    }
    const ok = await verifyPassword(options.currentPassword, user.password_hash);
    if (!ok) return { error: "Current password is incorrect." };
  }

  if (options.firstName !== undefined) {
    const v = options.firstName === "" ? null : String(options.firstName).trim().slice(0, 100);
    db.prepare("UPDATE users SET first_name = ? WHERE id = ?").run(v, userId);
  }
  if (options.lastName !== undefined) {
    const v = options.lastName === "" ? null : String(options.lastName).trim().slice(0, 100);
    db.prepare("UPDATE users SET last_name = ? WHERE id = ?").run(v, userId);
  }

  if (options.profileEmoji !== undefined && options.profileEmoji !== null && String(options.profileEmoji).trim() !== "") {
    const emoji = String(options.profileEmoji).trim().slice(0, 8);
    db.prepare("UPDATE users SET profile_emoji = ? WHERE id = ?").run(emoji, userId);
  }

  if (options.username !== undefined) {
    const u = String(options.username).trim();
    if (u.length < 2) return { error: "Username must be at least 2 characters." };
    if (
      u.toLowerCase() !== user.username.toLowerCase() &&
      db.prepare("SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)").get(u)
    ) {
      return { error: "Username is already taken." };
    }
    if (u.toLowerCase() !== user.username.toLowerCase() && isReservedUsername(db, u)) {
      return { error: "Username is already taken." };
    }
    db.prepare("UPDATE users SET username = ? WHERE id = ?").run(u, userId);
  }

  if (options.email !== undefined) {
    const e = String(options.email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return { error: "Please enter a valid email address." };
    if (e !== user.email && db.prepare("SELECT 1 FROM users WHERE email = ?").get(e)) {
      return { error: "An account with this email already exists." };
    }
    db.prepare(
      "UPDATE users SET email = ?, email_verified = 0, verification_token = NULL, verification_expires = NULL WHERE id = ?"
    ).run(e, userId);
  }

  if (options.newPassword !== undefined && options.newPassword.length > 0) {
    const pwError = validatePassword(options.newPassword, {
      username: user.username,
      email: user.email,
    });
    if (pwError) return { error: pwError };
    const hash = await hashPassword(options.newPassword);
    db.prepare("UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?").run(hash, userId);
  }

  return null;
}
