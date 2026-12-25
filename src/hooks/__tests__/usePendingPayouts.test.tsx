import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@tanstack/react-query');
import { usePendingPayouts } from '../usePendingPayouts';
import {
  formatPendingPayoutClaimError,
  getPayoutReasonLabel,
  parsePendingRefundBreakdown,
} from '@/lib/pendingPayouts';
import {
  findTransactionPatternMismatches,
  getTransactionArgumentSchemas,
} from '@/utils/transactionPattern';

const mockGetPendingPayout = vi.fn();
const mockGetPendingRefundBreakdown = vi.fn();

vi.mock('@/utils/soroban', () => ({
  getPendingPayout: (...args: unknown[]) => mockGetPendingPayout(...args),
  getPendingRefundBreakdown: (...args: unknown[]) => mockGetPendingRefundBreakdown(...args),
}));

vi.mock('../useApprovedTokens', () => ({
  useApprovedTokens: () => ({
    isLoading: false,
    tokens: [
      {
        contractId: 'CUSDC000000000000000000000000000000000000000000000000000',
        name: 'USD Coin',
        symbol: 'USDC',
        decimals: 6,
        iconLabel: 'US',
        logo: '/tokens/usdc.svg',
        isAllowed: true,
      },
      {
        contractId: 'CXLM0000000000000000000000000000000000000000000000000000',
        name: 'Stellar Lumens',
        symbol: 'XLM',
        decimals: 7,
        iconLabel: 'XL',
        logo: '/tokens/xlm.svg',
        isAllowed: true,
      },
    ],
  }),
}));

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('usePendingPayouts & pendingPayouts helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns only non-zero token payouts with breakdown reasons summing to total', async () => {
    mockGetPendingPayout.mockImplementation((_addr: string, tokenId: string) =>
      Promise.resolve(tokenId.startsWith('CUSDC') ? 15_000_000n : 0n)
    );
    mockGetPendingRefundBreakdown.mockResolvedValue([
      { reason: 'SettlementPayout', amount: 12_000_000n },
      { reason: 'DefaultRefund', amount: 3_000_000n },
    ]);

    const { result } = renderHook(
      () => usePendingPayouts('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'),
      { wrapper: createWrapper() }
    );

    await waitFor(() => expect(result.current.hasPendingPayouts).toBe(true));
    expect(result.current.payouts).toHaveLength(1);
    expect(result.current.payouts[0].token.symbol).toBe('USDC');
    expect(result.current.payouts[0].amount).toBe(15_000_000n);
    const sum = result.current.payouts[0].breakdown.reduce((acc, b) => acc + b.amount, 0n);
    expect(sum).toBe(result.current.payouts[0].amount);
    expect(mockGetPendingRefundBreakdown).toHaveBeenCalledTimes(1);
  });

  it('parses Soroban enum breakdown tuples and maps all 5 PayoutReason labels', () => {
    const decoded = parsePendingRefundBreakdown([
      [['CancellationRefund'], 2_000_000n],
      [['SettlementFeePayout'], 500_000n],
      ['SettlementPayout', '7500000'],
      { reason: ['DisputeRefund'], amount: 1_000_000n },
      [['DefaultRefund'], 0n],
    ]);
    expect(decoded).toEqual([
      { reason: 'CancellationRefund', amount: 2_000_000n },
      { reason: 'SettlementFeePayout', amount: 500_000n },
      { reason: 'SettlementPayout', amount: 7_500_000n },
      { reason: 'DisputeRefund', amount: 1_000_000n },
    ]);
    expect(decoded.reduce((acc, item) => acc + item.amount, 0n)).toBe(11_000_000n);
    expect(getPayoutReasonLabel('SettlementFeePayout')).toBe('Settlement protocol fee');
  });

  it('maps each documented contract error to a specific actionable message', () => {
    expect(formatPendingPayoutClaimError(new Error('HostError: AccountFrozen'))).toMatch(
      /restore your trustline or authorization with the token issuer first/i
    );
    expect(formatPendingPayoutClaimError(new Error('NothingToClaim'))).toMatch(
      /no escrowed payout left to claim/i
    );
    expect(formatPendingPayoutClaimError(new Error('InsufficientContractBalance'))).toMatch(
      /does not hold enough unreserved tokens/i
    );
    expect(formatPendingPayoutClaimError(new Error('ContractPaused'))).toMatch(
      /paused for maintenance/i
    );
  });

  it('registers the claim_pending_payout signing-preview shape', () => {
    const schemas = getTransactionArgumentSchemas('claim_pending_payout', 2);
    expect(schemas).toEqual([
      { name: 'Recipient', kind: 'account' },
      { name: 'Token', kind: 'account' },
    ]);
    const mismatches = findTransactionPatternMismatches(
      {
        sourceAccount: 'GAAA',
        fee: '100',
        networkPassphrase: null,
        transactionType: 'unknown',
        operations: [
          {
            contract: 'CAAA',
            functionName: 'claim_pending_payout',
            args: [
              { name: 'arg0', type: 'address', value: 'GAAA' },
              { name: 'arg1', type: 'address', value: 'CUSDC' },
            ],
            rawArgs: [],
          },
        ],
      },
      'claim_pending_payout'
    );
    expect(mismatches).toEqual([]);
  });
});
