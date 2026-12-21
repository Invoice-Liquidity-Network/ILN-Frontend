import { describe, expect, it } from 'vitest';
import { mapFundingError } from '../fundingErrors';

describe('mapFundingError', () => {
  it.each([
    ['PayerReputationTooLow', 'reputation'],
    ['PayerUnverified', 'not verified'],
    ['OracleCircuitOpen', 'paused'],
    ['OracleDataStale', 'stale'],
  ])('maps %s to a specific message', (code, phrase) => {
    const mapped = mapFundingError(`Simulation failed: ${code}`);
    expect(mapped?.toLowerCase()).toContain(phrase);
    expect(mapped).not.toBe(code);
  });

  it('returns other messages unchanged', () => {
    expect(mapFundingError('User rejected tx')).toBe('User rejected tx');
  });
});
