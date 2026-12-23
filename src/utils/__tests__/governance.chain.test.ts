import { afterEach, describe, expect, it, vi } from 'vitest';
import { nativeToScVal, rpc } from '@stellar/stellar-sdk';

vi.mock('@/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/constants')>();
  return {
    ...actual,
    GOVERNANCE_CONTRACT_ID: 'CD3TE3IAHM737P236XZL2OYU275ZKD6MN7YH7PYYAXYIGEH55OPEWYJC',
    ILN_TOKEN_CONTRACT_ID: 'CD3TE3IAHM737P236XZL2OYU275ZKD6MN7YH7PYYAXYIGEH55OPEWYJC',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    RPC_URL: 'https://soroban-testnet.stellar.org',
    STELLAR_NETWORK: 'testnet',
  };
});

import { createProposal, fetchProposals, MOCK_PROPOSALS } from '../governance';
import { governanceSimulationSuccess } from '@/test-utils/governance-rpc';
import {
  clearGovernanceTestSession,
  establishGovernanceTestSession,
} from './helpers/governanceSession';
import { PROPOSAL_CONTEXT, stubProposalRpc } from './helpers/proposalRpc';

const SIGNER = 'GDH4NPGHGUTWQV55OKVVZNVUZ6FG6BDFGVWKJODUJPQGJTMAAGCI3KI6';
const TX_HASH = 'a'.repeat(64);

describe('governance Soroban contract boundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearGovernanceTestSession();
  });

  it('uses the confirmed ledger proposal ID and transaction hash without mutating fixtures', async () => {
    const originalCount = MOCK_PROPOSALS.length;
    establishGovernanceTestSession(SIGNER);
    const rpcStub = stubProposalRpc({ proposalId: 77, txHash: TX_HASH });
    const signTx = vi.fn(async (xdr: string) => xdr);

    const result = await createProposal(
      {
        formType: 'FeeRate',
        title: 'Update the fee',
        description: 'Set the fee to 30 basis points.',
        newValueBps: 30,
      },
      SIGNER,
      signTx,
      { simulate: async () => ({ success: true }), context: PROPOSAL_CONTEXT }
    );

    expect(rpcStub.getAccount).toHaveBeenCalledWith(SIGNER);
    expect(rpcStub.prepareTransaction).not.toHaveBeenCalled();
    expect(signTx).toHaveBeenCalledOnce();
    expect(rpcStub.sendTransaction).toHaveBeenCalledOnce();
    expect(rpcStub.pollTransaction).toHaveBeenCalledWith(TX_HASH, { attempts: 20 });
    expect(result).toEqual({ txHash: TX_HASH, proposalId: 77 });
    expect(MOCK_PROPOSALS).toHaveLength(originalCount);
  });

  it('decodes proposal status from the contract response', async () => {
    vi.spyOn(rpc.Server.prototype, 'getLatestLedger').mockResolvedValue({
      sequence: 1000,
    } as never);
    vi.spyOn(rpc.Server.prototype, 'getEvents').mockResolvedValue({
      events: [],
      cursor: '',
      latestLedger: 1000,
    } as never);
    vi.spyOn(rpc.Server.prototype, 'simulateTransaction').mockResolvedValue(
      governanceSimulationSuccess(
        nativeToScVal([
          {
            id: 77n,
            action_type: { UpdateFeeRate: [30] },
            description_hash: new Uint8Array(32),
            status: { Rejected: [] },
            proposer: SIGNER,
            created_at: 1_700_000_000n,
            voting_end: 1_700_604_800n,
            votes_for: 100n,
            votes_against: 150n,
            eta_ledger: 0,
          },
        ])
      ) as never
    );

    const proposals = await fetchProposals();
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      id: 77,
      status: 'Rejected',
      type: 'ParameterUpdate',
      votesFor: 100,
      votesAgainst: 150,
    });
  });

  it('surfaces an on-chain submission failure and does not report a success hash', async () => {
    establishGovernanceTestSession(SIGNER);
    const rpcStub = stubProposalRpc({ proposalId: 77, txHash: TX_HASH, finalStatus: 'FAILED' });
    rpcStub.sendTransaction.mockResolvedValueOnce({ status: 'ERROR', hash: TX_HASH } as never);
    const signTx = vi.fn(async (xdr: string) => xdr);

    await expect(
      createProposal(
        {
          formType: 'FeeRate',
          title: 'Update the fee to 35',
          description: 'Set the fee to 35 basis points.',
          newValueBps: 35,
        },
        SIGNER,
        signTx,
        { simulate: async () => ({ success: true }), context: PROPOSAL_CONTEXT }
      )
    ).rejects.toThrow(/submission failed with status ERROR/i);
    expect(rpcStub.pollTransaction).not.toHaveBeenCalled();
  });
});
