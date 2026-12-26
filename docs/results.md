# Results (SP-VAL-1): raw numbers, not claims of generality

All live runs below happened on the **real public Stellar testnet** (Horizon 30.0.0, passphrase
`Test SDF Network ; September 2015`) between 2026-12-18T20:55Z and 21:40Z, from fresh Friendbot-funded accounts, with
a **controlled provider fixture** (not an official anchor). The outbound payment is a testnet XLM transfer that stands
in for a payout; it says nothing about bank or fiat delivery. Protocol, windows (grace G = 30 s, observation W = 90 s,
delayed-callback fault 12 s) and expected values were frozen in `docs/validation.md` and `docs/validation.lock` before
any counted run. Every number can be re-derived from `evidence/runs/*/run.json` and re-checked against the live ledger
with `pnpm evidence:verify` (99 checks for these runs; 124 in total including SP-ANCHOR-1, last run 2026-12-19: 0 failed,
0 unavailable).

In these records "callback" means the test provider's own internal status update. It is not a SEP-24 callback, which
goes from an anchor to a wallet.

## Live batches

| Run                                  | Role                                | Code commit  | n   | Missed flagged | Healthy false proposals | Invalid/ambiguous refused | Recoveries confirmed | Duplicate payouts | Time to flag (s)                                 |
| ------------------------------------ | ----------------------------------- | ------------ | --- | -------------- | ----------------------- | ------------------------- | -------------------- | ----------------- | ------------------------------------------------ |
| `spike-20261218T205524Z`             | exploratory gate, **not counted**   | `f14b277041` | 3   | 1 / 1          | 0 / 1                   | 1 / 1                     | 1                    | 0                 | 32.9                                             |
| `frozen-20261218T210034Z` (Batch F)  | development batch, counted          | `134fe08aff` | 10  | 4 / 4          | 0 / 4                   | 2 / 2                     | 4                    | 0                 | 31.2, 31.5, 31.8, 32.4 (median 31.5, worst 32.4) |
| `holdout-20261218T210933Z` (Batch H) | holdout, run once, untuned, counted | `9f1f6648b2` | 6   | 3 / 3          | 0 / 3                   | n/a (none in plan)        | 3                    | 0                 | 31.5, 31.8, 32.1 (median 31.8, worst 32.1)       |
| `crash-20261218T213449Z`             | live kill/resume, 3 kill points     | `c89db6ee90` | 3   | n/a            | n/a                     | n/a                       | 3                    | 0                 | n/a                                              |

Notes on reading the table:

- "Healthy" includes the delayed-callback case in Batch F (callback arrives at +12 s, inside G; no proposal was made).
- "Time to flag" is **dominated by the 30 s grace period by design** (a case can only be flagged once G has elapsed after
  the operation's ledger close, plus up to one ~5 s scan interval). It is not a performance claim.
- Baseline (the fixture's own retry/status path, sampled every ~5 s for 90 s under identical conditions): **0 of 8**
  missed payments (spike 1, Batch F 4, Batch H 3) left `pending_sender` on their own. The fixture's callback retries
  (+0/+2/+4 s) were exhausted before any recovery. This is the fixture's design (abandon after three attempts), so it
  measures our scenario, not any real provider.
- Operator steps are counted by definition (6 manual baseline steps vs 3 Shortpaid commands), **not timed**. No
  worker-savings claim.
- Batch F multi-operation case (F-X1): one transaction with two payment operations (0.5 and 0.75 XLM) under one memo;
  only the 0.5 XLM operation was matched and recovered, the other was never consumed.
- Adverse live cases in Batch F: wrong memo (`REVIEW / MEMO_MISMATCH`) and 1-stroop underpayment
  (`REVIEW / AMOUNT_MISMATCH`) were refused and never proposed.
- Batch H has no adverse live cases (they live in Batch F and in the offline suites). Its n is small (3 missed + 3
  healthy); it demonstrates repeatability on different amounts and identifiers, not a rate.

## Crash and restart on the real testnet

The real CLI ran as a child process that exited (code 137) at a chosen hook point inside a recovery. A new process
then ran `resume` against the same SQLite file. After each case: `resume` run again plus a repeated approval.

| Killed at                 | State after the kill | On-chain payouts before / after kill / after resume / after repeat | After resume    |
| ------------------------- | -------------------- | ------------------------------------------------------------------ | --------------- |
| `afterProviderClaim`      | AUTHORIZED           | 0 / 0 / 1 / 1                                                      | FINAL_CONFIRMED |
| `afterEnvelopeStored`     | SUBMISSION_PENDING   | 1 / 1 / 2 / 2                                                      | FINAL_CONFIRMED |
| `afterSubmitBeforeRecord` | SUBMISSION_PENDING   | 2 / 3 / 3 / 3                                                      | FINAL_CONFIRMED |

The payout account sent exactly 3 payments for 3 obligations. An immediate `resume` after the kill answered `BUSY`
(the dead process still held its 60 s fenced execution lease), and the repeated approval answered
`ALREADY_RECOVERED`. In the third case the transaction was already on the ledger when the process died; `resume`
found it by its stored hash instead of building a second one.

**Attempts that preceded this run, kept in `evidence/attempts/` (see its README):** the first crash attempt
failed because my harness did not wait for the lease (the product behaved correctly); the next two reported
`all_pass:false` because of a wrong assertion in the harness (comparing a sha256 of the envelope with a transaction
hash), and one of those repeated the mistake because my fix had not been applied. On-chain results of those attempts
were correct; their harness verdict was wrong, and they are not counted.

## Offline suites (no public network, enforced by a test guard)

`pnpm check`: format, lint, typecheck, build, and **186 tests** (2026-12-19 release; 133 when the batches above ran) in 11 files (core 11, store 20 including a 6-process
concurrent-approval race on a real SQLite file, stellar 12, provider 10, frozen matcher cases 41, runner fault
injection 32 (one regression test added by the 2026-12-19 audit), anchor adapter 25, payment-verification checks 27 (exact stroops, one matching operation; release review), operator API 5, frozen-file lock 2, network guard 1). The 40 frozen matcher cases L01–L35 (with variants)
are guarded by `docs/validation.lock` and were not edited after freezing.

## R15 mutation check (disposable edits, reverted)

`node --disable-warning=ExperimentalWarning scripts/mutation-test.ts` breaks one guard at a time and requires the suite to
go red, then restores the file and checks the tree is clean and the suite green (`evidence/mutation/results.json`).

| Mutant                                                      | Caught by                                                                         |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------- |
| one recovery per operation (UNIQUE) removed                 | `schema constraints refuses a second recovery row for the same ledger operation…` |
| one accepted intent per operation (index)                   | 2 store tests                                                                     |
| one live recovery per sender account                        | 2 tests (`SENDER_BUSY`)                                                           |
| asset issuer guard                                          | frozen L11, L27                                                                   |
| exact-amount guard (`!==` → `<`)                            | frozen L10, L23                                                                   |
| compare-and-set approval (pre-check and conditional UPDATE) | 5 tests (lifecycle, operator API, authorize once, stale approval)                 |
| grace period                                                | frozen L03, L03b + 3 runner tests                                                 |

**First run: 2 of 7 mutants survived.** (1) The per-operation UNIQUE had no test of its own because an earlier unique
index masked it: I added a direct database-level test. (2) Removing only the `state='PROPOSED'` predicate of the
approval `UPDATE` is an _equivalent mutant_ (an identical pre-check runs inside the same `BEGIN IMMEDIATE`
transaction), so I strengthened the mutant to remove both guards, which the suite catches. After that: 7/7 caught.

## Defects found by live runs and fixed

1. **Replica lag mis-read as a reset (found in Batch F).** A load-balanced Horizon once answered with `latest ledger`
   6320830 after we had seen 6320831; the runner correctly failed closed (`EVIDENCE_NOT_FRESH`), which refused the
   first approval of F-X1 (that case's recovery was authorized by the next attempt, so its replay-refusal rows in
   Batch F are not a clean "second approval"). Fix: tolerate a 1–3 ledger lag, keep a high-water mark so a lagging
   replica cannot ratchet the reference down (my first version of the fix did ratchet; the new test caught it), still
   refuse larger regressions. Covered by a test. Batch H ran on the fixed code (no such event).
2. **Mislabelled replay denial.** A second approval of an already-recovered obligation was reported as
   `CONCURRENT_APPROVAL`; it now reports `ALREADY_RECOVERED`. Batch F evidence still shows the old label; Batch H and
   the crash run show the new one.
3. **Evidence metadata**: `started_utc` in the three first runs contains the run id (script bug, fixed for later runs;
   files are checksummed so they were not edited; the manifest derives the start time from the id).

## Independent provider (SP-ANCHOR-1, 2026-12-19)

Read-only reconciliation against SDF's public testnet reference anchor, protocol pre-registered: 8 / 8 cases as
expected (3 healthy left alone, 4 provider records that did not reflect on-ledger funds refused for review, 1 waiting,
0 proposals). Details, hashes and the measured 31–40 s anchor latency (longer than the 30 s grace):
[`docs/anchor-results.md`](anchor-results.md). Two earlier attempts aborted before any payment and are recorded in
`evidence/attempts/`.

## Defect found by the 2026-12-19 audit and fixed

4. **Stranded recovery.** Provider outages at claim time and sequence-read failures counted against the submit budget;
   after five, a never-submitted envelope went to REVIEW (no payout risk, but stuck). Now only submissions count.
   Regression test added; see `docs/audit.md`.

## What these results do not show

Prevalence of the failure in real providers; production security; fiat or bank delivery; behaviour of the official
Anchor Platform; any operator time saving; any customer adoption (no external feedback was collected). Expected values
were authored by the same agent that wrote the implementation (self-review).
