import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQuery } from '@tanstack/react-query';
import FundConfirmModal from '../FundConfirmModal';
import type { Invoice } from '@/utils/soroban';

const getTokenAllowance = vi.fn();
const buildApproveTokenTransaction = vi.fn();
const fundInvoice = vi.fn();
const submitSignedTransaction = vi.fn();

vi.mock('@/context/WalletContext', () => ({
  useWallet: () => ({
    address: 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC6',
    isConnected: true,
    connect: vi.fn(),
    signTx: vi.fn().mockResolvedValue('signed-xdr'),
  }),
}));

vi.mock('@/context/ToastContext', () => ({
  useToast: () => ({ addToast: vi.fn(() => 'toast-id'), updateToast: vi.fn() }),
}));

vi.mock('@/hooks/useApprovedTokens', () => {
  const usdc = {
    symbol: 'USDC',
    name: 'USD Coin',
    contractId: 'TESTNET_USDC_TOKEN_ID',
    decimals: 7,
    iconLabel: 'USDC',
  };
  const result = {
    tokens: [usdc],
    tokenMap: new Map([['TESTNET_USDC_TOKEN_ID', usdc]]),
    defaultToken: usdc,
  };
  return { useApprovedTokens: () => result };
});

vi.mock('@/utils/governance', () => ({
  fetchProtocolParameters: vi.fn().mockResolvedValue({ feeRateBps: 0 }),
}));

vi.mock('@/utils/soroban', () => ({
  getTokenAllowance: (...args: unknown[]) => getTokenAllowance(...args),
  buildApproveTokenTransaction: (...args: unknown[]) => buildApproveTokenTransaction(...args),
  fundInvoice: (...args: unknown[]) => fundInvoice(...args),
  InvoiceStateChangedError: class InvoiceStateChangedError extends Error {},
  preflightInvoiceState: vi.fn(async (inv: unknown) => inv),
  submitSignedTransaction: (...args: unknown[]) => submitSignedTransaction(...args),
}));

const mockInvoice: Invoice = {
  id: 7n,
  freelancer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  payer: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBRY',
  amount: 10_000_000_000n,
  due_date: 1_900_000_000n,
  discount_rate: 300,
  status: 'Pending',
  token: 'TESTNET_USDC_TOKEN_ID',
};

function mockProtocolQuery(statusData: unknown) {
  vi.mocked(useQuery).mockImplementation(((options?: { queryKey?: readonly unknown[] }) => {
    if (options?.queryKey?.[0] === 'protocol-status') {
      return {
        data: statusData,
        isLoading: false,
        isError: false,
        error: null,
        dataUpdatedAt: Date.now(),
        refetch: vi.fn(),
      };
    }
    return {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
    };
  }) as unknown as typeof useQuery);
}

describe('FundConfirmModal protocol status fail-closed gating', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.mocked(useQuery).mockImplementation((() => ({
      data: [],
      isLoading: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
    })) as unknown as typeof useQuery);
  });

  it('disables Fund Invoice while protocol status is unknown and restores normal operation on active', async () => {
    getTokenAllowance.mockResolvedValue(10_000_000_000n);
    mockProtocolQuery({ state: 'unknown', paused: false, error: 'RPC outage' });

    const { rerender } = render(
      <FundConfirmModal invoice={mockInvoice} onClose={vi.fn()} onSuccess={vi.fn()} />
    );

    const fundBtn = await screen.findByRole('button', { name: 'Fund Invoice' });
    expect(fundBtn).toBeDisabled();
    expect(
      screen.getByText(/Can't confirm protocol status — actions temporarily disabled/i)
    ).toBeInTheDocument();

    fireEvent.click(fundBtn);
    expect(fundInvoice).not.toHaveBeenCalled();

    // Subsequent successful read restores normal operation
    mockProtocolQuery({ state: 'active', paused: false });
    rerender(<FundConfirmModal invoice={mockInvoice} onClose={vi.fn()} onSuccess={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Fund Invoice' })).toBeEnabled();
    });
  });

  it('disables Approve USDC while protocol status is unknown', async () => {
    getTokenAllowance.mockResolvedValue(0n);
    mockProtocolQuery({ state: 'unknown', paused: false, error: 'RPC outage' });

    render(<FundConfirmModal invoice={mockInvoice} onClose={vi.fn()} onSuccess={vi.fn()} />);

    const approveBtn = await screen.findByRole('button', { name: 'Approve USDC' });
    expect(approveBtn).toBeDisabled();

    fireEvent.click(approveBtn);
    expect(buildApproveTokenTransaction).not.toHaveBeenCalled();
  });

  it('disables Fund Invoice while protocol status is paused', async () => {
    getTokenAllowance.mockResolvedValue(10_000_000_000n);
    mockProtocolQuery({ state: 'paused', paused: true, reason: 'Emergency maintenance' });

    render(<FundConfirmModal invoice={mockInvoice} onClose={vi.fn()} onSuccess={vi.fn()} />);

    const fundBtn = await screen.findByRole('button', { name: 'Fund Invoice' });
    expect(fundBtn).toBeDisabled();
    expect(screen.getByText(/Protocol is paused/i)).toBeInTheDocument();
  });
});
