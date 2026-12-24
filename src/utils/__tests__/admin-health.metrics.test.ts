import { describe, expect, it, vi } from 'vitest';
import { rpc } from '@stellar/stellar-sdk';
import { fetchProtocolHealth } from '../admin-health';

vi.mock('@/utils/soroban', () => ({
  getAllInvoices: vi.fn(async () => []),
  getNativeXlmBalance: vi.fn(async () => 0n),
}));

vi.mock('@/utils/governance', () => ({
  fetchProposals: vi.fn(async () => []),
  fetchProposal: vi.fn(),
  executeProposal: vi.fn(),
  fetchParameterUpdates: vi.fn(async () => []),
  fetchSignerRotations: vi.fn(async () => []),
}));

describe('fetchProtocolHealth (#1453)', () => {
  it('returns null/unavailable instead of fabricated oracle or upgrade-window timestamps', async () => {
    // Simulate unavailable contract reads instead of relying on the generic MSW fixture.
    const simulate = vi
      .spyOn(rpc.Server.prototype, 'simulateTransaction')
      .mockRejectedValue(new Error('unavailable'));
    const health = await fetchProtocolHealth();
    simulate.mockRestore();
    expect(health.oracleLastUpdatedAt).toBeNull();
    expect(health.upgradeWindowStartsAt).toBeNull();
    expect(health.contractVersion).toBe('unavailable');
  });
});
