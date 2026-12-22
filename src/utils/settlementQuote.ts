import { CONTRACT_ERROR_MAP, parseContractError, type ContractErrorCode } from '@/lib/contract/errors';

/**
 * Mirrors `invoice::SettlementQuote` returned by the ILN smart contract's
 * read-only `quote_settlement(invoice_id: u64, amount: i128)` entry point.
 */
export interface SettlementQuote {
  invoice_id: bigint;
  gross_payment: bigint;
  completes_invoice: boolean;
  protocol_fee: bigint;
  net_payout: bigint;
  remaining_after_payment: bigint;
}

export type SettlementQuoteErrorCode =
  | 'InvalidAmount'
  | 'InvoiceNotFound'
  | 'NotFunded'
  | 'AlreadyPaid'
  | 'InvoiceDefaulted'
  | 'InvoiceAppealed'
  | 'InvoiceDisputed'
  | 'InvoiceExpired'
  | 'AlreadyCancelled'
  | 'OverpaymentRejected'
  | 'Unknown';

const QUOTE_ERROR_FALLBACKS: Record<
  SettlementQuoteErrorCode,
  { title: string; message: string }
> = {
  InvalidAmount: {
    title: 'Invalid Payment Amount',
    message: 'Payment amount must be greater than zero.',
  },
  InvoiceNotFound: {
    title: 'Invoice Not Found',
    message: 'This invoice could not be found on-chain.',
  },
  NotFunded: {
    title: 'Invoice Not Funded',
    message: 'This invoice has not been funded yet and cannot be settled.',
  },
  AlreadyPaid: {
    title: 'Invoice Already Paid',
    message: 'This invoice has already been fully paid and settled.',
  },
  InvoiceDefaulted: {
    title: 'Invoice Defaulted',
    message: 'This invoice has defaulted and can no longer be settled here.',
  },
  InvoiceAppealed: {
    title: 'Default Under Appeal',
    message: 'This invoice is currently under default appeal and cannot be settled.',
  },
  InvoiceDisputed: {
    title: 'Invoice Disputed',
    message: 'This invoice is currently disputed and payments are disabled until resolved.',
  },
  InvoiceExpired: {
    title: 'Invoice Expired',
    message: 'This invoice has expired and can no longer be settled.',
  },
  AlreadyCancelled: {
    title: 'Invoice Cancelled',
    message: 'This invoice has been cancelled and cannot be paid.',
  },
  OverpaymentRejected: {
    title: 'Amount Exceeds Outstanding Balance',
    message: 'The payment amount exceeds the remaining balance owed on this invoice.',
  },
  Unknown: {
    title: 'Unable to Quote Settlement',
    message: 'Could not verify the settlement amount on-chain. Please try again.',
  },
};

const KNOWN_QUOTE_ERROR_CODES = new Set<string>(Object.keys(QUOTE_ERROR_FALLBACKS));

export class SettlementQuoteError extends Error {
  readonly code: SettlementQuoteErrorCode;
  readonly title: string;
  readonly remediation?: string;
  readonly rawError?: string;

  constructor(
    code: SettlementQuoteErrorCode,
    message: string,
    title?: string,
    remediation?: string,
    rawError?: string
  ) {
    super(message);
    this.name = 'SettlementQuoteError';
    this.code = code;
    this.title = title ?? QUOTE_ERROR_FALLBACKS[code].title;
    this.remediation = remediation;
    this.rawError = rawError;
  }
}

function toBigIntField(record: Record<string, unknown>, field: string): bigint {
  const value = record[field];
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  throw new Error(`Invalid SettlementQuote: field "${field}" must be an integer.`);
}

/**
 * Parses the native JS object decoded from Soroban `quote_settlement` into a
 * strongly typed `SettlementQuote`.
 */
export function parseSettlementQuote(raw: unknown): SettlementQuote {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid SettlementQuote: expected an object payload.');
  }

  const record = raw as Record<string, unknown>;
  if (typeof record.completes_invoice !== 'boolean') {
    throw new Error('Invalid SettlementQuote: field "completes_invoice" must be a boolean.');
  }

  return {
    invoice_id: toBigIntField(record, 'invoice_id'),
    gross_payment: toBigIntField(record, 'gross_payment'),
    completes_invoice: record.completes_invoice,
    protocol_fee: toBigIntField(record, 'protocol_fee'),
    net_payout: toBigIntField(record, 'net_payout'),
    remaining_after_payment: toBigIntField(record, 'remaining_after_payment'),
  };
}

/**
 * Derives the total outstanding balance before the quoted payment is applied:
 * `gross_payment + remaining_after_payment`.
 */
export function getOutstandingFromQuote(quote: SettlementQuote): bigint {
  const total = quote.gross_payment + quote.remaining_after_payment;
  return total > 0n ? total : 0n;
}

function resolveLocaleText(candidate: string | undefined, keyHint: string, fallback: string): string {
  if (!candidate || candidate === keyHint || candidate.startsWith('contractErrors.')) {
    return fallback;
  }
  return candidate;
}

/**
 * Maps a raw Soroban simulation/RPC error from `quote_settlement` into a
 * typed `SettlementQuoteError` with a user-facing title and message.
 */
export function mapSettlementQuoteError(error: unknown): SettlementQuoteError {
  if (error instanceof SettlementQuoteError) {
    return error;
  }

  const rawError = error instanceof Error ? error.message : String(error ?? '');
  const parsed: ContractErrorCode | null = parseContractError(error);

  let code: SettlementQuoteErrorCode = 'Unknown';
  if (parsed === 'InvoiceAlreadyPaid') {
    code = 'AlreadyPaid';
  } else if (parsed === 'InvoiceCancelled') {
    code = 'AlreadyCancelled';
  } else if (parsed && KNOWN_QUOTE_ERROR_CODES.has(parsed)) {
    code = parsed as SettlementQuoteErrorCode;
  }

  const fallback = QUOTE_ERROR_FALLBACKS[code];
  const mappedInfo = parsed ? CONTRACT_ERROR_MAP[parsed] : undefined;

  const title = resolveLocaleText(mappedInfo?.title, `contractErrors.${code}.title`, fallback.title);
  const message = resolveLocaleText(
    mappedInfo?.message,
    `contractErrors.${code}.message`,
    fallback.message
  );
  const remediation =
    mappedInfo?.remediation && !mappedInfo.remediation.startsWith('contractErrors.')
      ? mappedInfo.remediation
      : undefined;

  return new SettlementQuoteError(code, message, title, remediation, rawError);
}
