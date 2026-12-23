/**
 * Local Supabase access-token verification for the analytics endpoint.
 *
 * ES256 signature check with WebCrypto against the project's public JWKS. There is no
 * per-request network call: the JWKS is fetched once per server instance and cached
 * (re-fetched at most every 10 min, and only when a token carries an unknown `kid`).
 * Returns the user id (`sub`) or null. Never throws.
 */

interface Jwk {
  kid?: string;
  kty: string;
  crv?: string;
  x?: string;
  y?: string;
  alg?: string;
}

const JWKS_MIN_REFETCH_MS = 10 * 60 * 1000;
const CLOCK_SKEW_S = 10;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let jwks: Jwk[] = [];
let jwksFetchedAt = 0;
const keyCache = new Map<string, CryptoKey>();

function b64urlToBytes(input: string): Uint8Array {
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(input.length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseJson(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function refreshJwks(baseUrl: string): Promise<void> {
  jwksFetchedAt = Date.now();
  try {
    const res = await fetch(`${baseUrl}/auth/v1/.well-known/jwks.json`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return;
    const body = (await res.json()) as { keys?: Jwk[] };
    if (Array.isArray(body.keys)) {
      jwks = body.keys;
      keyCache.clear();
    }
  } catch {
    /* keep whatever we had */
  }
}

async function getKey(kid: string, baseUrl: string): Promise<CryptoKey | null> {
  const cached = keyCache.get(kid);
  if (cached) return cached;
  let jwk = jwks.find((k) => k.kid === kid);
  if (!jwk && Date.now() - jwksFetchedAt > JWKS_MIN_REFETCH_MS) {
    await refreshJwks(baseUrl);
    jwk = jwks.find((k) => k.kid === kid);
  }
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256") return null;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    keyCache.set(kid, key);
    return key;
  } catch {
    return null;
  }
}

/** Returns the user id from a valid, unexpired Supabase access token, else null. */
export async function verifyAccessTokenLocally(token: unknown): Promise<string | null> {
  try {
    if (typeof token !== "string" || token.length < 20 || token.length > 4096) return null;
    const baseUrl = (process.env["SUPABASE_URL"] ?? "").replace(/\/+$/, "");
    if (!baseUrl) return null;

    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const header = parseJson(b64urlToBytes(parts[0]!));
    if (!header || header["alg"] !== "ES256" || typeof header["kid"] !== "string") return null;

    const key = await getKey(header["kid"], baseUrl);
    if (!key) return null;

    const sig = b64urlToBytes(parts[2]!);
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sig, signed);
    if (!ok) return null;

    const claims = parseJson(b64urlToBytes(parts[1]!));
    if (!claims) return null;
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims["exp"] !== "number" || claims["exp"] + CLOCK_SKEW_S < now) return null;
    // Signature already proves it was issued by this project's Auth (our JWKS); no iss match
    // so a custom auth domain cannot silently null every user_id.
    if (claims["aud"] !== "authenticated") return null;
    const sub = claims["sub"];
    return typeof sub === "string" && UUID_RE.test(sub) ? sub : null;
  } catch {
    return null;
  }
}
