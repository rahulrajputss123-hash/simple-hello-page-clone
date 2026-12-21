import { createHash } from "crypto";

import { supabaseAdmin } from "@/integrations/supabase/client.server";

import type { NormalizedOffer, OfferProvider } from "./provider-types";

/**
 * Materialises base64 `data:` image URIs from a provider feed into Supabase
 * Storage, so `offers.image_url` only ever holds a URL.
 *
 * Affike sends ~11% of its catalogue with artwork inline as a data URI rather
 * than a link. Those used to be dropped, leaving those offers on the generic
 * fallback icon. Storing the base64 in the table instead was not an option — it
 * would bloat every feed query that selects the column.
 *
 * Runs at most once per offer: an offer that already has a non-null image_url is
 * skipped, so a re-sync does no upload work. The object path is content-hashed,
 * so even if an upload does repeat it overwrites in place rather than
 * accumulating duplicates.
 */

const BUCKET = "offer-images";
/** Guard against a pathological payload; Affike's are a few KB. */
const MAX_DECODED_BYTES = 2 * 1024 * 1024;

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

export type DecodedImage = { bytes: Buffer; contentType: string; ext: string };

/**
 * Parses a `data:image/...;base64,....` URI. Returns null for anything else,
 * including plain URLs and non-image or non-base64 data URIs.
 */
export function decodeDataUriImage(value: string | null | undefined): DecodedImage | null {
  if (typeof value !== "string") return null;
  const match = /^data:([a-z0-9.+/-]+);base64,(.+)$/i.exec(value.trim());
  if (!match) return null;
  const contentType = (match[1] ?? "").toLowerCase();
  const ext = EXT_BY_MIME[contentType];
  if (!ext) return null;
  try {
    const bytes = Buffer.from(match[2] ?? "", "base64");
    if (bytes.length === 0 || bytes.length > MAX_DECODED_BYTES) return null;
    return { bytes, contentType, ext };
  } catch {
    return null;
  }
}

/** Stable, collision-resistant object path. Same bytes -> same path. */
function objectPath(providerSlug: string, externalOfferId: string, image: DecodedImage): string {
  const hash = createHash("sha256").update(image.bytes).digest("hex").slice(0, 16);
  const safeId = externalOfferId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return `${providerSlug}/${safeId}-${hash}.${image.ext}`;
}

/**
 * image_url already stored for these offers, keyed by externalOfferId.
 *
 * Serves two purposes: offers listed here need no upload, and the URL is handed
 * back to the caller so a sync that has no image for an offer can re-write the
 * existing value instead of nulling it out. The bulk upsert writes image_url for
 * every row, so without that a later sync would wipe an uploaded image.
 */
export async function existingOfferImageUrls(
  providerId: string,
  externalOfferIds: string[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!externalOfferIds.length) return found;
  const { data, error } = await supabaseAdmin
    .from("offers")
    .select("external_offer_id, image_url")
    .eq("provider_id", providerId)
    .in("external_offer_id", externalOfferIds);
  // On error, return empty: attempting the upload is safer than skipping it, and
  // the content-hashed path makes a repeat upload harmless.
  if (error || !data) return found;
  for (const row of data) {
    const url = (row as { image_url?: string | null }).image_url;
    const id = (row as { external_offer_id?: string | null }).external_offer_id;
    if (id && typeof url === "string" && url.trim().length > 0) found.set(id, url.trim());
  }
  return found;
}

/**
 * Uploads any inline images that aren't stored yet.
 *
 * @returns externalOfferId -> public URL, for the offers uploaded in THIS call.
 *          Offers that were skipped or failed are absent, so callers fall back to
 *          whatever they would otherwise have used.
 */
export async function materializeInlineOfferImages(
  provider: Pick<OfferProvider, "id" | "slug">,
  offers: NormalizedOffer[],
  /** Result of existingOfferImageUrls, passed in so it is only queried once. */
  alreadyStored: Map<string, string>,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();

  const candidates = offers
    .map((offer) => ({ offer, image: decodeDataUriImage(offer.imageDataUri) }))
    .filter((c): c is { offer: NormalizedOffer; image: DecodedImage } => c.image !== null);
  if (!candidates.length) return result;

  for (const { offer, image } of candidates) {
    // Once per offer: an offer that already has artwork is never re-uploaded.
    if (alreadyStored.has(offer.externalOfferId)) continue;
    const path = objectPath(provider.slug, offer.externalOfferId, image);
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const storage = (supabaseAdmin as any).storage.from(BUCKET);
      const { error } = await storage.upload(path, image.bytes, {
        contentType: image.contentType,
        // Unique per content hash and never edited in place, so cache hard.
        cacheControl: "31536000",
        // Idempotent: a retry of the same bytes rewrites the same object.
        upsert: true,
      });
      if (error) continue;
      const { data } = storage.getPublicUrl(path);
      const publicUrl = (data as { publicUrl?: string } | null)?.publicUrl;
      if (publicUrl) result.set(offer.externalOfferId, publicUrl);
    } catch {
      // A failed image must never fail the whole sync — the offer just keeps
      // its fallback icon and the next sync can try again.
      continue;
    }
  }

  return result;
}

// ---------------------------------------------------------------------------------------------
// Phase D: convert hot-linked provider images to 360 px WEBP thumbnails on our Storage.
// ---------------------------------------------------------------------------------------------

/** Thumbnail settings. WEBP, not AVIF: older Android WebViews in our markets can't decode AVIF. */
const THUMB_WIDTH = 360;
const THUMB_QUALITY = 70;
const MAX_FETCH_MS = 8_000;
const MAX_DOWNLOAD_BYTES = 3 * 1024 * 1024;
const MAX_DIMENSION = 4000;
const MAX_REDIRECTS = 2;
export const IMAGE_MAX_FAILURES = 3;

/** Host of our Supabase project (images already there are never converted again). */
export function ownStorageHost(): string | null {
  try {
    const url = process.env["SUPABASE_URL"];
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
}

export function isOwnStorageUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const host = ownStorageHost();
  try {
    return Boolean(host) && new URL(url).host === host && url.includes("/storage/v1/object/public/");
  } catch {
    return false;
  }
}

/** Private, loopback, link-local, CGNAT, multicast and reserved ranges are refused (SSRF). */
export function isPublicIp(ip: string): boolean {
  if (ip.includes(":")) {
    const v = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped?.[1]) return isPublicIp(mapped[1]);
    if (v === "::" || v === "::1") return false;
    if (/^f[cd]/.test(v)) return false; // fc00::/7 unique local
    if (/^fe[89ab]/.test(v)) return false; // fe80::/10 link-local
    if (/^ff/.test(v)) return false; // multicast
    if (v.startsWith("64:ff9b:") || v.startsWith("2001:db8") || v.startsWith("100::")) return false;
    return true;
  }
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = p as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64/10 CGNAT
  if (a === 169 && b === 254) return false; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || (b === 0 && p[2] === 0))) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a >= 224) return false; // multicast + reserved + broadcast
  return true;
}

class ImageFetchError extends Error {}
/** sharp could not be loaded: not the image's fault, so no failure is counted. */
class ImageToolUnavailable extends Error {}

/**
 * HTTPS GET with SSRF guards: the IP is checked inside the socket's DNS lookup (so a rebinding
 * DNS answer can't slip through between check and connect), 8 s total, 3 MB cap, image/* only,
 * at most 2 redirects (each re-checked).
 */
async function fetchImageSafely(rawUrl: string): Promise<{ bytes: Buffer; contentType: string }> {
  const https = await import("node:https");
  const dns = await import("node:dns");
  const net = await import("node:net");
  const deadline = Date.now() + MAX_FETCH_MS;

  const safeLookup = (
    hostname: string,
    options: unknown,
    callback: (err: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void,
  ) => {
    dns.lookup(hostname, { all: true }, (err, addresses) => {
      if (err) return callback(err, "", 4);
      const list = addresses as Array<{ address: string; family: number }>;
      if (!list.length || list.some((a) => !isPublicIp(a.address))) {
        return callback(new ImageFetchError("blocked address") as NodeJS.ErrnoException, "", 4);
      }
      const wantsAll = Boolean(options && typeof options === "object" && (options as { all?: boolean }).all);
      if (wantsAll) return callback(null, list);
      return callback(null, list[0]!.address, list[0]!.family);
    });
  };

  let url = rawUrl;
  for (let redirects = 0; ; redirects++) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new ImageFetchError("bad url");
    }
    if (parsed.protocol !== "https:") throw new ImageFetchError("https only");
    if (parsed.username || parsed.password) throw new ImageFetchError("credentials in url");
    // IP-literal hosts never go through the socket lookup below, so check them here.
    const bareHost = parsed.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(bareHost) && !isPublicIp(bareHost)) throw new ImageFetchError("blocked address");

    const result = await new Promise<
      { kind: "redirect"; location: string } | { kind: "ok"; bytes: Buffer; contentType: string }
    >((resolve, reject) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return reject(new ImageFetchError("timeout"));
      const req = https.get(
        parsed,
        { lookup: safeLookup as never, timeout: remaining, headers: { Accept: "image/*", "User-Agent": "CashGPT-ImageBot/1.0" } },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            return resolve({ kind: "redirect", location: new URL(res.headers.location, parsed).toString() });
          }
          if (status !== 200) {
            res.resume();
            return reject(new ImageFetchError(`http ${status}`));
          }
          const contentType = String(res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
          if (!contentType.startsWith("image/") || contentType === "image/svg+xml") {
            res.resume();
            return reject(new ImageFetchError(`content-type ${contentType || "missing"}`));
          }
          const declared = Number(res.headers["content-length"] ?? 0);
          if (declared > MAX_DOWNLOAD_BYTES) {
            res.destroy();
            return reject(new ImageFetchError("too large"));
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > MAX_DOWNLOAD_BYTES) {
              res.destroy();
              reject(new ImageFetchError("too large"));
              return;
            }
            chunks.push(c);
          });
          res.on("end", () => resolve({ kind: "ok", bytes: Buffer.concat(chunks), contentType }));
          res.on("error", (e) => reject(new ImageFetchError(e.message)));
        },
      );
      req.on("timeout", () => req.destroy(new ImageFetchError("timeout")));
      req.on("error", (e) => reject(e instanceof ImageFetchError ? e : new ImageFetchError(e.message)));
    });

    if (result.kind === "ok") return result;
    if (redirects >= MAX_REDIRECTS) throw new ImageFetchError("too many redirects");
    url = result.location;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _sharp: any = null;
async function loadSharp() {
  if (_sharp) return _sharp;
  try {
    const mod = await import("sharp");
    const sharp = (mod as { default?: unknown }).default ?? mod;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (sharp as any).concurrency(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (sharp as any).cache(false);
    _sharp = sharp;
    return _sharp;
  } catch (err) {
    throw new ImageToolUnavailable(err instanceof Error ? err.message : "sharp unavailable");
  }
}

async function toThumbnail(bytes: Buffer): Promise<Buffer> {
  const sharp = await loadSharp();
  const img = sharp(bytes, { limitInputPixels: MAX_DIMENSION * MAX_DIMENSION, failOn: "error" });
  const meta = await img.metadata();
  if (!meta.width || !meta.height || meta.width > MAX_DIMENSION || meta.height > MAX_DIMENSION) {
    throw new ImageFetchError("bad dimensions");
  }
  return img
    .rotate()
    .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
    .webp({ quality: THUMB_QUALITY })
    .toBuffer();
}

export type ImageConversionCandidate = {
  id: string;
  imageUrl: string;
  failCount: number;
  providerSlug: string | null;
};

export type ImageConversionOutcome = "converted" | "failed" | "skipped";

/**
 * Download -> 360 px WEBP q70 -> upload (content-hash path, cache 1 year) -> offers.image_url.
 * Failure increments offers.image_fail_count (offers at >= 3 are skipped). Never throws.
 * The image_url update only applies if the row still has the URL we converted (no race overwrite).
 */
export async function convertOfferImage(c: ImageConversionCandidate): Promise<ImageConversionOutcome> {
  if (!c.imageUrl || isOwnStorageUrl(c.imageUrl) || c.failCount >= IMAGE_MAX_FAILURES) return "skipped";
  try {
    const { bytes } = await fetchImageSafely(c.imageUrl);
    const webp = await toThumbnail(bytes);
    const hash = createHash("sha256").update(webp).digest("hex").slice(0, 40);
    const slug = (c.providerSlug ?? "offer").replace(/[^a-z0-9-]/gi, "") || "offer";
    const path = `w${THUMB_WIDTH}/${slug}/${hash}.webp`;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const storage = (supabaseAdmin as any).storage.from(BUCKET);
    const { error: upErr } = await storage.upload(path, webp, {
      contentType: "image/webp",
      cacheControl: "31536000",
      upsert: true,
    });
    if (upErr) throw new ImageFetchError(`upload: ${upErr.message}`);
    const publicUrl = (storage.getPublicUrl(path)?.data as { publicUrl?: string } | null)?.publicUrl;
    if (!publicUrl) throw new ImageFetchError("no public url");
    const { error: updErr } = await supabaseAdmin
      .from("offers")
      .update({ image_url: publicUrl } as never)
      .eq("id", c.id)
      .eq("image_url", c.imageUrl);
    if (updErr) throw new ImageFetchError(`update: ${updErr.message}`);
    return "converted";
  } catch (err) {
    if (err instanceof ImageToolUnavailable) {
      console.error("[image-convert] sharp unavailable, image work skipped:", err.message);
      throw err; // caller stops the whole batch; no fail counts burned
    }
    await supabaseAdmin
      .from("offers")
      .update({ image_fail_count: Math.min(c.failCount + 1, 32000) } as never)
      .eq("id", c.id);
    return "failed";
  }
}

export type ImageBatchStats = { converted: number; failed: number; cpuMs: number };

/**
 * Convert up to `candidates.length` images with `concurrency` workers. No new image starts
 * after `stopStartingAt` (epoch ms). Never throws.
 */
export async function convertImageBatch(
  candidates: ImageConversionCandidate[],
  opts: { concurrency: number; stopStartingAt: number },
): Promise<ImageBatchStats> {
  const stats: ImageBatchStats = { converted: 0, failed: 0, cpuMs: 0 };
  if (!candidates.length) return stats;
  const start = typeof process !== "undefined" && process.cpuUsage ? process.cpuUsage() : null;
  let cursor = 0;
  let stop = false;
  const worker = async () => {
    while (!stop && cursor < candidates.length && Date.now() < opts.stopStartingAt) {
      const c = candidates[cursor++]!;
      try {
        const r = await convertOfferImage(c);
        if (r === "converted") stats.converted++;
        else if (r === "failed") stats.failed++;
      } catch {
        stop = true; // sharp unavailable
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, candidates.length) }, worker));
  if (start) {
    const d = process.cpuUsage(start);
    stats.cpuMs = Math.round((d.user + d.system) / 100) / 10;
  }
  return stats;
}

/**
 * Backfill queue: active offers seen in a feed in the last 3 days, image hot-linked over https
 * (not on our Storage), fewer than 3 failures; most recently seen first, then newest.
 */
export async function loadImageBackfillCandidates(limit: number): Promise<ImageConversionCandidate[]> {
  const host = ownStorageHost();
  if (!host) return [];
  const since = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();
  const { data, error } = await supabaseAdmin
    .from("offers")
    .select("id, image_url, image_fail_count, offer_providers(slug)" as never)
    .eq("is_active", true)
    .like("image_url", "https://%")
    .not("image_url", "like", `https://${host}/%`)
    .lt("image_fail_count" as never, IMAGE_MAX_FAILURES)
    .gte("last_seen_at", since)
    .order("last_seen_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("[image-convert] backfill query failed:", error.message);
    return [];
  }
  return ((data ?? []) as unknown as Array<{
    id: string;
    image_url: string;
    image_fail_count: number | null;
    offer_providers: { slug?: string | null } | null;
  }>).map((r) => ({
    id: r.id,
    imageUrl: r.image_url,
    failCount: Number(r.image_fail_count ?? 0),
    providerSlug: r.offer_providers?.slug ?? null,
  }));
}

/** Test/diagnostics only: the download + resize steps without any upload or DB write. */
export const __imageInternals = { fetchImageSafely, toThumbnail };
