import { renderHook, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { useQuery, useQueryClient } from '@tanstack/react-query';

const simulateTransactionMock = vi.fn();

vi.mock('@/utils/rpc-client', () => ({
  getRpcClient: () => ({
    simulateTransaction: (...args: unknown[]) => simulateTransactionMock(...args),
  }),
  RpcTimeoutError: class RpcTimeoutError extends Error {},
}));

import { getProtocolStatus, type ProtocolStatus } from '@/utils/soroban';
import {
  isProtocolStatus,
  resolveProtocolStatusState,
  useProtocolStatus,
} from '@/hooks/useProtocolStatus';

describe('getProtocolStatus (fail-closed fetcher)', () => {
  beforeEach(() => {
    simulateTransactionMock.mockReset();
  });

  it('returns active when simulation succeeds with paused: false', async () => {
    const retval = nativeToScVal({ paused: false });
    simulateTransactionMock.mockResolvedValue({
      id: 'sim-active',
      latestLedger: 12345,
      events: [],
      minResourceFee: '0',
      transactionData: {},
      result: { retval },
    });

    const status = await getProtocolStatus();

    expect(status).toEqual({
      state: 'active',
      paused: false,
      paused_at: undefined,
      paused_by: undefined,
      reason: undefined,
    });
  });

  it('returns paused with metadata when simulation succeeds with paused: true', async () => {
    const retval = nativeToScVal({
      paused: true,
      paused_at: 1700000000,
      paused_by: 'GADMIN',
      reason: 'Scheduled upgrade',
    });
    simulateTransactionMock.mockResolvedValue({
      id: 'sim-paused',
      latestLedger: 12346,
      events: [],
      minResourceFee: '0',
      transactionData: {},
      result: { retval },
    });

    const status = await getProtocolStatus();

    expect(status).toEqual({
      state: 'paused',
      paused: true,
      paused_at: 1700000000,
      paused_by: 'GADMIN',
      reason: 'Scheduled upgrade',
    });
  });

  it('returns unknown (never active) when simulation fails without throwing', async () => {
    simulateTransactionMock.mockResolvedValue({
      id: 'sim-error',
      latestLedger: 12347,
      error: 'HostError: MissingValue',
    });

    const status = await getProtocolStatus();

    expect(status.state).toBe('unknown');
    expect(status.paused).toBe(false);
    expect(status.error).toBeTruthy();
  });

  it('returns unknown (never active) when RPC throws an error', async () => {
    simulateTransactionMock.mockRejectedValue(new Error('RPC timeout'));

    const status = await getProtocolStatus();

    expect(status.state).toBe('unknown');
    expect(status.paused).toBe(false);
    expect(status.error).toBe('RPC timeout');
  });
});

describe('useProtocolStatus hook', () => {
  let cacheStore: Map<string, unknown>;

  beforeEach(() => {
    cacheStore = new Map();
    vi.mocked(useQueryClient).mockReturnValue({
      invalidateQueries: vi.fn(),
      cancelQueries: vi.fn(),
      setQueryData: vi.fn((key: unknown, value: unknown) => {
        cacheStore.set(JSON.stringify(key), value);
      }),
      getQueryData: vi.fn((key: unknown) => cacheStore.get(JSON.stringify(key))),
    } as unknown as ReturnType<typeof useQueryClient>);
  });

  it('recognizes valid ProtocolStatus shapes and ignores unrelated mock arrays', () => {
    expect(isProtocolStatus({ state: 'active', paused: false })).toBe(true);
    expect(isProtocolStatus({ state: 'unknown', paused: false })).toBe(true);
    expect(isProtocolStatus([])).toBe(false);
    expect(isProtocolStatus(null)).toBe(false);
    expect(resolveProtocolStatusState([], false)).toBeUndefined();
    expect(resolveProtocolStatusState(undefined, true)).toBe('unknown');
  });

  it('enables actions when status is active', () => {
    const activeStatus: ProtocolStatus = { state: 'active', paused: false };
    vi.mocked(useQuery).mockReturnValue({
      data: activeStatus,
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: 1_700_000_000_000,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);

    const { result } = renderHook(() => useProtocolStatus());

    expect(result.current.state).toBe('active');
    expect(result.current.isPaused).toBe(false);
    expect(result.current.isUnknown).toBe(false);
    expect(result.current.actionsDisabled).toBe(false);
  });

  it('disables actions when status is paused', () => {
    const pausedStatus: ProtocolStatus = {
      state: 'paused',
      paused: true,
      reason: 'Emergency pause',
    };
    vi.mocked(useQuery).mockReturnValue({
      data: pausedStatus,
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: 1_700_000_000_000,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);

    const { result } = renderHook(() => useProtocolStatus());

    expect(result.current.state).toBe('paused');
    expect(result.current.isPaused).toBe(true);
    expect(result.current.actionsDisabled).toBe(true);
  });

  it('keeps last known good status in cache for staleness display but still blocks actions when unknown, then recovers on active', () => {
    const activeStatus: ProtocolStatus = { state: 'active', paused: false };
    const unknownStatus: ProtocolStatus = {
      state: 'unknown',
      paused: false,
      error: 'RPC outage',
    };

    vi.mocked(useQuery).mockReturnValue({
      data: activeStatus,
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: 1_700_000_001_000,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);

    const { result, rerender } = renderHook(() => useProtocolStatus());
    expect(result.current.actionsDisabled).toBe(false);
    expect(result.current.lastKnownGood?.status.state).toBe('active');

    // Transition to unknown: lastKnownGood stays cached, but actions MUST be disabled
    vi.mocked(useQuery).mockReturnValue({
      data: unknownStatus,
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: 1_700_000_031_000,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);

    act(() => {
      rerender();
    });

    expect(result.current.state).toBe('unknown');
    expect(result.current.isUnknown).toBe(true);
    expect(result.current.actionsDisabled).toBe(true);
    expect(result.current.lastKnownGood?.status.state).toBe('active');

    // Recovery: subsequent active read restores normal operation
    vi.mocked(useQuery).mockReturnValue({
      data: activeStatus,
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: 1_700_000_061_000,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);

    act(() => {
      rerender();
    });

    expect(result.current.state).toBe('active');
    expect(result.current.actionsDisabled).toBe(false);
  });
});
