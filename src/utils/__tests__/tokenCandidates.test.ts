import { describe, expect, it } from 'vitest';
import { applyTokenEvents, getConfiguredTokenCandidates } from '../tokenCandidates';

describe('token candidates', () => {
  it('adds tokens from TokenAdded events and removes TokenRemoved tokens', () => {
    const result = applyTokenEvents(
      ['TOKEN_A'],
      [
        { type: 'TokenAdded', token: 'TOKEN_B' },
        { type: 'TokenRemoved', token: 'TOKEN_A' },
      ]
    );
    expect(result).toEqual(['TOKEN_B']);
  });

  it('returns no testnet defaults on mainnet without configured tokens', () => {
    expect(
      getConfiguredTokenCandidates({
        network: 'mainnet',
        passphrase: 'Public Global Stellar Network ; September 2015',
        configuredIds: '',
      })
    ).toEqual([]);
  });

  it('uses configured mainnet token ids when set', () => {
    expect(
      getConfiguredTokenCandidates({
        network: 'mainnet',
        passphrase: 'Public Global Stellar Network ; September 2015',
        configuredIds: 'MAINNET_USDC, MAINNET_EURC',
      })
    ).toEqual(['MAINNET_USDC', 'MAINNET_EURC']);
  });
});
