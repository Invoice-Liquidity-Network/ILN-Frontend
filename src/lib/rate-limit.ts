/**
 * Lightweight in-memory rate limiter for Next.js API routes.
 *
 * This is a best-effort, per-instance fixed-window limiter. It does not
 * share state across serverless instances/regions, so it should be treated
 * as a defense-in-depth control rather than a hard guarantee - see
 * docs/api-routes.md for the documented limitation and upgrade path (e.g.
 * a shared store such as Upstash/Redis) if stricter enforcement is needed.
 */

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

// Periodically drop expired buckets so long-lived server instances don't leak memory.
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
let lastCleanup = Date.now();

function cleanup(now: number) {
  if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
  lastCleanup = now;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Returns whether `key` is still within `limit` requests per `windowMs`.
 */
export function checkRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  cleanup(now);

  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.count >= limit) {
    return { allowed: false, retryAfterSeconds: Math.ceil((existing.resetAt - now) / 1000) };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export type RateLimitTrustModel = 'auto' | 'vercel' | 'cloudflare' | 'proxy-hops' | 'none';

export interface ClientKeyOptions {
  /**
   * Override the trust model instead of reading `RATE_LIMIT_TRUST_MODEL` / `VERCEL`.
   */
  trustModel?: RateLimitTrustModel;
  /**
   * Override the number of trusted reverse-proxy hops from the right of
   * `X-Forwarded-For` instead of reading `TRUSTED_PROXY_HOPS`.
   */
  trustedProxyHops?: number;
  /**
   * Override Vercel runtime detection instead of reading `process.env.VERCEL`.
   */
  isVercel?: boolean;
}

const VALID_TRUST_MODELS = new Set<RateLimitTrustModel>([
  'auto',
  'vercel',
  'cloudflare',
  'proxy-hops',
  'none',
]);

/** Deterministic fallback bucket key when no trusted client IP header is available. */
export const UNKNOWN_CLIENT_KEY = 'unknown';

function parseHeaderIpList(headerValue: string | null): string[] {
  if (!headerValue) return [];
  return headerValue
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function parseTrustedProxyHops(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  if (!/^\d+$/.test(raw.trim())) return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function resolveTrustModel(raw: string | undefined): RateLimitTrustModel {
  if (!raw) return 'auto';
  const normalized = raw.trim().toLowerCase() as RateLimitTrustModel;
  return VALID_TRUST_MODELS.has(normalized) ? normalized : 'auto';
}

function getRightmostTrustedHop(headerValue: string | null, hops: number): string {
  if (hops <= 0) return UNKNOWN_CLIENT_KEY;
  const entries = parseHeaderIpList(headerValue);
  if (entries.length < hops) return UNKNOWN_CLIENT_KEY;
  return entries[entries.length - hops]!;
}

function getVercelClientIp(req: Request): string {
  // Vercel overwrites `x-vercel-forwarded-for` and `x-real-ip` at the edge;
  // clients cannot spoof them when running on Vercel.
  const vercelForwarded = parseHeaderIpList(req.headers.get('x-vercel-forwarded-for'));
  if (vercelForwarded.length > 0) {
    return vercelForwarded[vercelForwarded.length - 1]!;
  }

  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  return UNKNOWN_CLIENT_KEY;
}

/**
 * Derive a client identifier for rate limiting using a configured proxy trust
 * model rather than the spoofable leftmost `X-Forwarded-For` entry.
 *
 * Resolution order (when `RATE_LIMIT_TRUST_MODEL` is unset or `auto`):
 * 1. If `TRUSTED_PROXY_HOPS` is configured (`>= 1`), select the N-th entry from
 *    the right of `X-Forwarded-For` (where proxies append peer IPs). Setting
 *    `TRUSTED_PROXY_HOPS=0` disables forwarding-header trust.
 * 2. If running on Vercel (`VERCEL=1` / `VERCEL=true`), use platform-managed
 *    `x-vercel-forwarded-for`, falling back to `x-real-ip`.
 * 3. Otherwise (unknown deployment / local dev), fall back conservatively to
 *    `UNKNOWN_CLIENT_KEY` (`"unknown"`) so spoofed `X-Forwarded-For` headers
 *    cannot bypass rate limits.
 *
 * Explicit `RATE_LIMIT_TRUST_MODEL` values:
 * - `vercel`: trust `x-vercel-forwarded-for` then `x-real-ip`.
 * - `cloudflare`: trust `cf-connecting-ip`.
 * - `proxy-hops`: select the `TRUSTED_PROXY_HOPS`-th entry from the right of
 *   `X-Forwarded-For`.
 * - `none`: ignore all forwarding headers and return `"unknown"`.
 */
export function getClientKey(req: Request, options?: ClientKeyOptions): string {
  const trustModel = options?.trustModel ?? resolveTrustModel(process.env.RATE_LIMIT_TRUST_MODEL);
  const configuredHops =
    options?.trustedProxyHops !== undefined
      ? options.trustedProxyHops
      : parseTrustedProxyHops(process.env.TRUSTED_PROXY_HOPS);
  const isVercel =
    options?.isVercel !== undefined
      ? options.isVercel
      : process.env.VERCEL === '1' || process.env.VERCEL === 'true';

  switch (trustModel) {
    case 'none':
      return UNKNOWN_CLIENT_KEY;

    case 'vercel':
      return getVercelClientIp(req);

    case 'cloudflare': {
      const cfIp = req.headers.get('cf-connecting-ip')?.trim();
      return cfIp || UNKNOWN_CLIENT_KEY;
    }

    case 'proxy-hops': {
      if (configuredHops === undefined || configuredHops <= 0) {
        return UNKNOWN_CLIENT_KEY;
      }
      return getRightmostTrustedHop(req.headers.get('x-forwarded-for'), configuredHops);
    }

    case 'auto':
    default: {
      if (configuredHops !== undefined) {
        return getRightmostTrustedHop(req.headers.get('x-forwarded-for'), configuredHops);
      }
      if (isVercel) {
        return getVercelClientIp(req);
      }
      return UNKNOWN_CLIENT_KEY;
    }
  }
}
