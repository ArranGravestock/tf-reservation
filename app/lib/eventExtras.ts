// Shared (client + server) shapes for the editable extras on an event page:
// social links, WhatsApp group, donation link and the banner image.

export type SocialLink = { url: string; label: string };

export type SocialPlatform = "facebook" | "instagram" | "youtube" | "tiktok" | "x" | "strava" | "whatsapp" | "link";

/** Editable event-page extras, as stored on an event and in the regular-event template. */
export type EventExtras = {
  content: string | null;
  social_links: SocialLink[];
  whatsapp_link: string | null;
  whatsapp_note: string | null;
  donation_link: string | null;
  donation_label: string | null;
  show_banner: boolean;
  /** Uploaded image (served at /images/:id) shown at the top of the event page; replaces the football banner. */
  feature_image_id: number | null;
  /** Which part of the feature image to show in the 21:9 banner; null = centred. */
  feature_image_crop: ImageCrop | null;
};

/**
 * Shape the crop is chosen at: the feature-image frame on a desktop screen
 * (~980×280). Narrower screens show a slice of it centred on the same spot.
 */
export const BANNER_ASPECT = 7 / 2;

/** A crop rectangle as fractions (0–1) of the original image's width/height. */
export type ImageCrop = { x: number; y: number; w: number; h: number };

/** Validate an untrusted crop (e.g. from a form or the DB); returns null if unusable. */
export function parseCrop(raw: unknown): ImageCrop | null {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object") return null;
  const { x, y, w, h } = v as Record<string, unknown>;
  const nums = [x, y, w, h];
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const c = { x: x as number, y: y as number, w: w as number, h: h as number };
  const eps = 1e-6;
  if (c.w <= 0.01 || c.h <= 0.01 || c.w > 1 + eps || c.h > 1 + eps) return null;
  if (c.x < -eps || c.y < -eps || c.x + c.w > 1 + eps || c.y + c.h > 1 + eps) return null;
  return c;
}

export function imageUrl(id: number) {
  return `/images/${id}`;
}

export function socialPlatform(url: string): SocialPlatform {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "link";
  }
  if (host.endsWith("facebook.com") || host === "fb.com") return "facebook";
  if (host.endsWith("instagram.com")) return "instagram";
  if (host.endsWith("youtube.com") || host === "youtu.be") return "youtube";
  if (host.endsWith("tiktok.com")) return "tiktok";
  if (host === "x.com" || host.endsWith("twitter.com")) return "x";
  if (host.endsWith("strava.com")) return "strava";
  if (host.endsWith("whatsapp.com") || host === "wa.me") return "whatsapp";
  return "link";
}

/** A readable default label for a link: "@handle" for social profiles, otherwise the domain. */
export function defaultSocialLabel(url: string): string {
  try {
    const u = new URL(url);
    const first = u.pathname.split("/").filter(Boolean)[0];
    const platform = socialPlatform(url);
    if (first && platform !== "link" && platform !== "whatsapp") return first.startsWith("@") ? first : `@${first}`;
    return u.hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Accept only http(s) URLs; returns the normalised URL or null. */
export function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let v = raw.trim();
  if (!v) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = `https://${v}`;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function parseSocialLinks(json: string | null | undefined): SocialLink[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((l) => ({ url: cleanUrl(l?.url), label: typeof l?.label === "string" ? l.label.trim() : "" }))
      .filter((l): l is SocialLink => !!l.url);
  } catch {
    return [];
  }
}

/** Placeholders admins can use in event content; filled in when the page is shown. */
export const CONTENT_PLACEHOLDERS = ["{{time}}", "{{location}}", "{{date}}"] as const;

export function fillContentPlaceholders(
  content: string,
  values: { time: string; location: string; date: string }
): string {
  return content
    .replaceAll("{{time}}", values.time)
    .replaceAll("{{location}}", values.location)
    .replaceAll("{{date}}", values.date);
}

/** Largest entry fee accepted from the form: £1,000. */
export const MAX_ENTRY_FEE_PENCE = 100_000;

/** "Free" for no fee, else "£5" / "£5.50". */
export function formatEntryFee(pence: number | null | undefined): string {
  if (!pence || pence <= 0) return "Free";
  return pence % 100 === 0 ? `£${pence / 100}` : `£${(pence / 100).toFixed(2)}`;
}

/** Fee as the edit form shows it: "5" or "5.50"; empty when free. */
export function entryFeeInputValue(pence: number | null | undefined): string {
  if (!pence || pence <= 0) return "";
  return pence % 100 === 0 ? String(pence / 100) : (pence / 100).toFixed(2);
}
