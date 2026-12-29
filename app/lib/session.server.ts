import { createCookieSessionStorage } from "react-router";

const configuredSecret = process.env.SESSION_SECRET?.trim();
// The fallback is public (it's in the repo), so anyone could forge a login with it.
if (!configuredSecret && process.env.NODE_ENV === "production") {
  throw new Error("SESSION_SECRET must be set in production.");
}
const sessionSecret = configuredSecret || "dev-secret-change-in-production";

export const sessionStorage = createCookieSessionStorage({
  cookie: {
    name: "__session",
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secrets: [sessionSecret],
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  },
});

export async function getSession(request: Request) {
  const cookie = request.headers.get("Cookie");
  return sessionStorage.getSession(cookie);
}

export async function commitSession(session: Awaited<ReturnType<typeof sessionStorage.getSession>>) {
  return sessionStorage.commitSession(session);
}

export async function destroySession(session: Awaited<ReturnType<typeof sessionStorage.getSession>>) {
  return sessionStorage.destroySession(session);
}
