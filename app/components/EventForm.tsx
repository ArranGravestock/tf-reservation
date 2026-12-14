import { Form, Link } from "react-router";
import { entryFeeInputValue } from "~/lib/eventExtras";
import { HostPicker, type HostOption } from "~/components/HostPicker";
import { LocationPicker } from "~/components/LocationPicker";
import { MarkdownEditor } from "~/components/MarkdownEditor";
import {
  DonationField,
  FeatureImageField,
  FootballBannerField,
  SocialLinksField,
  WhatsAppField,
} from "~/components/EventExtrasFields";
import type { EventExtras } from "~/lib/eventExtras";

export const EVENT_DEFAULT_TITLE = "Terrible Football Liverpool";
export const EVENT_DEFAULT_LOCATION = "Wavertree Botanic Gardens, Edge Lane, Innovation Boulevard, Liverpool";
export const EVENT_DEFAULT_TIME = "10:30am";

export const eventInputClass =
  "w-full rounded-xl bg-white dark:bg-neutral-700 border border-neutral-200 dark:border-neutral-600 px-3 py-2 text-[15px] text-neutral-900 dark:text-white placeholder-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#f56772]";
export const eventLabelClass = "block text-[13px] font-medium text-neutral-600 dark:text-neutral-400 mb-1.5";

type Props = {
  /** Existing values when editing; omit when creating. */
  event?: {
    title?: string | null;
    event_date?: string;
    time?: string | null;
    location?: string | null;
    description?: string | null;
    featured?: number;
    location_lat?: number | null;
    location_lng?: number | null;
    entry_fee_pence?: number | null;
  };
  extras?: Partial<EventExtras>;
  hostIds?: number[];
  hostCandidates: HostOption[];
  googleMapsApiKey: string | null;
  error?: string | null;
  /** Hidden fields for the action (e.g. intent). */
  hidden?: Record<string, string>;
  submitLabel: string;
  cancelHref?: string;
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 pt-5 first-of-type:pt-0 border-t first-of-type:border-t-0 border-neutral-200/80 dark:border-neutral-700/60">
      <h2 className="text-[13px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">{title}</h2>
      {children}
    </section>
  );
}

/**
 * The create/edit event form. Fields follow the order they appear on the
 * event page: feature image, title, date and time, location, description,
 * hosts, content, social links, donation card, WhatsApp card.
 */
export function EventForm({
  event = {},
  extras = {},
  hostIds = [],
  hostCandidates,
  googleMapsApiKey,
  error,
  hidden = {},
  submitLabel,
  cancelHref,
}: Props) {
  const fieldProps = { defaults: extras, inputClass: eventInputClass, labelClass: eventLabelClass };

  return (
    <Form
      method="post"
      encType="multipart/form-data"
      className="space-y-5 rounded-2xl bg-white dark:bg-neutral-800/80 p-5 border border-neutral-200/60 dark:border-neutral-700/60 mb-6"
    >
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {error && (
        <div role="alert" className="rounded-xl bg-red-500/10 text-red-600 dark:text-red-400 px-3 py-2.5 text-[15px]">
          {error}
        </div>
      )}

      <Section title="Header">
        <FeatureImageField defaults={extras} labelClass={eventLabelClass} />
        <div>
          <label htmlFor="title" className={eventLabelClass}>Title</label>
          <input id="title" type="text" name="title" defaultValue={event.title ?? ""} placeholder={EVENT_DEFAULT_TITLE} className={eventInputClass} />
        </div>
        <div className="flex flex-wrap gap-3">
          <div className="flex-1 min-w-[140px]">
            <label htmlFor="event_date" className={eventLabelClass}>Date</label>
            <input id="event_date" type="date" name="event_date" defaultValue={event.event_date ?? ""} required className={eventInputClass} />
          </div>
          <div className="flex-1 min-w-[100px]">
            <label htmlFor="time" className={eventLabelClass}>Time</label>
            <input id="time" type="text" name="time" defaultValue={event.time ?? ""} placeholder={EVENT_DEFAULT_TIME} className={eventInputClass} />
          </div>
          <div className="flex-1 min-w-[120px]">
            <label htmlFor="entry_fee" className={eventLabelClass}>Entry fee</label>
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[15px] text-neutral-500 dark:text-neutral-400">£</span>
              <input
                id="entry_fee"
                type="text"
                inputMode="decimal"
                name="entry_fee"
                defaultValue={entryFeeInputValue(event.entry_fee_pence)}
                placeholder="Free"
                pattern="£?\s*\d+(\.\d{1,2})?"
                title="An amount in pounds, like 5 or 4.50. Leave empty for free."
                aria-describedby="entry_fee_hint"
                className={`${eventInputClass} pl-7`}
              />
            </div>
          </div>
        </div>
        <p id="entry_fee_hint" className="-mt-2 text-[13px] text-neutral-500 dark:text-neutral-400">
          Leave the entry fee empty for a free event.
        </p>
        <div>
          <label htmlFor="location" className={eventLabelClass}>Location</label>
          <LocationPicker
            id="location"
            name="location"
            defaultValue={event.location ?? ""}
            placeholder={EVENT_DEFAULT_LOCATION}
            apiKey={googleMapsApiKey}
            inputClassName={eventInputClass}
            defaultCoords={
              event.location_lat != null && event.location_lng != null
                ? { lat: event.location_lat, lng: event.location_lng }
                : null
            }
          />
          <p className="mt-1 text-[13px] text-neutral-500 dark:text-neutral-400">
            Shown under the date, and as the map at the bottom of the page.
          </p>
        </div>
        <div>
          <label htmlFor="description" className={eventLabelClass}>Description</label>
          <input id="description" type="text" name="description" defaultValue={event.description ?? ""} placeholder="Optional" className={eventInputClass} />
        </div>
        <div>
          <label htmlFor="hosts" className={eventLabelClass}>Hosts</label>
          <HostPicker id="hosts" name="host_ids" options={hostCandidates} defaultSelectedIds={hostIds} />
        </div>
      </Section>

      <Section title="Page">
        <div>
          <label htmlFor="content" className={eventLabelClass}>Content</label>
          <MarkdownEditor id="content" name="content" rows={12} defaultValue={extras.content ?? ""} placeholder="Optional" />
        </div>
        <SocialLinksField {...fieldProps} />
        <DonationField {...fieldProps} />
        <WhatsAppField {...fieldProps} />
      </Section>

      <Section title="Display">
        <FootballBannerField defaults={extras} />
        <label className="flex items-start gap-2.5 text-[15px] text-neutral-700 dark:text-neutral-300">
          <input
            type="checkbox"
            name="featured"
            defaultChecked={!!event.featured}
            className="mt-0.5 rounded border-neutral-300 dark:border-neutral-600 text-[#f56772] focus:ring-[#f56772]"
          />
          <span>
            Pin as featured event
            <span className="block text-[13px] text-neutral-500 dark:text-neutral-400">
              Shows as a standout listing at the top of the events page until it ends — great for socials.
            </span>
          </span>
        </label>
      </Section>

      <div className="flex flex-wrap items-center gap-3 pt-2">
        <button type="submit" className="rounded-xl bg-[#f56772] px-5 py-2.5 text-[15px] font-medium text-white hover:opacity-90 active:opacity-80">
          {submitLabel}
        </button>
        {cancelHref && (
          <Link
            to={cancelHref}
            className="rounded-xl border border-neutral-300 dark:border-neutral-600 px-4 py-2.5 text-[15px] font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700/50 transition-colors"
          >
            Discard
          </Link>
        )}
      </div>
    </Form>
  );
}
