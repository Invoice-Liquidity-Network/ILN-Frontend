// @vitest-environment node

/**
 * SEP-10 nonce binding, expiry, account mismatch and replay (#1334).
 *
 * Findings this suite pins down (verified against @stellar/stellar-sdk 15.0.1):
 *  - readChallengeTx and verifyChallengeTxSigners do NOT reject an expired
 *    challenge. verifySEP10Challenge enforces the timebounds itself.
 *  - Replay is blocked by consumeSEP10Challenge: a single conditional DELETE
 *    keyed on hash and account. A second use finds no row and is rejected.
 *  - Each challenge carries a random manage-data nonce, so every challenge has a
 *    distinct hash and a stored hash cannot be reused for another challenge.
 * Residual risks are listed in docs/auth-sep10-replay-audit.md.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, Networks, TransactionBuilder, WebAuth } from '@stellar/stellar-sdk';

type QueryResult = { data?: unknown; error?: { message: string } | null };
const queued: QueryResult[] = [];
const filters: Array<{ method: string; args: unknown[] }> = [];

function makeQuery() {
  const query: Record<string, unknown> = {};
  const record =
    (method: string) =>
    (...args: unknown[]) => {
      filters.push({ method, args });
      return query;
    };
  Object.assign(query, {
    delete: record('delete'),
    select: record('select'),
    insert: record('insert'),
    eq: record('eq'),
    gt: record('gt'),
    lt: record('lt'),
    maybeSingle: () => {
      filters.push({ method: 'maybeSingle', args: [] });
      return Promise.resolve(queued.shift() ?? { data: null, error: null });
    },
    then: (resolve: (value: QueryResult) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(queued.shift() ?? { data: [], error: null }).then(resolve, reject),
  });
  return query;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: () => makeQuery() }),
}));

const { buildSEP10Challenge, getSEP10Configuration, verifySEP10Challenge } = await import(
  '../sep10'
);
const { consumeSEP10Challenge } = await import('../challengeStore');
const { AuthenticationError } = await import('../errors');

const HOME_DOMAIN = 'iln.test';
const APP_URL = 'https://app.iln.test';
const ENV_KEYS = [
  'SEP10_SERVER_SECRET_KEY',
  'SEP10_HOME_DOMAIN',
  'JWT_SECRET_KEY',
  'NEXT_PUBLIC_APP_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
] as const;

let serverKey: Keypair;
let walletKey: Keypair;
let otherKey: Keypair;
const saved: Record<string, string | undefined> = {};

function signWith(xdr: string, signer: Keypair): string {
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
  tx.sign(signer);
  return tx.toXDR();
}

function expectAuthError(promise: () => unknown, code: string) {
  try {
    promise();
  } catch (error) {
    expect(error).toBeInstanceOf(AuthenticationError);
    expect((error as InstanceType<typeof AuthenticationError>).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  serverKey = Keypair.random();
  walletKey = Keypair.random();
  otherKey = Keypair.random();
  process.env.SEP10_SERVER_SECRET_KEY = serverKey.secret();
  process.env.SEP10_HOME_DOMAIN = HOME_DOMAIN;
  process.env.JWT_SECRET_KEY = 'x'.repeat(40);
  process.env.NEXT_PUBLIC_APP_URL = APP_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
  queued.length = 0;
  filters.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe('SEP-10 challenge verification (#1334)', () => {
  it('accepts a challenge signed by the wallet and returns its hash and expiry', () => {
    const config = getSEP10Configuration();
    const { challenge, transactionHash, expiresAt } = buildSEP10Challenge(
      walletKey.publicKey(),
      config
    );

    const result = verifySEP10Challenge(
      signWith(challenge, walletKey),
      walletKey.publicKey(),
      config
    );

    expect(result.transactionHash).toBe(transactionHash);
    expect(result.expiresAt).toBe(expiresAt);
    expect(transactionHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives every challenge a distinct hash, so a stored hash cannot match a new challenge (nonce binding)', () => {
    const config = getSEP10Configuration();
    const first = buildSEP10Challenge(walletKey.publicKey(), config);
    const second = buildSEP10Challenge(walletKey.publicKey(), config);
    expect(second.transactionHash).not.toBe(first.transactionHash);
  });

  it('rejects a signed challenge that belongs to a different wallet', () => {
    const config = getSEP10Configuration();
    const { challenge } = buildSEP10Challenge(walletKey.publicKey(), config);
    expectAuthError(
      () => verifySEP10Challenge(signWith(challenge, walletKey), otherKey.publicKey(), config),
      'authorization_denied'
    );
  });

  it('rejects an unsigned challenge', () => {
    const config = getSEP10Configuration();
    const { challenge } = buildSEP10Challenge(walletKey.publicKey(), config);
    expectAuthError(
      () => verifySEP10Challenge(challenge, walletKey.publicKey(), config),
      'authorization_denied'
    );
  });

  it('rejects a challenge signed only by a key other than the wallet', () => {
    const config = getSEP10Configuration();
    const { challenge } = buildSEP10Challenge(walletKey.publicKey(), config);
    expectAuthError(
      () => verifySEP10Challenge(signWith(challenge, otherKey), walletKey.publicKey(), config),
      'authorization_denied'
    );
  });

  it('rejects a challenge issued by a different server key', () => {
    const config = getSEP10Configuration();
    const foreign = WebAuth.buildChallengeTx(
      Keypair.random(),
      walletKey.publicKey(),
      HOME_DOMAIN,
      300,
      Networks.TESTNET,
      'app.iln.test'
    );
    expectAuthError(
      () => verifySEP10Challenge(signWith(foreign, walletKey), walletKey.publicKey(), config),
      'challenge_invalid'
    );
  });

  it('rejects an expired challenge even though the SDK would accept it', () => {
    vi.useFakeTimers({ now: new Date('2026-06-01T00:00:00Z') });
    const config = getSEP10Configuration();
    const { challenge } = buildSEP10Challenge(walletKey.publicKey(), config);
    const signed = signWith(challenge, walletKey);

    vi.setSystemTime(new Date('2026-06-01T00:06:00Z'));
    expectAuthError(
      () => verifySEP10Challenge(signed, walletKey.publicKey(), config),
      'challenge_expired'
    );
  });

  it('still accepts the challenge just inside its window', () => {
    vi.useFakeTimers({ now: new Date('2026-06-01T00:00:00Z') });
    const config = getSEP10Configuration();
    const { challenge } = buildSEP10Challenge(walletKey.publicKey(), config);
    const signed = signWith(challenge, walletKey);

    vi.setSystemTime(new Date('2026-06-01T00:04:00Z'));
    expect(() => verifySEP10Challenge(signed, walletKey.publicKey(), config)).not.toThrow();
  });
});

describe('SEP-10 challenge consumption and replay (#1334)', () => {
  const HASH = 'a'.repeat(64);

  it('consumes an unexpired, unused challenge once', async () => {
    queued.push({ data: [{ challenge_hash: HASH }], error: null });

    await expect(consumeSEP10Challenge(HASH, walletKey.publicKey())).resolves.toBe('consumed');

    // The delete is bound to the hash, the account and an unexpired row.
    expect(filters).toEqual(
      expect.arrayContaining([
        { method: 'eq', args: ['challenge_hash', HASH] },
        { method: 'eq', args: ['account', walletKey.publicKey()] },
        expect.objectContaining({ method: 'gt', args: ['expires_at', expect.any(String)] }),
      ])
    );
  });

  it('reports a replay when the challenge was already consumed', async () => {
    queued.push({ data: [], error: null }, { data: null, error: null });

    await expect(consumeSEP10Challenge(HASH, walletKey.publicKey())).resolves.toBe('replayed');
  });

  it('reports an expired challenge when its row is still present but past expiry', async () => {
    queued.push(
      { data: [], error: null },
      { data: { expires_at: '2026-01-01T00:00:00Z' }, error: null }
    );

    await expect(consumeSEP10Challenge(HASH, walletKey.publicKey())).resolves.toBe('expired');
  });

  it('does not consume a challenge presented by a different account', async () => {
    queued.push({ data: [], error: null }, { data: null, error: null });

    await expect(consumeSEP10Challenge(HASH, otherKey.publicKey())).resolves.toBe('replayed');
    expect(filters).toEqual(
      expect.arrayContaining([{ method: 'eq', args: ['account', otherKey.publicKey()] }])
    );
  });

  it('fails closed when the database cannot consume the challenge', async () => {
    queued.push({ data: null, error: { message: 'connection refused' } });

    await expect(consumeSEP10Challenge(HASH, walletKey.publicKey())).rejects.toThrow(
      'Failed to consume SEP-10 challenge: connection refused'
    );
  });
});
