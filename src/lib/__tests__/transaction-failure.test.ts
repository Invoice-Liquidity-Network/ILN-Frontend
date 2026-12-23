import { describe, expect, it } from 'vitest';
import { classifyTransactionFailure, describeTransactionFailure } from '../transaction-failure';

describe('classifyTransactionFailure (#1297)', () => {
  it('treats a wallet dismissal as user cancellation, not a rejected submission', () => {
    expect(classifyTransactionFailure(new Error('User rejected the request'))).toBe(
      'user_cancelled'
    );
    expect(classifyTransactionFailure(new Error('Transaction was declined by user'))).toBe(
      'user_cancelled'
    );
    expect(classifyTransactionFailure(new Error('Request cancelled'))).toBe('user_cancelled');
  });

  it('identifies a wallet signing timeout separately from an RPC timeout', () => {
    expect(classifyTransactionFailure(new Error('Wallet signing timed out'))).toBe(
      'wallet_timeout'
    );
    expect(classifyTransactionFailure(new Error('signing timeout after 60000ms'))).toBe(
      'wallet_timeout'
    );
    expect(classifyTransactionFailure(new Error('RPC request timed out'))).toBe('rpc_timeout');
    expect(classifyTransactionFailure(new Error('Horizon timeout'))).toBe('rpc_timeout');
  });

  it('separates submission rejection from on-chain failure', () => {
    expect(classifyTransactionFailure(new Error('tx_bad_seq'))).toBe('submission_rejected');
    expect(classifyTransactionFailure(new Error('sendTransaction returned ERROR'))).toBe(
      'submission_rejected'
    );
    expect(classifyTransactionFailure(new Error('transaction failed on-chain: op 0'))).toBe(
      'on_chain_failed'
    );
    expect(classifyTransactionFailure(new Error('contract trap: insufficient balance'))).toBe(
      'on_chain_failed'
    );
  });

  it('accepts non-Error values and falls back to unknown', () => {
    expect(classifyTransactionFailure('User declined')).toBe('user_cancelled');
    expect(classifyTransactionFailure({ message: 'tx_too_late' })).toBe('submission_rejected');
    expect(classifyTransactionFailure(undefined)).toBe('unknown');
    expect(classifyTransactionFailure(new Error('something odd happened'))).toBe('unknown');
  });
});

describe('describeTransactionFailure (#1297)', () => {
  it('marks wallet timeouts as retryable with a clear instruction', () => {
    const d = describeTransactionFailure(new Error('Wallet signing timed out'));
    expect(d.kind).toBe('wallet_timeout');
    expect(d.retryable).toBe(true);
    expect(d.remediation).toMatch(/Nothing was submitted/);
  });

  it('does not offer an immediate retry after an RPC timeout, because the outcome is unknown', () => {
    const d = describeTransactionFailure(new Error('RPC request timed out'));
    expect(d.retryable).toBe(false);
    expect(d.remediation).toMatch(/transaction history/);
  });

  it('describes every kind with a message and remediation', () => {
    const samples = [
      'user rejected',
      'wallet signing timed out',
      'tx_bad_seq',
      'rpc timed out',
      'tx_failed',
      'mystery',
    ];
    for (const sample of samples) {
      const d = describeTransactionFailure(new Error(sample));
      expect(d.message.length).toBeGreaterThan(0);
      expect(d.remediation.length).toBeGreaterThan(0);
    }
  });
});
