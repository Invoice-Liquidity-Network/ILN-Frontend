'use client';

import React, { useState } from 'react';
import type { MultisigAdminState, MultisigProposal } from '@/lib/multisig-console';

export function MultisigConsoleView({
  adminState,
  proposals,
  onSign,
  onExecute,
}: {
  adminState: MultisigAdminState | null;
  proposals: MultisigProposal[];
  onSign: (id: number) => Promise<void>;
  onExecute: (id: number) => Promise<void>;
}) {
  const [busyId, setBusyId] = useState<number | null>(null);
  const threshold = adminState?.threshold ?? 1;

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-6">
      <header>
        <h1 className="text-2xl font-bold">Multisig Proposal Console</h1>
        <p className="text-sm text-neutral-500">
          {adminState
            ? `${adminState.signers.length} signers · Threshold ${adminState.threshold}`
            : 'Multisig configuration unavailable'}
        </p>
      </header>

      {proposals.length === 0 ? (
        <p className="text-sm text-neutral-500">No pending multisig proposals.</p>
      ) : (
        <ul className="space-y-3">
          {proposals.map((p) => {
            const ready = p.approvals.length >= threshold && !p.executed;
            return (
              <li key={p.id} className="rounded-lg border p-4">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="font-semibold">
                      Proposal #{p.id} · {p.action}
                    </p>
                    <p className="text-xs text-neutral-600">
                      Approvals: {p.approvals.length}/{threshold}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busyId === p.id || p.executed}
                      onClick={async () => {
                        setBusyId(p.id);
                        try {
                          await onSign(p.id);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="rounded border px-3 py-1.5 text-xs font-medium"
                    >
                      Sign
                    </button>
                    <button
                      type="button"
                      disabled={!ready || busyId === p.id}
                      onClick={async () => {
                        setBusyId(p.id);
                        try {
                          await onExecute(p.id);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="rounded bg-black px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                    >
                      Execute
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

export default function AdminMultisigPage() {
  return (
    <MultisigConsoleView
      adminState={null}
      proposals={[]}
      onSign={async () => undefined}
      onExecute={async () => undefined}
    />
  );
}
