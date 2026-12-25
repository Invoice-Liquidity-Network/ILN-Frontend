import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PendingPayoutsCard from '../PendingPayoutsCard';
import type { PendingTokenPayout } from '@/hooks/usePendingPayouts';

const mockUsePendingPayouts = vi.fn();
const mockClaimPendingPayout = vi.fn();
const mockExecute = vi.fn();
const mockRefetch = vi.fn();

const RECIPIENT = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

const USDC_PAYOUT: PendingTokenPayout = {
  token: {
    contractId: 'CUSDC000000000000000000000000000000000000000000000000000',
    name: 'USD Coin',
    symbol: 'USDC',
    decimals: 6,
    iconLabel: 'US',
    logo: '/tokens/usdc.svg',
    isAllowed: true,
  },
  amount: 12_500_000n,
  breakdown: [
    { reason: 'SettlementPayout', amount: 10_000_000n },
    { reason: 'DisputeRefund', amount: 2_500_000n },
  ],
};

const XLM_PAYOUT: PendingTokenPayout = {
  token: {
    contractId: 'CXLM0000000000000000000000000000000000000000000000000000',
    name: 'Stellar Lumens',
    symbol: 'XLM',
    decimals: 7,
    iconLabel: 'XL',
    logo: '/tokens/xlm.svg',
    isAllowed: true,
  },
  amount: 35_000_000n,
  breakdown: [{ reason: 'CancellationRefund', amount: 35_000_000n }],
};

vi.mock('@/context/WalletContext', () => ({
  useWallet: () => ({ address: RECIPIENT }),
}));

vi.mock('@/hooks/usePendingPayouts', () => ({
  usePendingPayouts: (...args: unknown[]) => mockUsePendingPayouts(...args),
}));

vi.mock('@/hooks/useTransaction', () => ({
  useTransaction: () => ({
    execute: (...args: unknown[]) => mockExecute(...args),
    loading: false,
    signingModal: <div data-testid="signing-preview-modal" />,
  }),
}));

vi.mock('@/utils/soroban', () => ({
  claimPendingPayout: (...args: unknown[]) => mockClaimPendingPayout(...args),
}));

describe('PendingPayoutsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRefetch.mockResolvedValue(undefined);
  });

  it('hides the card completely when nothing is pending', () => {
    mockUsePendingPayouts.mockReturnValue({
      payouts: [],
      hasPendingPayouts: false,
      refetch: mockRefetch,
    });

    const { container } = render(<PendingPayoutsCard />);
    expect(container.firstChild).toBeNull();
  });

  it('renders non-zero pending payouts per token with accurate decimals and breakdown', () => {
    mockUsePendingPayouts.mockReturnValue({
      payouts: [USDC_PAYOUT, XLM_PAYOUT],
      hasPendingPayouts: true,
      refetch: mockRefetch,
    });

    render(<PendingPayoutsCard />);
    expect(screen.getByTestId('pending-payouts-card')).toBeInTheDocument();
    expect(screen.getByText(/12\.5/)).toBeInTheDocument();
    expect(screen.getByText('Invoice settlement payout:')).toBeInTheDocument();
    expect(screen.getByText('Dispute resolution refund:')).toBeInTheDocument();
    expect(screen.getByText('Cancelled invoice refund:')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Claim USDC' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Claim XLM' })).toBeInTheDocument();
  });

  it('claims via claimPendingPayout + useTransaction and refreshes on success', async () => {
    const fakeTx = { toXDR: () => 'FAKE_XDR' };
    mockClaimPendingPayout.mockResolvedValue({ tx: fakeTx });
    mockExecute.mockResolvedValue({ ok: true, result: 'txhash123' });
    mockUsePendingPayouts.mockReturnValue({
      payouts: [USDC_PAYOUT],
      hasPendingPayouts: true,
      refetch: mockRefetch,
    });

    render(<PendingPayoutsCard />);
    fireEvent.click(screen.getByRole('button', { name: 'Claim USDC' }));

    await waitFor(() => {
      expect(mockClaimPendingPayout).toHaveBeenCalledWith(RECIPIENT, USDC_PAYOUT.token.contractId);
      expect(mockExecute).toHaveBeenCalledWith(
        fakeTx,
        expect.objectContaining({
          expectedAction: 'claim_pending_payout',
          invoiceToken: USDC_PAYOUT.token,
        })
      );
      expect(mockRefetch).toHaveBeenCalledTimes(1);
    });
  });

  it('renders specific actionable messages for documented contract errors', async () => {
    mockUsePendingPayouts.mockReturnValue({
      payouts: [USDC_PAYOUT],
      hasPendingPayouts: true,
      refetch: mockRefetch,
    });
    mockClaimPendingPayout.mockRejectedValueOnce(
      new Error('Simulation failed: HostError: Error(Contract, AccountFrozen)')
    );

    render(<PendingPayoutsCard />);
    fireEvent.click(screen.getByRole('button', { name: 'Claim USDC' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        /restore your trustline or authorization with the token issuer first/i
      );
    });
  });
});
