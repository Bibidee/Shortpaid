# Validation protocol — frozen before implementation results

**Protocol id:** `SP-VAL-1` · **Frozen:** 2026-12-18 (UTC), before any matcher, store, provider or runner code existed in this repository.
**Scope of claims:** finite-sample, controlled-fixture, Stellar **testnet** only. Nothing here measures production accuracy, prevalence, adoption or security.

Expectations in this file and in `tests/fixtures/cases.ts` are frozen. `tests/frozen.test.ts` checks the SHA-256 of `cases.ts` against `docs/validation.lock`; any edit must add a dated, justified entry to the **Change log** at the bottom and refresh the lock. Results are recorded in `docs/results.md` (never here), so the protocol cannot be silently rewritten to fit results.

## 1. Hypotheses

- **H1** For an independently observed eligible payment whose provider callback was suppressed, Shortpaid flags it with correct chain evidence after the grace window, where the provider fixture's own retry/status workflow does not recover it inside the observation window.
- **H2** Duplicate, replayed, concurrent, crashed and ambiguous submissions never produce a second confirmed testnet payout in the evaluated runs.
- **H3** A stranger can verify at least one real case without credentials.
- **H4** (market) Operators experience this workflow and would value it. **Technical results cannot establish H4; it stays unconfirmed.**

## 2. Frozen parameters

| Parameter                         | Value                                                                                                                                                   | Basis                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Network                           | Stellar testnet, passphrase `Test SDF Network ; September 2015`, Horizon `https://horizon-testnet.stellar.org`                                          | observed from `GET /` on 2026-12-18                                                  |
| Asset in live runs                | native XLM only (issued-asset cases are local fixtures only)                                                                                            | avoids issuer setup                                                                  |
| Amount bounds (live)              | each payment 0.5–10 XLM; whole run budget under 100 XLM; accounts funded only by Friendbot                                                              | testnet, no value                                                                    |
| Provider fixture retry schedule   | observer poll every 2 s; callback attempts at +0 s, +2 s, +4 s after the observer first sees the operation; then abandoned (mirrors "retry exhaustion") | fixture configuration, recorded in the run manifest                                  |
| Ledger close                      | ≈5 s observed                                                                                                                                           | Horizon                                                                              |
| **Grace window G**                | **30 s** measured from the operation's ledger close time; elapsed ⇔ `now − closed_at ≥ G` (inclusive)                                                   | > retry horizon (4 s) + two ledger closes + poll interval; frozen before comparisons |
| **Baseline observation window W** | **90 s** (3 × G) after ledger close; provider status polled every 5 s                                                                                   | frozen                                                                               |
| Delayed-callback case             | callback delivery delayed by 12 s (< G)                                                                                                                 | frozen                                                                               |
| Policy version                    | `policy-1`                                                                                                                                              |                                                                                      |

## 3. Decision precedence (specification of the matcher)

Evaluated in this order per intent; the first rule that fires decides:

1. Ledger status `timeout` → `INCONCLUSIVE/LEDGER_UNAVAILABLE`; `cursor_reset` → `INCONCLUSIVE/LEDGER_CURSOR_INCONSISTENT`. Never a proposal. `operation_ids` lists the memo-identity candidates already known.
2. Intent memo type `none` or `return` → `REVIEW/INTENT_MEMO_REQUIRED`.
3. Candidates = successful-or-failed operations whose canonical memo identity equals the intent's. Failed-transaction operations are never receipts.
4. No successful candidate → `WAITING` (a failed-only candidate is also `WAITING`). Exception: if no memo candidate exists but a successful operation to the same destination, asset and amount with another memo lies inside the intent window and no other intent claims it → `REVIEW/MEMO_MISMATCH`.
5. Satisfying operations S(i) = candidates equal on network, destination, asset (type, code, issuer), exact stroop amount, memo identity, type `payment`, non-muxed, inside `[created_at, expiry_at]`. Duplicate listings of the same `operation_id` count once.
6. If S(i) is empty, `REVIEW` with the first failing reason in this order: `NETWORK_MISMATCH`, `UNSUPPORTED_OPERATION`, `UNSUPPORTED_MUXED`, `DESTINATION_MISMATCH`, `ASSET_MISMATCH`, `AMOUNT_MISMATCH`, `OUTSIDE_WINDOW`.
7. `|S(i)| > 1` → `REVIEW/AMBIGUOUS_ONE_TO_MANY`. If the single satisfying operation also satisfies another intent → both `REVIEW/AMBIGUOUS_MANY_TO_ONE`. Two operations of one transaction mapped to two distinct intents are **not** ambiguous (distinct `operation_id`).
8. Provider record missing → `INCONCLUSIVE/PROVIDER_UNAVAILABLE`; unknown state string → `INCONCLUSIVE/PROVIDER_STATE_UNKNOWN`; `expired`/`error` → `REVIEW/PROVIDER_STATE_NOT_RECOVERABLE`; `pending_receiver`, `pending_external`, `completed`, `refunded` → `ALREADY_PROCESSED` (never a proposal).
9. `pending_sender` with a single matched operation → `MATCHED`; `proposal = true` only when the grace window has elapsed, else `hold = WITHIN_GRACE`.

Canonical memo identity: `text` compared byte-exact (no trim, no case folding); `id` as an unsigned 64-bit decimal with leading zeros removed; `hash` as the 32 raw bytes, accepted as hex (any case) or base64 and normalised to lower-case hex. This is the only documented transformation.

## 4. Matcher acceptance cases (frozen)

`tests/fixtures/cases.ts` holds 40 deterministic cases `L01`–`L35` (with `a/b/c` variants) with independently authored expected `classification`, `reason`, `proposal`, `hold` and `operation_ids`. Groups: healthy, missed, delayed, adverse, canonical, ambiguity, inconclusive. Target: **40/40 exact**.

## 5. Runtime acceptance rows (frozen)

| Id  | Row                                                                                                   | Pass condition                                                                                          | Evidence kind                  |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------ |
| R01 | Healthy payment, normal callback (live, ≥3 distinct)                                                  | classified `ALREADY_PROCESSED`; **0** proposals                                                         | live testnet                   |
| R02 | Deliberately omitted callback (live, ≥3 distinct)                                                     | flagged after G with the correct unique operation; proposal carries chain evidence                      | live testnet                   |
| R03 | Delayed callback (live)                                                                               | no proposal while pending inside G; after delivery `ALREADY_PROCESSED`                                  | live testnet                   |
| R04 | Restart during scan with paginated reads                                                              | checkpoint restored; no missed or duplicated operation                                                  | real SQLite + fake Horizon     |
| R05 | Repeated callback and repeated scan                                                                   | exactly one accepted match; no extra outbound                                                           | real SQLite                    |
| R06 | Two concurrent approvals (separate OS processes)                                                      | exactly one dispatch; the loser audited as denied                                                       | real SQLite                    |
| R07 | Crash before submit; crash after submit before DB update; lost submit response                        | resume the persisted envelope or look up the stored hash; ≤ 1 confirmed payout; never a second envelope | real SQLite + live testnet     |
| R08 | Wrong destination / amount / issuer / memo type / memo value / network                                | refused at match time **and** at approval time against a mutated record                                 | unit + SQLite                  |
| R09 | Several payment operations in one Stellar transaction                                                 | distinct operation identity; no double consumption                                                      | local fixture + live           |
| R10 | Provider state changed or version bumped after proposal                                               | approval revoked / re-evaluated                                                                         | real SQLite + fixture provider |
| R11 | Wrong operator token / malicious request / oversized or malformed body                                | rejected before any action; no secret in response or log                                                | HTTP integration               |
| R12 | Horizon timeout, reset, inconsistent cursor                                                           | `INCONCLUSIVE`; bounded retries; checkpoint preserved                                                   | fake Horizon                   |
| R13 | Memo identity-preserving reformatting                                                                 | same outcome (L25a/b)                                                                                   | unit                           |
| R14 | Meaningful amount / issuer change                                                                     | refusal (L26/L27)                                                                                       | unit                           |
| R15 | Disposable-branch mutation of one guard (remove uniqueness; remove issuer guard; remove amount guard) | a specific named test fails; mutation reverted; suite rerun green                                       | mutation script                |
| R16 | Provider processes the intent between approval and dispatch                                           | dispatch refused by atomic exclusion in the provider fixture                                            | fixture + SQLite               |
| R17 | Unknown outcome at the expiry of the validity window                                                  | stops for operator resolution; no new envelope                                                          | real SQLite                    |
| R18 | Public bundle contains no key material or mutation route                                              | static scan passes                                                                                      | build artefact                 |
| R19 | Independent verifier agrees with saved evidence                                                       | `evidence:verify` passes with fresh Horizon reads, or reports historical/unavailable                    | live testnet                   |

## 6. Live batches (frozen composition)

- **Batch F (frozen, may be inspected for defects):** healthy ×3 (1.0, 2.5, 4.0 XLM); omitted-callback ×3 (1.5, 3.0, 2.0 XLM); delayed ×1 (1.25 XLM); two-operation single transaction ×1 (0.5 XLM expected + 0.75 XLM extra operation, **one** intent with its callback omitted; see Change log 2026-12-18 #2); adverse ×2 (wrong memo; wrong amount) expected refusal. Each missed case that is `MATCHED` is approved once and paid out (testnet proxy), then replayed.
- **Batch H (holdout, run once after the code freeze, not tuned on):** different order (missed first), different identifiers and amounts: omitted ×3 (6.1234567, 0.5, 2.7182818 XLM), healthy ×3 (0.75, 3.3333333, 5.0 XLM).
- Exploratory runs are labelled `exploratory` in the evidence index and are **excluded** from the metrics.

## 7. Metrics and targets (finite sample, no prevalence claim)

Detection TP / eligible-missed · healthy false proposals FP / healthy controls · refused-or-review count / invalid-or-ambiguous count · median and worst time to flag (seconds from ledger close to proposal creation) · confirmed outbound operations per approved obligation · recovery success / attempted eligible recoveries · unresolved count · distinct testnet transaction ids · Horizon requests · operator steps.

Targets: **100 %** detection of controlled eligible cases; **0** false proposals on healthy controls; **0** duplicate payouts; **all** invalid/ambiguous refused; recovery at most once under concurrency/crash tests. Report n, raw failures, dates, exclusions, windows and incomplete paths.

## 8. Baseline

Same fixture, network, window and account scope, no interference beyond the specified interruption: the provider fixture's normal behaviour (observer, three callback attempts, status endpoint) plus the **manual** workflow an operator would follow: (M1) query provider status; (M2) open the receiving account's payments on Horizon; (M3) find the payment by memo; (M4) compare destination, asset, amount and memo; (M5) decide whether it was handled; (M6) call the provider recovery endpoint once without a second payout. Developer timing of M1–M6 is recorded once and labelled "developer timing, single task, not representative worker savings". The comparison is **against an authored fault in a controlled fixture** and does not show how often real providers fail.

## 9. Evidence independence

Ledger facts are queried directly from Horizon. The final verifier (`scripts/evidence-verify.ts`) parses raw Horizon JSON with its own code, does not import the matcher, and compares transaction/operation attributes; shared dependencies (Horizon as a data source, Node `fetch`, SHA-256) are disclosed. Saved raw data is a snapshot; hashes prove bytes unchanged, not that off-chain facts are true.

## Change log

| Date (UTC) | Change                                                                                                                                                                                                                                                                                                                                                                                    | Justification                                                                                                                                                                                                                                                                                                                                             | Reviewer                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 2026-12-18 | `SP-VAL-1` frozen                                                                                                                                                                                                                                                                                                                                                                         | initial freeze before implementation                                                                                                                                                                                                                                                                                                                      | self (agent); human review pending |
| 2026-12-18 | Batch F row "two-operation single transaction (0.5 + 0.75 XLM, two intents)" re-specified as "one transaction, two payment operations to the receiving account under one memo: operation 1 equals the intent's amount (0.5 XLM), operation 2 is an extra 0.75 XLM; callback omitted; expected: MATCHED to operation 1 only, one recovery of exactly 0.5 XLM, operation 2 never consumed". | A Stellar transaction carries exactly one memo and the fixture issues a unique memo per intent, so two intents cannot share one transaction; the original row was not realizable on the live network. The two-intent shape stays covered by local fixture L23 and `tests/runner.test.ts` (R09). Made **before** any frozen-batch run; no result was seen. | self (agent); human review pending |
