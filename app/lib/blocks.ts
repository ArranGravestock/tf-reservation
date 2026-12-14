/** Client-safe wording for a sign-up block, by its reason (users.blocked_reason). */
export function blockedMessage(blockedUntil: number, reason: string | null | undefined): string {
  const until = new Date(blockedUntil * 1000).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const why =
    reason === "missed_checkin"
      ? " because you didn't check in to an event you signed up for"
      : reason === "admin"
        ? ""
        : " due to repeated lateness";
  return `You're blocked from signing up for events until ${until}${why}.`;
}
