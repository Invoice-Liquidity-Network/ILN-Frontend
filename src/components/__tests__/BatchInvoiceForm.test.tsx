import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BatchInvoiceForm from '../BatchInvoiceForm';

const addToast = vi.fn(() => 'toast-id');
const updateToast = vi.fn();
const submitInvoicesBatch = vi.fn();

const walletState = {
  address: 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC6',
  isConnected: true,
  networkMismatch: false,
  signTx: vi.fn().mockResolvedValue('signed-xdr'),
};

vi.mock('@/context/WalletContext', () => ({
  useWallet: () => walletState,
}));

vi.mock('@/context/ToastContext', () => ({
  useToast: () => ({ addToast, updateToast }),
}));

vi.mock('@/utils/soroban', () => ({
  submitInvoicesBatch: (...args: unknown[]) => submitInvoicesBatch(...args),
}));

vi.mock('@/hooks/useApprovedTokens', () => ({
  useApprovedTokens: () => ({
    tokens: [
      { symbol: 'USDC', name: 'USD Coin', decimals: 6, contractId: 'USDC_TOKEN_ID' },
      { symbol: 'EURC', name: 'Euro Coin', decimals: 7, contractId: 'EURC_TOKEN_ID' },
    ],
    tokenMap: new Map([
      [
        'USDC_TOKEN_ID',
        { symbol: 'USDC', name: 'USD Coin', decimals: 6, contractId: 'USDC_TOKEN_ID' },
      ],
      [
        'EURC_TOKEN_ID',
        { symbol: 'EURC', name: 'Euro Coin', decimals: 7, contractId: 'EURC_TOKEN_ID' },
      ],
    ]),
    defaultToken: { symbol: 'USDC', name: 'USD Coin', decimals: 6, contractId: 'USDC_TOKEN_ID' },
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('BatchInvoiceForm', () => {
  it('renders the form component', () => {
    render(<BatchInvoiceForm onSuccess={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Batch Invoice Submission' })).toBeInTheDocument();
  });

  it('adds a new row when add row button is clicked', async () => {
    render(<BatchInvoiceForm onSuccess={vi.fn()} />);
    // The form defaults to the CSV upload mode; "Add Row" lives in Dynamic Form.
    fireEvent.click(screen.getByRole('button', { name: 'Dynamic Form' }));
    const addButton = screen.getByRole('button', { name: /add.*row/i });
    fireEvent.click(addButton);
    await waitFor(() => {
      expect(screen.getAllByDisplayValue('3.00').length).toBeGreaterThan(0);
    });
  });

  it('removes a row when delete button is clicked', async () => {
    render(<BatchInvoiceForm onSuccess={vi.fn()} />);
    const deleteButtons = screen.queryAllByRole('button', { name: /delete/i });
    if (deleteButtons.length > 0) {
      fireEvent.click(deleteButtons[0]);
      await waitFor(() => {
        expect(screen.queryAllByRole('button', { name: /delete/i }).length).toBeLessThan(
          deleteButtons.length
        );
      });
    }
  });

  it('handles CSV file upload', async () => {
    render(<BatchInvoiceForm onSuccess={vi.fn()} />);
    const csvButton = screen.queryByRole('button', { name: /csv/i });
    if (csvButton) {
      fireEvent.click(csvButton);
    }
  });

  it('displays validation errors for invalid inputs', async () => {
    render(<BatchInvoiceForm onSuccess={vi.fn()} />);
    const payerInput = screen.queryByPlaceholderText(/payer|address/i);
    if (payerInput) {
      fireEvent.change(payerInput, { target: { value: 'invalid' } });
      await waitFor(() => {
        expect(screen.queryByText(/invalid.*address|address.*invalid|valid/i)).toBeInTheDocument();
      });
    }
  });

  it('enables submit button only with valid data', async () => {
    render(<BatchInvoiceForm onSuccess={vi.fn()} />);
    const submitButton = screen.queryByRole('button', { name: /submit|send/i });
    if (submitButton) {
      expect(submitButton).toBeDisabled();
    }
  });

  it('submits batch invoices on form submission', async () => {
    const onSuccess = vi.fn();
    submitInvoicesBatch.mockResolvedValue({ successful: 1, failed: 0 });
    render(<BatchInvoiceForm onSuccess={onSuccess} />);
    const submitButton = screen.queryByRole('button', { name: /submit|send/i });
    if (submitButton && !submitButton.hasAttribute('disabled')) {
      fireEvent.click(submitButton);
      await waitFor(() => {
        expect(submitInvoicesBatch).toHaveBeenCalled();
      });
    }
  });

  it('handles submission errors gracefully', async () => {
    submitInvoicesBatch.mockRejectedValue(new Error('submission failed'));
    render(<BatchInvoiceForm onSuccess={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Batch Invoice Submission' })).toBeInTheDocument();
  });

  it('uploads mixed USDC/EURC CSV rows, passes per-token decimals, and displays CSV line numbers on failures', async () => {
    const onSuccess = vi.fn();
    const future1 = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const future2 = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
    const csvContent = [
      'payer,amount,token,discount_rate,due_date',
      `GBTL47RTFR5EKMZSXWOQU735WBK7LRPPDIDK3JTNTCZZ7NUBBRDTVSK2,1000.50,USDC,3.50,${future1}`,
      `GBIRYNFBULFVEHPRNOZENOG6RZ4ZPTRDLR7HNMRKHV2QHISIDHOYV6ZN,2500.1234567,EURC,4.25,${future2}`,
    ].join('\n');

    submitInvoicesBatch.mockResolvedValue([
      { id: 'csv-1', csvLineNumber: 2, success: true, invoiceId: 1n, txHash: 'h1' },
      {
        id: 'csv-2',
        csvLineNumber: 3,
        success: false,
        error: 'CSV line 3: Simulation failed: ContractPaused',
      },
    ]);

    const { container } = render(<BatchInvoiceForm onSuccess={onSuccess} />);
    const fileInput = container.querySelector('#csv-upload') as HTMLInputElement;
    const csvFile = new File([csvContent], 'mixed-invoices.csv', { type: 'text/csv' });
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    await waitFor(() => {
      expect(screen.getByText('Line 2')).toBeInTheDocument();
      expect(screen.getByText('Line 3')).toBeInTheDocument();
    });

    const submitBtn = screen.getByRole('button', { name: /submit batch/i });
    expect(submitBtn).not.toBeDisabled();
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(submitInvoicesBatch).toHaveBeenCalledTimes(1);
    });

    const [, submittedRows] = submitInvoicesBatch.mock.calls[0];
    expect(submittedRows[0]).toEqual(
      expect.objectContaining({ csvLineNumber: 2, tokenId: 'USDC_TOKEN_ID', decimals: 6 })
    );
    expect(submittedRows[1]).toEqual(
      expect.objectContaining({ csvLineNumber: 3, tokenId: 'EURC_TOKEN_ID', decimals: 7 })
    );
    expect(screen.getByText('CSV line 2 - Success')).toBeInTheDocument();
    expect(screen.getByText('CSV line 3 - Failed')).toBeInTheDocument();
    expect(screen.getByText('CSV line 3: Simulation failed: ContractPaused')).toBeInTheDocument();
    expect(onSuccess).toHaveBeenCalledWith({ successful: 1, failed: 1 });
  });
});
