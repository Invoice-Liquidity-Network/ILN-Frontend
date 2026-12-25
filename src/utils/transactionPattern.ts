import { Address } from '@stellar/stellar-sdk';
import type { DecodedOperation, DecodedTransaction } from './decodeTransaction';
import type { TokenConfig } from './formatTokenAmount';

export type ExpectedTransactionAction =
  | 'approve'
  | 'appeal_default'
  | 'cancel_invoice'
  | 'cast_vote'
  | 'claim_default'
  | 'create_proposal'
  | 'execute_proposal'
  | 'dispute_invoice'
  | 'fund_invoice'
  | 'mark_paid'
  | 'submit_invoice'
  | 'veto_proposal';

export type TransactionArgumentSemanticKind =
  | 'account'
  | 'invoiceId'
  | 'tokenAmount'
  | 'bps'
  | 'timestamp'
  | 'hash'
  | 'text'
  | 'number'
  | 'boolean'
  | 'other';

export interface TransactionArgumentSchema {
  name: string;
  kind: TransactionArgumentSemanticKind;
  tokenArgIndex?: number;
  invoiceToken?: boolean;
}

export interface TransactionPreviewContext {
  walletAddress?: string;
  invoiceToken?: TokenConfig;
  invoiceContractId?: string;
  governanceContractId?: string;
  approvedTokenIds?: readonly string[];
}

export interface TransactionMismatch {
  key: `moneyFlows.preview.mismatch.${string}`;
  values?: Record<string, string | number>;
  /**
   * True when the mismatch indicates a spoofed target contract, unapproved token,
   * or tampered `approve` owner/spender and must hard-block signing.
   */
  blocking?: boolean;
}

type ExpectedTargetResolution =
  | { kind: 'single'; contractId: string }
  | { kind: 'approvedToken'; tokenIds: readonly string[] };

interface ArgumentAddressCheck {
  argIndex: number;
  mismatchKey: `moneyFlows.preview.mismatch.${string}`;
  expectedAddress: (context: TransactionPreviewContext) => string | undefined;
}

interface TransactionShape {
  argumentTypeVariants: string[][];
  argumentSchemas: TransactionArgumentSchema[][];
  functionName: ExpectedTransactionAction;
  resolveExpectedTarget: (context: TransactionPreviewContext) => ExpectedTargetResolution | null;
  argumentAddressChecks?: ArgumentAddressCheck[];
}

const resolveInvoiceTarget = (
  context: TransactionPreviewContext
): ExpectedTargetResolution | null =>
  context.invoiceContractId ? { kind: 'single', contractId: context.invoiceContractId } : null;

const resolveGovernanceTarget = (
  context: TransactionPreviewContext
): ExpectedTargetResolution | null =>
  context.governanceContractId
    ? { kind: 'single', contractId: context.governanceContractId }
    : null;

const resolveApprovedTokenTarget = (
  context: TransactionPreviewContext
): ExpectedTargetResolution | null =>
  context.approvedTokenIds !== undefined
    ? { kind: 'approvedToken', tokenIds: context.approvedTokenIds }
    : null;

const EXPECTED_TRANSACTION_SHAPES: Record<ExpectedTransactionAction, TransactionShape> = {
  appeal_default: {
    functionName: 'appeal_default',
    resolveExpectedTarget: resolveInvoiceTarget,
    argumentTypeVariants: [['u64', 'bytes']],
    argumentSchemas: [
      [
        { name: 'Invoice ID', kind: 'invoiceId' },
        { name: 'Evidence hash', kind: 'hash' },
      ],
    ],
  },
  claim_default: {
    functionName: 'claim_default',
    resolveExpectedTarget: resolveInvoiceTarget,
    argumentTypeVariants: [['address', 'u64']],
    argumentSchemas: [
      [
        { name: 'Funder', kind: 'account' },
        { name: 'Invoice ID', kind: 'invoiceId' },
      ],
    ],
  },
  approve: {
    functionName: 'approve',
    resolveExpectedTarget: resolveApprovedTokenTarget,
    argumentAddressChecks: [
      {
        argIndex: 0,
        mismatchKey: 'moneyFlows.preview.mismatch.wrongOwner',
        expectedAddress: (context) => context.walletAddress,
      },
      {
        argIndex: 1,
        mismatchKey: 'moneyFlows.preview.mismatch.wrongSpender',
        expectedAddress: (context) => context.invoiceContractId,
      },
    ],
    argumentTypeVariants: [['address', 'address', 'i128', 'u32']],
    argumentSchemas: [
      [
        { name: 'Owner', kind: 'account' },
        { name: 'Spender', kind: 'account' },
        { name: 'Allowance', kind: 'tokenAmount', invoiceToken: true },
        { name: 'Expiration', kind: 'timestamp' },
      ],
    ],
  },
  cancel_invoice: {
    functionName: 'cancel_invoice',
    resolveExpectedTarget: resolveInvoiceTarget,
    argumentTypeVariants: [['u64']],
    argumentSchemas: [[{ name: 'Invoice ID', kind: 'invoiceId' }]],
  },
  cast_vote: {
    functionName: 'cast_vote',
    resolveExpectedTarget: resolveGovernanceTarget,
    argumentTypeVariants: [['address', 'u64', 'u32']],
    argumentSchemas: [
      [
        { name: 'Voter', kind: 'account' },
        { name: 'Proposal ID', kind: 'number' },
        { name: 'Vote choice', kind: 'number' },
      ],
    ],
  },
  // Governance mutations (#1044, #1045). Listing them here means the signing
  // preview validates a governance payload against its expected shape before
  // the user approves it, the same as the invoice actions.
  create_proposal: {
    functionName: 'create_proposal',
    resolveExpectedTarget: resolveGovernanceTarget,
    argumentTypeVariants: [['address', 'u32', 'string', 'string', 'string']],
    argumentSchemas: [
      [
        { name: 'Proposer', kind: 'account' },
        { name: 'Proposal type', kind: 'number' },
        { name: 'Title', kind: 'text' },
        { name: 'Description', kind: 'text' },
        { name: 'Execution parameters', kind: 'text' },
      ],
    ],
  },
  execute_proposal: {
    functionName: 'execute_proposal',
    resolveExpectedTarget: resolveGovernanceTarget,
    argumentTypeVariants: [['address', 'u64']],
    argumentSchemas: [
      [
        { name: 'Executor', kind: 'account' },
        { name: 'Proposal ID', kind: 'number' },
      ],
    ],
  },
  veto_proposal: {
    functionName: 'veto_proposal',
    resolveExpectedTarget: resolveGovernanceTarget,
    argumentTypeVariants: [['address', 'u64', 'string']],
    argumentSchemas: [
      [
        { name: 'Voter', kind: 'account' },
        { name: 'Proposal ID', kind: 'number' },
        { name: 'Reason', kind: 'text' },
      ],
    ],
  },
  dispute_invoice: {
    functionName: 'dispute_invoice',
    resolveExpectedTarget: resolveInvoiceTarget,
    argumentTypeVariants: [['u64', 'bytes']],
    argumentSchemas: [
      [
        { name: 'Invoice ID', kind: 'invoiceId' },
        { name: 'Reason hash', kind: 'hash' },
      ],
    ],
  },
  fund_invoice: {
    functionName: 'fund_invoice',
    resolveExpectedTarget: resolveInvoiceTarget,
    argumentTypeVariants: [
      ['address', 'u64', 'i128'],
      ['address', 'u64', 'i128', 'bool'],
    ],
    argumentSchemas: [
      [
        { name: 'Funder', kind: 'account' },
        { name: 'Invoice ID', kind: 'invoiceId' },
        { name: 'Amount', kind: 'tokenAmount', invoiceToken: true },
      ],
      [
        { name: 'Funder', kind: 'account' },
        { name: 'Invoice ID', kind: 'invoiceId' },
        { name: 'Amount', kind: 'tokenAmount', invoiceToken: true },
        { name: 'Oracle verification', kind: 'boolean' },
      ],
    ],
  },
  mark_paid: {
    functionName: 'mark_paid',
    resolveExpectedTarget: resolveInvoiceTarget,
    argumentTypeVariants: [['u64', 'i128']],
    argumentSchemas: [
      [
        { name: 'Invoice ID', kind: 'invoiceId' },
        { name: 'Paid amount', kind: 'tokenAmount', invoiceToken: true },
      ],
    ],
  },
  submit_invoice: {
    functionName: 'submit_invoice',
    resolveExpectedTarget: resolveInvoiceTarget,
    argumentTypeVariants: [
      ['address', 'address', 'i128', 'u64', 'u32'],
      ['address', 'address', 'i128', 'u64', 'u32', 'address'],
      ['address', 'address', 'i128', 'u64', 'u32', 'address', 'vec'],
    ],
    argumentSchemas: [
      [
        { name: 'Freelancer', kind: 'account' },
        { name: 'Payer', kind: 'account' },
        { name: 'Amount', kind: 'tokenAmount', tokenArgIndex: 5 },
        { name: 'Due date', kind: 'timestamp' },
        { name: 'Discount rate', kind: 'bps' },
      ],
      [
        { name: 'Freelancer', kind: 'account' },
        { name: 'Payer', kind: 'account' },
        { name: 'Amount', kind: 'tokenAmount', tokenArgIndex: 5 },
        { name: 'Due date', kind: 'timestamp' },
        { name: 'Discount rate', kind: 'bps' },
        { name: 'Token', kind: 'account' },
      ],
      [
        { name: 'Freelancer', kind: 'account' },
        { name: 'Payer', kind: 'account' },
        { name: 'Amount', kind: 'tokenAmount', tokenArgIndex: 5 },
        { name: 'Due date', kind: 'timestamp' },
        { name: 'Discount rate', kind: 'bps' },
        { name: 'Token', kind: 'account' },
        { name: 'Referral code', kind: 'text' },
      ],
    ],
  },
};

export function getTransactionArgumentSchemas(
  action: ExpectedTransactionAction,
  argumentCount?: number
): readonly TransactionArgumentSchema[] {
  const shape = EXPECTED_TRANSACTION_SHAPES[action];
  if (!shape) return [];

  const variantIndex =
    argumentCount === undefined
      ? 0
      : shape.argumentTypeVariants.findIndex((types) => types.length === argumentCount);

  return variantIndex >= 0 ? (shape.argumentSchemas[variantIndex] ?? []) : [];
}

function extractAddressArgument(operation: DecodedOperation, index: number): string | null {
  const raw = operation.rawArgs?.[index];
  if (raw) {
    try {
      return Address.fromScVal(raw).toString();
    } catch {
      return null;
    }
  }

  const formatted = operation.args[index];
  if (formatted && formatted.type === 'address') {
    return formatted.value;
  }
  return null;
}

export function hasBlockingTransactionMismatch(
  mismatches: readonly TransactionMismatch[]
): boolean {
  return mismatches.some((mismatch) => Boolean(mismatch.blocking));
}

/**
 * Returns translatable discrepancies between the UI action and the decoded XDR (#1291, #1437).
 *
 * Behavior & invariants:
 * - Pure function: target contract IDs, approved token IDs, and wallet address are injected via
 *   `context` rather than imported from global constants so checks remain deterministic.
 * - Blocking security mismatches (`blocking: true`): wrong target contract, unapproved token
 *   contract for `approve`, or wrong `approve` owner/spender hard-block signing in
 *   `TransactionPreviewModal`.
 * - Advisory shape warnings (`blocking` falsy): function/argument shape discrepancies are surfaced
 *   prominently in the modal alert banner.
 * - Non-bypassable shape lookup: uses `Object.prototype.hasOwnProperty` so prototype
 *   keys cannot resolve to an undefined shape or throw.
 * - Contract-invocation enforcement: all `ExpectedTransactionAction` shapes require a
 *   single Soroban contract call with a decoded target contract address, matching
 *   function name, and matching argument type tuple.
 * - Residual risk: when `expectedAction` is omitted (`undefined`), this function returns
 *   `[]` and relies on `TransactionPreviewModal` displaying the decoded operations/raw XDR.
 */
export function findTransactionPatternMismatches(
  decoded: DecodedTransaction | null,
  expectedAction?: ExpectedTransactionAction,
  context?: TransactionPreviewContext
): TransactionMismatch[] {
  if (!expectedAction) return [];
  if (!decoded) return [{ key: 'moneyFlows.preview.mismatch.notDecoded' }];

  if (!Object.prototype.hasOwnProperty.call(EXPECTED_TRANSACTION_SHAPES, expectedAction)) {
    return [
      {
        key: 'moneyFlows.preview.mismatch.unknownAction',
        values: { action: String(expectedAction) },
      },
    ];
  }

  const expected = EXPECTED_TRANSACTION_SHAPES[expectedAction];
  const mismatches: TransactionMismatch[] = [];

  if (decoded.operations.length !== 1) {
    mismatches.push({
      key: 'moneyFlows.preview.mismatch.operationCount',
      values: { expected: expected.functionName, found: decoded.operations.length },
    });
  }

  const operation = decoded.operations[0];
  if (!operation) return mismatches;

  if (!operation.contract) {
    mismatches.push({ key: 'moneyFlows.preview.mismatch.noContract' });
  } else if (context) {
    const expectedTarget = expected.resolveExpectedTarget(context);
    if (expectedTarget?.kind === 'single' && operation.contract !== expectedTarget.contractId) {
      mismatches.push({
        key: 'moneyFlows.preview.mismatch.wrongContract',
        values: {
          expected: expectedTarget.contractId,
          actual: operation.contract,
        },
        blocking: true,
      });
    } else if (
      expectedTarget?.kind === 'approvedToken' &&
      !expectedTarget.tokenIds.includes(operation.contract)
    ) {
      mismatches.push({
        key: 'moneyFlows.preview.mismatch.unapprovedToken',
        values: {
          actual: operation.contract,
        },
        blocking: true,
      });
    }
  }

  if (operation.functionName !== expected.functionName) {
    mismatches.push({
      key: 'moneyFlows.preview.mismatch.wrongFunction',
      values: { expected: expected.functionName, actual: operation.functionName },
    });
  }

  const actualArgumentTypes = operation.args.map((argument) => argument.type);
  const shapeMatches = expected.argumentTypeVariants.some(
    (argumentTypes) =>
      actualArgumentTypes.length === argumentTypes.length &&
      actualArgumentTypes.every((type, index) => type === argumentTypes[index])
  );
  if (!shapeMatches) {
    mismatches.push({
      key: 'moneyFlows.preview.mismatch.wrongArguments',
      values: {
        expected: expected.argumentTypeVariants.map((types) => types.join(', ')).join(') | ('),
        actual: actualArgumentTypes.join(', '),
      },
    });
  }

  if (context && expected.argumentAddressChecks) {
    for (const check of expected.argumentAddressChecks) {
      const expectedAddr = check.expectedAddress(context);
      if (!expectedAddr) continue;

      const actualAddr = extractAddressArgument(operation, check.argIndex);
      if (actualAddr !== expectedAddr) {
        mismatches.push({
          key: check.mismatchKey,
          values: {
            expected: expectedAddr,
            actual: actualAddr ?? '(missing)',
          },
          blocking: true,
        });
      }
    }
  }

  return mismatches;
}
