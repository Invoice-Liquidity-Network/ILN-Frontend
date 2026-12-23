import { describe, expect, it, vi, beforeEach } from 'vitest';
import { nativeToScVal, rpc, SorobanDataBuilder } from '@stellar/stellar-sdk';
import { InvoiceStateChangedError, preflightInvoiceState, type Invoice } from '../soroban';

const baseInvoice: Invoice = {
  id: 42n,
  freelancer: 'GFREELANCER',
  payer: 'GPAYER',
  amount: 1_000_000n,
  amount_paid: 0n,
  discount_rate: 300,
  due_date: 1_900_000_000n,
  status: 'Pending',
  token: '',
};

/** Stub the Soroban `get_invoice` simulation with the given invoice. */
function mockChainInvoice(invoice: Invoice) {
  return vi.spyOn(rpc.Server.prototype, 'simulateTransaction').mockResolvedValue({
    _parsed: true,
    id: 'sim',
    latestLedger: 100,
    events: [],
    transactionData: new SorobanDataBuilder(),
    minResourceFee: '100',
    result: {
      auth: [],
      retval: nativeToScVal({
        id: invoice.id,
        freelancer: invoice.freelancer,
        payer: invoice.payer,
        amount: invoice.amount,
        amount_paid: invoice.amount_paid ?? 0n,
        due_date: invoice.due_date,
        discount_rate: invoice.discount_rate,
        status: invoice.status,
        token: invoice.token ?? '',
      }),
    },
  } as unknown as rpc.Api.SimulateTransactionResponse);
}

describe('preflightInvoiceState', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the latest invoice when status and remaining amount are unchanged', async () => {
    mockChainInvoice(baseInvoice);
    const result = await preflightInvoiceState(baseInvoice);
    expect(result).toEqual(
      expect.objectContaining({
        id: 42n,
        freelancer: 'GFREELANCER',
        payer: 'GPAYER',
        amount: 1_000_000n,
        amount_paid: 0n,
        due_date: 1_900_000_000n,
        discount_rate: 300,
        status: 'Pending',
        asOfLedger: 100,
      })
    );
  });

  it('throws InvoiceStateChangedError when status changed on-chain', async () => {
    const funded = { ...baseInvoice, status: 'Funded' };
    mockChainInvoice(funded);

    await expect(preflightInvoiceState(baseInvoice)).rejects.toMatchObject({
      name: 'InvoiceStateChangedError',
      message: 'This invoice changed: now Funded',
      latestInvoice: expect.objectContaining({ id: 42n, status: 'Funded' }),
    });
  });

  it('throws InvoiceStateChangedError when remaining amount changed on-chain', async () => {
    const partiallyPaid = { ...baseInvoice, amount_paid: 250_000n };
    mockChainInvoice(partiallyPaid);

    await expect(preflightInvoiceState(baseInvoice)).rejects.toBeInstanceOf(
      InvoiceStateChangedError
    );
  });
});
