import { useEffect, useRef, useState } from "react";
import { ImageCropper } from "~/components/ImageCropper";
import { PlatformIcon } from "~/components/SocialLinks";
import {
  defaultSocialLabel,
  imageUrl,
  socialPlatform,
  type EventExtras,
  type ImageCrop,
  type SocialLink,
} from "~/lib/eventExtras";

// The editable extras on an event page, as separate fields so each form can
// lay them out in the same order as the event page. They're read on the
// server by parseEventExtrasWithImage(), so the surrounding <Form> must use
// encType="multipart/form-data".

type FieldProps = {
  defaults?: Partial<EventExtras>;
  inputClass: string;
  labelClass: string;
};

const hintClass = "mt-1.5 text-[13px] text-neutral-500 dark:text-neutral-400";

/** Longest side, in pixels, that uploads are scaled down to before sending. */
const MAX_UPLOAD_DIMENSION = 2400;

/**
 * Scale a large photo down in the browser before upload: banners never need
 * more than ~2400px, and phone photos are often 5–10 MB. GIFs are left alone
 * (canvas would drop the animation), as is anything already small.
 */
async function shrinkImage(file: File): Promise<File> {
  if (file.type === "image/gif") return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_UPLOAD_DIMENSION / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 2 * 1024 * 1024) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file; // unsupported in this browser: send the original
  }
}

export function FeatureImageField({ defaults = {}, labelClass }: Omit<FieldProps, "inputClass">) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [newImage, setNewImage] = useState<{ url: string; name: string } | null>(null);
  const [processing, setProcessing] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [crop, setCrop] = useState<ImageCrop | null>(defaults.feature_image_crop ?? null);
  const currentImage = defaults.feature_image_id && !removed ? imageUrl(defaults.feature_image_id) : null;
  const shownImage = newImage?.url ?? currentImage;

  // Free the local preview URL when it's replaced or the form unmounts.
  useEffect(() => () => {
    if (newImage) URL.revokeObjectURL(newImage.url);
  }, [newImage]);

  async function onPickImage(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const picked = input.files?.[0];
    if (!picked) return;
    setProcessing(true);
    const file = await shrinkImage(picked);
    if (file !== picked) {
      // Swap the smaller version into the input so it's what gets submitted.
      try {
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
      } catch {
        // Older browsers can't set files; the original is uploaded instead.
      }
    }
    const sent = input.files?.[0] ?? picked;
    setNewImage({ url: URL.createObjectURL(sent), name: picked.name });
    setCrop(null);
    setRemoved(false);
    setProcessing(false);
  }

  function removeImage() {
    if (fileRef.current) fileRef.current.value = "";
    setNewImage(null);
    setCrop(null);
    if (defaults.feature_image_id) setRemoved(true);
  }

  const overlayButton =
    "rounded-lg bg-white/95 dark:bg-neutral-900/90 px-3 py-1.5 text-[14px] font-medium shadow-sm hover:bg-white dark:hover:bg-neutral-900";

  return (
    <fieldset>
      <legend className={labelClass}>Feature image</legend>
      {removed && <input type="hidden" name="remove_feature_image" value="on" />}
      {shownImage && crop && <input type="hidden" name="feature_image_crop" value={JSON.stringify(crop)} />}
      <input
        ref={fileRef}
        id="feature_image"
        type="file"
        name="feature_image"
        accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
        onChange={onPickImage}
        className="sr-only"
      />
      {shownImage ? (
        <ImageCropper key={shownImage} src={shownImage} crop={crop} onChange={setCrop}>
          <label htmlFor="feature_image" className={`${overlayButton} text-neutral-800 dark:text-neutral-100`}>
            Replace
          </label>
          <button type="button" onClick={removeImage} className={`${overlayButton} text-red-600 dark:text-red-400`}>
            Remove
          </button>
        </ImageCropper>
      ) : (
        <label
          htmlFor="feature_image"
          className="flex aspect-[7/2] min-h-[140px] flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-neutral-300 dark:border-neutral-600 text-neutral-500 dark:text-neutral-400 hover:border-[#f56772] hover:text-[#f56772] transition-colors"
        >
          {processing ? (
            <span className="text-[14px] font-medium">Preparing image…</span>
          ) : (
            <>
              <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <circle cx="8.5" cy="10" r="1.5" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 15l-5-5-8 9" />
              </svg>
              <span className="text-[14px] font-medium">Upload an image</span>
              <span className="text-[12px] px-4 text-center">
                JPEG, PNG, WebP, AVIF or GIF. You can drag and zoom to choose the crop afterwards.
              </span>
            </>
          )}
        </label>
      )}
      {newImage && <p className={hintClass}>New image: {newImage.name} — uploaded when you save.</p>}
    </fieldset>
  );
}

/** "Show the football image" — only meaningful without a feature image. */
export function FootballBannerField({ defaults = {} }: Pick<FieldProps, "defaults">) {
  return (
    <label className="flex items-center gap-2.5 text-[15px] text-neutral-700 dark:text-neutral-300">
      <input
        type="checkbox"
        name="show_banner"
        defaultChecked={!!defaults.show_banner}
        className="rounded border-neutral-300 dark:border-neutral-600 text-[#f56772] focus:ring-[#f56772]"
      />
      Show the football image when there&apos;s no feature image
    </label>
  );
}

let rowKey = 0;
type Row = SocialLink & { key: number };

export function SocialLinksField({ defaults = {}, inputClass, labelClass }: FieldProps) {
  const [rows, setRows] = useState<Row[]>(() => (defaults.social_links ?? []).map((l) => ({ ...l, key: rowKey++ })));

  function update(key: number, patch: Partial<SocialLink>) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  function moveUp(index: number) {
    setRows((rs) => {
      const next = [...rs];
      const [r] = next.splice(index, 1);
      next.splice(index - 1, 0, r);
      return next;
    });
  }

  const iconButton =
    "grid h-9 w-9 shrink-0 place-items-center rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-700 hover:text-neutral-900 dark:hover:text-white disabled:opacity-30 disabled:pointer-events-none";

  return (
    <fieldset>
      <legend className={labelClass}>Social links</legend>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={r.key} className="flex items-center gap-2">
            <PlatformIcon platform={socialPlatform(r.url)} />
            <input
              type="url"
              name="social_url"
              value={r.url}
              onChange={(e) => update(r.key, { url: e.target.value })}
              placeholder="https://instagram.com/…"
              aria-label={`Link ${i + 1} URL`}
              className={`${inputClass} min-w-0 flex-[3]`}
            />
            <input
              type="text"
              name="social_label"
              value={r.label}
              onChange={(e) => update(r.key, { label: e.target.value })}
              placeholder={r.url ? defaultSocialLabel(r.url) : "Label"}
              aria-label={`Link ${i + 1} label`}
              className={`${inputClass} min-w-0 flex-[2]`}
            />
            <button type="button" className={iconButton} onClick={() => moveUp(i)} disabled={i === 0} aria-label="Move up">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 15l7-7 7 7" />
              </svg>
            </button>
            <button
              type="button"
              className={iconButton}
              onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
              aria-label={`Remove link ${i + 1}`}
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
                <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => setRows((rs) => [...rs, { url: "", label: "", key: rowKey++ }])}
        className="mt-2 inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[14px] font-medium text-[#f56772] hover:bg-[#f56772]/10"
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden>
          <path strokeLinecap="round" d="M12 5v14M5 12h14" />
        </svg>
        Add link
      </button>
      <p className={hintClass}>
        Facebook, Instagram, YouTube, TikTok, X and Strava get their own icon. Leave a label blank to use the handle.
      </p>
    </fieldset>
  );
}

export function DonationField({ defaults = {}, inputClass, labelClass }: FieldProps) {
  return (
    <fieldset>
      <legend className={labelClass}>
        Donations <span className="font-normal">— leave the link empty to hide</span>
      </legend>
      <div className="flex flex-wrap gap-3">
        <input
          type="url"
          name="donation_link"
          defaultValue={defaults.donation_link ?? ""}
          placeholder="https://monzo.me/…"
          aria-label="Donation link"
          className={`${inputClass} flex-[3] min-w-[200px]`}
        />
        <input
          type="text"
          name="donation_label"
          defaultValue={defaults.donation_label ?? ""}
          placeholder="Donate"
          aria-label="Donation heading"
          className={`${inputClass} flex-[2] min-w-[140px]`}
        />
      </div>
      <p className={hintClass}>Shows as a card with a QR code.</p>
    </fieldset>
  );
}

export function WhatsAppField({ defaults = {}, inputClass, labelClass }: FieldProps) {
  return (
    <fieldset className="space-y-3">
      <legend className={labelClass}>
        WhatsApp group <span className="font-normal">— leave the link empty to hide</span>
      </legend>
      <input
        type="url"
        name="whatsapp_link"
        defaultValue={defaults.whatsapp_link ?? ""}
        placeholder="https://chat.whatsapp.com/…"
        aria-label="WhatsApp group link"
        className={inputClass}
      />
      <textarea
        name="whatsapp_note"
        defaultValue={defaults.whatsapp_note ?? ""}
        rows={2}
        placeholder="Note shown under the QR code (optional)"
        aria-label="WhatsApp note"
        className={`${inputClass} resize-y`}
      />
    </fieldset>
  );
}
