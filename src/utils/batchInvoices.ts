import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';

/**
 * Maximum entries accepted by `invoice_liquidity::submit_invoices_batch`
 * (`ContractError::BatchTooLarge` when `invoices.len() > 10`).
 */
export const CONTRACT_BATCH_LIMIT = 10;

export const TEMPLATE_EXAMPLE_PAYER_1 = 'GBTL47RTFR5EKMZSXWOQU735WBK7LRPPDIDK3JTNTCZZ7NUBBRDTVSK2';
export const TEMPLATE_EXAMPLE_PAYER_2 = 'GBIRYNFBULFVEHPRNOZENOG6RZ4ZPTRDLR7HNMRKHV2QHISIDHOYV6ZN';

export interface BatchInvoiceInput {
  id?: string;
  csvLineNumber?: number;
  payer: string;
  amount: string;
  dueDate: string;
  discountRate: string;
  tokenId: string;
  decimals?: number;
  referralCode?: string;
}

export interface PreparedBatchInvoiceParam {
  freelancer: string;
  payer: string;
  amount: bigint;
  dueDate: number;
  discountRate: number;
  token: string;
  referralCode?: string;
}

export interface BatchInvoiceSubmissionResult {
  id: string;
  csvLineNumber?: number;
  success: boolean;
  invoiceId?: bigint | null;
  txHash?: string;
  error?: string;
}

/**
 * Encodes a single `InvoiceParams` (`#[contracttype]` struct) as a Soroban
 * `ScMap` with strictly ascending lexicographical symbol keys:
 * `amount`, `discount_rate`, `due_date`, `freelancer`, `payer`, `referral_code`, `token`.
 */
export function encodeBatchInvoiceParam(
  param: PreparedBatchInvoiceParam,
  encodeReferral: (code?: string | null) => xdr.ScVal
): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('amount'),
      val: nativeToScVal(param.amount, { type: 'i128' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('discount_rate'),
      val: nativeToScVal(param.discountRate, { type: 'u32' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('due_date'),
      val: nativeToScVal(param.dueDate, { type: 'u64' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('freelancer'),
      val: Address.fromString(param.freelancer).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('payer'),
      val: Address.fromString(param.payer).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('referral_code'),
      val: encodeReferral(param.referralCode),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('token'),
      val: Address.fromString(param.token).toScVal(),
    }),
  ]);
}

export function chunkBatchItems<T>(items: readonly T[], chunkSize = CONTRACT_BATCH_LIMIT): T[][] {
  if (chunkSize <= 0) {
    throw new Error('chunkSize must be greater than zero');
  }
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export function formatBatchRowLocation(
  row: { csvLineNumber?: number },
  zeroBasedIndex: number
): string {
  return typeof row.csvLineNumber === 'number' && row.csvLineNumber > 0
    ? `CSV line ${row.csvLineNumber}`
    : `Row ${zeroBasedIndex + 1}`;
}

function toPositiveBigIntOrNull(value: unknown): bigint | null {
  try {
    if (value === null || value === undefined || value === '') return null;
    const parsed = BigInt(value as string | number | bigint);
    return parsed > 0n ? parsed : null;
  } catch {
    return null;
  }
}

export function parseBatchInvoiceIdsFromScVal(retval: unknown): Array<bigint | null> | null {
  try {
    const raw = scValToNative(retval as xdr.ScVal);
    const list =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? ((raw as Record<string, unknown>).ok ?? (raw as Record<string, unknown>).Ok)
        : raw;
    if (!Array.isArray(list)) return null;
    return list.map((entry) => toPositiveBigIntOrNull(entry));
  } catch {
    return null;
  }
}

export function extractBatchInvoiceIdsFromTransaction(
  result: unknown
): Array<bigint | null> | null {
  if (!result || typeof result !== 'object') return null;
  const maybe = result as { returnValue?: unknown; resultMetaXdr?: string };

  if (maybe.returnValue instanceof xdr.ScVal) {
    return parseBatchInvoiceIdsFromScVal(maybe.returnValue);
  }
  if (typeof maybe.returnValue === 'string') {
    try {
      return parseBatchInvoiceIdsFromScVal(xdr.ScVal.fromXDR(maybe.returnValue, 'base64'));
    } catch {
      return null;
    }
  }
  if (maybe.resultMetaXdr) {
    try {
      const meta = xdr.TransactionMeta.fromXDR(maybe.resultMetaXdr, 'base64');
      const returnValue = meta.v3()?.sorobanMeta()?.returnValue();
      if (returnValue) return parseBatchInvoiceIdsFromScVal(returnValue);
    } catch {
      return null;
    }
  }
  return null;
}

export function buildBatchCsvTemplate(now = new Date()): string {
  const dayMs = 24 * 60 * 60 * 1000;
  const due1 = new Date(now.getTime() + 30 * dayMs).toISOString().slice(0, 10);
  const due2 = new Date(now.getTime() + 60 * dayMs).toISOString().slice(0, 10);
  return [
    'payer,amount,token,discount_rate,due_date',
    `${TEMPLATE_EXAMPLE_PAYER_1},1000.00,USDC,3.50,${due1}`,
    `${TEMPLATE_EXAMPLE_PAYER_2},2500.50,EURC,4.25,${due2}`,
  ].join('\n');
}
