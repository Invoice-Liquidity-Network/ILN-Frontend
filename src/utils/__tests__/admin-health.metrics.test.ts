import { describe, expect, it, vi } from 'vitest';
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
    const health = await fetchProtocolHealth();
    expect(health.oracleLastUpdatedAt).toBeNull();
    expect(health.upgradeWindowStartsAt).toBeNull();
    expect(health.contractVersion).toBe('unavailable');
  });
});
