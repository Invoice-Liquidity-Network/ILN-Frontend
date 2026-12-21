import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import TransactionPreviewModal from '../TransactionPreviewModal';
import { decodeTransactionXdr, type DecodedTransaction } from '@/utils/decodeTransaction';
import {
  FIXTURE_FUNDER,
  FIXTURE_PAYER,
  FUND_INVOICE_ASSEMBLED_XDR,
  MARK_PAID_ASSEMBLED_XDR,
  UNEXPECTED_SUBINVOCATION_XDR,
} from '@/utils/__tests__/fixtures/assembledTransactions';

const mockDecoded: DecodedTransaction = {
  sourceAccount: 'GDJ4GRVMN5OS6LOT57YCT6LX532KIOVF6HRHX44WFNCD2K6JCMJPLORR',
  fee: '100',
  networkPassphrase: null,
  transactionType: 'unknown',
  authorizations: [],
  operations: [
    {
      contract: 'CD3TE3IAHM737P236XZL2OYU275ZKD6MN7YH7PYYAXYIGEH55OPEWYJC',
      functionName: 'fund_invoice',
      args: [
        { name: 'arg0', value: 'GAAAA...', type: 'address' },
        { name: 'arg1', value: '42', type: 'u64' },
        { name: 'arg2', value: '10000000', type: 'i128' },
      ],
      rawArgs: [],
    },
  ],
};

describe('TransactionPreviewModal', () => {
  it('renders the modal with decoded transaction details', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(
      <TransactionPreviewModal
        decoded={mockDecoded}
        rawXdr="AAAAAG..."
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );

    expect(screen.getByText('Transaction Preview')).toBeInTheDocument();
    expect(screen.getByText('fund_invoice')).toBeInTheDocument();
    expect(screen.getByText('Source Account:')).toBeInTheDocument();
    expect(screen.getByText('Transaction Fee:')).toBeInTheDocument();
    expect(screen.getByText('0.00001 XLM (100 stroops)')).toBeInTheDocument();
    expect(screen.getByText('1 Operation')).toBeInTheDocument();
  });

  it('shows warning when decoded is null (tampered/unrecognised payload)', () => {
    render(
      <TransactionPreviewModal
        decoded={null}
        rawXdr="AAAA..."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText('Unable to decode transaction')).toBeInTheDocument();
    expect(screen.getByText(/could not be decoded/)).toBeInTheDocument();
  });

  it('shows a prominent warning when the decoded payload mismatches the expected UI action', () => {
    render(
      <TransactionPreviewModal
        decoded={mockDecoded}
        expectedAction="cast_vote"
        rawXdr="AAAA..."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Suspicious transaction pattern detected');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Expected cast_vote, but the payload calls fund_invoice'
    );
  });

  it('calls onConfirm when Sign Transaction button is clicked', () => {
    const onConfirm = vi.fn();
    render(
      <TransactionPreviewModal
        decoded={mockDecoded}
        rawXdr="AAAA..."
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /sign transaction/i }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('calls onCancel when Cancel button is clicked', () => {
    const onCancel = vi.fn();
    render(
      <TransactionPreviewModal
        decoded={mockDecoded}
        rawXdr="AAAA..."
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('calls onCancel when close button (X) is clicked', () => {
    const onCancel = vi.fn();
    render(
      <TransactionPreviewModal
        decoded={mockDecoded}
        rawXdr="AAAA..."
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /cancel transaction/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('displays multiple operations correctly', () => {
    const multiOp: DecodedTransaction = {
      ...mockDecoded,
      operations: [
        {
          ...mockDecoded.operations[0],
          functionName: 'approve',
        },
        {
          ...mockDecoded.operations[0],
          functionName: 'fund_invoice',
          args: [
            { name: 'arg0', value: 'GBBBB...', type: 'address' },
            { name: 'arg1', value: '10', type: 'u64' },
            { name: 'arg2', value: '5000000', type: 'i128' },
          ],
        },
      ],
    };

    render(
      <TransactionPreviewModal
        decoded={multiOp}
        rawXdr="AAAA..."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText('2 Operations')).toBeInTheDocument();
    expect(screen.getByText('approve')).toBeInTheDocument();
    expect(screen.getByText('fund_invoice')).toBeInTheDocument();
  });

  it('renders raw XDR in expandable details section', () => {
    render(
      <TransactionPreviewModal
        decoded={mockDecoded}
        rawXdr="AAAAAGTESTXDRBASE64=="
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText('View raw XDR (advanced)')).toBeInTheDocument();
  });

  it('displays security notice', () => {
    render(
      <TransactionPreviewModal
        decoded={mockDecoded}
        rawXdr="AAAA..."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText('Security notice:')).toBeInTheDocument();
  });

  it('shows operation arguments with type badges', () => {
    render(
      <TransactionPreviewModal
        decoded={mockDecoded}
        rawXdr="AAAA..."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText('Arguments:')).toBeInTheDocument();
    expect(screen.getByText('address')).toBeInTheDocument();
    expect(screen.getByText('u64')).toBeInTheDocument();
    expect(screen.getByText('i128')).toBeInTheDocument();
  });

  it.each([
    {
      action: 'fund_invoice' as const,
      args: [
        { name: 'arg0', value: 'GABC...', type: 'address' },
        { name: 'arg1', value: '42', type: 'u64' },
        { name: 'arg2', value: '10000000', type: 'i128' },
      ],
      expected: ['Funder:', 'you (GABC...)', 'Invoice ID:', '#42', 'Amount:', '10 USDC'],
    },
    {
      action: 'mark_paid' as const,
      args: [
        { name: 'arg0', value: '42', type: 'u64' },
        { name: 'arg1', value: '2500000', type: 'i128' },
      ],
      expected: ['Invoice ID:', '#42', 'Paid amount:', '2.5 USDC'],
    },
    {
      action: 'submit_invoice' as const,
      args: [
        { name: 'arg0', value: 'GABC...', type: 'address' },
        { name: 'arg1', value: 'GDEF...', type: 'address' },
        { name: 'arg2', value: '10000000', type: 'i128' },
        { name: 'arg3', value: '1799808000', type: 'u64' },
        { name: 'arg4', value: '500', type: 'u32' },
        { name: 'arg5', value: 'CUSDC...', type: 'address' },
        { name: 'arg6', value: 'REF42', type: 'string' },
      ],
      expected: [
        'Amount:',
        '10 USDC',
        'Due date:',
        'Jan 13, 2027 UTC',
        'Discount rate:',
        '5.00% (500 bps)',
      ],
    },
    {
      action: 'approve' as const,
      args: [
        { name: 'arg0', value: 'GABC...', type: 'address' },
        { name: 'arg1', value: 'GDEF...', type: 'address' },
        { name: 'arg2', value: '10000000', type: 'i128' },
        { name: 'arg3', value: '1799808000', type: 'u32' },
      ],
      expected: ['Allowance:', '10 USDC', 'Expiration:', 'Jan 13, 2027 UTC'],
    },
  ])('renders human-readable $action arguments', ({ action, args, expected }) => {
    render(
      <TransactionPreviewModal
        decoded={{
          ...mockDecoded,
          operations: [
            {
              ...mockDecoded.operations[0],
              functionName: action,
              args,
            },
          ],
        }}
        expectedAction={action}
        previewContext={{
          walletAddress: 'GABC...',
          invoiceToken: { symbol: 'USDC', decimals: 6 },
        }}
        rawXdr="AAAA..."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expected.forEach((text) => {
      expect(screen.getByText(text)).toBeInTheDocument();
    });
  });

  describe('Soroban authorization tree rendering (#1438)', () => {
    it('renders the formatted USDC token transfer for the assembled fund_invoice fixture', () => {
      const decoded = decodeTransactionXdr(FUND_INVOICE_ASSEMBLED_XDR);
      expect(decoded).not.toBeNull();

      render(
        <TransactionPreviewModal
          decoded={decoded}
          expectedAction="fund_invoice"
          previewContext={{
            walletAddress: FIXTURE_FUNDER,
            invoiceToken: { symbol: 'USDC', decimals: 7 },
          }}
          rawXdr={FUND_INVOICE_ASSEMBLED_XDR}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByText('Authorized Sub-Invocations')).toBeInTheDocument();
      expect(
        screen.getByText(/USDC\.transfer\(you \(GDJ4GRVM\.\.\.JPLORR\) → ILN \(CD3TE3IA\.\.\.PEWYJC\), 1,000 USDC\)/)
      ).toBeInTheDocument();
      expect(screen.queryByText('Unexpected contract')).not.toBeInTheDocument();
    });

    it('renders the formatted USDC token transfer for the assembled mark_paid fixture', () => {
      const decoded = decodeTransactionXdr(MARK_PAID_ASSEMBLED_XDR);
      expect(decoded).not.toBeNull();

      render(
        <TransactionPreviewModal
          decoded={decoded}
          expectedAction="mark_paid"
          previewContext={{
            walletAddress: FIXTURE_PAYER,
            invoiceToken: { symbol: 'USDC', decimals: 7 },
          }}
          rawXdr={MARK_PAID_ASSEMBLED_XDR}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByText('Authorized Sub-Invocations')).toBeInTheDocument();
      expect(
        screen.getByText(/USDC\.transfer\(you \(GAAAAAAA\.\.\.AAAWHF\) → ILN \(CD3TE3IA\.\.\.PEWYJC\), 2,500 USDC\)/)
      ).toBeInTheDocument();
      expect(screen.queryByText('Unexpected contract')).not.toBeInTheDocument();
    });

    it('visually flags sub-invocations on unexpected contracts and falls back to raw units', () => {
      const decoded = decodeTransactionXdr(UNEXPECTED_SUBINVOCATION_XDR);
      expect(decoded).not.toBeNull();

      render(
        <TransactionPreviewModal
          decoded={decoded}
          expectedAction="fund_invoice"
          previewContext={{ walletAddress: FIXTURE_FUNDER }}
          rawXdr={UNEXPECTED_SUBINVOCATION_XDR}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByRole('alert')).toHaveTextContent(
        'One or more authorized sub-invocations target an unexpected contract.'
      );
      expect(screen.getByText('Unexpected contract')).toBeInTheDocument();
      expect(screen.getByText(/99999999 raw units/)).toBeInTheDocument();
    });

    it('does not crash when an authorization entry failed to decode', () => {
      const brokenDecoded: DecodedTransaction = {
        ...mockDecoded,
        authorizations: [
          {
            contract: null,
            functionName: '(unable to decode)',
            args: [],
            subInvocations: [],
            decodeError: true,
          },
        ],
      };

      render(
        <TransactionPreviewModal
          decoded={brokenDecoded}
          rawXdr="AAAA..."
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByText('(unable to decode)')).toBeInTheDocument();
      expect(screen.getByText('Unexpected contract')).toBeInTheDocument();
    });

    it('announces the authorization tree as a list and supports keyboard navigation', () => {
      const decoded = decodeTransactionXdr(FUND_INVOICE_ASSEMBLED_XDR);
      expect(decoded).not.toBeNull();

      render(
        <TransactionPreviewModal
          decoded={decoded}
          expectedAction="fund_invoice"
          previewContext={{ walletAddress: FIXTURE_FUNDER }}
          rawXdr={FUND_INVOICE_ASSEMBLED_XDR}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const list = screen.getByRole('list', { name: 'Authorized contract sub-invocations' });
      expect(list).toBeInTheDocument();

      const items = screen.getAllByRole('listitem');
      expect(items.length).toBe(2);

      items[0].focus();
      expect(document.activeElement).toBe(items[0]);

      fireEvent.keyDown(items[0], { key: 'ArrowDown' });
      expect(document.activeElement).toBe(items[1]);

      fireEvent.keyDown(items[1], { key: 'ArrowUp' });
      expect(document.activeElement).toBe(items[0]);

      fireEvent.keyDown(items[0], { key: 'End' });
      expect(document.activeElement).toBe(items[1]);

      fireEvent.keyDown(items[1], { key: 'Home' });
      expect(document.activeElement).toBe(items[0]);
    });
  });
});
