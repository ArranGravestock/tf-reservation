import { useState } from "react";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import type { Route } from "./+types/events.$eventId.edit";
import { requireAdmin } from "~/lib/auth.server";
import { EventForm } from "~/components/EventForm";
import { getDb, cancelEvent, updateEvent, getEventHosts, getHostCandidates, setEventHosts, eventExtras, deleteUnusedImages, type Event } from "~/lib/db.server";
import { parseEntryFee, parseEventExtrasWithImage, parseHostIds, parseLocationCoords } from "~/lib/eventForm.server";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Edit event – Terrible Football Liverpool" }];
}

function loadEvent(id: number) {
  return getDb()
    .prepare("SELECT * FROM events WHERE id = ?")
    .get(id) as Event | undefined;
}

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAdmin(request);
  const id = parseInt(params.eventId, 10);
  if (Number.isNaN(id)) throw new Response("Not found", { status: 404 });
  const event = loadEvent(id);
  if (!event) throw new Response("Not found", { status: 404 });
  // Cancelled events are read-only.
  if (event.cancelled) throw redirect(`/events/${id}`);
  const db = getDb();
  const hostIds = getEventHosts(db, id).map((h) => h.id);
  const hostCandidates = getHostCandidates(db);
  const { c: signupCount } = db
    .prepare("SELECT COUNT(*) AS c FROM event_signups WHERE event_id = ?")
    .get(id) as { c: number };
  return { event, extras: eventExtras(event), hostIds, hostCandidates, signupCount, googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY?.trim() || null };
}

export async function action({ request, params }: Route.ActionArgs) {
  const admin = await requireAdmin(request);
  const id = parseInt(params.eventId, 10);
  if (Number.isNaN(id)) throw new Response("Not found", { status: 404 });
  const event = loadEvent(id);
  if (!event) throw new Response("Not found", { status: 404 });
  if (event.cancelled) return redirect(`/events/${id}`);
  const db = getDb();
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "cancel") {
    const reason = formData.get("reason");
    cancelEvent(db, {
      eventId: id,
      reason: typeof reason === "string" ? reason.slice(0, 2000) : null,
      cancelledBy: admin.id,
    });
    return redirect("/events");
  }

  if (intent !== "edit") throw new Response("Bad Request", { status: 400 });
  const text = (name: string) => {
    const v = formData.get(name);
    return typeof v === "string" ? v.trim() || null : null;
  };
  const eventDate = text("event_date");
  const fee = parseEntryFee(formData);
  if (fee.error) return { error: fee.error };
  const { extras, error } = await parseEventExtrasWithImage(formData, db, event.feature_image_id ?? null);
  if (error) return { error };
  updateEvent(db, id, {
    ...(eventDate && { event_date: eventDate }),
    title: text("title"),
    description: text("description"),
    location: text("location"),
    time: text("time"),
    featured: formData.get("featured") === "on",
    extras,
    coords: parseLocationCoords(formData),
    entryFeePence: fee.pence,
  });
  setEventHosts(db, id, parseHostIds(formData));
  deleteUnusedImages(db); // e.g. the image this one replaced
  return redirect(`/events/${id}`);
}

const inputClass =
  "w-full rounded-xl bg-white dark:bg-neutral-700 border border-neutral-200 dark:border-neutral-600 px-3 py-2 text-[15px] text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#f56772]";
const labelClass = "block text-[13px] font-medium text-neutral-600 dark:text-neutral-400 mb-1.5";

export default function EditEvent() {
  const { event, extras, hostIds, hostCandidates, signupCount, googleMapsApiKey } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [cancelModalOpen, setCancelModalOpen] = useState(false);

  return (
    <main className="min-h-screen bg-[#f5f5f7] dark:bg-[#1c1c1e] p-6 pb-12">
      <div className="max-w-2xl mx-auto">
        <Link to={`/events/${event.id}`} className="text-[15px] text-[#f56772] hover:opacity-80 mb-6 inline-block">
          ← Back to event
        </Link>
        <h1 className="text-[28px] font-semibold text-neutral-900 dark:text-white mb-6">Edit event</h1>

        <EventForm
          event={event}
          extras={extras}
          hostIds={hostIds}
          hostCandidates={hostCandidates}
          googleMapsApiKey={googleMapsApiKey}
          error={actionData?.error}
          hidden={{ intent: "edit" }}
          submitLabel="Save changes"
          cancelHref={`/events/${event.id}`}
        />

        <section className="rounded-2xl border border-red-300/80 dark:border-red-500/40 p-5">
          <h2 className="text-[17px] font-semibold text-neutral-900 dark:text-white mb-1">Cancel event</h2>
          <p className="text-[15px] text-neutral-500 dark:text-neutral-400 mb-4">
            Signed-up players get a notification. The event stays visible, marked as cancelled.
          </p>
          <button
            type="button"
            onClick={() => setCancelModalOpen(true)}
            className="rounded-xl border border-red-300 dark:border-red-500/40 px-4 py-2.5 text-[15px] font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors"
          >
            Cancel event
          </button>
        </section>
      </div>

      {cancelModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
          onClick={() => setCancelModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-event-modal-title"
        >
          <div
            className="bg-white dark:bg-neutral-800 rounded-3xl shadow-xl max-w-md w-full p-6 border border-neutral-200/80 dark:border-neutral-700/60"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="cancel-event-modal-title" className="text-[17px] font-semibold text-neutral-900 dark:text-white mb-2">
              Cancel this event?
            </h3>
            <p className="text-[15px] text-neutral-600 dark:text-neutral-300 mb-4">
              {signupCount === 0
                ? "No one is signed up yet."
                : `${signupCount} signed-up ${signupCount === 1 ? "player" : "players"} will get a notification.`}
            </p>
            <Form method="post" onSubmit={() => setCancelModalOpen(false)}>
              <input type="hidden" name="intent" value="cancel" />
              <label htmlFor="cancel-reason" className={labelClass}>
                Reason (optional)
              </label>
              <textarea
                id="cancel-reason"
                name="reason"
                rows={4}
                maxLength={2000}
                autoFocus
                placeholder="e.g. The pitch is waterlogged – see you next week!"
                className={`${inputClass} mb-4`}
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setCancelModalOpen(false)}
                  className="flex-1 rounded-xl border border-neutral-300 dark:border-neutral-600 px-4 py-2.5 text-[15px] font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700/50 transition-colors"
                >
                  Keep event
                </button>
                <button
                  type="submit"
                  className="flex-1 rounded-xl bg-red-600 px-4 py-2.5 text-[15px] font-medium text-white hover:bg-red-700 active:bg-red-800 transition-colors"
                >
                  Cancel event
                </button>
              </div>
            </Form>
          </div>
        </div>
      )}
    </main>
  );
}
