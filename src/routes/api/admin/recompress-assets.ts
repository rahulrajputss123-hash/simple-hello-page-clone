import { createFileRoute } from "@tanstack/react-router";
import {
  RECOMPRESS_BUCKETS,
  RECOMPRESS_MAX_FILES_PER_CALL,
  RECOMPRESS_MAX_WIDTH,
  RECOMPRESS_MIN_BYTES,
  RECOMPRESS_QUALITY,
  RECOMPRESS_TARGETS,
  isRecompressed,
  needsRecompress,
  parsePublicStorageUrl,
  recompressedPath,
  type RecompressBucket,
} from "@/lib/admin/recompress-assets";

/**
 * Admin-only: shrink old, oversized admin-uploaded images (banner-assets, task-assets, offerwall-assets)
 * to WebP (max 800 px wide, quality 80) to cut storage egress.
 *
 *   POST /api/admin/recompress-assets                 -> DRY RUN: lists the files that would be processed, writes nothing
 *   POST /api/admin/recompress-assets {"apply": true} -> processes up to 10 files (largest first)
 *
 * For every file > 200 KB that a banners/offers/tasks/sdk_offerwall_providers row points to:
 *   1. downloads it, re-encodes it with sharp (WebP), 2. uploads it as a NEW object next to the old one
 *   (never the same path, cacheControl 1 year), 3. updates the row URLs that pointed at the old file.
 * The old file is NOT deleted (so a cached page keeps working); delete it from the Storage UI later.
 * Files already produced by this route (path contains "-recompressed") are skipped, so calling it again
 * continues with the next batch.
 *
 * Auth: Authorization: Bearer <access token of a signed-in user with the admin role>. The role is checked
 * on the server (user_roles via has_role); nothing in the request body or URL can grant access.
 */

type Candidate = { bucket: RecompressBucket; path: string; url: string; size: number };

const MAX_HEAD_CHECKS = 150;
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function authenticateAdmin(request: Request): Promise<string | null> {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) return null;
  const { requireRole } = await import("@/lib/admin-audit.server");
  try {
    await requireRole(data.user.id, ["admin"]);
  } catch {
    return null;
  }
  return data.user.id;
}

async function findCandidates(): Promise<{ candidates: Candidate[]; scanned: number; checked: number }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any;
  const urls = new Set<string>();
  for (const target of RECOMPRESS_TARGETS) {
    const { data, error } = await db
      .from(target.table)
      .select(target.column)
      .ilike(target.column, "%/storage/v1/object/public/%")
      .limit(500);
    if (error) throw new Error(`${target.table}: ${error.message}`);
    for (const row of (data ?? []) as Array<Record<string, unknown>>) {
      const url = row[target.column];
      if (typeof url !== "string") continue;
      const parsed = parsePublicStorageUrl(url);
      if (parsed && target.buckets.includes(parsed.bucket) && !isRecompressed(parsed.path)) urls.add(url);
    }
  }

  const candidates: Candidate[] = [];
  let checked = 0;
  for (const url of urls) {
    if (checked >= MAX_HEAD_CHECKS) break;
    const parsed = parsePublicStorageUrl(url);
    if (!parsed) continue;
    checked++;
    try {
      const head = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(8_000) });
      const size = Number(head.headers.get("content-length"));
      if (head.ok && needsRecompress(parsed.path, size)) {
        candidates.push({ bucket: parsed.bucket, path: parsed.path, url, size });
      }
    } catch {
      // unreachable file: skip it
    }
  }
  candidates.sort((a, b) => b.size - a.size);
  return { candidates, scanned: urls.size, checked };
}

async function recompressOne(candidate: Candidate) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any;

  const res = await fetch(candidate.url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`download ${res.status}`);
  const original = Buffer.from(await res.arrayBuffer());
  if (original.length > MAX_DOWNLOAD_BYTES) throw new Error("file too large");

  const mod = await import("sharp");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sharp: any = (mod as { default?: unknown }).default ?? mod;
  sharp.concurrency(1);
  sharp.cache(false);
  const output: Buffer = await sharp(original, { limitInputPixels: 50_000_000, failOn: "error" })
    .rotate()
    .resize({ width: RECOMPRESS_MAX_WIDTH, withoutEnlargement: true })
    .webp({ quality: RECOMPRESS_QUALITY })
    .toBuffer();
  if (output.length >= original.length) {
    return { status: "skipped_not_smaller" as const, before: original.length, after: output.length };
  }

  const newPath = recompressedPath(candidate.path);
  const { error: uploadError } = await supabaseAdmin.storage
    .from(candidate.bucket)
    .upload(newPath, output, { contentType: "image/webp", cacheControl: "31536000", upsert: false });
  if (uploadError) throw new Error(`upload: ${uploadError.message}`);
  const newUrl = supabaseAdmin.storage.from(candidate.bucket).getPublicUrl(newPath).data.publicUrl as string;

  let rowsUpdated = 0;
  for (const target of RECOMPRESS_TARGETS) {
    if (!target.buckets.includes(candidate.bucket)) continue;
    const { data, error } = await db
      .from(target.table)
      .update({ [target.column]: newUrl })
      .eq(target.column, candidate.url)
      .select("id");
    if (error) throw new Error(`${target.table}: ${error.message}`);
    rowsUpdated += (data ?? []).length;
  }
  return { status: "done" as const, before: original.length, after: output.length, newPath, rowsUpdated };
}

async function handle(request: Request) {
  const adminId = await authenticateAdmin(request);
  if (!adminId) return json({ ok: false, error: "forbidden" }, 403);

  let apply = false;
  try {
    const body = (await request.json().catch(() => null)) as { apply?: unknown } | null;
    apply = body?.apply === true;
  } catch {
    apply = false;
  }

  try {
    const { candidates, scanned, checked } = await findCandidates();
    const batch = candidates.slice(0, RECOMPRESS_MAX_FILES_PER_CALL);
    const summary = {
      ok: true,
      mode: apply ? "apply" : "dry_run",
      buckets: RECOMPRESS_BUCKETS,
      minBytes: RECOMPRESS_MIN_BYTES,
      urlsScanned: scanned,
      urlsChecked: checked,
      oversizedFound: candidates.length,
      remainingAfterThisCall: Math.max(0, candidates.length - batch.length),
    };
    if (!apply) {
      return json({
        ...summary,
        wouldProcess: batch.map((c) => ({ bucket: c.bucket, path: c.path, bytes: c.size })),
      });
    }
    const results: Array<Record<string, unknown>> = [];
    for (const c of batch) {
      try {
        results.push({ bucket: c.bucket, path: c.path, ...(await recompressOne(c)) });
      } catch (err) {
        results.push({ bucket: c.bucket, path: c.path, status: "error", message: err instanceof Error ? err.message : "failed" });
      }
    }
    return json({ ...summary, results });
  } catch (err) {
    console.error("[recompress-assets] failed:", err instanceof Error ? err.message : err);
    return json({ ok: false, error: "failed" }, 500);
  }
}

export const Route = createFileRoute("/api/admin/recompress-assets")({
  server: {
    handlers: {
      POST: async ({ request }) => handle(request),
    },
  },
});
