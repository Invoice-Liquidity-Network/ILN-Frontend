import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useInvoices, useInvoice, useFundInvoice } from '../useInvoices';
import { invoiceKeys } from '../keys';

const useQueryMock = vi.fn((config: any) => ({
  data: undefined,
  isLoading: false,
  error: null,
  dataUpdatedAt: 0,
  refetch: vi.fn(),
  __config: config,
}));
const useMutationMock = vi.fn((config: any) => ({
  mutate: vi.fn(),
  isPending: false,
  __config: config,
}));

const queryClientMock = {
  cancelQueries: vi.fn(),
  getQueryData: vi.fn(),
  setQueryData: vi.fn(),
  invalidateQueries: vi.fn(),
};

vi.mock('@tanstack/react-query', () => ({
  useQuery: (config: any) => useQueryMock(config),
  useMutation: (config: any) => useMutationMock(config),
  useQueryClient: () => queryClientMock,
}));

const {
  getAllInvoicesMock,
  getInvoiceMock,
  fundInvoiceMock,
  submitSignedTransactionMock,
  executeMock,
} = vi.hoisted(() => ({
  getAllInvoicesMock: vi.fn(),
  getInvoiceMock: vi.fn(),
  fundInvoiceMock: vi.fn(),
  submitSignedTransactionMock: vi.fn(),
  executeMock: vi.fn(),
}));

vi.mock('@/hooks/useTransaction', () => ({
  useTransaction: () => ({ execute: executeMock, loading: false, error: null }),
}));

vi.mock('@/utils/soroban', () => ({
  getAllInvoices: getAllInvoicesMock,
  getInvoice: (...args: unknown[]) => getInvoiceMock(...args),
  getRemainingFundingAmount: (inv: { amount: bigint; amount_funded?: bigint }) => {
    const funded = inv.amount_funded ?? 0n;
    return inv.amount > funded ? inv.amount - funded : 0n;
  },
  fundInvoice: (...args: unknown[]) => fundInvoiceMock(...args),
  submitSignedTransaction: (...args: unknown[]) => submitSignedTransactionMock(...args),
}));

const isContractEventStreamingActiveMock = vi.fn(() => false);
vi.mock('@/lib/contract-event-stream-state', () => ({
  isContractEventStreamingActive: () => isContractEventStreamingActiveMock(),
}));

const walletState = {
  address: 'GLPADDRESS',
  signTx: vi.fn() as ((xdr: string) => Promise<string>) | null,
};
const addToastMock = vi.fn();

vi.mock('@/context/WalletContext', () => ({
  useWallet: () => walletState,
}));

vi.mock('@/context/ToastContext', () => ({
  useToast: () => ({ addToast: addToastMock }),
}));

function fakeQuery(data: unknown) {
  return { state: { data } } as any;
}

describe('useInvoices query hook', () => {
  beforeEach(() => {
    useQueryMock.mockClear();
    useMutationMock.mockClear();
    Object.values(queryClientMock).forEach((fn) => fn.mockClear());
    isContractEventStreamingActiveMock.mockReturnValue(false);
    getAllInvoicesMock.mockReset();
    getInvoiceMock.mockReset();
    fundInvoiceMock.mockReset();
    submitSignedTransactionMock.mockReset();
    executeMock.mockReset();
    walletState.address = 'GLPADDRESS';
    walletState.signTx = vi.fn();
    addToastMock.mockClear();
  });

  it('queries with the shared invoices key and getAllInvoices as the fetcher', () => {
    renderHook(() => useInvoices());
    const config = useQueryMock.mock.calls[0][0];
    expect(config.queryKey).toBe(invoiceKeys.all);
    expect(config.queryFn).toBe(getAllInvoicesMock);
  });

  it('stops polling once every invoice has reached a terminal status', () => {
    renderHook(() => useInvoices());
    const { refetchInterval } = useQueryMock.mock.calls[0][0];
    const data = [{ status: 'Paid' }, { status: 'Defaulted' }, { status: 'Cancelled' }];
    expect(refetchInterval(fakeQuery(data))).toBe(false);
  });

  it('keeps polling while any invoice is still active', () => {
    renderHook(() => useInvoice(9n));
    const { refetchInterval } = useQueryMock.mock.calls[0][0];
    expect(refetchInterval(fakeQuery({ status: 'Funded' }))).toBe(15000);
  });

  it('uses the invoice detail key and fetches by id', async () => {
    getInvoiceMock.mockResolvedValue({ id: 9n, status: 'Pending' });
    renderHook(() => useInvoice(9n));
    const config = useQueryMock.mock.calls[0][0];
    expect(config.enabled).toBe(true);
    expect(config.queryKey).toEqual(invoiceKeys.detail(9n));
    await config.queryFn();
    expect(getInvoiceMock).toHaveBeenCalledWith(9n);
  });

  it('builds the funding transaction and submits it through useTransaction', async () => {
    getInvoiceMock.mockResolvedValue({
      id: 5n,
      amount: 10_000_000_000n,
      amount_funded: 4_000_000_000n,
      status: 'PartiallyFunded',
    });
    fundInvoiceMock.mockResolvedValue('unsigned-tx');
    executeMock.mockResolvedValue({ ok: true, result: 'tx-hash' });
    renderHook(() => useFundInvoice());
    const mutationConfig = useMutationMock.mock.calls[0][0];

    const result = await mutationConfig.mutationFn(5n);
    expect(fundInvoiceMock).toHaveBeenCalledWith('GLPADDRESS', 5n, 6_000_000_000n);
    expect(executeMock).toHaveBeenCalledWith('unsigned-tx', {
      expectedAction: 'fund_invoice',
      idempotencyKey: 'fund:5:GLPADDRESS:6000000000',
    });
    expect(result).toBe('tx-hash');
  });

  it('rejects with the execution error when transaction submission fails', async () => {
    getInvoiceMock.mockResolvedValue({
      id: 5n,
      amount: 10_000_000_000n,
      amount_funded: 4_000_000_000n,
      status: 'PartiallyFunded',
    });
    fundInvoiceMock.mockResolvedValue('unsigned-tx');
    executeMock.mockResolvedValue({ ok: false, error: 'insufficient balance' });
    renderHook(() => useFundInvoice());
    const mutationConfig = useMutationMock.mock.calls[0][0];

    await expect(mutationConfig.mutationFn(5n)).rejects.toThrow('insufficient balance');
  });

  it('invalidates the invoice list after settlement', () => {
    renderHook(() => useFundInvoice());
    const mutationConfig = useMutationMock.mock.calls[0][0];
    mutationConfig.onSettled();
    expect(queryClientMock.invalidateQueries).toHaveBeenCalledWith({ queryKey: invoiceKeys.all });
  });

  it('optimistically sets PartiallyFunded for a partial slice and Funded when reaching full amount (#1440)', async () => {
    const previous = [
      { id: 5n, status: 'Pending', amount: 10_000_000_000n, amount_funded: 0n },
      { id: 6n, status: 'PartiallyFunded', amount: 10_000_000_000n, amount_funded: 4_000_000_000n },
    ];
    queryClientMock.getQueryData.mockReturnValue(previous);
    let updater: any;
    queryClientMock.setQueryData.mockImplementation((_key, fn) => {
      updater = fn;
    });

    renderHook(() => useFundInvoice());
    const mutationConfig = useMutationMock.mock.calls[0][0];

    await mutationConfig.onMutate({ invoiceId: 5n, amount: 4_000_000_000n });
    expect(updater(previous)[0]).toEqual({
      id: 5n,
      status: 'PartiallyFunded',
      amount: 10_000_000_000n,
      amount_funded: 4_000_000_000n,
    });

    await mutationConfig.onMutate({ invoiceId: 6n, amount: 6_000_000_000n });
    expect(updater(previous)[1]).toEqual({
      id: 6n,
      status: 'Funded',
      amount: 10_000_000_000n,
      amount_funded: 10_000_000_000n,
    });
  });
});
