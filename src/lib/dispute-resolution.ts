import { CONTRACT_ID, NETWORK_PASSPHRASE, RPC_URL } from '@/constants';
import {
  Account,
  BASE_FEE,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';

export type DisputeResolutionRuling = 1 | 2; // 1 = Upheld (payer), 2 = Rejected (freelancer)

export async function resolveDisputeOnChain(
  invoiceId: bigint,
  resolutionHashHex: string,
  resolution: DisputeResolutionRuling,
  adminAddress: string,
  signTx: (txXdr: string) => Promise<string>
): Promise<string> {
  const hashBytes = Buffer.from(resolutionHashHex.replace(/^0x/, '').padEnd(64, '0').slice(0, 64), 'hex');
  const server = new rpc.Server(RPC_URL);
  const account = await server.getAccount(adminAddress);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: CONTRACT_ID,
        function: 'resolve_dispute',
        args: [
          nativeToScVal(invoiceId, { type: 'u64' }),
          xdr.ScVal.scvBytes(hashBytes),
          nativeToScVal(resolution, { type: 'u32' }),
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

export async function resolveAppealOnChain(
  invoiceId: bigint,
  upheld: boolean,
  adminAddress: string,
  signTx: (txXdr: string) => Promise<string>
): Promise<string> {
  const server = new rpc.Server(RPC_URL);
  const account = await server.getAccount(adminAddress);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: CONTRACT_ID,
        function: 'resolve_appeal',
        args: [
          nativeToScVal(invoiceId, { type: 'u64' }),
          nativeToScVal(upheld, { type: 'bool' }),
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
