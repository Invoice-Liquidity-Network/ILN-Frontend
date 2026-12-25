import { describe, it, expect, vi, beforeEach } from 'vitest';
import { nativeToScVal, rpc } from '@stellar/stellar-sdk';
import {
  getOutstandingFromQuote,
  mapSettlementQuoteError,
  parseSettlementQuote,
  SettlementQuoteError,
} from '../settlementQuote';

const { simulateTransactionMock } = vi.hoisted(() => ({
  simulateTransactionMock: vi.fn(),
}));

vi.mock('../rpc-client', () => ({
  getRpcClient: () => ({
    simulateTransaction: simulateTransactionMock,
  }),
  RpcTimeoutError: class RpcTimeoutError extends Error {},
}));

vi.mock('../contractErrorFormatter', () => ({
  formatContractError: vi.fn(),
}));

import { quoteSettlement } from '../soroban';

describe('quoteSettlement & settlementQuote helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('parses valid SettlementQuote payloads with bigint, number, and string fields', () => {
    const parsed = parseSettlementQuote({
      invoice_id: 42n,
      gross_payment: '500000000',
      completes_invoice: true,
      protocol_fee: 10000000,
      net_payout: 490000000n,
      remaining_after_payment: 0n,
    });

    expect(parsed).toEqual({
      invoice_id: 42n,
      gross_payment: 500_000_000n,
      completes_invoice: true,
      protocol_fee: 10_000_000n,
      net_payout: 490_000_000n,
      remaining_after_payment: 0n,
    });
    expect(getOutstandingFromQuote(parsed)).toBe(500_000_000n);
  });

  it('computes total outstanding balance from a partial quote', () => {
    const quote = parseSettlementQuote({
      invoice_id: 7n,
      gross_payment: 1n,
      completes_invoice: false,
      protocol_fee: 0n,
      net_payout: 0n,
      remaining_after_payment: 699_999_999n,
    });

    expect(getOutstandingFromQuote(quote)).toBe(700_000_000n);
  });

  it('throws on malformed SettlementQuote payloads', () => {
    expect(() => parseSettlementQuote(null)).toThrow(/expected an object/i);
    expect(() =>
      parseSettlementQuote({
        invoice_id: 1n,
        gross_payment: 100n,
        completes_invoice: 'yes',
        protocol_fee: 0n,
        net_payout: 0n,
        remaining_after_payment: 0n,
      })
    ).toThrow(/completes_invoice/i);
    expect(() =>
      parseSettlementQuote({
        invoice_id: 1n,
        gross_payment: 'not-a-number',
        completes_invoice: false,
        protocol_fee: 0n,
        net_payout: 0n,
        remaining_after_payment: 0n,
      })
    ).toThrow(/gross_payment/i);
  });

  it.each([
    ['Error(Contract, #30)', 'OverpaymentRejected'],
    ['Error(Contract, #25)', 'InvoiceDisputed'],
    ['Error(Contract, #4)', 'NotFunded'],
    ['Error(Contract, #3)', 'AlreadyPaid'],
    ['Error(Contract, #9)', 'InvoiceDefaulted'],
    ['Error(Contract, #22)', 'InvoiceAppealed'],
    ['Error(Contract, #13)', 'InvoiceExpired'],
    ['Error(Contract, #15)', 'AlreadyCancelled'],
    ['Error(Contract, #6)', 'InvalidAmount'],
    ['Error(Contract, #1)', 'InvoiceNotFound'],
    ['HostError: OverpaymentRejected', 'OverpaymentRejected'],
  ])('maps contract error %s to SettlementQuoteError(%s)', (raw, expectedCode) => {
    const mapped = mapSettlementQuoteError(new Error(raw));
    expect(mapped).toBeInstanceOf(SettlementQuoteError);
    expect(mapped.code).toBe(expectedCode);
    expect(mapped.title.length).toBeGreaterThan(0);
    expect(mapped.message.length).toBeGreaterThan(0);
  });

  it('rejects non-positive amounts before making any RPC call', async () => {
    await expect(quoteSettlement(1n, 0n)).rejects.toMatchObject({
      name: 'SettlementQuoteError',
      code: 'InvalidAmount',
    });
    await expect(quoteSettlement(1n, -10n)).rejects.toMatchObject({
      name: 'SettlementQuoteError',
      code: 'InvalidAmount',
    });
    expect(simulateTransactionMock).not.toHaveBeenCalled();
  });

  it('simulates quote_settlement and returns the parsed SettlementQuote', async () => {
    const retval = nativeToScVal({
      invoice_id: nativeToScVal(12n, { type: 'u64' }),
      gross_payment: nativeToScVal(250_000_000n, { type: 'i128' }),
      completes_invoice: nativeToScVal(false),
      protocol_fee: nativeToScVal(0n, { type: 'i128' }),
      net_payout: nativeToScVal(0n, { type: 'i128' }),
      remaining_after_payment: nativeToScVal(750_000_000n, { type: 'i128' }),
    });

    const isSuccessSpy = vi.spyOn(rpc.Api, 'isSimulationSuccess').mockReturnValue(true);
    simulateTransactionMock.mockResolvedValue({
      result: { retval },
    });

    const quote = await quoteSettlement(12n, 250_000_000n);
    expect(simulateTransactionMock).toHaveBeenCalledTimes(1);
    expect(quote).toEqual({
      invoice_id: 12n,
      gross_payment: 250_000_000n,
      completes_invoice: false,
      protocol_fee: 0n,
      net_payout: 0n,
      remaining_after_payment: 750_000_000n,
    });

    isSuccessSpy.mockRestore();
  });

  it('maps Soroban simulation failure to SettlementQuoteError', async () => {
    const isSuccessSpy = vi.spyOn(rpc.Api, 'isSimulationSuccess').mockReturnValue(false);
    simulateTransactionMock.mockResolvedValue({
      error: 'HostError: Error(Contract, #25)',
    });

    await expect(quoteSettlement(12n, 1n)).rejects.toMatchObject({
      name: 'SettlementQuoteError',
      code: 'InvoiceDisputed',
    });

    isSuccessSpy.mockRestore();
  });
});
