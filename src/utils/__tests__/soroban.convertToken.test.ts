import { Account, Address, SorobanDataBuilder, nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeTransactionXdr } from '../decodeTransaction';
import { findTransactionPatternMismatches } from '../transactionPattern';

const mockGetAccount = vi.fn();
const mockSimulateTransaction = vi.fn();

vi.mock('../rpc-client', () => ({
  getRpcClient: () => ({
    getAccount: (...args: unknown[]) => mockGetAccount(...args),
    simulateTransaction: (...args: unknown[]) => mockSimulateTransaction(...args),
  }),
  RpcTimeoutError: class RpcTimeoutError extends Error {},
}));

vi.mock('../fees', () => ({
  getInclusionFee: vi.fn(async () => '100'),
}));

vi.mock('../contractErrorFormatter', () => ({
  formatContractError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

import { convertInvoiceToken, previewTokenConversion } from '../soroban';

const FREELANCER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const CURRENT_TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const NEW_TOKEN = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

function makeConversionPreviewScVal(fields: {
  invoice_id: bigint;
  current_token: string;
  proposed_token: string;
  eligible: boolean;
  destination_decimals: number | null;
  face_value: bigint;
}): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('current_token'),
      val: Address.fromString(fields.current_token).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('destination_decimals'),
      val:
        fields.destination_decimals === null
          ? xdr.ScVal.scvVoid()
          : nativeToScVal(fields.destination_decimals, { type: 'u32' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('eligible'),
      val: xdr.ScVal.scvBool(fields.eligible),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('face_value'),
      val: nativeToScVal(fields.face_value, { type: 'i128' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('invoice_id'),
      val: nativeToScVal(fields.invoice_id, { type: 'u64' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('proposed_token'),
      val: Address.fromString(fields.proposed_token).toScVal(),
    }),
  ]);
}

describe('convertInvoiceToken & previewTokenConversion (#1433)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('encodes (address freelancer, u64 invoice_id, address new_token) and passes preview validation', async () => {
    mockGetAccount.mockResolvedValue(new Account(FREELANCER, '10'));

    let capturedTx: Parameters<typeof rpc.assembleTransaction>[0] | null = null;
    mockSimulateTransaction.mockImplementation(async (tx) => {
      capturedTx = tx;
      return {
        id: 'sim-1',
        events: [],
        latestLedger: 100,
        minResourceFee: '100',
        transactionData: new SorobanDataBuilder(),
        result: {
          auth: [],
          retval: xdr.ScVal.scvVoid(),
        },
        _parsed: true,
      };
    });

    const assembled = await convertInvoiceToken(FREELANCER, 42n, NEW_TOKEN);
    expect(mockGetAccount).toHaveBeenCalledWith(FREELANCER);
    expect(mockSimulateTransaction).toHaveBeenCalledTimes(1);
    expect(capturedTx).not.toBeNull();

    const decoded = decodeTransactionXdr(assembled.toXDR());
    expect(decoded.operations).toHaveLength(1);
    const op = decoded.operations[0];
    expect(op.functionName).toBe('convert_invoice_token');
    expect(op.args.map((a) => a.type)).toEqual(['address', 'u64', 'address']);
    expect(op.args[0].value).toBe(FREELANCER);
    expect(op.args[1].value).toBe('42');
    expect(op.args[2].value).toBe(NEW_TOKEN);

    // Signing preview validation must accept this payload with zero mismatches.
    expect(findTransactionPatternMismatches(decoded, 'convert_invoice_token')).toEqual([]);
  });

  it('returns parsed eligible preview from preview_token_conversion', async () => {
    mockSimulateTransaction.mockResolvedValue({
      id: 'sim-eligible',
      events: [],
      latestLedger: 120,
      minResourceFee: '100',
      transactionData: new SorobanDataBuilder(),
      result: {
        auth: [],
        retval: makeConversionPreviewScVal({
          invoice_id: 42n,
          current_token: CURRENT_TOKEN,
          proposed_token: NEW_TOKEN,
          eligible: true,
          destination_decimals: 7,
          face_value: 250_000_000n,
        }),
      },
    });

    const preview = await previewTokenConversion(42n, NEW_TOKEN);
    expect(mockSimulateTransaction).toHaveBeenCalledTimes(1);
    const builtTx = mockSimulateTransaction.mock.calls[0][0];
    const decoded = decodeTransactionXdr(builtTx.toXDR());
    expect(decoded.operations[0].functionName).toBe('preview_token_conversion');
    expect(decoded.operations[0].args.map((a) => a.type)).toEqual(['u64', 'address']);
    expect(decoded.operations[0].args[0].value).toBe('42');
    expect(decoded.operations[0].args[1].value).toBe(NEW_TOKEN);

    expect(preview).toEqual({
      invoiceId: 42n,
      currentToken: CURRENT_TOKEN,
      proposedToken: NEW_TOKEN,
      eligible: true,
      destinationDecimals: 7,
      faceValue: 250_000_000n,
    });
  });

  it('returns ineligible preview when destination_decimals is absent', async () => {
    mockSimulateTransaction.mockResolvedValue({
      id: 'sim-ineligible',
      events: [],
      latestLedger: 121,
      minResourceFee: '100',
      transactionData: new SorobanDataBuilder(),
      result: {
        auth: [],
        retval: makeConversionPreviewScVal({
          invoice_id: 42n,
          current_token: CURRENT_TOKEN,
          proposed_token: NEW_TOKEN,
          eligible: false,
          destination_decimals: null,
          face_value: 250_000_000n,
        }),
      },
    });

    const preview = await previewTokenConversion(42n, NEW_TOKEN);
    expect(preview.eligible).toBe(false);
    expect(preview.destinationDecimals).toBeNull();
  });

  it('throws on RPC simulation failure during previewTokenConversion', async () => {
    mockSimulateTransaction.mockResolvedValue({
      id: 'sim-fail',
      events: [],
      latestLedger: 122,
      error: 'HostError: Error(Contract, #5)',
    });

    await expect(previewTokenConversion(42n, NEW_TOKEN)).rejects.toThrow(
      /Failed to preview token conversion/
    );
  });

  it('propagates network/RPC rejection during previewTokenConversion', async () => {
    mockSimulateTransaction.mockRejectedValue(new Error('RPC unreachable'));
    await expect(previewTokenConversion(42n, NEW_TOKEN)).rejects.toThrow('RPC unreachable');
  });
});
