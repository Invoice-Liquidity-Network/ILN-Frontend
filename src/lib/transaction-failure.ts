/**
 * Transaction failure classification (#1297).
 *
 * Separates the failure modes a user can act on differently:
 *
 *  - user_cancelled      the user dismissed the wallet prompt. Nothing was sent.
 *  - wallet_timeout      the wallet did not return a signature in time. Nothing was sent.
 *  - submission_rejected the network refused the signed transaction before execution.
 *  - rpc_timeout         the RPC or Horizon request did not answer. The outcome is unknown.
 *  - on_chain_failed     the transaction was included but its execution failed.
 *  - unknown             anything else. Shown as a generic failure.
 *
 * Classification reads only the error message and name. It never sends the
 * message anywhere, and it does not change any transaction state.
 */

export type TransactionFailureKind =
  | 'user_cancelled'
  | 'wallet_timeout'
  | 'submission_rejected'
  | 'rpc_timeout'
  | 'on_chain_failed'
  | 'unknown';

export interface TransactionFailureDescription {
  kind: TransactionFailureKind;
  message: string;
  remediation: string;
  /** True when the user can retry without first checking the ledger. */
  retryable: boolean;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    const value = (error as { message?: unknown }).message;
    if (typeof value === 'string') return value;
  }
  return '';
}

/**
 * Order matters. A wallet timeout also contains the word "timed out", so the
 * wallet check runs before the RPC check, and cancellation runs first because
 * "rejected by user" must not be read as a submission rejection.
 */
export function classifyTransactionFailure(error: unknown): TransactionFailureKind {
  const text = messageOf(error).toLowerCase();
  if (!text) return 'unknown';

  if (
    /user (rejected|declined|denied|cancel)|rejected by user|declined by user|denied by user|cancel(l)?ed by user|request cancel/.test(
      text
    )
  ) {
    return 'user_cancelled';
  }
  if (
    /wallet[^a-z]*(signing[^a-z]*)?(timed?\s*out|timeout)|signing[^a-z]*(timed?\s*out|timeout)|sign(ing)?\s+request\s+timed/.test(
      text
    )
  ) {
    return 'wallet_timeout';
  }
  if (
    /(rpc|horizon|network request|getTransaction).*(timed?\s*out|timeout)|etimedout/i.test(text)
  ) {
    return 'rpc_timeout';
  }
  if (
    /tx_bad_seq|tx_insufficient|tx_bad_auth|tx_too_late|tx_too_early|tx_failed_before|submission|sendtransaction|rejected by network/.test(
      text
    )
  ) {
    return 'submission_rejected';
  }
  if (
    /on[- ]chain|tx_failed|contract (trap|panic)|execution failed|operation.*failed|host invocation failed/.test(
      text
    )
  ) {
    return 'on_chain_failed';
  }
  return 'unknown';
}

const DESCRIPTIONS: Record<TransactionFailureKind, Omit<TransactionFailureDescription, 'kind'>> = {
  user_cancelled: {
    message: 'You cancelled the transaction in your wallet.',
    remediation: 'Nothing was submitted. Try again when you are ready to sign.',
    retryable: true,
  },
  wallet_timeout: {
    message: 'Your wallet did not return a signature in time.',
    remediation: 'Nothing was submitted. Open your wallet and approve the request, then try again.',
    retryable: true,
  },
  submission_rejected: {
    message: 'The network rejected the transaction before it ran.',
    remediation:
      'Nothing changed on the ledger. Refresh the page to reload account state, then try again.',
    retryable: true,
  },
  rpc_timeout: {
    message: 'The network did not respond in time, so the result is not known yet.',
    remediation: 'Check your transaction history before retrying, so you do not pay twice.',
    retryable: false,
  },
  on_chain_failed: {
    message: 'The transaction was included on the ledger, but it failed.',
    remediation:
      'Review the transaction details. Retrying will usually fail the same way until the cause is fixed.',
    retryable: false,
  },
  unknown: {
    message: 'The transaction failed.',
    remediation: 'Try again. If it keeps failing, contact support with the technical details.',
    retryable: false,
  },
};

export function describeTransactionFailure(error: unknown): TransactionFailureDescription {
  const kind = classifyTransactionFailure(error);
  return { kind, ...DESCRIPTIONS[kind] };
}
