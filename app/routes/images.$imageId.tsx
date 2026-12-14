import type { Route } from "./+types/images.$imageId";
import { getDb, getImage } from "~/lib/db.server";

/** Serves uploaded event images. Ids are never reused for different content, so they're cached forever. */
export async function loader({ params }: Route.LoaderArgs) {
  const id = parseInt(params.imageId, 10);
  const image = Number.isNaN(id) ? null : getImage(getDb(), id);
  if (!image) throw new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(image.data), {
    headers: {
      "Content-Type": image.mime,
      "Content-Length": String(image.data.length),
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
