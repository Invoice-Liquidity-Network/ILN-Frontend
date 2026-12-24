/** Fee tier entry from the contract's `get_fee_tiers` read (min_amount, fee_bps). */
export interface FeeTier {
  minAmount: bigint;
  feeBps: number;
}

/**
 * Select the fee tier for an amount, mirroring the contract's
 * `effective_fee_rate`: walk the tiers in storage order and keep the last tier
 * whose `minAmount <= amount`. Returns null when no tier applies.
 */
export function selectFeeTier(amount: bigint, tiers: FeeTier[]): FeeTier | null {
  let match: FeeTier | null = null;
  for (const tier of tiers) {
    if (amount >= tier.minAmount) {
      match = tier;
    }
  }
  return match;
}

/**
 * Effective protocol fee in basis points. When tiers are configured they take
 * precedence over the flat rate; if no tier matches, the fee is 0 (matching the
 * contract).
 */
export function effectiveFeeBps(amount: bigint, tiers: FeeTier[], flatFeeBps = 0): number {
  if (tiers.length === 0) return flatFeeBps;
  return selectFeeTier(amount, tiers)?.feeBps ?? 0;
}
