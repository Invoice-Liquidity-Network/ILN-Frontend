'use client';

import { useState } from 'react';
import { TokenAmount } from '@/components/TokenSelector';
import { useWallet } from '@/context/WalletContext';
import { usePendingPayouts, type PendingTokenPayout } from '@/hooks/usePendingPayouts';
import { useTransaction } from '@/hooks/useTransaction';
import { formatPendingPayoutClaimError, getPayoutReasonLabel } from '@/lib/pendingPayouts';
import { formatTokenAmount } from '@/utils/format';
import { claimPendingPayout } from '@/utils/soroban';

interface PendingPayoutsCardProps {
  address?: string | null;
  className?: string;
}

export default function PendingPayoutsCard({
  address: addressProp,
  className = '',
}: PendingPayoutsCardProps) {
  const { address: walletAddress } = useWallet();
  const recipient = addressProp !== undefined ? addressProp : walletAddress;
  const { payouts, hasPendingPayouts, refetch } = usePendingPayouts(recipient);
  const { execute, loading, signingModal } = useTransaction();

  const [claimingTokenId, setClaimingTokenId] = useState<string | null>(null);
  const [claimErrors, setClaimErrors] = useState<Record<string, string>>({});

  if (!recipient || !hasPendingPayouts) {
    return null;
  }

  const handleClaim = async (item: PendingTokenPayout) => {
    if (!recipient || claimingTokenId) return;
    const tokenId = item.token.contractId;
    setClaimingTokenId(tokenId);
    setClaimErrors((prev) => {
      const next = { ...prev };
      delete next[tokenId];
      return next;
    });

    try {
      const { tx } = await claimPendingPayout(recipient, tokenId);
      const res = await execute(tx, {
        expectedAction: 'claim_pending_payout',
        idempotencyKey: `claim_pending_payout:${recipient}:${tokenId}:${item.amount.toString()}`,
        invoiceToken: item.token,
        title: `Claim ${item.token.symbol} payout`,
        successTitle: `${item.token.symbol} payout claimed`,
      });
      if (!res.ok) {
        setClaimErrors((prev) => ({
          ...prev,
          [tokenId]: formatPendingPayoutClaimError(res.error),
        }));
        return;
      }
      await refetch();
    } catch (err) {
      setClaimErrors((prev) => ({
        ...prev,
        [tokenId]: formatPendingPayoutClaimError(err),
      }));
    } finally {
      setClaimingTokenId(null);
    }
  };

  return (
    <section
      aria-label="Pending payouts"
      data-testid="pending-payouts-card"
      className={`rounded-2xl border border-amber-500/30 bg-amber-500/5 p-6 ${className}`.trim()}
    >
      {signingModal}
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-on-surface">
            <span translate="no" className="material-symbols-outlined text-amber-600">
              account_balance_wallet
            </span>
            Pending payouts
          </h2>
          <p className="mt-1 text-sm text-on-surface-variant">
            Funds escrowed by the contract when a payout or refund could not be delivered directly.
          </p>
        </div>
      </div>

      <div className="space-y-4">
        {payouts.map((item) => {
          const tokenId = item.token.contractId;
          const isClaiming = claimingTokenId === tokenId && (loading || Boolean(claimingTokenId));
          const tokenError = claimErrors[tokenId];

          return (
            <div
              key={tokenId}
              data-testid={`pending-payout-row-${item.token.symbol}`}
              className="rounded-xl border border-outline-variant/20 bg-surface-container-lowest p-4"
            >
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div>
                  <div className="text-lg font-bold text-on-surface">
                    <TokenAmount
                      amount={formatTokenAmount(item.amount, item.token)}
                      token={item.token}
                    />
                  </div>
                  {item.breakdown.length > 0 && (
                    <ul
                      aria-label={`${item.token.symbol} pending breakdown`}
                      className="mt-2 space-y-1 text-xs text-on-surface-variant"
                    >
                      {item.breakdown.map((entry) => (
                        <li
                          key={entry.reason}
                          className="flex items-center justify-between gap-4 sm:justify-start"
                        >
                          <span>{getPayoutReasonLabel(entry.reason)}:</span>
                          <span className="font-mono font-semibold text-on-surface">
                            {formatTokenAmount(entry.amount, item.token)} {item.token.symbol}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void handleClaim(item)}
                  disabled={Boolean(claimingTokenId)}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-sm transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {isClaiming ? 'Claiming...' : `Claim ${item.token.symbol}`}
                </button>
              </div>

              {tokenError && (
                <p
                  role="alert"
                  className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400"
                >
                  {tokenError}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
