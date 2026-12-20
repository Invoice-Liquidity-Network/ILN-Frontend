import { GOVERNANCE_ADMIN_ADDRESS, CONTRACT_ID, NETWORK_PASSPHRASE, RPC_URL } from '@/constants';
import { assertAdminAddress } from '@/lib/admin-gate';
import { GovernanceTxError } from '@/lib/governance-tx';
import {
  Account,
  Address,
  BASE_FEE,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import { getAllInvoices, getNativeXlmBalance, type Invoice } from '@/utils/soroban';
import {
  executeProposal,
  fetchProposal,
  fetchParameterUpdates,
  fetchProposals,
  fetchSignerRotations,
  type ParameterUpdateEvent,
  type Proposal,
  type SignerRotatedEvent,
} from '@/utils/governance';

export interface ProtocolHealth {
  paused: boolean;
  disputedInvoices: Invoice[];
  pendingProposals: Proposal[];
  readyProposals: Proposal[];
  oracleLastUpdatedAt: number | null;
  contractVersion: string;
  upgradeWindowStartsAt: number | null;
  treasuryBalanceStroops: bigint;
}

export type ReadyProposalExecutionResult =
  | { status: 'executed'; proposalId: number; txHash: string }
  | { status: 'failed'; proposalId: number; reason: string }
  | { status: 'skipped'; proposalId: number; reason: string };

export type AdminActionCategory = 'signer_rotation' | 'parameter_update' | 'pause' | 'veto';

export interface AdminActionItem {
  id: string;
  category: AdminActionCategory;
  title: string;
  description: string;
  actor?: string;
  timestamp: number;
  txHash?: string;
  isSecuritySensitive: boolean;
  metadata?: {
    oldSigner?: string;
    newSigner?: string;
    parameter?: string;
    newValue?: string;
    proposalId?: number;
    reason?: string;
    action?: string;
  };
}

async function simulateReadMethod(fnName: string): Promise<unknown> {
  try {
    const server = new rpc.Server(RPC_URL);
    const tx = new TransactionBuilder(new Account(GOVERNANCE_ADMIN_ADDRESS, '0'), {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: CONTRACT_ID,
          function: fnName,
          args: [],
        })
      )
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationSuccess(sim) && sim.result) {
      return scValToNative(sim.result.retval);
    }
    return null;
  } catch {
    return null;
  }
}

export async function readProtocolPaused(): Promise<boolean> {
  const val = await simulateReadMethod('is_paused');
  return Boolean(val);
}

export function isAdminAddress(address: string | null | undefined) {
  return Boolean(address) && address === GOVERNANCE_ADMIN_ADDRESS;
}

export async function fetchProtocolHealth(): Promise<ProtocolHealth> {
  const [invoices, proposals, treasuryBalanceStroops, paused, rawVersion, rawOracle, rawMigration] =
    await Promise.all([
      getAllInvoices(),
      fetchProposals(),
      getNativeXlmBalance(GOVERNANCE_ADMIN_ADDRESS).catch(() => 0n),
      readProtocolPaused(),
      simulateReadMethod('get_version'),
      simulateReadMethod('get_oracle_status'),
      simulateReadMethod('get_migration_status'),
    ]);
  const now = Math.floor(Date.now() / 1000);
  const disputedInvoices = invoices.filter((invoice) => invoice.status === 'Disputed');
  const pendingProposals = proposals.filter((proposal) => proposal.status === 'Active');
  const readyProposals = proposals.filter(
    (proposal) =>
      proposal.status === 'Passed' &&
      (proposal.executableAfter === undefined || proposal.executableAfter <= now)
  );

  const oracleLastUpdatedAt =
    rawOracle && typeof rawOracle === 'object' && 'last_updated_at' in rawOracle
      ? Number((rawOracle as { last_updated_at: number | bigint }).last_updated_at)
      : null;

  const upgradeWindowStartsAt =
    rawMigration && typeof rawMigration === 'object' && 'window_starts_at' in rawMigration
      ? Number((rawMigration as { window_starts_at: number | bigint }).window_starts_at)
      : null;

  const contractVersion =
    typeof rawVersion === 'string' && rawVersion.length > 0
      ? rawVersion
      : typeof rawVersion === 'number' || typeof rawVersion === 'bigint'
        ? String(rawVersion)
        : 'unavailable';

  return {
    paused,
    disputedInvoices,
    pendingProposals,
    readyProposals,
    oracleLastUpdatedAt,
    contractVersion,
    upgradeWindowStartsAt,
    treasuryBalanceStroops,
  };
}

export async function fetchAdminActionHistory(): Promise<AdminActionItem[]> {
  try {
    const [signerRotations, parameterUpdates] = await Promise.all([
      fetchSignerRotations().catch(() => [] as SignerRotatedEvent[]),
      fetchParameterUpdates().catch(() => [] as ParameterUpdateEvent[]),
    ]);

    const items: AdminActionItem[] = [
      ...signerRotations.map((sr) => ({
        id: sr.id,
        category: 'signer_rotation' as const,
        title: 'Multisig Signer Rotation',
        description: `Multisig signer authority rotated from ${sr.oldSigner ? `${sr.oldSigner.slice(0, 6)}...${sr.oldSigner.slice(-4)}` : 'None'} to ${sr.newSigner.slice(0, 6)}...${sr.newSigner.slice(-4)}`,
        actor: GOVERNANCE_ADMIN_ADDRESS,
        timestamp: sr.rotatedAt,
        txHash: sr.txHash,
        isSecuritySensitive: true,
        metadata: {
          oldSigner: sr.oldSigner,
          newSigner: sr.newSigner,
          reason: sr.reason,
          action: sr.action ?? 'rotated',
        },
      })),
      ...parameterUpdates.map((pu) => ({
        id: pu.id,
        category: 'parameter_update' as const,
        title: `Parameter Updated: ${pu.label}`,
        description: `Routine parameter '${pu.parameter}' updated to ${pu.newValue}`,
        actor: GOVERNANCE_ADMIN_ADDRESS,
        timestamp: pu.updatedAt,
        txHash: pu.txHash,
        isSecuritySensitive: false,
        metadata: {
          parameter: pu.parameter,
          newValue: pu.newValue,
          // Direct governance-parameter writes have no enacting proposal.
          proposalId: pu.proposalId ?? undefined,
        },
      })),
    ];

    return items.sort((a, b) => b.timestamp - a.timestamp);
  } catch (err) {
    console.warn('Failed to fetch admin action history:', err);
    return [];
  }
}

export async function setProtocolPaused(
  paused: boolean,
  adminAddress: string,
  signTx: (txXdr: string) => Promise<string>
) {
  assertAdminAddress(adminAddress);
  const server = new rpc.Server(RPC_URL);
  const account = await server.getAccount(adminAddress);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: CONTRACT_ID,
        function: paused ? 'pause' : 'unpause',
        args: [Address.fromString(adminAddress).toScVal()],
      })
    )
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  const signedXdr = await signTx(prepared.toXDR());
  const signedTx = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE);
  const sent = await server.sendTransaction(signedTx);
  return { txHash: sent.hash, paused };
}

export async function executeReadyProposals(
  proposals: Proposal[],
  adminAddress: string,
  signTx: (txXdr: string) => Promise<string>
): Promise<ReadyProposalExecutionResult[]> {
  // Fail fast for non-admin callers (#915) — see setProtocolPaused above.
  assertAdminAddress(adminAddress);
  const results: ReadyProposalExecutionResult[] = [];

  for (const proposal of proposals) {
    try {
      const txHash = await executeProposal(proposal.id, adminAddress, signTx, {
        readProposal: fetchProposal,
      });
      results.push({ status: 'executed', proposalId: proposal.id, txHash });
    } catch (error) {
      const isGovernanceError = error instanceof GovernanceTxError;
      const code = isGovernanceError ? error.code : null;
      const reason =
        isGovernanceError && error.remediation
          ? error.remediation
          : error instanceof Error
            ? error.message
            : String(error);

      if (code === 'USER_REJECTED') {
        results.push({ status: 'failed', proposalId: proposal.id, reason });
        for (const remaining of proposals.slice(results.length)) {
          results.push({
            status: 'skipped',
            proposalId: remaining.id,
            reason: 'Stopped after the wallet rejected the transaction.',
          });
        }
        break;
      }

      if (code === 'PROPOSAL_NOT_EXECUTABLE' || code === 'PROPOSAL_NOT_FOUND') {
        results.push({
          status: 'skipped',
          proposalId: proposal.id,
          reason,
        });
        continue;
      }

      results.push({ status: 'failed', proposalId: proposal.id, reason });
    }
  }

  return results;
}
