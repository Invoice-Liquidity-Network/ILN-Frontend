import { describe, expect, it } from 'vitest';
import { effectiveFeeBps, selectFeeTier } from '../feeTiers';

const tiers = [
  { minAmount: 0n, feeBps: 50 },
  { minAmount: 100n, feeBps: 40 },
  { minAmount: 500n, feeBps: 30 },
];

describe('fee tier selection', () => {
  it.each([
    [0n, 50],
    [99n, 50],
    [100n, 40],
    [499n, 40],
    [500n, 30],
    [10_000n, 30],
  ])('selects the contract tier for amount %s', (amount, expectedBps) => {
    expect(effectiveFeeBps(amount, tiers)).toBe(expectedBps);
  });

  it('returns zero when no tier covers the amount', () => {
    expect(effectiveFeeBps(50n, [{ minAmount: 100n, feeBps: 40 }])).toBe(0);
  });

  it('falls back to the flat rate when no tiers exist', () => {
    expect(effectiveFeeBps(50n, [], 25)).toBe(25);
  });

  it('uses the last matching tier in storage order', () => {
    const unsorted = [
      { minAmount: 0n, feeBps: 10 },
      { minAmount: 100n, feeBps: 20 },
      { minAmount: 50n, feeBps: 15 },
    ];
    expect(selectFeeTier(200n, unsorted)?.feeBps).toBe(15);
  });
});
