import { describe, expect, it } from 'vitest';
import { scValToNative } from '@stellar/stellar-sdk';
import { encodeReferralCode } from '../soroban';

const NONE = encodeReferralCode(null).toXDR('base64');
const decode = (code: string) => {
  const native = scValToNative(encodeReferralCode(code)) as [string, Uint8Array];
  expect(native[0]).toBe('Present');
  return Buffer.from(native[1]).toString('latin1');
};

describe('encodeReferralCode', () => {
  it('round-trips a canonical code, zero-padded to 32 bytes', () => {
    expect(decode('1A2B3C4D')).toBe('1A2B3C4D'.padEnd(32, '\0'));
  });

  it('normalizes a lowercase code to uppercase', () => {
    expect(decode('1a2b3c4d')).toBe(decode('1A2B3C4D'));
  });

  it.each(['', 'ZZZZZZZZ', '1A2B3C4', '1A2B 3C4D', 'A'.repeat(40), 'ＡＡＡＡＡＡＡＡ'])(
    'encodes %j as None',
    (code) => {
      expect(encodeReferralCode(code).toXDR('base64')).toBe(NONE);
    }
  );
});
