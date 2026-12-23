# SEP-10 challenge audit: nonce, expiry, account binding and replay (#1334)

Scope: `src/lib/auth/sep10.ts`, `src/lib/auth/challengeStore.ts`,
`app/api/auth/challenge`, `app/api/auth/verify`, and the migration
`supabase/migrations/002_sep10_auth_challenges.sql`.

Tests: `src/lib/auth/__tests__/sep10-replay.test.ts`.

## Flow

1. `GET /api/auth/challenge?account=G...` builds a challenge with
   `WebAuth.buildChallengeTx` (300 second window). The transaction hash is stored
   in `sep10_auth_challenges` with the account and expiry.
2. The wallet signs the challenge.
3. `POST /api/auth/verify` checks the signed challenge, then consumes its hash.

## Verified behaviour

| Case                                    | Result                                                                      | Where it is enforced                             |
| --------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------ |
| Valid challenge signed by the wallet    | Accepted once                                                               | `verifySEP10Challenge` + `consumeSEP10Challenge` |
| Nonce binding                           | Every challenge has a random manage-data nonce, so each has a distinct hash | SDK challenge format                             |
| Expired challenge                       | `challenge_expired` (401)                                                   | `verifySEP10Challenge` checks `maxTime` itself   |
| Challenge for another wallet            | `authorization_denied` (401)                                                | account comparison in `verifySEP10Challenge`     |
| Unsigned, or signed only by another key | `authorization_denied` (401)                                                | `verifyChallengeTxSigners`                       |
| Challenge from another server key       | `challenge_invalid` (401)                                                   | `readChallengeTx`                                |
| Replay of a consumed challenge          | `challenge_replayed` (401)                                                  | conditional DELETE in `consumeSEP10Challenge`    |
| Consume with the wrong account          | Row not removed                                                             | the DELETE filters on account too                |
| Database unavailable during consume     | Fails closed (500)                                                          | `consumeSEP10Challenge` throws                   |

## Finding fixed in this change

`@stellar/stellar-sdk` 15.0.1 does not reject an expired challenge in
`readChallengeTx` or `verifyChallengeTxSigners`. Checked with a 1-second challenge
read after 2.5 seconds: both still succeeded. Before this change, expiry relied
only on the database row, so verification did not reject an expired challenge
on its own. `verifySEP10Challenge` now checks `maxTime` before the account and
signer checks.

## Residual risk and clarifications for maintainers

- Within a challenge's window, a replay is blocked only if the database write
  succeeds. A database outage fails closed, so there is no bypass, but login is
  unavailable during the outage.
- After the cleanup in `storeSEP10Challenge` removes an expired row, a late
  reuse is reported as `challenge_replayed` rather than `challenge_expired`. Both
  return 401 and both are rejected. Only the label differs.
- The JWT session lasts 15 minutes and cannot be revoked server-side. Logout is
  client-side only.
- Maintainer decision: should the session lifetime be shortened, or should a
  server-side session list be added?
