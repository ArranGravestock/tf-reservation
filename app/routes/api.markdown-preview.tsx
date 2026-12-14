import type { Route } from "./+types/api.markdown-preview";
import { requireAdmin } from "~/lib/auth.server";
import { renderMarkdown } from "~/lib/markdown.server";

/** Renders Markdown with the same sanitiser as the event page, for the editor's Preview tab. */
export async function action({ request }: Route.ActionArgs) {
  await requireAdmin(request);
  const formData = await request.formData();
  const markdown = formData.get("markdown");
  const text = typeof markdown === "string" ? markdown.slice(0, 50_000).trim() : "";
  return { html: text ? renderMarkdown(text) : "" };
}
