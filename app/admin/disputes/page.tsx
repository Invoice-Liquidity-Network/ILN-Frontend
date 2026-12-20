'use client';

import React, { useState } from 'react';
import type { DisputeResolutionRuling } from '@/lib/dispute-resolution';

export interface DisputedQueueItem {
  invoiceId: string;
  status: 'Disputed' | 'Appealed';
  referenceId?: string;
}

export function DisputeResolutionQueueView({
  items,
  onResolveDispute,
  onResolveAppeal,
}: {
  items: DisputedQueueItem[];
  onResolveDispute: (invoiceId: string, ruling: DisputeResolutionRuling) => Promise<void>;
  onResolveAppeal: (invoiceId: string, upheld: boolean) => Promise<void>;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-6">
      <header>
        <h1 className="text-2xl font-bold">Dispute &amp; Appeal Resolution Queue</h1>
        <p className="text-sm text-neutral-500">
          Review evidence references and submit on-chain rulings.
        </p>
      </header>

      {items.length === 0 ? (
        <p className="text-sm text-neutral-500">No disputed or appealed invoices.</p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => (
            <li key={item.invoiceId} className="rounded-lg border p-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="font-semibold">
                    Invoice #{item.invoiceId} · {item.status}
                  </p>
                  {item.referenceId && (
                    <p className="text-xs text-neutral-600">
                      Evidence Ref: <span className="font-mono">{item.referenceId}</span>
                    </p>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busyId === item.invoiceId}
                    onClick={async () => {
                      setBusyId(item.invoiceId);
                      try {
                        if (item.status === 'Appealed') {
                          await onResolveAppeal(item.invoiceId, true);
                        } else {
                          await onResolveDispute(item.invoiceId, 1);
                        }
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className="rounded border px-3 py-1.5 text-xs font-medium"
                  >
                    Uphold (Payer)
                  </button>
                  <button
                    type="button"
                    disabled={busyId === item.invoiceId}
                    onClick={async () => {
                      setBusyId(item.invoiceId);
                      try {
                        if (item.status === 'Appealed') {
                          await onResolveAppeal(item.invoiceId, false);
                        } else {
                          await onResolveDispute(item.invoiceId, 2);
                        }
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className="rounded bg-black px-3 py-1.5 text-xs font-medium text-white"
                  >
                    Reject (Freelancer)
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

export default function AdminDisputesPage() {
  return (
    <DisputeResolutionQueueView
      items={[]}
      onResolveDispute={async () => undefined}
      onResolveAppeal={async () => undefined}
    />
  );
}
