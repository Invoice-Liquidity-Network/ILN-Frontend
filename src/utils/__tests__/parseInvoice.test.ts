import { describe, expect, it } from 'vitest';
import { MalformedInvoiceError, parseInvoice } from '../soroban';
import { MALFORMED_NATIVE_INVOICES, VALID_NATIVE_INVOICE } from './fixtures/invoiceNative';

describe('parseInvoice', () => {
  it('normalizes a contract-native invoice', () => {
    const invoice = parseInvoice(VALID_NATIVE_INVOICE, { asOfLedger: 1234 });
    expect(invoice.id).toBe(42n);
    expect(invoice.amount).toBe(1000n);
    expect(invoice.discount_rate).toBe(300);
    expect(invoice.status).toBe('Pending');
    expect(invoice.asOfLedger).toBe(1234);
  });

  it.each(MALFORMED_NATIVE_INVOICES)('throws a typed error on malformed input', (native) => {
    expect(() => parseInvoice(native)).toThrow(MalformedInvoiceError);
  });
});
