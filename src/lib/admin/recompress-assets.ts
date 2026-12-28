/**
 * Pure helpers for the admin "recompress old admin-uploaded images" route (no I/O).
 * The route itself is src/routes/api/admin/recompress-assets.ts.
 */

export const RECOMPRESS_BUCKETS = ["banner-assets", "task-assets", "offerwall-assets"] as const;
export type RecompressBucket = (typeof RECOMPRESS_BUCKETS)[number];

/** Files at or below this size are left alone. */
export const RECOMPRESS_MIN_BYTES = 200 * 1024;
/** Hard cap per call (each file is downloaded, re-encoded and uploaded inside one request). */
export const RECOMPRESS_MAX_FILES_PER_CALL = 10;
export const RECOMPRESS_MAX_WIDTH = 800;
export const RECOMPRESS_QUALITY = 80;
export const RECOMPRESS_MARKER = "-recompressed";

/** Which table column holds which bucket's public URLs. */
export const RECOMPRESS_TARGETS: Array<{ table: string; column: string; buckets: RecompressBucket[] }> = [
  { table: "banners", column: "image_url", buckets: ["banner-assets"] },
  { table: "offers", column: "image_url", buckets: ["banner-assets"] },
  { table: "tasks", column: "image_url", buckets: ["task-assets"] },
  { table: "sdk_offerwall_providers", column: "logo_url", buckets: ["offerwall-assets"] },
];

/**
 * `https://<project>.supabase.co/storage/v1/object/public/<bucket>/<path>` -> { bucket, path }.
 * Returns null for any other URL, any other bucket, or a path with `..`.
 */
export function parsePublicStorageUrl(
  url: string | null | undefined,
): { bucket: RecompressBucket; path: string } | null {
  if (typeof url !== "string") return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const m = /^\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/.exec(parsed.pathname);
  if (!m) return null;
  const bucket = m[1] as RecompressBucket;
  if (!(RECOMPRESS_BUCKETS as readonly string[]).includes(bucket)) return null;
  let path: string;
  try {
    path = decodeURIComponent(m[2]!);
  } catch {
    return null;
  }
  if (path.split("/").includes("..")) return null;
  return { bucket, path };
}

/** Already produced by this route (or a previous run): never processed twice. */
export function isRecompressed(path: string): boolean {
  return path.includes(RECOMPRESS_MARKER);
}

/** New object path next to the old one; never the same path as the original. */
export function recompressedPath(oldPath: string, now: number = Date.now()): string {
  const slash = oldPath.lastIndexOf("/");
  const dir = slash >= 0 ? oldPath.slice(0, slash + 1) : "";
  const file = slash >= 0 ? oldPath.slice(slash + 1) : oldPath;
  const base = file.replace(/\.[A-Za-z0-9]+$/, "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return `${dir}${now}-${base}${RECOMPRESS_MARKER}.webp`;
}

/** True when this file should be recompressed. */
export function needsRecompress(path: string, sizeBytes: number | null): boolean {
  if (isRecompressed(path)) return false;
  if (sizeBytes == null || !Number.isFinite(sizeBytes)) return false;
  return sizeBytes > RECOMPRESS_MIN_BYTES;
}
