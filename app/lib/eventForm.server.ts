import type Database from "better-sqlite3";
import { parseCrop, MAX_ENTRY_FEE_PENCE, type EventExtras } from "./eventExtras";
import { MAX_IMAGE_BYTES, saveImage, sniffImageMime } from "./db.server";

function text(formData: FormData, name: string): string | null {
  const v = formData.get(name);
  return typeof v === "string" ? v.trim() || null : null;
}

/** Coordinates of the picked location (LocationPicker's location_lat/location_lng), if any. */
export function parseLocationCoords(formData: FormData): { lat: number; lng: number } | null {
  const lat = parseFloat(String(formData.get("location_lat") ?? ""));
  const lng = parseFloat(String(formData.get("location_lng") ?? ""));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/**
 * The entry fee field, in pence. Empty or 0 means free (null).
 * Accepts "5", "5.5", "5.50" and "£5".
 */
export function parseEntryFee(formData: FormData): { pence: number | null; error?: string } {
  const raw = String(formData.get("entry_fee") ?? "").trim().replace(/^£/, "").trim();
  if (!raw) return { pence: null };
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    return { pence: null, error: "Entry fee must be an amount in pounds, like 5 or 4.50. Leave it empty for free." };
  }
  const pence = Math.round(parseFloat(raw) * 100);
  if (pence > MAX_ENTRY_FEE_PENCE) return { pence: null, error: "Entry fee can't be more than £1,000." };
  return { pence: pence > 0 ? pence : null };
}

/** User ids submitted by the HostPicker. */
export function parseHostIds(formData: FormData): number[] {
  return formData
    .getAll("host_ids")
    .map((v) => parseInt(String(v), 10))
    .filter((n) => !Number.isNaN(n));
}

/** Read the fields rendered by <EventExtrasFields>. URLs are validated when saved (see extrasToRow). */
export function parseEventExtras(formData: FormData): EventExtras {
  const urls = formData.getAll("social_url");
  const labels = formData.getAll("social_label");
  return {
    content: text(formData, "content"),
    social_links: urls
      .map((u, i) => ({ url: String(u).trim(), label: String(labels[i] ?? "").trim().slice(0, 80) }))
      .filter((l) => l.url)
      .slice(0, 12),
    whatsapp_link: text(formData, "whatsapp_link"),
    whatsapp_note: text(formData, "whatsapp_note")?.slice(0, 1000) ?? null,
    donation_link: text(formData, "donation_link"),
    donation_label: text(formData, "donation_label")?.slice(0, 80) ?? null,
    show_banner: formData.get("show_banner") === "on",
    feature_image_id: null, // set by parseEventExtrasWithImage
    feature_image_crop: parseCrop(formData.get("feature_image_crop")),
  };
}

/**
 * parseEventExtras plus the feature image: a newly uploaded file replaces the
 * current image, "remove_feature_image" clears it, otherwise it's kept.
 */
export async function parseEventExtrasWithImage(
  formData: FormData,
  db: Database.Database,
  currentImageId: number | null
): Promise<{ extras: EventExtras; error?: string }> {
  const extras = parseEventExtras(formData);
  extras.feature_image_id = formData.get("remove_feature_image") === "on" ? null : currentImageId;
  const file = formData.get("feature_image");
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_IMAGE_BYTES) {
      return { extras, error: `That image is too big — please use one under ${MAX_IMAGE_BYTES / 1024 / 1024} MB.` };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = sniffImageMime(bytes);
    if (!mime) return { extras, error: "The feature image must be a JPEG, PNG, WebP, AVIF or GIF." };
    extras.feature_image_id = saveImage(db, mime, bytes);
  }
  return { extras };
}
