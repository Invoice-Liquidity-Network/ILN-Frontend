import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nativeToScVal, rpc, SorobanDataBuilder, StrKey, xdr } from '@stellar/stellar-sdk';
import {
  fundInvoice,
  getInvoice,
  getRemainingFundingAmount,
  InvoiceStateChangedError,
  parseInvoiceFromNative,
  preflightInvoiceState,
} from '../soroban';
import { decodeTransactionXdr } from '../decodeTransaction';

const VALID_FREELANCER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const VALID_PAYER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));
const VALID_FUNDER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3));

describe('partial funding support (#1440)', () => {
  const simulateSpy = vi.spyOn(rpc.Server.prototype, 'simulateTransaction');
  const getAccountSpy = vi.spyOn(rpc.Server.prototype, 'getAccount');
  const getFeeStatsSpy = vi.spyOn(rpc.Server.prototype, 'getFeeStats');

  beforeEach(() => {
    simulateSpy.mockReset();
    getAccountSpy.mockReset();
    getFeeStatsSpy.mockReset();
    getFeeStatsSpy.mockResolvedValue({
      inclusionFee: { p50: '100', p90: '100', mode: '100' },
    } as never);
    getAccountSpy.mockResolvedValue({
      accountId: () => VALID_FUNDER,
      sequenceNumber: () => '100',
      incrementSequenceNumber: () => {},
    } as never);
  });

  describe('getRemainingFundingAmount', () => {
    it('returns full amount for 0% funded invoice', () => {
      expect(getRemainingFundingAmount({ amount: 10_000_000_000n, amount_funded: 0n })).toBe(
        10_000_000_000n
      );
      expect(getRemainingFundingAmount({ amount: 10_000_000_000n })).toBe(10_000_000_000n);
    });

    it('returns remaining 60% for a 40% funded invoice', () => {
      expect(
        getRemainingFundingAmount({ amount: 10_000_000_000n, amount_funded: 4_000_000_000n })
      ).toBe(6_000_000_000n);
    });

    it('returns 0n for a 100% funded (or over-reported) invoice', () => {
      expect(
        getRemainingFundingAmount({ amount: 10_000_000_000n, amount_funded: 10_000_000_000n })
      ).toBe(0n);
      expect(
        getRemainingFundingAmount({ amount: 10_000_000_000n, amount_funded: 12_000_000_000n })
      ).toBe(0n);
    });
  });

  describe('invoice parsers expose amount_funded and amount_paid', () => {
    it('parseInvoiceFromNative preserves amount_funded and amount_paid as bigints', () => {
      const parsed = parseInvoiceFromNative({
        id: 42n,
        freelancer: VALID_FREELANCER,
        payer: VALID_PAYER,
        amount: 10_000_000_000n,
        amount_funded: 4_000_000_000n,
        amount_paid: 1_500_000_000n,
        due_date: 1_900_000_000n,
        discount_rate: 300,
        status: ['PartiallyFunded'],
      });

      expect(parsed.amount_funded).toBe(4_000_000_000n);
      expect(parsed.amount_paid).toBe(1_500_000_000n);
      expect(parsed.status).toBe('PartiallyFunded');
    });

    it('getInvoice parses amount_funded and amount_paid from contract retval', async () => {
      const retval = nativeToScVal({
        id: 7n,
        freelancer: VALID_FREELANCER,
        payer: VALID_PAYER,
        amount: 10_000_000_000n,
        amount_funded: 4_000_000_000n,
        amount_paid: 0n,
        due_date: 1_900_000_000n,
        discount_rate: 300,
        status: ['PartiallyFunded'],
      });

      simulateSpy.mockResolvedValue({
        id: 'sim-1',
        latestLedger: 500,
        minResourceFee: '100',
        events: [],
        transactionData: new SorobanDataBuilder(),
        result: { retval, auth: [] },
      } as never);

      const inv = await getInvoice(7n);
      expect(inv.amount).toBe(10_000_000_000n);
      expect(inv.amount_funded).toBe(4_000_000_000n);
      expect(inv.amount_paid).toBe(0n);
      expect(inv.status).toBe('PartiallyFunded');
    });
  });

  describe('preflightInvoiceState', () => {
    it('throws InvoiceStateChangedError when another LP changed amount_funded', async () => {
      const retval = nativeToScVal({
        id: 7n,
        freelancer: VALID_FREELANCER,
        payer: VALID_PAYER,
        amount: 10_000_000_000n,
        amount_funded: 6_000_000_000n,
        amount_paid: 0n,
        due_date: 1_900_000_000n,
        discount_rate: 300,
        status: ['PartiallyFunded'],
      });

      simulateSpy.mockResolvedValue({
        id: 'sim-2',
        latestLedger: 501,
        minResourceFee: '100',
        events: [],
        transactionData: new SorobanDataBuilder(),
        result: { retval, auth: [] },
      } as never);

      await expect(
        preflightInvoiceState({
          id: 7n,
          status: 'PartiallyFunded',
          amount: 10_000_000_000n,
          amount_funded: 4_000_000_000n,
          amount_paid: 0n,
        })
      ).rejects.toBeInstanceOf(InvoiceStateChangedError);
    });
  });

  describe('fundInvoice explicit amount encoding (0%, 40%, 100%)', () => {
    function mockAssembleSimulation() {
      simulateSpy.mockResolvedValue({
        id: 'sim-fund',
        latestLedger: 505,
        minResourceFee: '100',
        events: [],
        transactionData: new SorobanDataBuilder().build().toXDR('base64'),
        results: [{ xdr: xdr.ScVal.scvVoid().toXDR('base64'), auth: [] }],
        result: { retval: xdr.ScVal.scvVoid(), auth: [] },
      } as never);
    }

    it('encodes the explicit 60% remaining amount for a 40% funded invoice', async () => {
      mockAssembleSimulation();
      const partiallyFunded = {
        id: 7n,
        status: 'PartiallyFunded',
        freelancer: VALID_FREELANCER,
        payer: VALID_PAYER,
        amount: 10_000_000_000n,
        amount_funded: 4_000_000_000n,
        amount_paid: 0n,
        due_date: 1_900_000_000n,
        discount_rate: 300,
      };
      const remainder = getRemainingFundingAmount(partiallyFunded);
      expect(remainder).toBe(6_000_000_000n);

      const tx = await fundInvoice(VALID_FUNDER, 7n, remainder, {
        preflightedInvoice: partiallyFunded,
      });
      const decoded = decodeTransactionXdr(tx.toXDR());
      const op = decoded.operations[0];
      expect(op.functionName).toBe('fund_invoice');
      expect(op.args[2]?.type).toBe('i128');
      expect(op.args[2]?.value).toBe('6000000000');
    });

    it('rejects funding a 100% funded invoice or overfunding before contacting RPC', async () => {
      const fullyFunded = {
        id: 7n,
        status: 'Funded',
        freelancer: VALID_FREELANCER,
        payer: VALID_PAYER,
        amount: 10_000_000_000n,
        amount_funded: 10_000_000_000n,
        amount_paid: 0n,
        due_date: 1_900_000_000n,
        discount_rate: 300,
      };

      await expect(
        fundInvoice(VALID_FUNDER, 7n, 1_000_000_000n, { preflightedInvoice: fullyFunded })
      ).rejects.toThrow(/already fully funded/i);

      await expect(
        fundInvoice(VALID_FUNDER, 7n, 7_000_000_000n, {
          preflightedInvoice: { ...fullyFunded, status: 'PartiallyFunded', amount_funded: 4_000_000_000n },
        })
      ).rejects.toThrow(/exceeds the remaining unfunded balance/i);

      await expect(fundInvoice(VALID_FUNDER, 7n, 0n)).rejects.toThrow(/greater than zero/i);
      expect(simulateSpy).not.toHaveBeenCalled();
    });
  });
});
