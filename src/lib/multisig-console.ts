import { CONTRACT_ID, NETWORK_PASSPHRASE, RPC_URL } from '@/constants';
import {
  Account,
  Address,
  BASE_FEE,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';

export interface MultisigAdminState {
  signers: string[];
  threshold: number;
}

export interface MultisigProposal {
  id: number;
  action: string;
  approvals: string[];
  executed: boolean;
}

export async function getMultisigAdmin(): Promise<MultisigAdminState | null> {
  try {
    const server = new rpc.Server(RPC_URL);
    const tx = new TransactionBuilder(new Account(CONTRACT_ID, '0'), {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: CONTRACT_ID,
          function: 'get_multisig_admin',
          args: [],
        })
      )
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationSuccess(sim) && sim.result) {
      return scValToNative(sim.result.retval) as MultisigAdminState;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getMultisigProposal(proposalId: number): Promise<MultisigProposal | null> {
  try {
    const server = new rpc.Server(RPC_URL);
    const tx = new TransactionBuilder(new Account(CONTRACT_ID, '0'), {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: CONTRACT_ID,
          function: 'get_multisig_proposal',
          args: [nativeToScVal(proposalId, { type: 'u64' })],
        })
      )
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationSuccess(sim) && sim.result) {
      return scValToNative(sim.result.retval) as MultisigProposal;
    }
    return null;
  } catch {
    return null;
  }
}

async function submitMultisigOp(
  fn: 'sign_proposal' | 'execute_proposal',
  proposalId: number,
  signerAddress: string,
  signTx: (xdr: string) => Promise<string>
): Promise<string> {
  const server = new rpc.Server(RPC_URL);
  const account = await server.getAccount(signerAddress);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: CONTRACT_ID,
        function: fn,
        args: [
          Address.fromString(signerAddress).toScVal(),
          nativeToScVal(proposalId, { type: 'u64' }),
        ],
      })
    )
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  const signedXdr = await signTx(prepared.toXDR());
  const signedTx = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE);
  const sent = await server.sendTransaction(signedTx);
  return sent.hash;
}

export function signMultisigProposal(
  proposalId: number,
  signerAddress: string,
  signTx: (xdr: string) => Promise<string>
): Promise<string> {
  return submitMultisigOp('sign_proposal', proposalId, signerAddress, signTx);
}

export function executeMultisigProposal(
  proposalId: number,
  signerAddress: string,
  signTx: (xdr: string) => Promise<string>
): Promise<string> {
  return submitMultisigOp('execute_proposal', proposalId, signerAddress, signTx);
}
