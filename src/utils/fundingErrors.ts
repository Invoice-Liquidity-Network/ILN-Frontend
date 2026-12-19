const FUNDING_ERROR_MESSAGES: Record<string, string> = {
  PayerReputationTooLow: 'The payer reputation is below the minimum required to fund this invoice.',
  PayerUnverified:
    'The oracle has not verified this payer. Disable "Require oracle-verified payer" or use a verified payer.',
  OracleCircuitOpen:
    'Oracle verification is paused after repeated stale data. Try again after the oracle recovers.',
  OracleDataStale: 'Oracle data is stale. Refresh the oracle feed and try again.',
};

/** Map contract funding errors to specific, user-facing messages. */
export function mapFundingError(message: string | null | undefined): string | null {
  if (!message) return null;
  for (const [code, mapped] of Object.entries(FUNDING_ERROR_MESSAGES)) {
    if (message.includes(code)) return mapped;
  }
  return message;
}
