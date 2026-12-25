import { createFileRoute } from "@tanstack/react-router";

/**
 * Generic SDK offerwall postback endpoint.
 * Providers may call it with GET (query string) or POST (form / JSON body).
 * Caller verification, dedupe and crediting live in the automation pipeline.
 */
async function handle(request: Request, slug: string) {
  const { handleSdkPostbackRequest } = await import("@/lib/automation/sdk-postback-http.server");
  return handleSdkPostbackRequest(request, slug);
}
export const Route = createFileRoute("/api/public/offerwall/$slug")({
  server: {
    handlers: {
      GET: async ({ request, params }) => handle(request, params.slug),
      POST: async ({ request, params }) => handle(request, params.slug),
    },
  },
});
