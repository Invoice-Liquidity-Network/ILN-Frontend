import { TESTNET_EURC_TOKEN_ID, TESTNET_USDC_TOKEN_ID, TESTNET_XLM_TOKEN_ID } from '@/constants';

export interface TokenLifecycleEvent {
  type: 'TokenAdded' | 'TokenRemoved';
  token: string;
}

function isMainnet(network: string, passphrase: string): boolean {
  const normalized = network.toUpperCase();
  return (
    normalized === 'MAINNET' ||
    normalized === 'PUBLIC' ||
    passphrase.includes('Public Global Stellar Network')
  );
}

/**
 * Configured candidate token list for the active network. On mainnet this only
 * uses `NEXT_PUBLIC_APPROVED_TOKEN_IDS`; the testnet defaults are never used on
 * mainnet.
 */
export function getConfiguredTokenCandidates(overrides?: {
  network?: string;
  passphrase?: string;
  configuredIds?: string;
}): string[] {
  const configured = (overrides?.configuredIds ?? process.env.NEXT_PUBLIC_APPROVED_TOKEN_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

  if (configured.length > 0) return configured;

  const network =
    overrides?.network ??
    process.env.NEXT_PUBLIC_STELLAR_NETWORK ??
    process.env.NEXT_PUBLIC_NETWORK_NAME ??
    'testnet';
  const passphrase =
    overrides?.passphrase ??
    process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE ??
    'Test SDF Network ; September 2015';
  if (isMainnet(network, passphrase)) {
    return [];
  }

  return [TESTNET_USDC_TOKEN_ID, TESTNET_EURC_TOKEN_ID, TESTNET_XLM_TOKEN_ID].filter(Boolean);
}

/** Apply indexed TokenAdded / TokenRemoved events to a candidate token list. */
export function applyTokenEvents(candidates: string[], events: TokenLifecycleEvent[]): string[] {
  const result = new Set(candidates);
  for (const event of events) {
    if (event.type === 'TokenAdded') {
      result.add(event.token);
    } else if (event.type === 'TokenRemoved') {
      result.delete(event.token);
    }
  }
  return Array.from(result);
}
