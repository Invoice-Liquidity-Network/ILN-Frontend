'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useApprovedTokens, type ApprovedToken } from './useApprovedTokens';
import { payoutKeys, QUERY_TIMINGS } from './queries/keys';
import { getPendingPayout, getPendingRefundBreakdown } from '@/utils/soroban';
import type { PendingPayoutBreakdownItem } from '@/lib/pendingPayouts';

export interface PendingTokenPayout {
  token: ApprovedToken;
  amount: bigint;
  breakdown: PendingPayoutBreakdownItem[];
}

export function usePendingPayouts(address: string | null | undefined) {
  const { tokens, isLoading: tokensLoading } = useApprovedTokens();

  const candidateTokens = useMemo(() => {
    const allowed = tokens.filter((token) => token.isAllowed);
    return allowed.length > 0 ? allowed : tokens;
  }, [tokens]);

  const tokenIds = useMemo(
    () => candidateTokens.map((token) => token.contractId),
    [candidateTokens]
  );

  const query = useQuery<PendingTokenPayout[], Error>({
    queryKey: payoutKeys.byRecipient(address, tokenIds),
    enabled: Boolean(address) && candidateTokens.length > 0,
    staleTime: QUERY_TIMINGS.pendingPayouts.staleTime,
    gcTime: QUERY_TIMINGS.pendingPayouts.gcTime,
    queryFn: async () => {
      if (!address) return [];
      const results = await Promise.all(
        candidateTokens.map(async (token): Promise<PendingTokenPayout | null> => {
          const amount = await getPendingPayout(address, token.contractId);
          if (amount <= 0n) return null;
          const breakdown = await getPendingRefundBreakdown(address, token.contractId);
          return { token, amount, breakdown };
        })
      );
      return results.filter((item): item is PendingTokenPayout => item !== null);
    },
  });

  const payouts = query.data ?? [];

  return {
    payouts,
    hasPendingPayouts: payouts.length > 0,
    isLoading: tokensLoading || query.isLoading,
    isFetching: query.isFetching,
    error: query.error ? query.error.message : null,
    refetch: query.refetch,
  };
}
