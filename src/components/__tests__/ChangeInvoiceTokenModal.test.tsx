import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ChangeInvoiceTokenModal from '../ChangeInvoiceTokenModal';
import type { Invoice } from '@/utils/soroban';

const FREELANCER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const USDC_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const EURC_ID = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

const mockPreviewTokenConversion = vi.fn();
const mockConvertInvoiceToken = vi.fn();
const mockExecute = vi.fn();

vi.mock('@/context/WalletContext', () => ({
  useWallet: () => ({
    address: FREELANCER,
    isConnected: true,
  }),
}));

vi.mock('@/hooks/useTransaction', () => ({
  useTransaction: () => ({
    execute: mockExecute,
    loading: false,
    signingModal: null,
  }),
}));

vi.mock('@/hooks/useApprovedTokens', () => ({
  useApprovedTokens: () => ({
    tokens: [
      {
        contractId: USDC_ID,
        symbol: 'USDC',
        name: 'USD Coin',
        decimals: 6,
        iconLabel: 'US',
        logo: '/tokens/usdc.svg',
        isAllowed: true,
      },
      {
        contractId: EURC_ID,
        symbol: 'EURC',
        name: 'Euro Coin',
        decimals: 6,
        iconLabel: 'EU',
        logo: '/tokens/eurc.svg',
        isAllowed: true,
      },
    ],
    loading: false,
  }),
}));

vi.mock('@/utils/soroban', () => ({
  previewTokenConversion: (...args: unknown[]) => mockPreviewTokenConversion(...args),
  convertInvoiceToken: (...args: unknown[]) => mockConvertInvoiceToken(...args),
}));

const baseInvoice: Invoice = {
  id: 42n,
  status: 'Pending',
  freelancer: FREELANCER,
  payer: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB4',
  amount: 12_500_000n,
  due_date: 1_900_000_000n,
  discount_rate: 300,
  token: USDC_ID,
};

describe('ChangeInvoiceTokenModal (#1433)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetches preview on token change, formats amount using destinationDecimals, and submits with expectedAction', async () => {
    // Deliberately return destinationDecimals=7 (differing from mock token's 6)
    // to verify formatting uses the contract preview's decimals, not symbol heuristics.
    mockPreviewTokenConversion.mockResolvedValue({
      invoiceId: 42n,
      currentToken: USDC_ID,
      proposedToken: EURC_ID,
      eligible: true,
      destinationDecimals: 7,
      faceValue: 12_500_000n,
    });
    const fakeTx = { toXDR: () => 'AAAA' };
    mockConvertInvoiceToken.mockResolvedValue(fakeTx);
    mockExecute.mockResolvedValue('tx-hash-123');

    const onSuccess = vi.fn();
    const onClose = vi.fn();

    render(
      <ChangeInvoiceTokenModal invoice={baseInvoice} onClose={onClose} onSuccess={onSuccess} />
    );

    const confirmBtn = screen.getByTestId('confirm-change-token');
    expect(confirmBtn).toBeDisabled();

    fireEvent.click(screen.getByRole('option', { name: /EURC/i }));

    await waitFor(() => {
      expect(mockPreviewTokenConversion).toHaveBeenCalledWith(42n, EURC_ID);
      expect(screen.getByTestId('preview-decimals')).toHaveTextContent('7');
      expect(screen.getByTestId('preview-amount')).toHaveTextContent('1.25 EURC');
      expect(confirmBtn).not.toBeDisabled();
    });

    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockConvertInvoiceToken).toHaveBeenCalledWith(FREELANCER, 42n, EURC_ID);
      expect(mockExecute).toHaveBeenCalledWith(fakeTx, {
        title: 'Convert invoice token',
        expectedAction: 'convert_invoice_token',
      });
      expect(onSuccess).toHaveBeenCalledWith(EURC_ID);
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('disables Confirm with an explanation when preview reports eligible: false', async () => {
    mockPreviewTokenConversion.mockResolvedValue({
      invoiceId: 42n,
      currentToken: USDC_ID,
      proposedToken: EURC_ID,
      eligible: false,
      destinationDecimals: null,
      faceValue: 12_500_000n,
    });

    render(
      <ChangeInvoiceTokenModal invoice={baseInvoice} onClose={vi.fn()} onSuccess={vi.fn()} />
    );

    fireEvent.click(screen.getByRole('option', { name: /EURC/i }));

    await waitFor(() => {
      expect(screen.getByTestId('conversion-ineligible-reason')).toBeInTheDocument();
    });
    expect(screen.getByTestId('confirm-change-token')).toBeDisabled();
    expect(mockConvertInvoiceToken).not.toHaveBeenCalled();
  });

  it('disables Confirm with an error explanation when previewTokenConversion rejects', async () => {
    mockPreviewTokenConversion.mockRejectedValue(new Error('RPC timeout'));

    render(
      <ChangeInvoiceTokenModal invoice={baseInvoice} onClose={vi.fn()} onSuccess={vi.fn()} />
    );

    fireEvent.click(screen.getByRole('option', { name: /EURC/i }));

    await waitFor(() => {
      expect(screen.getByTestId('conversion-preview-error')).toHaveTextContent(/RPC timeout/);
    });
    expect(screen.getByTestId('confirm-change-token')).toBeDisabled();
  });
});
