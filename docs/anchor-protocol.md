# SP-ANCHOR-1: independent-provider reconciliation protocol (pre-registered)

Written and committed **before** the first counted run. Results are reported in `docs/anchor-results.md`; this file
is not edited after the run except to append clearly dated notes.

## What is being tested

Shortpaid's read-only reconciliation against a provider it does **not** control: the Stellar Development
Foundation's public reference anchor on testnet, `testanchor.stellar.org` (SEP-1 / SEP-10 / SEP-24). Its transaction
records are produced by SDF's software, not by us. We only (a) authenticate with SEP-10 using a throwaway testnet key,
(b) open SEP-24 withdrawals through the anchor's own interactive page (filled headlessly with synthetic test data),
(c) pay the anchor on testnet the way a user would, in bounded amounts, and (d) read the anchor's records and the
ledger. Shortpaid takes **no recovery action** against the anchor. Recovery execution remains limited to our own
labelled fixture (SP-VAL-1).

## Fixed parameters

- Network: Stellar testnet only. Asset: native XLM. Amount per withdrawal: 2 XLM. Total spend cap: 20 XLM.
- Matcher: the unchanged frozen `evaluate()` (policy-1, grace 30 s). Adapter: `packages/anchor`.
- Final reading: at least 60 s after the last payment of the batch; one anchor read + one ledger read per case.
- Status mapping (`packages/anchor/src/sep24.ts`): only `pending_user_transfer_start` means "anchor has not seen the
  payment"; unknown statuses are refused (INCONCLUSIVE).

## Cases and expected Shortpaid verdicts (final reading)

| Case  | What the user does on the ledger                            | Expected Shortpaid verdict                  | Expected action       |
| ----- | ----------------------------------------------------------- | ------------------------------------------- | --------------------- |
| H1–H3 | Pays the exact amount, correct memo                         | ALREADY_PROCESSED if the anchor recorded it | none (untouched)      |
| W1–W2 | Pays the exact amount to the anchor account, **wrong memo** | REVIEW / MEMO_MISMATCH                      | refused (no proposal) |
| A1    | Correct memo, **wrong amount** (1.5 XLM)                    | REVIEW / AMOUNT_MISMATCH                    | refused               |
| D1    | Correct memo, exact amount, **paid twice**                  | REVIEW / AMBIGUOUS_ONE_TO_MANY              | refused               |
| N1    | Does not pay                                                | WAITING                                     | none                  |

For every H case, if the anchor names a `stellar_transaction_id`, the adapter cross-check must report CONSISTENT.

If any H case ends with the anchor still in `pending_user_transfer_start` after the final reading while the exact
payment is on the ledger, Shortpaid must report MATCHED with a proposal flag: that would be a genuine missed record at
an independent provider. We do **not** predict that this happens; we cannot cause it.

The anchor's own behaviour for W, A, D and N is **observed, not predicted**, and reported as found.

## What counts as a failure

Any Shortpaid verdict different from the table; any proposal flag outside the "missed" condition above; any CONSISTENT
cross-check failing for an anchor-claimed hash; any token, secret or interactive URL written to Git or evidence.

## What this cannot show

No production anchor, no real users, no fiat. One anchor implementation (SDF reference). A small sample. A genuine
anchor-side missed record cannot be induced, so the "missed" path against this provider is shown only if it happens.

## Pre-run amendment (2026-12-19, before any counted run)

All withdrawals at this anchor share one anchor account, so the frozen stray-payment rule (validation.md §3) treats a
wrong-memo payment as an unattributed candidate for **every** open withdrawal of the same amount whose window it falls
in. Two consequences, fixed before running: (1) all cases are judged in one `evaluate()` call, exactly as the
reconciler judges all open intents; (2) N1 is opened **after** the batch's payments, so earlier payments fall outside
its window and the expected verdict stays WAITING. W1 and W2 are each expected to list both wrong-memo payments as
unattributed candidates (REVIEW / MEMO_MISMATCH): Shortpaid cannot tell which withdrawal they were meant for, which is
the correct refusal.
