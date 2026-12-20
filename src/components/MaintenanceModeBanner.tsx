'use client';

import { AlertTriangle, Info, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useProtocolStatus } from '@/hooks/useProtocolStatus';

const DISMISSAL_KEY = 'iln-maintenance-banner-dismissed';
const maintenanceModeEnabled = process.env.NEXT_PUBLIC_MAINTENANCE_MODE === 'true';

/**
 * Protocol-wide status banner with three states:
 *
 * 1. **Manual override** (`NEXT_PUBLIC_MAINTENANCE_MODE=true`) or on-chain
 *    `state: 'paused'`: Shows the amber maintenance alert.
 * 2. **Unreadable status** (`state: 'unknown'`): Fails closed with a neutral
 *    banner explaining that protocol status cannot be confirmed and money
 *    actions are temporarily disabled. If a last-known-good status exists in
 *    the React Query cache, surfaces a staleness note without treating it as
 *    active.
 * 3. **Active** (`state: 'active'`): Renders nothing.
 */
export default function MaintenanceModeBanner() {
  const [dismissed, setDismissed] = useState(false);
  const {
    data: protocolStatus,
    state,
    isPaused: onChainPaused,
    isUnknown,
    lastKnownGood,
  } = useProtocolStatus();

  useEffect(() => {
    if (window.sessionStorage.getItem(DISMISSAL_KEY) === 'true') {
      setDismissed(true);
    }
  }, []);

  const isPaused = maintenanceModeEnabled || onChainPaused || protocolStatus?.paused === true;

  if (isPaused) {
    if (dismissed) return null;

    return (
      <div
        role="alert"
        aria-live="assertive"
        data-protocol-state="paused"
        className="sticky top-0 z-[70] border-b-2 border-amber-700/40 bg-amber-100 text-amber-950 shadow-lg dark:bg-amber-950 dark:text-amber-50"
      >
        <div className="mx-auto flex max-w-7xl items-start gap-3 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-bold">Protocol maintenance in progress</p>
            <p className="mt-1 text-amber-900 dark:text-amber-100">
              Some ILN services may be unavailable or delayed while we investigate and restore the
              protocol. Please do not submit or sign new transactions until this notice is removed.
            </p>
            {protocolStatus?.reason ? (
              <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">
                Reason: {protocolStatus.reason}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => {
              window.sessionStorage.setItem(DISMISSAL_KEY, 'true');
              setDismissed(true);
            }}
            className="rounded p-1 transition-colors hover:bg-amber-900/10 dark:hover:bg-amber-50/10"
            aria-label="Dismiss maintenance notice for this session"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
      </div>
    );
  }

  if (isUnknown || state === 'unknown') {
    const staleLabel = lastKnownGood
      ? `Last known status was ${lastKnownGood.status.state} (stale) — funding, invoice submission, and settlement remain disabled until a fresh check succeeds.`
      : 'Funding, invoice submission, and settlement are disabled until protocol status is confirmed.';

    return (
      <div
        role="status"
        aria-live="polite"
        data-protocol-state="unknown"
        className="sticky top-0 z-[70] border-b-2 border-slate-400/50 bg-slate-100 text-slate-900 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
      >
        <div className="mx-auto flex max-w-7xl items-start gap-3 px-4 py-3 text-sm">
          <Info
            className="mt-0.5 h-5 w-5 shrink-0 text-slate-600 dark:text-slate-300"
            aria-hidden
          />
          <div className="min-w-0 flex-1">
            <p className="font-bold">
              Can&apos;t confirm protocol status — actions temporarily disabled
            </p>
            <p className="mt-1 text-slate-700 dark:text-slate-300">{staleLabel}</p>
          </div>
        </div>
      </div>
    );
  }

  return null;
}
