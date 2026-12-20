# Governance Contract ABI Mapping (`iln_governance`)

**Source of truth:** `ILN-Smart-Contract @ aa9b7c5` (`contracts/iln_governance/src/lib.rs`)

This document maps the frontend's governance mutation encoders (`src/utils/governance.ts`), arity table (`src/lib/governance-tx.ts`), and signing-preview allowlist (`src/utils/transactionPattern.ts`) to the actual `iln_governance` Soroban contract entry points.

## Mutation ABI Table

| Entry Point | Rust Signature (`contracts/iln_governance/src/lib.rs`) | Arity | Encoded ScVal Types | Preview Shape (`transactionPattern.ts`) | Notes |
| --- | --- | --- | --- | --- | --- |
| `cast_vote` | `cast_vote(voter: Address, proposal_id: u64, support: bool)` (`:1931`) | `3` | `['address', 'u64', 'bool']` | `['address', 'u64', 'bool']` | `For` encodes as `true`, `Against` as `false`. |
| `execute_proposal` | `execute_proposal(proposal_id: u64)` (`:2257`) | `1` | `['u64']` | `['u64']` | Takes no caller address argument; the connected wallet remains the transaction source account for fees. |
| `veto_proposal` | `veto_proposal(signer: Address, proposal_id: u64, reason_hash: BytesN<32>)` (`:2744`) | `3` | `['address', 'u64', 'bytes']` | `['address', 'u64', 'bytes']` | `reason_hash` is validated at preflight as a 32-byte hex digest (64 hex chars, optional `0x` prefix) and encoded via `xdr.ScVal.scvBytes`. |

> **Note (`create_proposal`):** `create_proposal` arity/preview alignment is tracked separately (out of scope for #1434).

## Design Decisions

1. **Binary Vote Choices Only (No `Abstain`):**
   `iln_governance::cast_vote` accepts `support: bool`, which can only represent `For` (`true`) or `Against` (`false`). Because the contract cannot represent a tri-state `Abstain` vote, `VoteChoice` is restricted to `'For' | 'Against'` and the voting UI (`src/components/VoteSection.tsx`) exposes only `For` and `Against`.
2. **Idempotency Key Stability:**
   `castVote` continues to use `operationKey: ${voter}:cast_vote:${proposalId}:${choice}` (`For` / `Against`) so existing pending/idempotency keys remain stable across the `u32` → `bool` encoding fix.
3. **Conformance Guard:**
   `src/utils/__tests__/governance.abi-conformance.test.ts` builds real Soroban transactions for `cast_vote`, `execute_proposal`, and `veto_proposal`, decodes each XDR envelope with `decodeTransactionXdr`, asserts exact arity and argument types against the contract-derived fixture above, and verifies `findTransactionPatternMismatches` reports zero warnings.
