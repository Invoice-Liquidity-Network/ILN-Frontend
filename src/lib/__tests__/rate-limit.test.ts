import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkRateLimit, getClientKey, UNKNOWN_CLIENT_KEY } from '../rate-limit';

function makeRequest(headers: Record<string, string> = {}): Request {
  return new Request('https://app.iln.finance/api/feedback', { headers });
}

describe('getClientKey', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('spoofed X-Forwarded-For protection', () => {
    it('ignores spoofed leftmost XFF entry and keys on the rightmost trusted hop (1 proxy)', () => {
      vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
      vi.stubEnv('RATE_LIMIT_TRUST_MODEL', '');
      vi.stubEnv('VERCEL', '');

      const reqA = makeRequest({ 'x-forwarded-for': '198.51.100.1, 203.0.113.50' });
      const reqB = makeRequest({ 'x-forwarded-for': '198.51.100.99, 203.0.113.50' });

      expect(getClientKey(reqA)).toBe('203.0.113.50');
      expect(getClientKey(reqB)).toBe('203.0.113.50');
    });

    it('keys on the N-th hop from the right when multiple trusted proxies are configured', () => {
      vi.stubEnv('TRUSTED_PROXY_HOPS', '2');
      vi.stubEnv('RATE_LIMIT_TRUST_MODEL', '');
      vi.stubEnv('VERCEL', '');

      const req = makeRequest({
        'x-forwarded-for': '10.0.0.1, 203.0.113.50, 198.51.100.10',
      });

      expect(getClientKey(req)).toBe('203.0.113.50');
    });

    it('falls back conservatively when XFF has fewer entries than TRUSTED_PROXY_HOPS', () => {
      vi.stubEnv('TRUSTED_PROXY_HOPS', '2');
      vi.stubEnv('RATE_LIMIT_TRUST_MODEL', '');
      vi.stubEnv('VERCEL', '');

      const req = makeRequest({ 'x-forwarded-for': '203.0.113.50' });
      expect(getClientKey(req)).toBe(UNKNOWN_CLIENT_KEY);
    });

    it('ignores spoofed XFF on Vercel and keys on x-vercel-forwarded-for / x-real-ip', () => {
      vi.stubEnv('VERCEL', '1');
      vi.stubEnv('TRUSTED_PROXY_HOPS', '');
      vi.stubEnv('RATE_LIMIT_TRUST_MODEL', '');

      const reqWithVercelHeader = makeRequest({
        'x-forwarded-for': '1.2.3.4, 5.6.7.8',
        'x-vercel-forwarded-for': '203.0.113.77',
        'x-real-ip': '203.0.113.78',
      });
      expect(getClientKey(reqWithVercelHeader)).toBe('203.0.113.77');

      const reqWithRealIpOnly = makeRequest({
        'x-forwarded-for': '1.2.3.4, 5.6.7.8',
        'x-real-ip': '203.0.113.78',
      });
      expect(getClientKey(reqWithRealIpOnly)).toBe('203.0.113.78');
    });

    it('uses conservative fallback in unknown deployments even if spoofed XFF is sent', () => {
      vi.stubEnv('VERCEL', '');
      vi.stubEnv('TRUSTED_PROXY_HOPS', '');
      vi.stubEnv('RATE_LIMIT_TRUST_MODEL', '');

      const reqA = makeRequest({ 'x-forwarded-for': '1.1.1.1' });
      const reqB = makeRequest({ 'x-forwarded-for': '2.2.2.2' });

      expect(getClientKey(reqA)).toBe(UNKNOWN_CLIENT_KEY);
      expect(getClientKey(reqB)).toBe(UNKNOWN_CLIENT_KEY);
    });
  });

  describe('explicit trust models and configuration', () => {
    it('supports explicit cloudflare trust model', () => {
      vi.stubEnv('RATE_LIMIT_TRUST_MODEL', 'cloudflare');

      const req = makeRequest({
        'x-forwarded-for': '1.2.3.4',
        'cf-connecting-ip': '198.51.100.42',
      });
      expect(getClientKey(req)).toBe('198.51.100.42');
    });

    it('supports explicit none trust model and TRUSTED_PROXY_HOPS=0', () => {
      const req = makeRequest({
        'x-forwarded-for': '203.0.113.50',
        'x-vercel-forwarded-for': '203.0.113.50',
        'x-real-ip': '203.0.113.50',
        'cf-connecting-ip': '203.0.113.50',
      });

      expect(getClientKey(req, { trustModel: 'none' })).toBe(UNKNOWN_CLIENT_KEY);
      expect(getClientKey(req, { trustModel: 'auto', trustedProxyHops: 0 })).toBe(
        UNKNOWN_CLIENT_KEY
      );
    });

    it('returns deterministic fallback when headers are missing or blank', () => {
      expect(getClientKey(makeRequest(), { trustModel: 'vercel' })).toBe(UNKNOWN_CLIENT_KEY);
      expect(getClientKey(makeRequest(), { trustModel: 'cloudflare' })).toBe(UNKNOWN_CLIENT_KEY);
      expect(getClientKey(makeRequest(), { trustModel: 'proxy-hops', trustedProxyHops: 1 })).toBe(
        UNKNOWN_CLIENT_KEY
      );
      expect(
        getClientKey(makeRequest({ 'x-forwarded-for': ' , , ' }), {
          trustModel: 'proxy-hops',
          trustedProxyHops: 1,
        })
      ).toBe(UNKNOWN_CLIENT_KEY);
    });

    it('ignores invalid TRUSTED_PROXY_HOPS values and falls back conservatively', () => {
      vi.stubEnv('TRUSTED_PROXY_HOPS', 'abc');
      vi.stubEnv('VERCEL', '');
      vi.stubEnv('RATE_LIMIT_TRUST_MODEL', '');

      const req = makeRequest({ 'x-forwarded-for': '203.0.113.50' });
      expect(getClientKey(req)).toBe(UNKNOWN_CLIENT_KEY);
    });
  });

  describe('end-to-end rate limiting against spoofed XFF rotation', () => {
    it('throttles a caller rotating leftmost XFF behind a trusted proxy', () => {
      vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
      vi.stubEnv('VERCEL', '');
      vi.stubEnv('RATE_LIMIT_TRUST_MODEL', '');

      const prefix = `spoof-test-${Date.now()}`;
      const realClientIp = '203.0.113.200';

      for (let i = 0; i < 3; i += 1) {
        const req = makeRequest({
          'x-forwarded-for': `192.0.2.${i + 1}, ${realClientIp}`,
        });
        const key = `${prefix}:${getClientKey(req)}`;
        expect(checkRateLimit(key, 3, 60_000).allowed).toBe(true);
      }

      const fourthReq = makeRequest({
        'x-forwarded-for': `192.0.2.99, ${realClientIp}`,
      });
      const blocked = checkRateLimit(`${prefix}:${getClientKey(fourthReq)}`, 3, 60_000);
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    });
  });
});
