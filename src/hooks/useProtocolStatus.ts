'use client';

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as soroban from '@/utils/soroban';
import type { ProtocolStatus, ProtocolStatusState } from '@/utils/soroban';
import { protocolKeys, QUERY_TIMINGS } from './queries/keys';

export interface LastKnownProtocolStatus {
  status: ProtocolStatus;
  updatedAt: number;
}

const LAST_KNOWN_STATUS_KEY = [...protocolKeys.status, 'last-known-good'] as const;

export function isProtocolStatus(value: unknown): value is ProtocolStatus {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Partial<ProtocolStatus>;
  return (
    candidate.state === 'active' ||
    candidate.state === 'paused' ||
    candidate.state === 'unknown' ||
    typeof candidate.paused === 'boolean'
  );
}

export function resolveProtocolStatusState(
  status: unknown,
  isError = false
): ProtocolStatusState | undefined {
  if (isError) return 'unknown';
  if (!isProtocolStatus(status)) return undefined;
  if (status.state === 'active' || status.state === 'paused' || status.state === 'unknown') {
    return status.state;
  }
  return status.paused ? 'paused' : 'active';
}

/**
 * Polls the contract's `get_protocol_status()` view periodically to detect
 * whether the protocol is active, paused, or unreadable (`unknown`).
 *
 * Fails closed: when the status cannot be read (`unknown` or query error),
 * `actionsDisabled` is `true` so money actions remain blocked until a fresh
 * successful read confirms `'active'`. The last known good status is preserved
 * in the React Query cache for staleness display, but is never treated as
 * active for gating.
 */
export function useProtocolStatus() {
  const queryClient = useQueryClient();
  const [fallbackLastKnown, setFallbackLastKnown] = useState<LastKnownProtocolStatus | null>(null);

  const query = useQuery<ProtocolStatus>({
    queryKey: protocolKeys.status,
    queryFn: () => soroban.getProtocolStatus(),
    refetchInterval: 30_000,
    ...QUERY_TIMINGS.protocolStatus,
  });

  const validStatus = isProtocolStatus(query.data) ? query.data : undefined;
  const state = resolveProtocolStatusState(validStatus, Boolean(query.isError || query.error));

  const cachedLastKnown =
    typeof queryClient?.getQueryData === 'function'
      ? (queryClient.getQueryData<LastKnownProtocolStatus>(LAST_KNOWN_STATUS_KEY) ?? null)
      : null;

  useEffect(() => {
    if (validStatus && (state === 'active' || state === 'paused')) {
      const snapshot: LastKnownProtocolStatus = {
        status: { ...validStatus, state },
        updatedAt: query.dataUpdatedAt || Date.now(),
      };
      if (typeof queryClient?.setQueryData === 'function') {
        queryClient.setQueryData(LAST_KNOWN_STATUS_KEY, snapshot);
      } else {
        setFallbackLastKnown(snapshot);
      }
    }
  }, [validStatus, state, query.dataUpdatedAt, queryClient]);

  const lastKnownGood: LastKnownProtocolStatus | null =
    validStatus && (state === 'active' || state === 'paused')
      ? { status: { ...validStatus, state }, updatedAt: query.dataUpdatedAt }
      : (cachedLastKnown ?? fallbackLastKnown);

  const isPaused = state === 'paused';
  const isUnknown = state === 'unknown';
  const actionsDisabled = isPaused || isUnknown;

  return {
    ...query,
    data: validStatus ? { ...validStatus, state: state ?? validStatus.state } : query.data,
    state,
    isPaused,
    isUnknown,
    actionsDisabled,
    lastKnownGood,
  };
}
