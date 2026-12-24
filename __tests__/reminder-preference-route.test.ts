// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { Keypair } from '@stellar/stellar-sdk';

type Result = { data?: unknown; error?: { message: string } | null };
const queue: Result[] = [];
const operations: Array<{ method: string; args: unknown[] }> = [];

function query() {
  const q: Record<string, unknown> = {};
  const record =
    (method: string) =>
    (...args: unknown[]) => {
      operations.push({ method, args });
      return q;
    };
  Object.assign(q, {
    select: record('select'),
    update: record('update'),
    eq: record('eq'),
    maybeSingle: () => {
      operations.push({ method: 'maybeSingle', args: [] });
      return Promise.resolve(queue.shift() ?? { data: null, error: null });
    },
    then: (resolve: (v: Result) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(queue.shift() ?? { data: [], error: null }).then(resolve, reject),
  });
  return q;
}

vi.mock('@/lib/supabase', () => ({
  getSupabaseAdmin: () => ({ from: () => query() }),
}));

const rateLimitMock = vi.fn(() => ({ allowed: true, retryAfterSeconds: 0 }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => rateLimitMock(...(args as [])),
  getClientKey: () => 'test-client',
}));

const { GET, PATCH, maskEmail } = await import('../app/api/reminders/preference/route');

const ADDRESS = Keypair.random().publicKey();
const RAW_EMAIL = 'member@example.com';

function getRequest(address: string | null) {
  const url = new URL('https://app.iln.test/api/reminders/preference');
  if (address !== null) url.searchParams.set('address', address);
  return new NextRequest(url);
}

function patchRequest(body: unknown) {
  return new NextRequest('https://app.iln.test/api/reminders/preference', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  queue.length = 0;
  operations.length = 0;
  rateLimitMock.mockReset();
  rateLimitMock.mockReturnValue({ allowed: true, retryAfterSeconds: 0 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('maskEmail (#1395)', () => {
  it('keeps the first character and the domain only', () => {
    expect(maskEmail(RAW_EMAIL)).toBe('m***@example.com');
    expect(maskEmail('a@b.co')).toBe('a***@b.co');
  });

  it('hides malformed values completely', () => {
    expect(maskEmail('not-an-email')).toBe('***');
    expect(maskEmail('@example.com')).toBe('***');
  });
});

describe('GET /api/reminders/preference (#1395)', () => {
  it('rejects a missing or malformed address', async () => {
    expect((await GET(getRequest(null))).status).toBe(400);
    expect((await GET(getRequest('GNOTVALID'))).status).toBe(400);
  });

  it('returns exists:false when the address has no preference', async () => {
    queue.push({ data: null, error: null });
    const res = await GET(getRequest(ADDRESS));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ exists: false, enabled: false, maskedEmail: null });
  });

  it('returns only the masked email and never the raw address in the body', async () => {
    queue.push({ data: { email: RAW_EMAIL, enabled: true }, error: null });
    const res = await GET(getRequest(ADDRESS));
    const text = await res.text();

    expect(JSON.parse(text)).toEqual({
      exists: true,
      enabled: true,
      maskedEmail: 'm***@example.com',
    });
    expect(text).not.toContain(RAW_EMAIL);
    expect(res.headers.get('Cache-Control')).toBe('no-store, max-age=0');
  });

  it('selects only the email and enabled columns', async () => {
    queue.push({ data: null, error: null });
    await GET(getRequest(ADDRESS));
    expect(operations).toEqual(
      expect.arrayContaining([
        { method: 'select', args: ['email, enabled'] },
        { method: 'eq', args: ['address', ADDRESS] },
      ])
    );
  });

  it('returns 500 without leaking the database error when the read fails', async () => {
    queue.push({ data: null, error: { message: 'relation does not exist' } });
    const res = await GET(getRequest(ADDRESS));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('relation does not exist');
  });

  it('returns 429 when rate limited', async () => {
    rateLimitMock.mockReturnValueOnce({ allowed: false, retryAfterSeconds: 42 });
    const res = await GET(getRequest(ADDRESS));
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
  });
});

describe('PATCH /api/reminders/preference (#1395)', () => {
  it('rejects an invalid address or a non-boolean enabled flag', async () => {
    expect((await PATCH(patchRequest({ address: 'bad', enabled: true }))).status).toBe(400);
    expect((await PATCH(patchRequest({ address: ADDRESS, enabled: 'yes' }))).status).toBe(400);
    expect((await PATCH(patchRequest('{not json'))).status).toBe(400);
  });

  it('changes only the enabled flag and timestamp, never the destination email', async () => {
    queue.push({ data: [{ address: ADDRESS }], error: null });
    const res = await PATCH(patchRequest({ address: ADDRESS, enabled: false }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, enabled: false });
    const update = operations.find((op) => op.method === 'update');
    expect(update).toBeDefined();
    const payload = update!.args[0] as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(['enabled', 'updated_at']);
    expect(payload.enabled).toBe(false);
  });

  it('returns 404 when there is no preference to update', async () => {
    queue.push({ data: [], error: null });
    const res = await PATCH(patchRequest({ address: ADDRESS, enabled: true }));
    expect(res.status).toBe(404);
  });

  it('returns 500 when the update fails', async () => {
    queue.push({ data: null, error: { message: 'connection reset' } });
    const res = await PATCH(patchRequest({ address: ADDRESS, enabled: true }));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('connection reset');
  });

  it('returns 429 when rate limited', async () => {
    rateLimitMock.mockReturnValueOnce({ allowed: false, retryAfterSeconds: 7 });
    const res = await PATCH(patchRequest({ address: ADDRESS, enabled: true }));
    expect(res.status).toBe(429);
  });
});
