import { describe, expect, it } from 'vitest';
import {
  Account,
  Address,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
} from '@stellar/stellar-sdk';
import i18n from '@/i18n';
import { decodeTransactionXdr, type DecodedTransaction } from '../decodeTransaction';
import {
  findTransactionPatternMismatches as findMismatches,
  getTransactionArgumentSchemas,
  hasBlockingTransactionMismatch,
  type ExpectedTransactionAction,
  type TransactionPreviewContext,
} from '../transactionPattern';

const fundTransaction: DecodedTransaction = {
  sourceAccount: 'GTEST',
  fee: '100',
  networkPassphrase: null,
  transactionType: 'unknown',
  operations: [
    {
      contract: 'CTEST',
      functionName: 'fund_invoice',
      args: [
        { name: 'arg0', type: 'address', value: 'GTEST' },
        { name: 'arg1', type: 'u64', value: '42' },
        { name: 'arg2', type: 'i128', value: '1000000' },
      ],
      rawArgs: [],
    },
  ],
};

/** The English copy the preview renders, without its `<v>` markup. */
function findTransactionPatternMismatches(...args: Parameters<typeof findMismatches>): string[] {
  return findMismatches(...args).map(({ key, values }) =>
    i18n.t(key, values).replace(/<\/?v>/g, '')
  );
}

describe('findTransactionPatternMismatches', () => {
  it.each([
    ['claim_default', ['address', 'u64']],
    ['appeal_default', ['u64', 'bytes']],
  ] as const)('accepts the %s contract payload shape', (action, types) => {
    const decoded: DecodedTransaction = {
      ...fundTransaction,
      operations: [
        {
          ...fundTransaction.operations[0],
          functionName: action,
          args: types.map((type, index) => ({ name: `arg${index}`, type, value: String(index) })),
        },
      ],
    };
    expect(findTransactionPatternMismatches(decoded, action)).toEqual([]);
  });

  it('accepts a legitimate transaction for the UI action that initiated it', () => {
    expect(findTransactionPatternMismatches(fundTransaction, 'fund_invoice')).toEqual([]);
  });

  describe('transaction argument schemas', () => {
    it.each<ExpectedTransactionAction>([
      'approve',
      'appeal_default',
      'cancel_invoice',
      'cast_vote',
      'claim_default',
      'create_proposal',
      'execute_proposal',
      'dispute_invoice',
      'fund_invoice',
      'mark_paid',
      'submit_invoice',
      'veto_proposal',
    ])('declares human names for every %s argument variant', (action) => {
      const shape = getTransactionArgumentSchemas(action);
      expect(shape.length).toBeGreaterThan(0);
      expect(shape.every((argument) => argument.name.length > 0)).toBe(true);
    });

    it('maps submit invoice amount, due date and discount rate semantically', () => {
      expect(getTransactionArgumentSchemas('submit_invoice', 7)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Amount', kind: 'tokenAmount', tokenArgIndex: 5 }),
          expect.objectContaining({ name: 'Due date', kind: 'timestamp' }),
          expect.objectContaining({ name: 'Discount rate', kind: 'bps' }),
        ])
      );
    });
  });

  it('flags a payload that does not match the action that initiated it', () => {
    const mismatches = findTransactionPatternMismatches(fundTransaction, 'cast_vote');

    expect(mismatches).toContain('Expected cast_vote, but the payload calls fund_invoice.');
    expect(mismatches).toHaveLength(2);
  });

  it('flags additional operations that could hide an injected transfer', () => {
    const mismatches = findTransactionPatternMismatches(
      {
        ...fundTransaction,
        operations: [
          ...fundTransaction.operations,
          { ...fundTransaction.operations[0], functionName: 'transfer' },
        ],
      },
      'fund_invoice'
    );

    expect(mismatches).toContain('Expected one fund_invoice operation, but found 2 operations.');
  });

  it('does not block or flag legitimate repeated actions', () => {
    expect(findTransactionPatternMismatches(fundTransaction, 'fund_invoice')).toEqual([]);
    expect(findTransactionPatternMismatches(fundTransaction, 'fund_invoice')).toEqual([]);
    expect(findTransactionPatternMismatches(fundTransaction, 'fund_invoice')).toEqual([]);
  });

  it('flags missing target contract address to prevent classic operation spoofing', () => {
    const mismatches = findTransactionPatternMismatches(
      {
        ...fundTransaction,
        operations: [{ ...fundTransaction.operations[0], contract: null }],
      },
      'fund_invoice'
    );

    expect(mismatches).toContain(
      'Expected a contract invocation, but no target contract address was decoded.'
    );
  });

  it('flags argument type mismatches even when function name and op count match', () => {
    const mismatches = findTransactionPatternMismatches(
      {
        ...fundTransaction,
        operations: [
          {
            ...fundTransaction.operations[0],
            args: [
              { name: 'arg0', type: 'address', value: 'GTEST' },
              { name: 'arg1', type: 'u64', value: '42' },
              { name: 'arg2', type: 'string', value: 'tampered' },
            ],
          },
        ],
      },
      'fund_invoice'
    );

    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toContain('Expected arguments matching (address, u64, i128)');
  });

  it('fails closed on unrecognized or prototype-key expectedAction values', () => {
    const mismatches = findTransactionPatternMismatches(
      fundTransaction,
      'toString' as unknown as Parameters<typeof findTransactionPatternMismatches>[1]
    );

    expect(mismatches).toEqual(['Unrecognized expected transaction action "toString".']);
  });

  it('flags undecodable payloads and zero-operation transactions when expectedAction is set', () => {
    expect(findTransactionPatternMismatches(null, 'fund_invoice')).toEqual([
      'The transaction could not be decoded.',
    ]);
    expect(
      findTransactionPatternMismatches({ ...fundTransaction, operations: [] }, 'fund_invoice')
    ).toEqual(['Expected one fund_invoice operation, but found 0 operations.']);
  });

  describe('target contract and approve spender/owner pinning (#1437)', () => {
    const INVOICE_CONTRACT = 'CD3TE3IAHM737P236XZL2OYU275ZKD6MN7YH7PYYAXYIGEH55OPEWYJC';
    const GOVERNANCE_CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
    const APPROVED_USDC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
    const ATTACKER_CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
    const WALLET_ADDRESS = 'GDJ4GRVMN5OS6LOT57YCT6LX532KIOVF6HRHX44WFNCD2K6JCMJPLORR';
    const OTHER_WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

    const pinnedContext: TransactionPreviewContext = {
      walletAddress: WALLET_ADDRESS,
      invoiceContractId: INVOICE_CONTRACT,
      governanceContractId: GOVERNANCE_CONTRACT,
      approvedTokenIds: [APPROVED_USDC],
    };

    function buildContractCallXdr(
      contractId: string,
      fnName: string,
      args: ReturnType<typeof nativeToScVal>[]
    ): string {
      const account = new Account(WALLET_ADDRESS, '100');
      const contract = new Contract(contractId);
      const tx = new TransactionBuilder(account, {
        fee: '100',
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(contract.call(fnName, ...args))
        .setTimeout(30)
        .build();
      return tx.toXDR();
    }

    it('blocks a real fund_invoice XDR whose target contract was swapped to a look-alike contract', () => {
      const tamperedXdr = buildContractCallXdr(ATTACKER_CONTRACT, 'fund_invoice', [
        Address.fromString(WALLET_ADDRESS).toScVal(),
        nativeToScVal(42n, { type: 'u64' }),
        nativeToScVal(10_000_000n, { type: 'i128' }),
      ]);
      const decoded = decodeTransactionXdr(tamperedXdr);
      const raw = findMismatches(decoded, 'fund_invoice', pinnedContext);

      expect(hasBlockingTransactionMismatch(raw)).toBe(true);
      expect(findTransactionPatternMismatches(decoded, 'fund_invoice', pinnedContext)).toEqual([
        `Expected target contract ${INVOICE_CONTRACT}, but the payload targets ${ATTACKER_CONTRACT}.`,
      ]);
    });

    it('blocks a governance action targeting the invoice contract instead of GOVERNANCE_CONTRACT_ID', () => {
      const tamperedXdr = buildContractCallXdr(INVOICE_CONTRACT, 'cast_vote', [
        Address.fromString(WALLET_ADDRESS).toScVal(),
        nativeToScVal(7n, { type: 'u64' }),
        nativeToScVal(1, { type: 'u32' }),
      ]);
      const decoded = decodeTransactionXdr(tamperedXdr);
      const raw = findMismatches(decoded, 'cast_vote', pinnedContext);

      expect(hasBlockingTransactionMismatch(raw)).toBe(true);
      expect(findTransactionPatternMismatches(decoded, 'cast_vote', pinnedContext)).toEqual([
        `Expected target contract ${GOVERNANCE_CONTRACT}, but the payload targets ${INVOICE_CONTRACT}.`,
      ]);
    });

    it('blocks an approve XDR targeting an unapproved token contract', () => {
      const tamperedXdr = buildContractCallXdr(ATTACKER_CONTRACT, 'approve', [
        Address.fromString(WALLET_ADDRESS).toScVal(),
        Address.fromString(INVOICE_CONTRACT).toScVal(),
        nativeToScVal(10_000_000n, { type: 'i128' }),
        nativeToScVal(1_000_000, { type: 'u32' }),
      ]);
      const decoded = decodeTransactionXdr(tamperedXdr);
      const raw = findMismatches(decoded, 'approve', pinnedContext);

      expect(hasBlockingTransactionMismatch(raw)).toBe(true);
      expect(findTransactionPatternMismatches(decoded, 'approve', pinnedContext)).toEqual([
        `Token contract ${ATTACKER_CONTRACT} is not in the approved ILN token list.`,
      ]);
    });

    it('blocks an approve XDR with an attacker spender via Address.fromScVal', () => {
      const tamperedXdr = buildContractCallXdr(APPROVED_USDC, 'approve', [
        Address.fromString(WALLET_ADDRESS).toScVal(),
        Address.fromString(ATTACKER_CONTRACT).toScVal(),
        nativeToScVal(10_000_000n, { type: 'i128' }),
        nativeToScVal(1_000_000, { type: 'u32' }),
      ]);
      const decoded = decodeTransactionXdr(tamperedXdr);
      const raw = findMismatches(decoded, 'approve', pinnedContext);

      expect(hasBlockingTransactionMismatch(raw)).toBe(true);
      expect(findTransactionPatternMismatches(decoded, 'approve', pinnedContext)).toEqual([
        `Expected approve spender ${INVOICE_CONTRACT}, but the payload approves ${ATTACKER_CONTRACT}.`,
      ]);
    });

    it('blocks an approve XDR whose owner does not match the connected wallet', () => {
      const tamperedXdr = buildContractCallXdr(APPROVED_USDC, 'approve', [
        Address.fromString(OTHER_WALLET).toScVal(),
        Address.fromString(INVOICE_CONTRACT).toScVal(),
        nativeToScVal(10_000_000n, { type: 'i128' }),
        nativeToScVal(1_000_000, { type: 'u32' }),
      ]);
      const decoded = decodeTransactionXdr(tamperedXdr);
      const raw = findMismatches(decoded, 'approve', pinnedContext);

      expect(hasBlockingTransactionMismatch(raw)).toBe(true);
      expect(findTransactionPatternMismatches(decoded, 'approve', pinnedContext)).toEqual([
        `Expected approve owner ${WALLET_ADDRESS} (your connected wallet), but the payload specifies ${OTHER_WALLET}.`,
      ]);
    });

    it.each<{
      action: ExpectedTransactionAction;
      contractId: string;
      args: ReturnType<typeof nativeToScVal>[];
    }>([
      {
        action: 'approve',
        contractId: APPROVED_USDC,
        args: [
          Address.fromString(WALLET_ADDRESS).toScVal(),
          Address.fromString(INVOICE_CONTRACT).toScVal(),
          nativeToScVal(10_000_000n, { type: 'i128' }),
          nativeToScVal(1_000_000, { type: 'u32' }),
        ],
      },
      {
        action: 'fund_invoice',
        contractId: INVOICE_CONTRACT,
        args: [
          Address.fromString(WALLET_ADDRESS).toScVal(),
          nativeToScVal(42n, { type: 'u64' }),
          nativeToScVal(10_000_000n, { type: 'i128' }),
        ],
      },
      {
        action: 'mark_paid',
        contractId: INVOICE_CONTRACT,
        args: [nativeToScVal(42n, { type: 'u64' }), nativeToScVal(10_000_000n, { type: 'i128' })],
      },
      {
        action: 'cancel_invoice',
        contractId: INVOICE_CONTRACT,
        args: [nativeToScVal(42n, { type: 'u64' })],
      },
      {
        action: 'claim_default',
        contractId: INVOICE_CONTRACT,
        args: [Address.fromString(WALLET_ADDRESS).toScVal(), nativeToScVal(42n, { type: 'u64' })],
      },
      {
        action: 'dispute_invoice',
        contractId: INVOICE_CONTRACT,
        args: [
          nativeToScVal(42n, { type: 'u64' }),
          nativeToScVal(Buffer.alloc(32, 1), { type: 'bytes' }),
        ],
      },
      {
        action: 'appeal_default',
        contractId: INVOICE_CONTRACT,
        args: [
          nativeToScVal(42n, { type: 'u64' }),
          nativeToScVal(Buffer.alloc(32, 2), { type: 'bytes' }),
        ],
      },
      {
        action: 'submit_invoice',
        contractId: INVOICE_CONTRACT,
        args: [
          Address.fromString(WALLET_ADDRESS).toScVal(),
          Address.fromString(OTHER_WALLET).toScVal(),
          nativeToScVal(10_000_000n, { type: 'i128' }),
          nativeToScVal(1_799_808_000n, { type: 'u64' }),
          nativeToScVal(500, { type: 'u32' }),
          Address.fromString(APPROVED_USDC).toScVal(),
        ],
      },
      {
        action: 'cast_vote',
        contractId: GOVERNANCE_CONTRACT,
        args: [
          Address.fromString(WALLET_ADDRESS).toScVal(),
          nativeToScVal(1n, { type: 'u64' }),
          nativeToScVal(1, { type: 'u32' }),
        ],
      },
      {
        action: 'create_proposal',
        contractId: GOVERNANCE_CONTRACT,
        args: [
          Address.fromString(WALLET_ADDRESS).toScVal(),
          nativeToScVal(0, { type: 'u32' }),
          nativeToScVal('Title', { type: 'string' }),
          nativeToScVal('Desc', { type: 'string' }),
          nativeToScVal('{}', { type: 'string' }),
        ],
      },
      {
        action: 'execute_proposal',
        contractId: GOVERNANCE_CONTRACT,
        args: [Address.fromString(WALLET_ADDRESS).toScVal(), nativeToScVal(1n, { type: 'u64' })],
      },
      {
        action: 'veto_proposal',
        contractId: GOVERNANCE_CONTRACT,
        args: [
          Address.fromString(WALLET_ADDRESS).toScVal(),
          nativeToScVal(1n, { type: 'u64' }),
          nativeToScVal('Emergency', { type: 'string' }),
        ],
      },
    ])('produces zero mismatches for a valid $action XDR', ({ action, contractId, args }) => {
      const xdr = buildContractCallXdr(contractId, action, args);
      const decoded = decodeTransactionXdr(xdr);
      expect(findMismatches(decoded, action, pinnedContext)).toEqual([]);
    });
  });
});
