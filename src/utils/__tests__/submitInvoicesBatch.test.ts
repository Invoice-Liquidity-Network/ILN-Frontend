import Papa from 'papaparse';
import {
  Account,
  Address,
  nativeToScVal,
  rpc,
  scValToNative,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpcMock = vi.hoisted(() => ({
  getAccount: vi.fn(),
  simulateTransaction: vi.fn(),
  sendTransaction: vi.fn(),
  pollTransaction: vi.fn(),
  getFeeStats: vi.fn().mockResolvedValue({ sorobanInclusionFee: { p90: '100' } }),
}));

const pendingMock = vi.hoisted(() => ({
  recordPendingTransaction: vi.fn(),
  removePendingTransaction: vi.fn(),
}));

vi.mock('@/utils/rpc-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/rpc-client')>();
  return {
    ...actual,
    getRpcClient: () => rpcMock,
  };
});

vi.mock('@/lib/pending-transactions', () => pendingMock);

import { CONTRACT_ID, NETWORK_PASSPHRASE, TESTNET_USDC_TOKEN_ID } from '@/constants';
import { governanceSimulationSuccess } from '@/test-utils/governance-rpc';
import {
  buildBatchCsvTemplate,
  CONTRACT_BATCH_LIMIT,
  TEMPLATE_EXAMPLE_PAYER_1,
  TEMPLATE_EXAMPLE_PAYER_2,
} from '@/utils/batchInvoices';
import { buildSubmitInvoicesBatchTransaction, submitInvoicesBatch } from '@/utils/soroban';

const EURC_SAC_TOKEN_ID = CONTRACT_ID;

const FREELANCER = TEMPLATE_EXAMPLE_PAYER_1;
const PAYER = TEMPLATE_EXAMPLE_PAYER_2;
const FUTURE_DUE_DATE = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

function decodeBatchParamsFromXdr(txXdr: string) {
  const tx = TransactionBuilder.fromXDR(txXdr, NETWORK_PASSPHRASE);
  const op = tx.operations[0] as { func: xdr.HostFunction };
  const invoke = op.func.invokeContract();
  const fnName = invoke.functionName().toString();
  const args = invoke.args();
  const vec = args[0].vec() ?? [];
  const entries = vec.map((item) => {
    const mapEntries = item.map() ?? [];
    const keys = mapEntries.map((e) => e.key().sym().toString());
    return {
      keys,
      native: scValToNative(item) as Record<string, unknown>,
    };
  });
  return { fnName, argCount: args.length, entries };
}

describe('submitInvoicesBatch and buildSubmitInvoicesBatchTransaction (#1442)', () => {
  let seqCounter = 100;

  beforeEach(() => {
    vi.clearAllMocks();
    seqCounter = 100;

    rpcMock.getAccount.mockImplementation(async (addr: string) => {
      seqCounter += 1;
      return new Account(addr, String(seqCounter));
    });

    rpcMock.sendTransaction.mockImplementation(async () => ({
      hash: `tx-hash-${seqCounter}`,
      status: 'PENDING',
    }));

    rpcMock.pollTransaction.mockImplementation(async () => ({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
    }));
  });

  it('encodes submit_invoices_batch Vec<InvoiceParams> with sorted map keys and per-token decimals', async () => {
    rpcMock.simulateTransaction.mockImplementation(async (tx) => {
      const invoke = (tx.operations[0] as { func: xdr.HostFunction }).func.invokeContract();
      const method = invoke.functionName().toString();
      if (method === 'get_token_decimals') {
        const queriedToken = Address.fromScAddress(invoke.args()[0].address()).toString();
        const dec = queriedToken === TESTNET_USDC_TOKEN_ID ? 6 : 7;
        return governanceSimulationSuccess(nativeToScVal(dec, { type: 'u32' }));
      }
      return governanceSimulationSuccess(
        xdr.ScVal.scvVec([
          nativeToScVal(101n, { type: 'u64' }),
          nativeToScVal(102n, { type: 'u64' }),
        ])
      );
    });

    const signedPayloads: string[] = [];
    const signTx = vi.fn(async (xdrStr: string) => {
      signedPayloads.push(xdrStr);
      return xdrStr;
    });

    const results = await submitInvoicesBatch(
      FREELANCER,
      [
        {
          id: 'csv-1',
          csvLineNumber: 2,
          payer: PAYER,
          amount: '100.50',
          dueDate: FUTURE_DUE_DATE,
          discountRate: '3.50',
          tokenId: TESTNET_USDC_TOKEN_ID,
        },
        {
          id: 'csv-2',
          csvLineNumber: 3,
          payer: PAYER,
          amount: '100.50',
          dueDate: FUTURE_DUE_DATE,
          discountRate: '4.25',
          tokenId: EURC_SAC_TOKEN_ID,
        },
      ],
      signTx
    );

    expect(signTx).toHaveBeenCalledTimes(1);
    expect(signedPayloads).toHaveLength(1);
    const decoded = decodeBatchParamsFromXdr(signedPayloads[0]);
    expect(decoded.fnName).toBe('submit_invoices_batch');
    expect(decoded.argCount).toBe(1);
    expect(decoded.entries).toHaveLength(2);
    expect(decoded.entries[0].keys).toEqual([
      'amount',
      'discount_rate',
      'due_date',
      'freelancer',
      'payer',
      'referral_code',
      'token',
    ]);
    // USDC (6 decimals): 100.50 -> 100_500_000n; EURC (7 decimals): 100.50 -> 1_005_000_000n
    expect(decoded.entries[0].native.amount).toBe(100_500_000n);
    expect(decoded.entries[1].native.amount).toBe(1_005_000_000n);
    expect(results).toEqual([
      expect.objectContaining({ id: 'csv-1', csvLineNumber: 2, success: true, invoiceId: 101n }),
      expect.objectContaining({ id: 'csv-2', csvLineNumber: 3, success: true, invoiceId: 102n }),
    ]);
  });

  it('submits a 10-row CSV in one signature prompt and chunks 12 rows sequentially without parallel getAccount collisions', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const events: string[] = [];

    rpcMock.getAccount.mockImplementation(async (addr: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      events.push(`getAccount:${seqCounter + 1}`);
      await new Promise((r) => setTimeout(r, 5));
      seqCounter += 1;
      return new Account(addr, String(seqCounter));
    });

    rpcMock.simulateTransaction.mockImplementation(async (tx) => {
      const invoke = (tx.operations[0] as { func: xdr.HostFunction }).func.invokeContract();
      const count = invoke.args()[0].vec()?.length ?? 0;
      return governanceSimulationSuccess(
        xdr.ScVal.scvVec(
          Array.from({ length: count }, (_, idx) => nativeToScVal(BigInt(idx + 1), { type: 'u64' }))
        )
      );
    });

    rpcMock.pollTransaction.mockImplementation(async (hash: string) => {
      events.push(`poll:${hash}`);
      inFlight -= 1;
      return { status: rpc.Api.GetTransactionStatus.SUCCESS };
    });

    const signTx = vi.fn(async (xdrStr: string) => {
      events.push('signTx');
      return xdrStr;
    });

    const makeRows = (n: number) =>
      Array.from({ length: n }, (_, idx) => ({
        id: `csv-${idx + 1}`,
        csvLineNumber: idx + 2,
        payer: PAYER,
        amount: '50.25',
        dueDate: FUTURE_DUE_DATE,
        discountRate: '2.50',
        tokenId: idx % 2 === 0 ? TESTNET_USDC_TOKEN_ID : EURC_SAC_TOKEN_ID,
        decimals: idx % 2 === 0 ? 6 : 7,
      }));

    const tenResults = await submitInvoicesBatch(FREELANCER, makeRows(10), signTx);
    expect(CONTRACT_BATCH_LIMIT).toBe(10);
    expect(signTx).toHaveBeenCalledTimes(1);
    expect(tenResults.every((r) => r.success)).toBe(true);

    signTx.mockClear();
    events.length = 0;
    inFlight = 0;
    maxInFlight = 0;

    const twelveResults = await submitInvoicesBatch(FREELANCER, makeRows(12), signTx);
    expect(signTx).toHaveBeenCalledTimes(2);
    expect(maxInFlight).toBe(1);
    expect(twelveResults).toHaveLength(12);
    expect(twelveResults.every((r) => r.success)).toBe(true);
    expect(events).toEqual([
      'getAccount:102',
      'signTx',
      'poll:tx-hash-102',
      'getAccount:103',
      'signTx',
      'poll:tx-hash-103',
    ]);
    expect(pendingMock.recordPendingTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'submit_invoices_batch' })
    );
  });

  it('maps pre-validation and contract-level batch failures to exact CSV line numbers', async () => {
    rpcMock.simulateTransaction.mockResolvedValue({
      error: 'HostError: Error(Contract, #12)',
    });
    const signTx = vi.fn();

    const results = await submitInvoicesBatch(
      FREELANCER,
      [
        {
          id: 'csv-1',
          csvLineNumber: 2,
          payer: PAYER,
          amount: '0',
          dueDate: FUTURE_DUE_DATE,
          discountRate: '3.00',
          tokenId: TESTNET_USDC_TOKEN_ID,
          decimals: 6,
        },
        {
          id: 'csv-2',
          csvLineNumber: 3,
          payer: PAYER,
          amount: '250.00',
          dueDate: FUTURE_DUE_DATE,
          discountRate: '3.00',
          tokenId: TESTNET_USDC_TOKEN_ID,
          decimals: 6,
        },
      ],
      signTx
    );

    expect(signTx).not.toHaveBeenCalled();
    expect(results[0]).toEqual({
      id: 'csv-1',
      csvLineNumber: 2,
      success: false,
      error: 'CSV line 2: Invoice amount must be greater than zero',
    });
    expect(results[1]).toEqual({
      id: 'csv-2',
      csvLineNumber: 3,
      success: false,
      error: 'CSV line 3: Simulation failed: HostError: Error(Contract, #12)',
    });
  });

  it('generates a CSV template with valid Stellar addresses and future due dates', () => {
    const now = new Date('2026-12-25T00:00:00Z');
    const csv = buildBatchCsvTemplate(now);
    const parsed = Papa.parse<Record<string, string>>(csv, { header: true, skipEmptyLines: true });
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.data).toHaveLength(2);
    for (const row of parsed.data) {
      expect(StrKey.isValidEd25519PublicKey(row.payer)).toBe(true);
      expect(new Date(`${row.due_date}T00:00:00Z`).getTime()).toBeGreaterThan(now.getTime());
    }
    const tx = buildSubmitInvoicesBatchTransaction({
      sourceAccount: new Account(FREELANCER, '1'),
      invoices: [],
      fee: '100',
    });
    expect(decodeBatchParamsFromXdr(tx.toXDR()).fnName).toBe('submit_invoices_batch');
  });
});
