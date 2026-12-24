export const VALID_NATIVE_INVOICE = {
  id: 42n,
  status: { Pending: [] },
  freelancer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  payer: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBRY',
  amount: 1000n,
  due_date: 1900000000n,
  discount_rate: 300,
  funder: undefined,
  funded_at: undefined,
  token: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
};

export const MALFORMED_NATIVE_INVOICES = [
  { ...VALID_NATIVE_INVOICE, amount: undefined },
  { ...VALID_NATIVE_INVOICE, payer: '' },
  { ...VALID_NATIVE_INVOICE, id: undefined },
  { ...VALID_NATIVE_INVOICE, due_date: 'not-a-number' },
];
