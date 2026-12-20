'use client';

import { useCallback, useEffect, useState } from 'react';
import type { IndexerNoticeStatus } from '@/components/IndexerUnavailableNotice';
import {
  classifyIndexerClientError,
  IndexerClientError,
  indexerErrorDetail,
  isAbortError,
} from '@/lib/indexer-client';
import { isIndexerErrorCode } from '@/lib/indexer/errors';
import type { LeaderboardTab, TopFreelancer, TopLP, TopPayer } from '@/utils/soroban';

const DEFAULT_LEADERBOARD_LIMIT = 50;
const REFRESH_INTERVAL_MS = 5 * 60 * 1000;

export type LeaderboardPeriod = '7d' | '30d' | '90d' | 'all';

const TAB_TO_API_TYPE: Record<LeaderboardTab, 'payer' | 'freelancer' | 'lp'> = {
  payers: 'payer',
  freelancers: 'freelancer',
  lps: 'lp',
};

function toSafeNumber(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function toSafeBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return BigInt(Math.trunc(value));
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return 0n;
}

function normalizePayers(rows: unknown[]): TopPayer[] {
  const result: TopPayer[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const address = String(entry.address ?? entry.payer ?? entry.account ?? '').trim();
    if (!address) continue;
    result.push({
      address,
      score: toSafeNumber(entry.score ?? 0),
      invoices_paid: toSafeNumber(
        entry.invoices_paid ?? entry.invoicesPaid ?? entry.paid ?? entry.eventCount ?? 0
      ),
      invoices_defaulted: toSafeNumber(
        entry.invoices_defaulted ?? entry.invoicesDefaulted ?? entry.defaults ?? 0
      ),
      total_volume: toSafeBigInt(entry.total_volume ?? entry.totalVolume ?? entry.volume_paid ?? 0),
    });
  }
  return result;
}

function normalizeFreelancers(rows: unknown[]): TopFreelancer[] {
  const result: TopFreelancer[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const address = String(entry.address ?? entry.freelancer ?? entry.account ?? '').trim();
    if (!address) continue;
    result.push({
      address,
      score: toSafeNumber(entry.score ?? 0),
      invoices_submitted: toSafeNumber(
        entry.invoices_submitted ??
          entry.invoicesSubmitted ??
          entry.submitted ??
          entry.eventCount ??
          0
      ),
      invoices_funded: toSafeNumber(
        entry.invoices_funded ?? entry.invoicesFunded ?? entry.funded ?? 0
      ),
      total_earned: toSafeBigInt(
        entry.total_earned ?? entry.totalEarned ?? entry.earned ?? entry.totalVolume ?? 0
      ),
    });
  }
  return result;
}

function normalizeLPs(rows: unknown[]): TopLP[] {
  const result: TopLP[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const address = String(entry.address ?? entry.lp ?? entry.account ?? '').trim();
    if (!address) continue;
    result.push({
      address,
      score: toSafeNumber(entry.score ?? 0),
      liquidity_provided: toSafeBigInt(
        entry.liquidity_provided ??
          entry.liquidityProvided ??
          entry.liquidity ??
          entry.amountFunded ??
          entry.totalVolume ??
          0
      ),
      fees_earned: toSafeBigInt(
        entry.fees_earned ?? entry.feesEarned ?? entry.fees ?? entry.yieldEarned ?? 0
      ),
      total_funded: toSafeNumber(
        entry.total_funded ??
          entry.totalFunded ??
          entry.funded_count ??
          entry.fundedCount ??
          entry.eventCount ??
          0
      ),
    });
  }
  return result;
}

async function fetchLeaderboardTabData(
  tab: LeaderboardTab,
  period: LeaderboardPeriod,
  signal?: AbortSignal
): Promise<unknown[]> {
  const params = new URLSearchParams({
    type: TAB_TO_API_TYPE[tab],
    period,
    limit: String(DEFAULT_LEADERBOARD_LIMIT),
  });

  const response = await fetch(`/api/leaderboard?${params.toString()}`, {
    cache: 'no-store',
    signal,
  });

  if (!response.ok) {
    let errorMessage = `Leaderboard request failed (HTTP ${response.status})`;
    let errorCode: string | undefined;

    try {
      const body = (await response.json()) as Record<string, unknown>;
      if (typeof body?.error === 'string' && body.error.trim().length > 0) {
        errorMessage = body.error;
      }
      if (typeof body?.code === 'string') {
        errorCode = body.code;
      }
    } catch {
      // Non-JSON error body; fall back to status classification.
    }

    const boundaryStatus = classifyIndexerClientError({ status: response.status });
    const errorType =
      boundaryStatus === 'unauthorized'
        ? 'unauthorized'
        : boundaryStatus === 'rate-limited'
          ? 'rate-limited'
          : boundaryStatus === 'malformed'
            ? 'malformed'
            : 'unavailable';

    throw new IndexerClientError({
      type: errorType,
      message: errorMessage,
      status: response.status,
      boundaryStatus,
      code: isIndexerErrorCode(errorCode) ? errorCode : undefined,
      isRetryable: response.status >= 500,
    });
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (cause) {
    throw new IndexerClientError({
      type: 'malformed',
      message: 'Leaderboard response was not valid JSON',
      status: response.status,
      boundaryStatus: 'malformed',
      cause,
    });
  }

  if (!Array.isArray(json)) {
    throw new IndexerClientError({
      type: 'malformed',
      message: 'Leaderboard payload must be an array',
      status: 422,
      boundaryStatus: 'malformed',
    });
  }

  return json;
}

export function useLeaderboard(activeTab: LeaderboardTab, period: LeaderboardPeriod) {
  const [payers, setPayers] = useState<TopPayer[]>([]);
  const [freelancers, setFreelancers] = useState<TopFreelancer[]>([]);
  const [lps, setLps] = useState<TopLP[]>([]);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [errorStatus, setErrorStatus] = useState<IndexerNoticeStatus>('unavailable');
  const [errorDetail, setErrorDetail] = useState<string | undefined>();
  const [previousRanks, setPreviousRanks] = useState<Record<string, number>>({});
  const [requestSeq, setRequestSeq] = useState(0);

  const retry = useCallback(() => {
    setRequestSeq((seq) => seq + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    const run = async () => {
      setLoading(true);
      setUnavailable(false);
      setErrorDetail(undefined);

      try {
        const rawRows = await fetchLeaderboardTabData(activeTab, period, controller.signal);
        if (controller.signal.aborted) return;

        if (activeTab === 'payers') {
          const normalized = normalizePayers(rawRows);
          setPreviousRanks((prev) => {
            const next = { ...prev };
            normalized.forEach((p, i) => {
              next[`payers-${p.address}`] = i + 1;
            });
            return next;
          });
          setPayers(normalized);
        } else if (activeTab === 'freelancers') {
          const normalized = normalizeFreelancers(rawRows);
          setPreviousRanks((prev) => {
            const next = { ...prev };
            normalized.forEach((f, i) => {
              next[`freelancers-${f.address}`] = i + 1;
            });
            return next;
          });
          setFreelancers(normalized);
        } else {
          const normalized = normalizeLPs(rawRows);
          setPreviousRanks((prev) => {
            const next = { ...prev };
            normalized.forEach((l, i) => {
              next[`lps-${l.address}`] = i + 1;
            });
            return next;
          });
          setLps(normalized);
        }
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) return;

        const boundary = classifyIndexerClientError(err);
        setErrorStatus(
          boundary === 'rate-limited' || boundary === 'unauthorized' || boundary === 'malformed'
            ? boundary
            : 'unavailable'
        );
        setErrorDetail(indexerErrorDetail(err));
        setUnavailable(true);
        if (activeTab === 'payers') setPayers([]);
        else if (activeTab === 'freelancers') setFreelancers([]);
        else setLps([]);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    void run();
    const intervalId = window.setInterval(() => {
      void run();
    }, REFRESH_INTERVAL_MS);

    return () => {
      controller.abort();
      window.clearInterval(intervalId);
    };
  }, [activeTab, period, requestSeq]);

  return {
    payers,
    freelancers,
    lps,
    loading,
    unavailable,
    errorStatus,
    errorDetail,
    previousRanks,
    retry,
  };
}
