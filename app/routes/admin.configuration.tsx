import { useState } from "react";
import { Form, useActionData, useNavigation } from "react-router";
import { useFetcher } from "react-router";
import { MarkdownEditor } from "~/components/MarkdownEditor";
import { HostPicker } from "~/components/HostPicker";
import {
  DonationField,
  FeatureImageField,
  FootballBannerField,
  SocialLinksField,
  WhatsAppField,
} from "~/components/EventExtrasFields";
import type { Route } from "./+types/admin.configuration";
import { requireAdmin } from "~/lib/auth.server";
import {
  ALL_WEEKDAYS,
  getAutoCreateSettings,
  setAutoCreateConfig,
  getDb,
  getRegularEventTemplate,
  setRegularEventTemplate,
  deleteUnusedImages,
  getCheckinRadius,
  setCheckinRadius,
  getHostCandidates,
  getRecurringHostConfig,
  setRecurringHosts,
} from "~/lib/db.server";
import { parseEventExtrasWithImage, parseHostIds } from "~/lib/eventForm.server";
import type { RecurringDay } from "~/lib/db.server";

// Duplicated (not imported) so this component doesn't pull the server-only
// db.server module into the client bundle — loader/action are the only
// exports allowed to depend on it.
const DAY_ORDER: { key: RecurringDay; name: string }[] = [
  { key: "monday", name: "Monday" },
  { key: "tuesday", name: "Tuesday" },
  { key: "wednesday", name: "Wednesday" },
  { key: "thursday", name: "Thursday" },
  { key: "friday", name: "Friday" },
  { key: "saturday", name: "Saturday" },
  { key: "sunday", name: "Sunday" },
];

export function meta({}: Route.MetaArgs) {
  return [{ title: "Configuration – Admin – Terrible Football Liverpool" }];
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request);
  const db = getDb();
  return {
    autoCreate: getAutoCreateSettings(db),
    template: getRegularEventTemplate(db),
    checkinRadius: getCheckinRadius(db),
    recurringHosts: getRecurringHostConfig(db),
    hostCandidates: getHostCandidates(db),
  };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAdmin(request);
  const formData = await request.formData();
  if (formData.get("intent") === "checkin_radius") {
    const metres = parseInt(String(formData.get("radius") ?? ""), 10);
    if (!Number.isFinite(metres) || metres < 25 || metres > 5000) {
      return { radiusError: "Enter a distance between 25 and 5000 metres." };
    }
    setCheckinRadius(getDb(), metres);
    return { radiusSaved: true };
  }
  if (formData.get("intent") === "recurring_hosts") {
    const db = getDb();
    const day = String(formData.get("day") ?? "");
    const cfg = getRecurringHostConfig(db).find((d) => d.day === day);
    if (!cfg) return null;
    const updated = setRecurringHosts(db, cfg.day, parseHostIds(formData), formData.get("apply_to_upcoming") === "on");
    return { hostsSaved: cfg.day, hostsUpdated: updated };
  }
  if (formData.get("intent") === "template") {
    const db = getDb();
    const { extras, error } = await parseEventExtrasWithImage(
      formData,
      db,
      getRegularEventTemplate(db).feature_image_id
    );
    if (error) return { templateError: error };
    const updated = setRegularEventTemplate(db, extras, formData.get("apply_to_upcoming") === "on");
    deleteUnusedImages(db);
    return { templateSaved: true, updated };
  }
  const day = formData.get("day");
  const enabled = formData.get("enabled");
  const fromDate = String(formData.get("fromDate") ?? "").trim();
  const isValidDay = ALL_WEEKDAYS.some((cfg) => cfg.label === day);
  if (!isValidDay || (enabled !== "0" && enabled !== "1")) return null;
  if (enabled === "0" && !/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) return null;
  setAutoCreateConfig(getDb(), day as RecurringDay, enabled === "1", fromDate || todayIso());
  return null;
}

const TEMPLATE_INPUT =
  "w-full rounded-xl bg-white dark:bg-neutral-700 border border-neutral-200 dark:border-neutral-600 px-3 py-2 text-[15px] text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#f56772]";
const TEMPLATE_LABEL = "block text-[13px] font-medium text-neutral-600 dark:text-neutral-400 mb-1.5";

function formatDate(dateStr: string) {
  return new Date(dateStr + "T12:00:00").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default function AdminConfiguration({ loaderData }: Route.ComponentProps) {
  const { autoCreate, template, checkinRadius, recurringHosts, hostCandidates } = loaderData;
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const savingTemplate = navigation.state === "submitting" && navigation.formData?.get("intent") === "template";
  const fetcher = useFetcher();
  const isSubmitting = fetcher.state !== "idle";
  const today = todayIso();
  const [disableDay, setDisableDay] = useState<{ key: RecurringDay; name: string } | null>(null);
  const [disableDate, setDisableDate] = useState(today);

  function openDisableModal(day: { key: RecurringDay; name: string }) {
    setDisableDate(today);
    setDisableDay(day);
  }

  function confirmDisable() {
    if (!disableDay) return;
    fetcher.submit({ day: disableDay.key, enabled: "0", fromDate: disableDate }, { method: "post" });
    setDisableDay(null);
  }

  function toggleOn(day: RecurringDay) {
    fetcher.submit({ day, enabled: "1" }, { method: "post" });
  }

  return (
    <main className="min-h-screen bg-[#f5f5f7] dark:bg-[#1c1c1e] p-6 pb-12">
      <div className="max-w-2xl mx-auto">
        <h1 className="text-[28px] font-semibold text-neutral-900 dark:text-white mb-2">
          Configuration
        </h1>
        <p className="text-[15px] text-neutral-500 dark:text-neutral-400 mb-8">
          Control automatic creation of upcoming events, per day of the week. Only Saturday and
          Wednesday currently have a schedule configured, so enabling another day has no effect yet.
        </p>

        <div className="rounded-2xl bg-white dark:bg-neutral-800/80 border border-neutral-200/60 dark:border-neutral-700/60 divide-y divide-neutral-100 dark:divide-neutral-700/50">
          {DAY_ORDER.map((day) => {
            const setting = autoCreate[day.key];
            return (
              <div key={day.key} className="flex items-center justify-between gap-4 p-5">
                <div>
                  <p className="text-[15px] font-medium text-neutral-900 dark:text-white">
                    {day.name} events
                  </p>
                  <p className="text-[13px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                    {setting.enabled
                      ? `Auto-creating upcoming ${day.name} events.`
                      : setting.pausedFrom
                      ? `Disabled from ${formatDate(setting.pausedFrom)} onwards.`
                      : `Auto-creation disabled.`}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => (setting.enabled ? openDisableModal(day) : toggleOn(day.key))}
                  role="switch"
                  aria-checked={setting.enabled}
                  aria-label={`Auto-create ${day.name} events`}
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                    setting.enabled ? "bg-[#f56772]" : "bg-neutral-300 dark:bg-neutral-600"
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                      setting.enabled ? "translate-x-6" : "translate-x-1"
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </div>

        <h2 id="regular-hosts" className="text-[22px] font-semibold text-neutral-900 dark:text-white mt-12 mb-2">
          Regular event hosts
        </h2>
        <p className="text-[15px] text-neutral-500 dark:text-neutral-400 mb-4">
          Permanent hosts for each regular day. They&apos;re added to every new event on that day, and you can
          still change the hosts of any single event when editing it.
        </p>
        <div className="space-y-4">
          {recurringHosts.map((cfg) => {
            const saved = actionData && "hostsSaved" in actionData && actionData.hostsSaved === cfg.day;
            return (
              <Form
                key={cfg.day}
                method="post"
                className="space-y-3 rounded-2xl bg-white dark:bg-neutral-800/80 p-5 border border-neutral-200/60 dark:border-neutral-700/60"
              >
                <input type="hidden" name="intent" value="recurring_hosts" />
                <input type="hidden" name="day" value={cfg.day} />
                <label htmlFor={`hosts-${cfg.day}`} className={TEMPLATE_LABEL}>
                  {cfg.name} hosts
                </label>
                <HostPicker
                  // Remount after a save so the picker shows what was stored.
                  key={cfg.hostIds.join(",")}
                  id={`hosts-${cfg.day}`}
                  name="host_ids"
                  options={hostCandidates}
                  defaultSelectedIds={cfg.hostIds}
                />
                <label className="flex items-start gap-2.5 text-[14px] text-neutral-700 dark:text-neutral-300">
                  <input
                    type="checkbox"
                    name="apply_to_upcoming"
                    defaultChecked
                    className="mt-0.5 rounded border-neutral-300 dark:border-neutral-600 text-[#f56772] focus:ring-[#f56772]"
                  />
                  <span>
                    Also update upcoming {cfg.name} events
                    <span className="block text-[13px] text-neutral-500 dark:text-neutral-400">
                      Adds and removes the hosts you changed. Hosts added to a single event by hand stay.
                    </span>
                  </span>
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <button type="submit" className="rounded-xl bg-[#f56772] px-4 py-2.5 text-[15px] font-medium text-white hover:opacity-90">
                    Save {cfg.name} hosts
                  </button>
                  {saved && (
                    <p role="status" className="text-[14px] text-green-700 dark:text-green-400">
                      Saved.
                      {actionData.hostsUpdated > 0 &&
                        ` Updated ${actionData.hostsUpdated} upcoming ${actionData.hostsUpdated === 1 ? "event" : "events"}.`}
                    </p>
                  )}
                </div>
              </Form>
            );
          })}
        </div>

        <h2 className="text-[22px] font-semibold text-neutral-900 dark:text-white mt-12 mb-2">Check-in</h2>
        <p className="text-[15px] text-neutral-500 dark:text-neutral-400 mb-4">
          How close players must be to the event to check in with their phone&apos;s location.
        </p>
        <Form
          method="post"
          className="flex flex-wrap items-end gap-3 rounded-2xl bg-white dark:bg-neutral-800/80 p-5 border border-neutral-200/60 dark:border-neutral-700/60"
        >
          <input type="hidden" name="intent" value="checkin_radius" />
          <label className="flex-1 min-w-[180px]">
            <span className={TEMPLATE_LABEL}>Check-in distance (metres)</span>
            <input type="number" name="radius" min={25} max={5000} step={5} defaultValue={checkinRadius} required className={TEMPLATE_INPUT} />
          </label>
          <button type="submit" className="rounded-xl bg-[#f56772] px-4 py-2.5 text-[15px] font-medium text-white hover:opacity-90">
            Save
          </button>
          {actionData && "radiusError" in actionData && (
            <p role="alert" className="w-full text-[14px] text-red-600 dark:text-red-400">{actionData.radiusError}</p>
          )}
          {actionData && "radiusSaved" in actionData && (
            <p role="status" className="w-full text-[14px] text-green-700 dark:text-green-400">Saved.</p>
          )}
        </Form>

        <h2 id="regular-template" className="text-[22px] font-semibold text-neutral-900 dark:text-white mt-12 mb-2">
          Regular event page
        </h2>
        <p className="text-[15px] text-neutral-500 dark:text-neutral-400 mb-6">
          The content and links each new Saturday/Wednesday event starts with. Every event can still be edited on its
          own afterwards.
        </p>
        <Form
          method="post"
          encType="multipart/form-data"
          className="space-y-5 rounded-2xl bg-white dark:bg-neutral-800/80 p-5 border border-neutral-200/60 dark:border-neutral-700/60"
        >
          <input type="hidden" name="intent" value="template" />
          {actionData && "templateError" in actionData && (
            <div role="alert" className="rounded-xl bg-red-500/10 text-red-600 dark:text-red-400 px-3 py-2.5 text-[15px]">
              {actionData.templateError}
            </div>
          )}
          {actionData && "templateSaved" in actionData && (
            <div role="status" className="rounded-xl bg-green-500/10 text-green-700 dark:text-green-400 px-3 py-2.5 text-[15px]">
              Saved.
              {(actionData.updated ?? 0) > 0 &&
                ` Updated ${actionData.updated} upcoming ${actionData.updated === 1 ? "event" : "events"}.`}
            </div>
          )}
          {/* Same order as the event page. */}
          <FeatureImageField defaults={template} labelClass={TEMPLATE_LABEL} />
          <div>
            <label htmlFor="template-content" className={TEMPLATE_LABEL}>Content</label>
            <MarkdownEditor id="template-content" name="content" rows={14} defaultValue={template.content ?? ""} />
          </div>
          <SocialLinksField defaults={template} inputClass={TEMPLATE_INPUT} labelClass={TEMPLATE_LABEL} />
          <DonationField defaults={template} inputClass={TEMPLATE_INPUT} labelClass={TEMPLATE_LABEL} />
          <WhatsAppField defaults={template} inputClass={TEMPLATE_INPUT} labelClass={TEMPLATE_LABEL} />
          <FootballBannerField defaults={template} />
          <label className="flex items-start gap-2.5 rounded-xl bg-amber-500/10 px-3 py-2.5 text-[15px] text-neutral-700 dark:text-neutral-300">
            <input
              type="checkbox"
              name="apply_to_upcoming"
              className="mt-0.5 rounded border-neutral-300 dark:border-neutral-600 text-[#f56772] focus:ring-[#f56772]"
            />
            <span>
              Also apply to upcoming regular events
              <span className="block text-[13px] text-neutral-500 dark:text-neutral-400">
                Overwrites the content and links of every upcoming Saturday/Wednesday event, including any you&apos;ve
                edited individually.
              </span>
            </span>
          </label>
          <button
            type="submit"
            disabled={savingTemplate}
            className="rounded-xl bg-[#f56772] px-4 py-2.5 text-[15px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {savingTemplate ? "Saving…" : "Save defaults"}
          </button>
        </Form>
      </div>

      {disableDay && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="disable-auto-create-title"
        >
          <div className="bg-white dark:bg-neutral-800 rounded-3xl shadow-xl max-w-sm w-full p-6 border border-neutral-200/80 dark:border-neutral-700/60">
            <h3
              id="disable-auto-create-title"
              className="text-[17px] font-semibold text-neutral-900 dark:text-white mb-2"
            >
              Disable {disableDay.name} events
            </h3>
            <p className="text-[15px] text-neutral-600 dark:text-neutral-300 mb-4">
              Choose the date to stop auto-creating {disableDay.name} events from. Any already-created{" "}
              {disableDay.name} events on or after that date will be deleted.
            </p>
            <label className="block mb-5">
              <span className="block text-[13px] font-medium text-neutral-500 dark:text-neutral-400 mb-1.5">
                From date
              </span>
              <input
                type="date"
                value={disableDate}
                min={today}
                onChange={(e) => setDisableDate(e.target.value)}
                className="w-full rounded-xl bg-neutral-100 dark:bg-neutral-700/50 border-0 px-4 py-2.5 text-[15px] text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#f56772]"
              />
            </label>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setDisableDay(null)}
                className="flex-1 rounded-xl bg-neutral-100 dark:bg-neutral-700 px-4 py-2.5 text-[15px] font-medium text-neutral-900 dark:text-white hover:opacity-90 active:opacity-80 transition-opacity"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDisable}
                disabled={!disableDate}
                className="flex-1 rounded-xl bg-[#f56772] px-4 py-2.5 text-[15px] font-medium text-white hover:opacity-90 active:opacity-80 transition-opacity disabled:opacity-50"
              >
                Disable
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
