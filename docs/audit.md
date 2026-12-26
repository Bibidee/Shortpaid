# Internal review (2026-12-19)

Made by AI agents working on this project. It is not an independent professional audit. It describes the code as it was
on that date.

## Re-run from a clean checkout

| Check                                                                              | Result                                                                                                                                                                                         | How                         |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `pnpm install --frozen-lockfile && pnpm check` in a fresh `git clone` at `4caf5a5` | PASS (format, lint, typecheck, 133 tests, build)                                                                                                                                               | scratch clone, Node 22.23.5 |
| GitHub Actions `check` on `4caf5a5`                                                | success (run 50463828386)                                                                                                                                                                      | `gh api …/check-runs`       |
| `pnpm evidence:verify` (fresh Horizon reads, imports no product code)              | 99 passed, 0 failed, 0 unavailable                                                                                                                                                             | live testnet                |
| Production deployment = source                                                     | `dpl_3jHTmYQ8VP5UTPQtXW5NEccwCd9o`, meta sha `4caf5a5`, branch `claude/busy-hamilton-2f955g`; the served `index-CBYtSzon.js` / `index-CGd9b238.css` are byte-name identical to the clean build | Vercel API + `curl`         |

## Safety review (read-only code review by a separate agent, then spot-checked)

No path to a second payout was found while the SQLite file is intact (unique indexes, compare-and-set approval under
`BEGIN IMMEDIATE`, envelope stored once under a fence and made immutable by trigger, unknown outcomes settled by hash).

| Finding                                                                                                                                                                                         | Class           | Resolution                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider outages at claim time and sequence-read failures incremented the **submit** budget; after 5 such failures a never-submitted envelope went straight to REVIEW (fail-safe, but stranded) | Confirmed bug   | Fixed in `apps/runner/src/reconciler.ts`; regression test "repeated provider outages before the envelope exists do not use up the submit budget" (fails before, passes after) |
| `architecture.md` said all CLI writes need flags + token; only `approve` does                                                                                                                   | Doc discrepancy | Corrected                                                                                                                                                                     |
| `architecture.md` said every guard has a mutation test; only guards 1–2 do                                                                                                                      | Doc discrepancy | Corrected                                                                                                                                                                     |
| `architecture.md` said approval compares the provider version directly; it does so via the evidence digest + intent version                                                                     | Doc discrepancy | Corrected                                                                                                                                                                     |
| Test title "three-plus behind is refused" vs code/docs (≤3 tolerated, ≥4 refused)                                                                                                               | Test title      | Title corrected; assertions unchanged                                                                                                                                         |
| Deployment status contradicted itself across two status notes                                                                                                                                   | Doc discrepancy | Corrected in this round's status update                                                                                                                                       |
| Lease not renewed; `sp:` memo not read back; provider claim not released after REVIEW; `resolveReview` ignores expiry; CLI token compare not constant-time                                      | Risks           | Disclosed in `docs/limitations.md`; not changed (no double-payout path; changing them is beyond a small fix)                                                                  |

Doc numbers (133 tests, Batch F/H metrics, crash table) were cross-checked against `evidence/*.json` and match.

## Release review (2026-12-19, second brief)

An independent reviewer agent read the code adversarially (duplicate recovery, concurrent approval, stale evidence,
wrong amounts and issuers, ambiguous attribution, uncertain submission, crashes, unauthorized recovery, misleading
verification). Its approval, execution, operator API and matcher findings were "no defect". Each defect below was
confirmed by reading the code before it was changed.

| Finding                                                                                                                                                                | Class                           | Resolution                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/provider` live check and the verifier's anchor check did not compare the declared amount, and took the first operation of a multi-operation transaction              | Confirmed bug (the brief)       | `checkLivePayment` / `checkDeclaredPayment`: exact stroops, exactly one matching native payment to the expected account, memo, source, success; tests in `tests/amount-verification.test.ts` |
| `/verify` claim box tested amount and destination on _different_ operations, ignored asset, type and transaction success (R1)                                          | Confirmed bug, release-blocking | `checkClaim`: both on the same native payment, exactly one, successful tx; regression tests for cross-operation, non-XLM and failed tx                                                       |
| `/verify` saved-run checker ignored source, asset, type, memo and uniqueness (B1)                                                                                      | Confirmed bug                   | `checkRunPayment`; recovery payouts must be the single operation, from the payout account, memo `sp:`                                                                                        |
| Operation reads used Horizon's default page of 10 (B2)                                                                                                                 | Confirmed bug                   | `?limit=200` in the browser and the verifier                                                                                                                                                 |
| The verifier reported rate limits / 5xx / unreadable operations as FAIL instead of unavailable (B3)                                                                    | Confirmed bug                   | Anything but 200/404 is "could not read"; unreadable operations are UNAVAILABLE                                                                                                              |
| `checkAnchorClaim` accepted the first of several consistent operations, ignored the record's `from`, compared assets by JSON text (K3)                                 | Weakness                        | Exactly one consistent operation (else `AMBIGUOUS`), `SOURCE` checked, `assetEquals`; two tests                                                                                              |
| The verifier did not flag unlisted files in anchor evidence (K4)                                                                                                       | Weakness                        | Flagged, as for the other evidence kinds                                                                                                                                                     |
| N1 ✓ with nothing to check; no undeclared-payment scan; payout count is one page; CLI token as argument; `policyForAnchor` unused by any running path (K1, K2, K5, K6) | Risks                           | Disclosed in `docs/limitations.md`                                                                                                                                                           |

Proof the fix bites (scratch copies of `evidence/anchor/anchor-20261219T090519Z` with checksums recomputed, so only the
ledger comparison can catch the change; historical evidence was not edited):

| Copy                                    | `evidence-verify.ts --anchor-dir` result                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------- |
| unchanged                               | exit 0, LIVE VERIFIED                                                                               |
| A1 `amount_in` 1.5 → 2                  | exit 1, `FAIL A1:payment declared 2 XLM; ledger shows 1.5000000`, MISMATCH                          |
| H1 `amount_in` 2 → 1.9999999 (1 stroop) | exit 1, FAIL payment, verdict-facts and anchor-claim, MISMATCH                                      |
| unchanged + one extra file              | exit 1, `FAIL checksums … 1 unlisted`, MISMATCH                                                     |
| whole tree, `--offline`                 | exit 3, 54 unavailable, 0 failed; the 27 PASS lines are saved-file checks only; "NOT verified live" |

In a real browser (vite preview, live testnet): the three saved runs each end "Live verified" under the stricter
checker; on H1 the claim "2 XLM to the anchor account" matches, while "1.9999999 XLM" and "2 XLM to the user account"
do not.
