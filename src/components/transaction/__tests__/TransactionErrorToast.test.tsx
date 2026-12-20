import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TransactionErrorToast } from '../TransactionErrorToast';
import { describeTransactionFailure } from '@/lib/transaction-failure';

describe('TransactionErrorToast', () => {
  it('renders the message', () => {
    render(<TransactionErrorToast message="Transaction failed" />);
    expect(screen.getByText('Transaction failed')).toBeInTheDocument();
    expect(screen.queryByText('Technical details')).not.toBeInTheDocument();
  });

  it('renders remediation guidance when provided', () => {
    render(
      <TransactionErrorToast message="Transaction failed" remediation="Try increasing the fee." />
    );
    expect(screen.getByText('Try increasing the fee.')).toBeInTheDocument();
  });

  it('renders a collapsible technical details section when provided', () => {
    render(
      <TransactionErrorToast message="Transaction failed" technicalDetails="tx_bad_seq: op[0]" />
    );
    expect(screen.getByText('Technical details')).toBeInTheDocument();
    expect(screen.getByText('tx_bad_seq: op[0]')).toBeInTheDocument();
  });
});

describe('TransactionErrorToast failure states (#1297)', () => {
  function renderFailure(error: unknown) {
    const d = describeTransactionFailure(error);
    const { container } = render(
      <TransactionErrorToast message={d.message} remediation={d.remediation} kind={d.kind} />
    );
    return { d, container };
  }

  it('shows wallet signing timeout guidance, not an on-chain failure message', () => {
    const { container } = renderFailure(new Error('Wallet signing timed out after 60s'));

    expect(screen.getByText('Your wallet did not return a signature in time.')).toBeInTheDocument();
    expect(
      screen.getByText(/Nothing was submitted\. Open your wallet and approve the request/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/included on the ledger/)).not.toBeInTheDocument();
    expect(container.firstChild).toHaveAttribute('data-failure-kind', 'wallet_timeout');
  });

  it('keeps an RPC timeout distinct from a wallet timeout', () => {
    const { container } = renderFailure(new Error('RPC request timed out'));

    expect(screen.getByText(/result is not known yet/)).toBeInTheDocument();
    expect(
      screen.queryByText('Your wallet did not return a signature in time.')
    ).not.toBeInTheDocument();
    expect(container.firstChild).toHaveAttribute('data-failure-kind', 'rpc_timeout');
  });

  it('shows the cancellation message without suggesting the network failed', () => {
    const { container } = renderFailure(new Error('User rejected the request'));

    expect(screen.getByText('You cancelled the transaction in your wallet.')).toBeInTheDocument();
    expect(screen.queryByText(/network/i)).not.toBeInTheDocument();
    expect(container.firstChild).toHaveAttribute('data-failure-kind', 'user_cancelled');
  });

  it('omits the failure kind attribute when none is supplied', () => {
    const { container } = render(<TransactionErrorToast message="Failed" />);
    expect(container.firstChild).not.toHaveAttribute('data-failure-kind');
  });
});
