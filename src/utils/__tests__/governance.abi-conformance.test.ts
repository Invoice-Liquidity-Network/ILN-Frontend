/**
 * ABI conformance tests for `iln_governance` mutations (#1434).
 *
 * Source of truth: `ILN-Smart-Contract @ aa9b7c5` (`contracts/iln_governance/src/lib.rs`)
 *  - `cast_vote(voter: Address, proposal_id: u64, support: bool)`            (line 1931)
 *  - `execute_proposal(proposal_id: u64)`                                    (line 2257)
 *  - `veto_proposal(signer: Address, proposal_id: u64, reason_hash: BytesN<32>)` (line 2744)
 *
 * Builds real Soroban transactions through the frontend mutation encoders,
 * decodes the resulting XDR with `decodeTransactionXdr`, and verifies that:
 *  1. `GOVERNANCE_MUTATION_ARITY` matches the contract signature arity.
 *  2. Every decoded argument type matches the contract-derived fixture.
 *  3. `findTransactionPatternMismatches` reports zero warnings for valid payloads.
 *  4. Legacy drifted shapes (e.g. `u32` vote choice, 2-arg `execute_proposal`,
 *     `string` `reason_hash`) are rejected by the signing preview.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Account,
  Address,
  BASE_FEE,
  nativeToScVal,
  Operation,
  type Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';

vi.mock('@/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/constants')>();
  return {
    ...actual,
    GOVERNANCE_CONTRACT_CONFIGURED: true,
    GOVERNANCE_CONTRACT_ID: 'CD3TE3IAHM737P236XZL2OYU275ZKD6MN7YH7PYYAXYIGEH55OPEWYJC',
  };
});

import { NETWORK_PASSPHRASE } from '@/constants';
import { GOVERNANCE_MUTATION_ARITY } from '@/lib/governance-tx';
import {
  castVote,
  clearGovernanceIdempotencyCache,
  encodeVetoReasonHash,
  executeProposal,
  normalizeVetoReasonHash,
  vetoProposal,
} from '../governance';
import { decodeTransactionXdr } from '../decodeTransaction';
import { findTransactionPatternMismatches } from '../transactionPattern';
import {
  createGovernanceRpcStub,
  governanceWriteOptions,
  passthroughSignTx,
} from '@/test-utils/governance-rpc';
import {
  clearGovernanceTestSession,
  establishGovernanceTestSession,
} from './helpers/governanceSession';

const SIGNER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const GOVERNANCE_CONTRACT = 'CD3TE3IAHM737P236XZL2OYU275ZKD6MN7YH7PYYAXYIGEH55OPEWYJC';
const VALID_REASON_HASH_HEX = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const VALID_REASON_HASH_0X = `0x${VALID_REASON_HASH_HEX}`;

/**
 * Contract-derived ABI fixture pinned to `ILN-Smart-Contract @ aa9b7c5`.
 * If any frontend encoder, arity entry, or preview shape drifts from this
 * fixture, the conformance suite fails immediately.
 */
const ILN_GOVERNANCE_ABI_FIXTURE = {
  cast_vote: {
    arity: 3,
    argTypes: ['address', 'u64', 'bool'] as const,
  },
  execute_proposal: {
    arity: 1,
    argTypes: ['u64'] as const,
  },
  veto_proposal: {
    arity: 3,
    argTypes: ['address', 'u64', 'bytes'] as const,
  },
} as const;

function buildRawInvokeXdr(functionName: string, args: ReturnType<typeof nativeToScVal>[]): string {
  const tx = new TransactionBuilder(new Account(SIGNER, '1'), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: GOVERNANCE_CONTRACT,
        function: functionName,
        args,
      })
    )
    .setTimeout(60)
    .build();
  return tx.toXDR();
}

beforeEach(() => {
  clearGovernanceIdempotencyCache();
  establishGovernanceTestSession(SIGNER);
});

afterEach(() => {
  clearGovernanceTestSession();
  vi.restoreAllMocks();
});

describe('iln_governance ABI conformance (ILN-Smart-Contract @ aa9b7c5)', () => {
  it('matches GOVERNANCE_MUTATION_ARITY for cast_vote, execute_proposal, and veto_proposal', () => {
    expect(GOVERNANCE_MUTATION_ARITY.cast_vote).toBe(ILN_GOVERNANCE_ABI_FIXTURE.cast_vote.arity);
    expect(GOVERNANCE_MUTATION_ARITY.execute_proposal).toBe(
      ILN_GOVERNANCE_ABI_FIXTURE.execute_proposal.arity
    );
    expect(GOVERNANCE_MUTATION_ARITY.veto_proposal).toBe(
      ILN_GOVERNANCE_ABI_FIXTURE.veto_proposal.arity
    );
  });

  it.each([
    ['For', 'true'],
    ['Against', 'false'],
  ] as const)(
    'encodes cast_vote(%s) as (address, u64, bool=%s) with zero preview mismatches',
    async (choice, expectedBoolValue) => {
      const stub = createGovernanceRpcStub();
      const signTx = passthroughSignTx();

      await castVote(42, choice, SIGNER, signTx, governanceWriteOptions(stub));

      expect(signTx).toHaveBeenCalledTimes(1);
      const signedXdr = signTx.mock.calls[0][0] as string;
      const decoded = decodeTransactionXdr(signedXdr);

      expect(decoded).not.toBeNull();
      expect(decoded!.operations).toHaveLength(1);
      const op = decoded!.operations[0];
      expect(op.functionName).toBe('cast_vote');
      expect(op.args.map((a) => a.type)).toEqual([
        ...ILN_GOVERNANCE_ABI_FIXTURE.cast_vote.argTypes,
      ]);
      expect(op.args[0].value).toBe(SIGNER);
      expect(op.args[1].value).toBe('42');
      expect(op.args[2].value).toBe(expectedBoolValue);
      expect(findTransactionPatternMismatches(decoded!, 'cast_vote')).toEqual([]);
    }
  );

  it('encodes execute_proposal as (u64) while keeping signer as transaction source account', async () => {
    const stub = createGovernanceRpcStub();
    const signTx = passthroughSignTx();

    await executeProposal(77, SIGNER, signTx, governanceWriteOptions(stub));

    expect(signTx).toHaveBeenCalledTimes(1);
    const signedXdr = signTx.mock.calls[0][0] as string;
    const tx = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE) as Transaction;
    expect(tx.source).toBe(SIGNER);

    const decoded = decodeTransactionXdr(signedXdr);

    expect(decoded).not.toBeNull();
    expect(decoded!.operations).toHaveLength(1);
    const op = decoded!.operations[0];
    expect(op.functionName).toBe('execute_proposal');
    expect(op.args).toHaveLength(1);
    expect(op.args.map((a) => a.type)).toEqual([
      ...ILN_GOVERNANCE_ABI_FIXTURE.execute_proposal.argTypes,
    ]);
    expect(op.args[0].value).toBe('77');
    expect(findTransactionPatternMismatches(decoded!, 'execute_proposal')).toEqual([]);
  });

  it.each([VALID_REASON_HASH_HEX, VALID_REASON_HASH_0X])(
    'encodes veto_proposal as (address, u64, bytes[32]) with zero preview mismatches',
    async (reasonHashInput) => {
      const stub = createGovernanceRpcStub();
      const signTx = passthroughSignTx();

      await vetoProposal(19, reasonHashInput, SIGNER, signTx, governanceWriteOptions(stub));

      expect(signTx).toHaveBeenCalledTimes(1);
      const signedXdr = signTx.mock.calls[0][0] as string;
      const decoded = decodeTransactionXdr(signedXdr);

      expect(decoded).not.toBeNull();
      expect(decoded!.operations).toHaveLength(1);
      const op = decoded!.operations[0];
      expect(op.functionName).toBe('veto_proposal');
      expect(op.args.map((a) => a.type)).toEqual([
        ...ILN_GOVERNANCE_ABI_FIXTURE.veto_proposal.argTypes,
      ]);
      expect(op.args[0].value).toBe(SIGNER);
      expect(op.args[1].value).toBe('19');
      expect(op.args[2].value).toBe('bytes(32 bytes)');
      expect(op.rawArgs[2].bytes()).toHaveLength(32);
      expect(Buffer.from(op.rawArgs[2].bytes()).toString('hex')).toBe(VALID_REASON_HASH_HEX);
      expect(findTransactionPatternMismatches(decoded!, 'veto_proposal')).toEqual([]);
    }
  );

  it.each(['', '0xreason', '0x1234', 'z'.repeat(64), 'a'.repeat(62), 'a'.repeat(66)])(
    'rejects malformed veto reason_hash "%s" at preflight without touching RPC or wallet',
    async (badHash) => {
      const stub = createGovernanceRpcStub();
      const signTx = passthroughSignTx();

      await expect(
        vetoProposal(21, badHash, SIGNER, signTx, governanceWriteOptions(stub))
      ).rejects.toMatchObject({
        code: 'SIMULATION_FAILED',
        phase: 'preflight',
        method: 'veto_proposal',
        resubmitSafe: true,
      });

      expect(stub.getAccount).not.toHaveBeenCalled();
      expect(stub.simulateTransaction).not.toHaveBeenCalled();
      expect(signTx).not.toHaveBeenCalled();
    }
  );

  it('normalizes and encodes 32-byte veto reason hashes deterministically', () => {
    expect(normalizeVetoReasonHash(`0X${VALID_REASON_HASH_HEX.toUpperCase()}`)).toBe(
      VALID_REASON_HASH_HEX
    );
    const scVal = encodeVetoReasonHash(VALID_REASON_HASH_0X);
    expect(scVal.switch().name).toBe('scvBytes');
    expect(scVal.bytes()).toHaveLength(32);
  });

  it('flags legacy drifted governance payload shapes in signing preview', () => {
    const legacyCastVote = decodeTransactionXdr(
      buildRawInvokeXdr('cast_vote', [
        Address.fromString(SIGNER).toScVal(),
        nativeToScVal(1, { type: 'u64' }),
        nativeToScVal(1, { type: 'u32' }),
      ])
    )!;
    expect(findTransactionPatternMismatches(legacyCastVote, 'cast_vote').length).toBeGreaterThan(0);

    const legacyExecute = decodeTransactionXdr(
      buildRawInvokeXdr('execute_proposal', [
        Address.fromString(SIGNER).toScVal(),
        nativeToScVal(1, { type: 'u64' }),
      ])
    )!;
    expect(
      findTransactionPatternMismatches(legacyExecute, 'execute_proposal').length
    ).toBeGreaterThan(0);

    const legacyVeto = decodeTransactionXdr(
      buildRawInvokeXdr('veto_proposal', [
        Address.fromString(SIGNER).toScVal(),
        nativeToScVal(1, { type: 'u64' }),
        nativeToScVal('0xreason', { type: 'string' }),
      ])
    )!;
    expect(findTransactionPatternMismatches(legacyVeto, 'veto_proposal').length).toBeGreaterThan(0);
  });
});
