import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import PayInvoicePage from '../page';
import * as soroban from '@/utils/soroban';
import { useWallet } from '@/context/WalletContext';
import { useToast } from '@/context/ToastContext';

// Mock context and utils
vi.mock('@/context/WalletContext', () => ({
  useWallet: vi.fn(),
}));

// The page renders the app chrome (notification bell).
vi.mock('@/context/NotificationContext', () => ({
  useNotification: () => ({
    notifications: [],
    unreadCount: 0,
    setNotifications: vi.fn(),
    addNotification: vi.fn(),
    markAsRead: vi.fn(),
    markAllAsRead: vi.fn(),
    clearUnread: vi.fn(),
    isRead: vi.fn(() => true),
  }),
}));

vi.mock('@/context/ToastContext', () => ({
  useToast: vi.fn(),
}));

vi.mock('@/utils/soroban', async () => {
  const sq = await import('@/utils/settlementQuote');
  return {
    getInvoice: vi.fn(),
    getOutstandingFromQuote: sq.getOutstandingFromQuote,
    InvoiceStateChangedError: class InvoiceStateChangedError extends Error {},
    mapSettlementQuoteError: sq.mapSettlementQuoteError,
    markPaid: vi.fn(),
    preflightInvoiceState: vi.fn(async (inv: unknown) => inv),
    quoteSettlement: vi.fn(),
    SettlementQuoteError: sq.SettlementQuoteError,
    submitSignedTransaction: vi.fn(),
  };
});

describe('PayInvoicePage', () => {
  const mockInvoice = {
    id: 1n,
    freelancer: 'GFREELANCER',
    payer: 'GPAYER',
    amount: 1000000000n,
    amount_paid: 0n,
    due_date: 1713960000n,
    status: 'Funded',
  };

  const mockToast = {
    addToast: vi.fn().mockReturnValue('toast-id'),
    updateToast: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (useToast as any).mockReturnValue(mockToast);
    (soroban.getInvoice as any).mockResolvedValue(mockInvoice);
    (soroban.quoteSettlement as any).mockImplementation(async (invoiceId: bigint, amount: bigint) => ({
      invoice_id: invoiceId,
      gross_payment: amount,
      completes_invoice: amount === mockInvoice.amount,
      protocol_fee: 0n,
      net_payout: amount,
      remaining_after_payment: mockInvoice.amount > amount ? mockInvoice.amount - amount : 0n,
    }));
  });

  it('should render invoice summary without wallet connection', async () => {
    (useWallet as any).mockReturnValue({
      address: null,
      connect: vi.fn(),
    });

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    await waitFor(() => {
      expect(screen.getAllByText(/1,000\s+USDC/).length).toBeGreaterThan(0);
      expect(screen.getByText('Connect Wallet and Pay')).toBeInTheDocument();
    });
  });

  it('should show warning if connected wallet is not the payer', async () => {
    (useWallet as any).mockReturnValue({
      address: 'GWRONGWALLET',
      connect: vi.fn(),
    });

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    await waitFor(() => {
      expect(screen.getByText('Address Mismatch')).toBeInTheDocument();
      expect(screen.getByText('Restricted to Registered Payer')).toBeInTheDocument();
    });
  });

  it('should show confirmation if invoice is already paid', async () => {
    (soroban.getInvoice as any).mockResolvedValue({
      ...mockInvoice,
      status: 'Paid',
    });

    (useWallet as any).mockReturnValue({
      address: 'GPAYER',
    });

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    await waitFor(() => {
      expect(screen.getByText('Invoice settled')).toBeInTheDocument();
      expect(screen.getByText('Settlement Complete')).toBeInTheDocument();
    });
  });

  it('should show Make Payment button for Funded state', async () => {
    (useWallet as any).mockReturnValue({
      address: 'GPAYER',
    });

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    await waitFor(() => {
      expect(screen.getByText('Make Payment')).toBeInTheDocument();
    });
  });

  it('should open payment modal when Make Payment button is clicked', async () => {
    (useWallet as any).mockReturnValue({
      address: 'GPAYER',
    });

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    await waitFor(() => {
      expect(screen.getByText('Make Payment')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Make Payment'));

    await waitFor(() => {
      expect(screen.getAllByText('Payment Amount').length).toBeGreaterThan(0);
    });
  });

  it('should call markPaid with correct amount when payment is confirmed', async () => {
    const mockSignTx = vi.fn();
    (useWallet as any).mockReturnValue({
      address: 'GPAYER',
      signTx: mockSignTx,
    });

    (soroban.markPaid as any).mockResolvedValue('mock-tx');
    (soroban.submitSignedTransaction as any).mockResolvedValue({ txHash: 'hash123' });

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    // Open modal
    await waitFor(() => {
      fireEvent.click(screen.getByText('Make Payment'));
    });

    // Enter partial amount
    const input = screen.getByPlaceholderText('0.00');
    fireEvent.change(input, { target: { value: '50' } });

    // Confirm payment once debounced quote finishes
    const confirmBtn = screen.getByText('Confirm Payment');
    await waitFor(() => {
      expect(confirmBtn).not.toBeDisabled();
    });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(soroban.quoteSettlement).toHaveBeenCalledWith(1n, 500000000n);
      expect(soroban.markPaid).toHaveBeenCalledWith('GPAYER', 1n, 500000000n); // 50 USDC in stroops
      expect(soroban.submitSignedTransaction).toHaveBeenCalled();
      expect(mockToast.updateToast).toHaveBeenCalledWith(
        'toast-id',
        expect.objectContaining({ type: 'success' })
      );
    });
  });

  it('should call markPaid with full amount when Pay Full Amount button is clicked', async () => {
    const mockSignTx = vi.fn();
    (useWallet as any).mockReturnValue({
      address: 'GPAYER',
      signTx: mockSignTx,
    });

    (soroban.markPaid as any).mockResolvedValue('mock-tx');
    (soroban.submitSignedTransaction as any).mockResolvedValue({ txHash: 'hash123' });

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    // Open modal
    await waitFor(() => {
      fireEvent.click(screen.getByText('Make Payment'));
    });

    // Click Pay Full Amount button
    const payFullBtn = screen.getByText(/Pay Full Remaining Amount/);
    fireEvent.click(payFullBtn);

    // Confirm payment once debounced quote finishes
    const confirmBtn = screen.getByText('Confirm Payment');
    await waitFor(() => {
      expect(confirmBtn).not.toBeDisabled();
    });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(soroban.markPaid).toHaveBeenCalledWith('GPAYER', 1n, 1000000000n); // Full amount in stroops
      expect(soroban.submitSignedTransaction).toHaveBeenCalled();
    });
  });

  it('should refresh invoice after successful payment', async () => {
    const mockSignTx = vi.fn();
    (useWallet as any).mockReturnValue({
      address: 'GPAYER',
      signTx: mockSignTx,
    });

    (soroban.markPaid as any).mockResolvedValue('mock-tx');
    (soroban.submitSignedTransaction as any).mockResolvedValue({ txHash: 'hash123' });

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    // Open modal
    await waitFor(() => {
      fireEvent.click(screen.getByText('Make Payment'));
    });

    // Enter amount and confirm
    const input = screen.getByPlaceholderText('0.00');
    fireEvent.change(input, { target: { value: '50' } });
    const confirmBtn = screen.getByText('Confirm Payment');
    await waitFor(() => {
      expect(confirmBtn).not.toBeDisabled();
    });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(soroban.getInvoice).toHaveBeenCalledTimes(2); // Initial + refresh
    });
  });

  it('shows quoted outstanding balance derived from quote_settlement', async () => {
    (useWallet as any).mockReturnValue({ address: 'GPAYER' });
    (soroban.quoteSettlement as any).mockResolvedValueOnce({
      invoice_id: 1n,
      gross_payment: 1n,
      completes_invoice: false,
      protocol_fee: 0n,
      net_payout: 0n,
      remaining_after_payment: 599_999_999n,
    });

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    await waitFor(() => {
      expect(screen.getByTestId('quoted-outstanding')).toHaveTextContent(/Outstanding:\s+600\s+USDC/);
    });
  });

  it('disables payment UI with contract reason when quote_settlement reports InvoiceDisputed', async () => {
    (useWallet as any).mockReturnValue({ address: 'GPAYER' });
    (soroban.quoteSettlement as any).mockRejectedValueOnce(
      new soroban.SettlementQuoteError(
        'InvoiceDisputed',
        'This invoice is currently disputed and payments are disabled until resolved.',
        'Invoice Disputed'
      )
    );

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Invoice Disputed');
      expect(screen.getByRole('alert')).toHaveTextContent(/disputed/i);
      expect(screen.getByRole('button', { name: 'Make Payment' })).toBeDisabled();
    });
  });

  it('refreshes quote_settlement immediately before markPaid and blocks signing on OverpaymentRejected', async () => {
    const mockSignTx = vi.fn();
    (useWallet as any).mockReturnValue({
      address: 'GPAYER',
      signTx: mockSignTx,
    });

    (soroban.quoteSettlement as any)
      // Initial page quote
      .mockResolvedValueOnce({
        invoice_id: 1n,
        gross_payment: 1n,
        completes_invoice: false,
        protocol_fee: 0n,
        net_payout: 0n,
        remaining_after_payment: 999_999_999n,
      })
      // Modal debounced quote
      .mockResolvedValueOnce({
        invoice_id: 1n,
        gross_payment: 500_000_000n,
        completes_invoice: false,
        protocol_fee: 0n,
        net_payout: 0n,
        remaining_after_payment: 500_000_000n,
      })
      // Final preflight quote right before markPaid rejects (e.g. concurrent payment landed)
      .mockRejectedValueOnce(
        new soroban.SettlementQuoteError(
          'OverpaymentRejected',
          'The payment amount exceeds the remaining balance owed on this invoice.',
          'Amount Exceeds Outstanding Balance'
        )
      );

    const params = Promise.resolve({ id: '1' }) as any;
    params._resolvedValue = { id: '1' };
    render(<PayInvoicePage params={params} />);

    await waitFor(() => {
      fireEvent.click(screen.getByText('Make Payment'));
    });

    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '50' } });
    const confirmBtn = screen.getByText('Confirm Payment');
    await waitFor(() => {
      expect(confirmBtn).not.toBeDisabled();
    });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(soroban.markPaid).not.toHaveBeenCalled();
      expect(soroban.submitSignedTransaction).not.toHaveBeenCalled();
      expect(mockToast.updateToast).toHaveBeenCalledWith(
        'toast-id',
        expect.objectContaining({
          type: 'error',
          title: 'Amount Exceeds Outstanding Balance',
        })
      );
    });
  });
});
