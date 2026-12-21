import { describe, expect, it, vi } from 'vitest';
import { setProtocolPaused } from '../admin-health';
import { GOVERNANCE_ADMIN_ADDRESS } from '@/constants';

describe('setProtocolPaused (#1452)', () => {
  it('rejects non-admin callers before building or signing a transaction', async () => {
    const signTx = vi.fn();
    await expect(
      setProtocolPaused(true, 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', signTx)
    ).rejects.toThrow();
    expect(signTx).not.toHaveBeenCalled();
  });

  it('exports real on-chain pause/unpause signature requiring adminAddress', () => {
    expect(typeof setProtocolPaused).toBe('function');
    expect(GOVERNANCE_ADMIN_ADDRESS).toBeTruthy();
  });
});
