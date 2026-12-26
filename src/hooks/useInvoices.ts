'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getAllInvoices,
  getInvoice,
  getRemainingFundingAmount,
  fundInvoice,
  Invoice,
} from '@/utils/soroban';
import { useWallet } from '@/context/WalletContext';
import { useToast } from '@/context/ToastContext';
import { useTransaction } from '@/hooks/useTransaction';
import { isContractEventStreamingActive } from '@/lib/contract-event-stream-state';
import { invoiceKeys, QUERY_TIMINGS } from '@/hooks/queries/keys';
import { createFinancialQueryConfig } from '@/hooks/queries/defaultConfig';

const TERMINAL_STATUSES = ['Paid', 'Defaulted', 'Cancelled', 'Expired'];

export function useInvoices() {
  return useQuery<Invoice[], Error>({
    queryKey: invoiceKeys.all,
    queryFn: getAllInvoices,
    ...createFinancialQueryConfig({
      ...QUERY_TIMINGS.invoices,
      refetchInterval: (query) => {
        const data = query.state.data as Invoice[] | undefined;
        if (!data) return isContractEventStreamingActive() ? 60_000 : 15000;

        const hasActiveInvoices = data.some(
          (invoice) => !TERMINAL_STATUSES.includes(invoice.status)
        );

        if (!hasActiveInvoices) return false;
        return isContractEventStreamingActive() ? 60_000 : 15000;
      },
    }),
  });
}

export function useInvoice(id: bigint | null) {
  return useQuery<Invoice, Error>({
    queryKey: invoiceKeys.detail(id),
    queryFn: () => (id ? getInvoice(id) : Promise.reject('Invalid ID')),
    enabled: !!id,
    ...createFinancialQueryConfig({
      ...QUERY_TIMINGS.invoiceDetail,
      refetchInterval: (query) => {
        const data = query.state.data as Invoice | undefined;
        if (!data) return isContractEventStreamingActive() ? 60_000 : 15000;
        if (TERMINAL_STATUSES.includes(data.status)) return false;
        return isContractEventStreamingActive() ? 60_000 : 15000;
      },
    }),
  });
}

export type FundInvoiceInput = bigint | { invoiceId: bigint; amount?: bigint };

function normalizeFundInput(input: FundInvoiceInput): { invoiceId: bigint; amount?: bigint } {
  return typeof input === 'bigint' ? { invoiceId: input } : input;
}

export function applyOptimisticFunding(
  invoices: Invoice[] | undefined,
  invoiceId: bigint,
  amount?: bigint
): Invoice[] | undefined {
  if (!invoices) return invoices;
  return invoices.map((inv) => {
    if (inv.id !== invoiceId) return inv;
    if (inv.amount === undefined) {
      return { ...inv, status: 'Funded' };
    }
    const previousFunded = inv.amount_funded ?? 0n;
    const remaining = getRemainingFundingAmount(inv);
    const applied = amount ?? remaining;
    const nextFunded =
      previousFunded + applied >= inv.amount ? inv.amount : previousFunded + applied;
    return {
      ...inv,
      amount_funded: nextFunded,
      status: nextFunded >= inv.amount ? 'Funded' : 'PartiallyFunded',
    };
  });
}

export function useFundInvoice() {
  const queryClient = useQueryClient();
  const { address } = useWallet();
  const { addToast } = useToast();
  const { execute } = useTransaction();

  return useMutation({
    mutationFn: async (input: FundInvoiceInput) => {
      if (!address) throw new Error('Wallet not connected');
      const { invoiceId, amount } = normalizeFundInput(input);
      let fundAmount = amount;
      if (fundAmount === undefined) {
        const cachedList = queryClient.getQueryData<Invoice[]>(invoiceKeys.all);
        const cached = cachedList?.find((inv) => inv.id === invoiceId);
        const invoice = cached ?? (await getInvoice(invoiceId));
        fundAmount = getRemainingFundingAmount(invoice);
      }
      const tx = await fundInvoice(address, invoiceId, fundAmount);
      const res = await execute(tx, {
        expectedAction: 'fund_invoice',
        idempotencyKey: `fund:${invoiceId.toString()}:${address}:${fundAmount.toString()}`,
      });
      if (!res.ok) throw new Error(res.error);
      return res.result;
    },
    onMutate: async (input: FundInvoiceInput) => {
      const { invoiceId, amount } = normalizeFundInput(input);
      await queryClient.cancelQueries({ queryKey: invoiceKeys.all });
      const previousInvoices = queryClient.getQueryData<Invoice[]>(invoiceKeys.all);
      if (previousInvoices) {
        queryClient.setQueryData<Invoice[] | undefined>(invoiceKeys.all, (old) =>
          applyOptimisticFunding(old, invoiceId, amount)
        );
      }
      return { previousInvoices };
    },
    onError: (err, _input, context) => {
      if (context?.previousInvoices !== undefined) {
        queryClient.setQueryData(invoiceKeys.all, context.previousInvoices);
      }
      addToast({
        type: 'error',
        title: 'Funding failed',
        message: err instanceof Error ? err.message : 'Unknown error',
      });
    },
    onSuccess: () => {
      addToast({
        type: 'success',
        title: 'Invoice funded successfully!',
        message: 'Your funding transaction has been confirmed.',
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: invoiceKeys.all });
    },
  });
}
