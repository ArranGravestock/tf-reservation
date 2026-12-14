import { Link, redirect, useActionData, useLoaderData } from "react-router";
import { EventForm } from "~/components/EventForm";
import type { Route } from "./+types/events.create";
import { requireAdmin } from "~/lib/auth.server";
import { getDb, createCustomEvent, getHostCandidates, setEventHosts, deleteUnusedImages } from "~/lib/db.server";
import { parseEntryFee, parseEventExtrasWithImage, parseHostIds, parseLocationCoords } from "~/lib/eventForm.server";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Create event – Terrible Football Liverpool" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request);
  return {
    googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY?.trim() || null,
    hostCandidates: getHostCandidates(getDb()),
  };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAdmin(request);
  const formData = await request.formData();
  const eventDate = formData.get("event_date");
  const title = formData.get("title");
  const description = formData.get("description");
  const location = formData.get("location");
  const time = formData.get("time");

  if (typeof eventDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate.trim())) {
    return { error: "Please choose a valid date." };
  }

  const fee = parseEntryFee(formData);
  if (fee.error) return { error: fee.error };
  const db = getDb();
  const { extras, error } = await parseEventExtrasWithImage(formData, db, null);
  if (error) return { error };
  try {
    const event = createCustomEvent(db, {
      event_date: eventDate.trim(),
      title: typeof title === "string" && title.trim() ? title.trim() : null,
      description: typeof description === "string" && description.trim() ? description.trim() : null,
      location: typeof location === "string" && location.trim() ? location.trim() : null,
      time: typeof time === "string" && time.trim() ? time.trim() : null,
      extras,
      coords: parseLocationCoords(formData),
      featured: formData.get("featured") === "on",
      entryFeePence: fee.pence,
    });
    setEventHosts(db, event.id, parseHostIds(formData));
    return redirect(`/events/${event.id}`);
  } catch (e) {
    console.error(e);
    return { error: "Failed to create event. Please try again." };
  } finally {
    deleteUnusedImages(db); // drops the upload if creating the event failed
  }
}

export default function EventsCreate() {
  const actionData = useActionData<typeof action>();
  const { googleMapsApiKey, hostCandidates } = useLoaderData<typeof loader>();

  return (
    <main className="min-h-screen bg-[#f5f5f7] dark:bg-[#1c1c1e] p-6 pb-12">
      <div className="max-w-2xl mx-auto">
        <Link to="/events" className="text-[15px] text-[#f56772] hover:opacity-80 mb-6 inline-block">
          ← Back to events
        </Link>
        <h1 className="text-[28px] font-semibold text-neutral-900 dark:text-white mb-2">
          Create event
        </h1>
        <p className="text-[15px] text-neutral-500 dark:text-neutral-400 mb-8">
          Add a one-off event on any date. It's shown alongside the regular Saturday and Wednesday events.
        </p>
        <EventForm
          hostCandidates={hostCandidates}
          googleMapsApiKey={googleMapsApiKey}
          error={actionData?.error}
          submitLabel="Create event"
        />
      </div>
    </main>
  );
}
