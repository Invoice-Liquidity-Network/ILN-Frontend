'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getAllInvoices, getInvoice, fundInvoice, Invoice } from '@/utils/soroban';
import { useWallet } from '@/context/WalletContext';
import { useTransaction } from '@/hooks/useTransaction';
import { isContractEventStreamingActive } from '@/lib/contract-event-stream-state';
import { invoiceKeys, QUERY_TIMINGS } from '@/hooks/queries/keys';
import { createFinancialQueryConfig } from '@/hooks/queries/defaultConfig';
import { buildMoneyFlowOperationKey } from '@/lib/pending-transactions';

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

export function useFundInvoice() {
  const queryClient = useQueryClient();
  const { address } = useWallet();
  const { execute } = useTransaction();

  return useMutation({
    mutationFn: async (invoiceId: bigint) => {
      if (!address) throw new Error('Wallet not connected');
      const fundOpKey = buildMoneyFlowOperationKey('fund_invoice', invoiceId, address);
      const tx = await fundInvoice(address, invoiceId);
      const res = await execute(tx, {
        expectedAction: 'fund_invoice',
        operationKey: fundOpKey,
        idempotencyKey: fundOpKey,
      });
      if (!res.ok) throw new Error(res.error);
      return res.result;
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: invoiceKeys.all });
    },
  });
}
