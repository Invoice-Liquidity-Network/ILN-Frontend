// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import jwt from 'jsonwebtoken';
import { NETWORK_PASSPHRASE } from '@/constants';
import { AuthenticationError } from '@/lib/auth/errors';
import {
  MAX_SESSION_CLOCK_SKEW_SECONDS,
  requireWalletSession,
  verifyWalletSession,
  type WalletSessionErrorCode,
} from '@/lib/auth';

const JWT_SECRET = 'test-only-jwt-secret-with-enough-entropy-32+';
const HOME_DOMAIN = 'auth.example.test';
const APP_DOMAIN = 'app.example.test';
const VALID_ACCOUNT = Keypair.random().publicKey();
const NOW_SEC = 1_760_000_000;
const NOW_MS = NOW_SEC * 1000;

function toBase64Url(value: object | string): string {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return Buffer.from(raw, 'utf8').toString('base64url');
}

function makeSignedToken(
  payloadOverrides: Record<string, unknown> = {},
  options: {
    secret?: string;
    algorithm?: jwt.Algorithm;
    omitExp?: boolean;
  } = {}
): string {
  const payload: Record<string, unknown> = {
    account: VALID_ACCOUNT,
    network: NETWORK_PASSPHRASE,
    iss: HOME_DOMAIN,
    aud: APP_DOMAIN,
    iat: NOW_SEC - 10,
    ...(options.omitExp ? {} : { exp: NOW_SEC + 300 }),
    ...payloadOverrides,
  };

  return jwt.sign(payload, options.secret ?? JWT_SECRET, {
    algorithm: options.algorithm ?? 'HS256',
  });
}

function makeRequest(authorization?: string | null): Request {
  const headers = new Headers();
  if (authorization !== undefined && authorization !== null) {
    headers.set('authorization', authorization);
  }
  return new Request('http://localhost/api/protected', { headers });
}

interface SessionVector {
  name: string;
  authorization: string | null;
  expectedCode: WalletSessionErrorCode;
}

function buildTamperedSignatureToken(): string {
  const valid = makeSignedToken();
  const [header, payload, sig] = valid.split('.');
  const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
  return `${header}.${payload}.${flipped}`;
}

function buildAlgNoneToken(): string {
  const header = toBase64Url({ alg: 'none', typ: 'JWT' });
  const payload = toBase64Url({
    account: VALID_ACCOUNT,
    network: NETWORK_PASSPHRASE,
    iss: HOME_DOMAIN,
    aud: APP_DOMAIN,
    iat: NOW_SEC - 10,
    exp: NOW_SEC + 300,
  });
  return `${header}.${payload}.`;
}

describe('SEP-10 consolidated session verifier (shared vectors)', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('SEP10_SERVER_SECRET_KEY', Keypair.random().secret());
    vi.stubEnv('SEP10_HOME_DOMAIN', HOME_DOMAIN);
    vi.stubEnv('JWT_SECRET_KEY', JWT_SECRET);
    vi.stubEnv('NEXT_PUBLIC_APP_URL', `https://${APP_DOMAIN}`);
  });

  it('accepts a valid HS256 SEP-10 session token in both verifyWalletSession and requireWalletSession', () => {
    const req = makeRequest(`Bearer ${makeSignedToken()}`);

    expect(verifyWalletSession(req, { nowMs: NOW_MS })).toEqual({
      ok: true,
      account: VALID_ACCOUNT,
    });
    expect(requireWalletSession(req, { nowMs: NOW_MS })).toBe(VALID_ACCOUNT);
  });

  it('accepts case-insensitive Bearer prefix and nbf at or before now', () => {
    const token = makeSignedToken({ nbf: NOW_SEC - 1 });
    const req = makeRequest(`bearer ${token}`);

    expect(verifyWalletSession(req, { nowMs: NOW_MS })).toEqual({
      ok: true,
      account: VALID_ACCOUNT,
    });
  });

  const rejectionVectors: SessionVector[] = [
    {
      name: 'missing Authorization header',
      authorization: null,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'non-Bearer Authorization scheme',
      authorization: 'Basic dXNlcjpwYXNz',
      expectedCode: 'authorization_denied',
    },
    {
      name: 'expired token (exp in past)',
      authorization: `Bearer ${makeSignedToken({ exp: NOW_SEC - 1 })}`,
      expectedCode: 'session_expired',
    },
    {
      name: 'expired token (exp === now)',
      authorization: `Bearer ${makeSignedToken({ exp: NOW_SEC })}`,
      expectedCode: 'session_expired',
    },
    {
      name: 'token missing exp claim',
      authorization: `Bearer ${makeSignedToken({}, { omitExp: true })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'wrong issuer (iss)',
      authorization: `Bearer ${makeSignedToken({ iss: 'evil.example.test' })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'wrong audience (aud)',
      authorization: `Bearer ${makeSignedToken({ aud: 'evil-app.example.test' })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'wrong Stellar network passphrase',
      authorization: `Bearer ${makeSignedToken({ network: 'Public Global Stellar Network ; September 2015' })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'alg=none unsigned token',
      authorization: `Bearer ${buildAlgNoneToken()}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'non-HS256 algorithm (HS384)',
      authorization: `Bearer ${makeSignedToken({}, { algorithm: 'HS384' })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'tampered signature',
      authorization: `Bearer ${buildTamperedSignatureToken()}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'signed with a different secret',
      authorization: `Bearer ${makeSignedToken({}, { secret: 'different-secret-with-at-least-32-chars' })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'malformed account (not a Stellar StrKey)',
      authorization: `Bearer ${makeSignedToken({ account: 'not-a-stellar-address' })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'malformed account (corrupted StrKey checksum)',
      authorization: `Bearer ${makeSignedToken({
        account: `${VALID_ACCOUNT.slice(0, -1)}${VALID_ACCOUNT.endsWith('A') ? 'B' : 'A'}`,
      })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'missing account claim',
      authorization: `Bearer ${makeSignedToken({ account: undefined })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'future nbf (not before)',
      authorization: `Bearer ${makeSignedToken({ nbf: NOW_SEC + 60 })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'future iat beyond allowed clock skew',
      authorization: `Bearer ${makeSignedToken({ iat: NOW_SEC + MAX_SESSION_CLOCK_SKEW_SECONDS + 5 })}`,
      expectedCode: 'authorization_denied',
    },
    {
      name: 'iat greater than exp',
      authorization: `Bearer ${makeSignedToken({ iat: NOW_SEC + 10, exp: NOW_SEC + 5 })}`,
      expectedCode: 'authorization_denied',
    },
  ];

  it.each(rejectionVectors)(
    'rejects $name with consistent code $expectedCode',
    ({ authorization, expectedCode }) => {
      const req = makeRequest(authorization);

      const result = verifyWalletSession(req, { nowMs: NOW_MS });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(expectedCode);
      }

      expect(() => requireWalletSession(req, { nowMs: NOW_MS })).toThrowError(AuthenticationError);
      try {
        requireWalletSession(req, { nowMs: NOW_MS });
      } catch (err) {
        expect(err).toBeInstanceOf(AuthenticationError);
        expect((err as AuthenticationError).code).toBe(expectedCode);
      }
    }
  );

  it('fails closed with configuration_error when SEP-10 env vars are missing', () => {
    vi.stubEnv('JWT_SECRET_KEY', '');
    const req = makeRequest(`Bearer ${makeSignedToken()}`);

    const result = verifyWalletSession(req, { nowMs: NOW_MS });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('configuration_error');
    }

    try {
      requireWalletSession(req, { nowMs: NOW_MS });
      expect.unreachable('Expected requireWalletSession to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthenticationError);
      expect((err as AuthenticationError).code).toBe('configuration_error');
    }
  });
});
