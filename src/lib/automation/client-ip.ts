/**
 * Client IP behind Vercel. Vercel overwrites x-vercel-forwarded-for / x-real-ip / x-forwarded-for
 * with the real connecting address, so a caller cannot choose them. cf-connecting-ip is NOT set by
 * Vercel (this site is not behind Cloudflare), so it is caller-controlled and deliberately ignored.
 */
export function trustedClientIp(headers: { get(name: string): string | null }): string | null {
  const header =
    headers.get("x-vercel-forwarded-for") ?? headers.get("x-real-ip") ?? headers.get("x-forwarded-for");
  if (!header) return null;
  return header.split(",")[0]?.trim() || null;
}
