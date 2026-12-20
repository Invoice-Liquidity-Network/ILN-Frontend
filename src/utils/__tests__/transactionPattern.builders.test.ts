import { Account, SorobanDataBuilder, Transaction, xdr } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TESTNET_USDC_TOKEN_ID } from '@/constants';
import { decodeTransactionXdr } from '../decodeTransaction';
import {
  findTransactionPatternMismatches,
  type ExpectedTransactionAction,
} from '../transactionPattern';

const ACCOUNT_A = 'GDJ4GRVMN5OS6LOT57YCT6LX532KIOVF6HRHX44WFNCD2K6JCMJPLORR';
const ACCOUNT_B = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const VALID_HASH_64 = 'a'.repeat(64);

const { mockServer } = vi.hoisted(() => ({
  mockServer: {
    getAccount: vi.fn(),
    getLatestLedger: vi.fn(),
    simulateTransaction: vi.fn(),
    sendTransaction: vi.fn(),
    pollTransaction: vi.fn(),
  },
}));

vi.mock('../rpc-client', () => ({
  getRpcClient: () => mockServer,
  RpcTimeoutError: class RpcTimeoutError extends Error {},
}));

vi.mock('../fees', () => ({
  getInclusionFee: vi.fn().mockResolvedValue('100'),
}));

vi.mock('../contractErrorFormatter', () => ({
  formatContractError: (err: unknown) => ({
    userFriendlyMessage: err instanceof Error ? err.message : String(err),
  }),
}));

import {
  appealDefault,
  buildApproveTokenTransaction,
  cancelInvoice,
  claimDefault,
  disputeInvoice,
  fundInvoice,
  markPaid,
  submitInvoice,
  submitInvoiceTransaction,
  type Invoice,
} from '../soroban';

const mockInvoice: Invoice = {
  id: 42n,
  status: 'Pending',
  freelancer: ACCOUNT_A,
  payer: ACCOUNT_B,
  amount: 10_000_000n,
  due_date: 1_800_000_000n,
  discount_rate: 500,
  token: TESTNET_USDC_TOKEN_ID,
};

describe('soroban builder -> decodeTransaction -> findTransactionPatternMismatches', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockServer.getAccount.mockImplementation(async (addr: string) => new Account(addr, '100'));
    mockServer.getLatestLedger.mockResolvedValue({ sequence: 500_000 });
    const retval = xdr.ScVal.scvU64(xdr.Uint64.fromString('42'));
    mockServer.simulateTransaction.mockResolvedValue({
      id: 'sim-1',
      latestLedger: 500_000,
      events: [],
      minResourceFee: '100',
      result: {
        auth: [],
        retval,
      },
      results: [
        {
          auth: [],
          xdr: retval.toXDR('base64'),
        },
      ],
      transactionData: new SorobanDataBuilder().build().toXDR('base64'),
    });
  });

  const cases: Array<{
    name: string;
    action: ExpectedTransactionAction;
    build: () => Promise<Transaction | string>;
  }> = [
    {
      name: 'buildApproveTokenTransaction (approve)',
      action: 'approve',
      build: () =>
        buildApproveTokenTransaction({
          owner: ACCOUNT_A,
          amount: 10_000_000n,
        }),
    },
    {
      name: 'appealDefault (appeal_default)',
      action: 'appeal_default',
      build: () => appealDefault(ACCOUNT_B, 42n, VALID_HASH_64),
    },
    {
      name: 'cancelInvoice (cancel_invoice)',
      action: 'cancel_invoice',
      build: async () => (await cancelInvoice(ACCOUNT_A, 42n)).tx,
    },
    {
      name: 'claimDefault (claim_default)',
      action: 'claim_default',
      build: () => claimDefault(ACCOUNT_A, 42n),
    },
    {
      name: 'disputeInvoice (dispute_invoice)',
      action: 'dispute_invoice',
      build: () => disputeInvoice(ACCOUNT_B, 42n, VALID_HASH_64),
    },
    {
      name: 'fundInvoice without oracle verification (fund_invoice)',
      action: 'fund_invoice',
      build: () => fundInvoice(ACCOUNT_A, 42n, { preflightedInvoice: mockInvoice }),
    },
    {
      name: 'fundInvoice with oracle verification (fund_invoice)',
      action: 'fund_invoice',
      build: () =>
        fundInvoice(ACCOUNT_A, 42n, {
          preflightedInvoice: mockInvoice,
          requireOracleVerification: true,
        }),
    },
    {
      name: 'markPaid (mark_paid)',
      action: 'mark_paid',
      build: () => markPaid(ACCOUNT_B, 42n, 10_000_000n),
    },
    {
      name: 'submitInvoice without referral code (submit_invoice)',
      action: 'submit_invoice',
      build: async () =>
        (
          await submitInvoice({
            freelancer: ACCOUNT_A,
            payer: ACCOUNT_B,
            amount: 10_000_000n,
            dueDate: 1_800_000_000,
            discountRate: 500,
          })
        ).tx,
    },
    {
      name: 'submitInvoice with referral code (submit_invoice)',
      action: 'submit_invoice',
      build: async () =>
        (
          await submitInvoice({
            freelancer: ACCOUNT_A,
            payer: ACCOUNT_B,
            amount: 10_000_000n,
            dueDate: 1_800_000_000,
            discountRate: 500,
            referralCode: '1A2B3C4D',
          })
        ).tx,
    },
    {
      name: 'submitInvoiceTransaction (submit_invoice)',
      action: 'submit_invoice',
      build: async () => {
        let capturedXdr = '';
        mockServer.sendTransaction.mockResolvedValue({ hash: 'h1', status: 'PENDING' });
        mockServer.pollTransaction.mockResolvedValue({ status: 'SUCCESS' });
        await submitInvoiceTransaction({
          freelancer: ACCOUNT_A,
          payer: ACCOUNT_B,
          amount: 10_000_000n,
          dueDate: 1_800_000_000,
          discountRate: 500,
          referralCode: '1A2B3C4D',
          signTx: async (txXdr) => {
            capturedXdr = txXdr;
            return txXdr;
          },
        });
        return capturedXdr;
      },
    },
  ];

  it.each(cases)(
    '$name decodes with zero signing-preview mismatches',
    async ({ action, build }) => {
      const built = await build();
      const xdrString = typeof built === 'string' ? built : built.toXDR();
      const decoded = decodeTransactionXdr(xdrString);

      expect(decoded).not.toBeNull();
      expect(findTransactionPatternMismatches(decoded, action)).toEqual([]);
    }
  );
});
