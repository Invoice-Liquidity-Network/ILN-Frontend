import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQuery } from '@tanstack/react-query';
import PayerSettlementModal from '../PayerSettlementModal';
import type { Invoice, TokenMetadata } from '@/utils/soroban';

vi.mock('@/utils/governance', () => ({
  fetchProtocolParameters: vi.fn().mockResolvedValue({ feeRateBps: 0 }),
}));

vi.mock('@/utils/soroban', async () => {
  const actual = await vi.importActual<typeof import('@/utils/soroban')>('@/utils/soroban');
  return {
    ...actual,
    getTokenAllowance: vi.fn().mockResolvedValue(10_000_000_000n),
  };
});

const mockInvoice: Invoice = {
  id: 42n,
  freelancer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  payer: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBRY',
  amount: 5_000_000_000n,
  due_date: 1_900_000_000n,
  discount_rate: 300,
  status: 'Funded',
  funder: 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC6',
};

const mockToken: TokenMetadata = {
  contractId: 'TESTNET_USDC_TOKEN_ID',
  name: 'USD Coin',
  symbol: 'USDC',
  decimals: 7,
  iconLabel: 'USDC',
};

describe('PayerSettlementModal protocol status gating', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.mocked(useQuery).mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);
  });

  it('disables Confirm Payment when protocol status is unknown and restores when active', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useQuery).mockReturnValue({
      data: { state: 'unknown', paused: false, error: 'RPC unavailable' },
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);

    const { rerender } = render(
      <PayerSettlementModal
        invoice={mockInvoice}
        token={mockToken}
        isOpen
        onClose={vi.fn()}
        onConfirm={onConfirm}
        submitting={false}
      />
    );

    const confirmBtn = await screen.findByRole('button', { name: /Confirm Payment/i });
    expect(confirmBtn).toBeDisabled();
    expect(
      screen.getByText(/Can't confirm protocol status — actions temporarily disabled/i)
    ).toBeInTheDocument();

    fireEvent.click(confirmBtn);
    expect(onConfirm).not.toHaveBeenCalled();

    // Recover to active
    vi.mocked(useQuery).mockReturnValue({
      data: { state: 'active', paused: false },
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);

    rerender(
      <PayerSettlementModal
        invoice={mockInvoice}
        token={mockToken}
        isOpen
        onClose={vi.fn()}
        onConfirm={onConfirm}
        submitting={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Confirm Payment/i })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirm Payment/i }));
    expect(onConfirm).toHaveBeenCalledWith(mockInvoice.amount);
  });
});
