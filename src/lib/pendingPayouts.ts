import {
  CONTRACT_ERROR_MAP,
  parseContractError,
  type ContractErrorCode,
} from '@/lib/contract/errors';

export type PayoutReason =
  | 'CancellationRefund'
  | 'SettlementFeePayout'
  | 'SettlementPayout'
  | 'DefaultRefund'
  | 'DisputeRefund';

export interface PendingPayoutBreakdownItem {
  reason: PayoutReason;
  amount: bigint;
}

export const PAYOUT_REASON_LABELS: Record<PayoutReason, string> = {
  CancellationRefund: 'Cancelled invoice refund',
  SettlementFeePayout: 'Settlement protocol fee',
  SettlementPayout: 'Invoice settlement payout',
  DefaultRefund: 'Defaulted invoice refund',
  DisputeRefund: 'Dispute resolution refund',
};

const KNOWN_PAYOUT_REASONS = new Set<string>(Object.keys(PAYOUT_REASON_LABELS));

export function getPayoutReasonLabel(reason: PayoutReason): string {
  return PAYOUT_REASON_LABELS[reason] ?? reason;
}

function normalizePayoutReason(raw: unknown): PayoutReason | null {
  const candidate = Array.isArray(raw)
    ? String(raw[0] ?? '')
    : raw && typeof raw === 'object'
      ? String(Object.keys(raw as object)[0] ?? '')
      : String(raw ?? '');
  return KNOWN_PAYOUT_REASONS.has(candidate) ? (candidate as PayoutReason) : null;
}

export function parsePendingRefundBreakdown(raw: unknown): PendingPayoutBreakdownItem[] {
  if (!Array.isArray(raw)) return [];
  const items: PendingPayoutBreakdownItem[] = [];
  for (const entry of raw) {
    let rawReason: unknown;
    let rawAmount: unknown;
    if (Array.isArray(entry) && entry.length >= 2) {
      [rawReason, rawAmount] = entry;
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      rawReason = rec.reason;
      rawAmount = rec.amount;
    }
    const reason = normalizePayoutReason(rawReason);
    if (!reason || rawAmount === undefined || rawAmount === null) continue;
    const amount = BigInt(rawAmount as string | number | bigint);
    if (amount > 0n) {
      items.push({ reason, amount });
    }
  }
  return items;
}

const CLAIM_PAYOUT_ERROR_MESSAGES: Partial<Record<ContractErrorCode, string>> = {
  NothingToClaim: 'There is no escrowed payout left to claim for this token.',
  AccountFrozen:
    'Your trustline for this token is frozen or missing. Restore your trustline or authorization with the token issuer first, then try claiming again.',
  InsufficientContractBalance:
    'The contract does not hold enough unreserved tokens to release this payout right now. Please contact ILN support with your wallet address and token.',
  ContractPaused:
    'The protocol contract is currently paused for maintenance. Your escrowed funds remain safe — please retry once operations resume.',
};

export function formatPendingPayoutClaimError(error: unknown): string {
  const code = parseContractError(error);
  if (code && CLAIM_PAYOUT_ERROR_MESSAGES[code]) {
    return CLAIM_PAYOUT_ERROR_MESSAGES[code]!;
  }
  if (code && CONTRACT_ERROR_MAP[code]) {
    const info = CONTRACT_ERROR_MAP[code];
    return info.remediation ? `${info.message} ${info.remediation}` : info.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return typeof error === 'string' && error.trim()
    ? error
    : 'Unable to claim pending payout right now. Please try again.';
}
