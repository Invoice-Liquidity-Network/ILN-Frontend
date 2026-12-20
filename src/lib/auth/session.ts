import jwt from 'jsonwebtoken';
import { NETWORK_PASSPHRASE } from '@/constants';
import { AuthenticationError, type AuthErrorCode } from './errors';
import { getSEP10Configuration, isValidWalletAddress } from './sep10';

/**
 * Maximum allowed clock skew (in seconds) when validating future-dated `iat` claims.
 */
export const MAX_SESSION_CLOCK_SKEW_SECONDS = 30;

/**
 * Consistent error codes returned by the SEP-10 session verifier.
 *
 * - `authorization_denied`: missing/malformed Bearer header, invalid signature,
 *   disallowed `alg` (including `none`), wrong `iss`/`aud`/`network`, future `nbf`/`iat`,
 *   missing `exp`, or malformed/non-StrKey `account` claim.
 * - `session_expired`: the session JWT `exp` timestamp is in the past.
 * - `configuration_error`: required SEP-10 server environment variables are missing or invalid.
 */
export type WalletSessionErrorCode = Extract<
  AuthErrorCode,
  'authorization_denied' | 'session_expired' | 'configuration_error'
>;

export type WalletSessionResult =
  | { ok: true; account: string }
  | { ok: false; code: WalletSessionErrorCode; error: string };

export interface VerifyWalletSessionOptions {
  /** Override current wall-clock time in milliseconds (primarily for deterministic tests). */
  nowMs?: number;
}

const BEARER_HEADER_RE = /^Bearer\s+(\S+)$/i;

/**
 * Verifies the `Authorization: Bearer <token>` SEP-10 session JWT issued by `/api/auth/verify`.
 *
 * Uses `jsonwebtoken` (`jwt.verify` pinned to `HS256`) rather than a hand-rolled base64url/HMAC
 * parser because API routes run on the Node.js runtime (`jsonwebtoken` is already used to sign
 * session tokens in `/api/auth/verify`), avoiding algorithm-confusion, padding, duplicate-key,
 * and timing-attack pitfalls.
 *
 * Enforces:
 * - `HS256` signature with `JWT_SECRET_KEY`
 * - `iss === SEP10_HOME_DOMAIN`
 * - `aud === webAuthDomain` (hostname of `NEXT_PUBLIC_APP_URL`)
 * - `network === NETWORK_PASSPHRASE`
 * - `account` is a valid Stellar Ed25519 StrKey public key
 * - numeric `exp` (not expired), valid `nbf` (not before now), and sane `iat` (not far in future)
 */
export function verifyWalletSession(
  request: Request,
  options?: VerifyWalletSessionOptions
): WalletSessionResult {
  let config: ReturnType<typeof getSEP10Configuration>;
  try {
    config = getSEP10Configuration();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'SEP-10 authentication is not configured';
    return { ok: false, code: 'configuration_error', error: message };
  }

  const rawHeader = request.headers.get('authorization')?.trim() ?? '';
  const token = BEARER_HEADER_RE.exec(rawHeader)?.[1];
  if (!token) {
    return {
      ok: false,
      code: 'authorization_denied',
      error: 'A wallet session is required',
    };
  }

  const nowSec = Math.floor((options?.nowMs ?? Date.now()) / 1000);

  let claims: string | jwt.JwtPayload;
  try {
    claims = jwt.verify(token, config.jwtSecret, {
      algorithms: ['HS256'],
      issuer: config.homeDomain,
      audience: config.webAuthDomain,
      clockTimestamp: nowSec,
    });
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      return {
        ok: false,
        code: 'session_expired',
        error: 'The wallet session has expired',
      };
    }
    return {
      ok: false,
      code: 'authorization_denied',
      error: 'The wallet session is invalid',
    };
  }

  if (typeof claims === 'string' || claims === null) {
    return {
      ok: false,
      code: 'authorization_denied',
      error: 'The wallet session is invalid',
    };
  }

  // Require an explicit numeric expiry so eternal tokens are rejected.
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) {
    return {
      ok: false,
      code: 'authorization_denied',
      error: 'The wallet session is invalid',
    };
  }

  // Reject malformed or future-dated `iat` claims beyond allowed clock skew.
  if (claims.iat !== undefined) {
    if (
      typeof claims.iat !== 'number' ||
      !Number.isFinite(claims.iat) ||
      claims.iat > nowSec + MAX_SESSION_CLOCK_SKEW_SECONDS ||
      claims.iat > claims.exp
    ) {
      return {
        ok: false,
        code: 'authorization_denied',
        error: 'The wallet session is invalid',
      };
    }
  }

  // Reject non-numeric `nbf` claims (valid numeric `nbf > nowSec` is already rejected by jwt.verify).
  if (
    claims.nbf !== undefined &&
    (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf))
  ) {
    return {
      ok: false,
      code: 'authorization_denied',
      error: 'The wallet session is invalid',
    };
  }

  if (claims.network !== NETWORK_PASSPHRASE || !isValidWalletAddress(claims.account)) {
    return {
      ok: false,
      code: 'authorization_denied',
      error: 'The wallet session is invalid',
    };
  }

  return { ok: true, account: claims.account };
}

/**
 * Throwing variant of `verifyWalletSession`.
 * Returns the authenticated Stellar wallet address or throws `AuthenticationError`.
 */
export function requireWalletSession(
  request: Request,
  options?: VerifyWalletSessionOptions
): string {
  const result = verifyWalletSession(request, options);
  if (!result.ok) {
    throw new AuthenticationError(result.code, result.error);
  }
  return result.account;
}
