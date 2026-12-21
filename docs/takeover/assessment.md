# Takeover assessment (2026-12-21)

Baseline: `6abc491` (`main`, production). Work branch: `claude/busy-hamilton-2f955g`. `main` is unchanged; merging
deploys production and needs the owner.

## What Shortpaid is, precisely

Shortpaid detects a payment that reached a provider's Stellar account but that the provider's own record still shows
as unpaid (a missed callback or webhook). It proves the payment from the public ledger, refuses whenever the evidence
is incomplete, stale, ambiguous or contradictory, and lets one authorized operator run exactly one recovery. It issues
a report and a receipt that a third party can check without trusting Shortpaid.

It is not a payment processor, a custodian, an anchor or a reconciliation ledger for general bookkeeping. The only
provider it can act on is the controlled fixture in this repository. Every payout is a testnet XLM transfer standing in
for a provider payout.

## Architecture (source-linked)

| Layer                  | Responsibility                                                                                                                   | Source                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Decision core          | Pure, deterministic classification: memo identity, exact stroops, windows, ambiguity, provider states, evidence digest           | `packages/core/src/match.ts`, `memo.ts`, `amount.ts`, `types.ts`                                                      |
| Detection policy       | Grace window per provider with calibration, bound by digest into every finding; recovery eligibility                             | `packages/core/src/policy.ts`                                                                                         |
| Recovery state machine | Allowed transitions, enforced again by a database trigger                                                                        | `packages/core/src/state.ts`, `packages/store/src/schema.ts`                                                          |
| Store                  | SQLite: append-only audit, immutability triggers, unique indexes (one recovery per operation, one live per sender), fenced lease | `packages/store/src/store.ts`, `schema.ts`                                                                            |
| Ledger access          | Horizon client, paging, envelope build and inspection                                                                            | `packages/stellar/src/*.ts` (`payout.ts` `inspectEnvelope`)                                                           |
| Provider boundary      | `ObservationPort` (list, get) and `ResolutionPort` (claim, complete); `canResolve()`                                             | `packages/provider/src/port.ts`                                                                                       |
| Providers              | Controlled fixture (HTTP, signs acknowledgements); SEP-24 observation; JSON/CSV import                                           | `packages/provider/src/server.ts`, `client.ts`, `imported.ts`; `packages/anchor/src/port.ts`, `sep24.ts`, `client.ts` |
| Runner                 | Scan, evaluate, propose, approve, execute, resume, review closure, report, receipt, health; Observe/Review/Resolve               | `apps/runner/src/reconciler.ts`, `config.ts`, `cli.ts`, `server.ts` (loopback operator API)                           |
| Reports and receipts   | `shortpaid.exception-report/1`, `shortpaid.resolution-receipt/1`, domain-separated ed25519 statements                            | `packages/receipts/src/*.ts`                                                                                          |
| Independent verifiers  | No product imports: run evidence, receipts                                                                                       | `scripts/evidence-verify.ts`, `scripts/receipt-verify.ts`                                                             |
| Public site            | Read-only replay and live Horizon re-reads in the visitor's browser                                                              | `apps/web/src/**`                                                                                                     |

## Strengths found at the baseline

- A frozen, pre-registered validation protocol with counted live batches and a holdout (`docs/validation.md`,
  `docs/validation.lock`).
- Exact integer amounts throughout. Deterministic idempotency key and payout memo.
- Defence in depth for "never two payouts": the state machine, a database trigger, unique indexes, a fenced lease, and
  "never build a replacement envelope".
- Independent verifiers and a read-only public site that says "unavailable" rather than inventing a pass.

## Weaknesses found and their status

See `docs/takeover/defects.md` (H1–H10). In short: coverage, freshness, acknowledgement persistence, revalidation and
database-loss duplicates were real defects and are fixed with guards. Verifier completeness is fixed. Privacy is partly
addressed (`docs/takeover/privacy.md`). Multi-tenancy is out of scope and is not claimed.

## Comparison with the reference projects (quality references only; not cloned or modified)

| Practice                              | Sub Rosa / Clearing (as described on their repository pages)   | Shortpaid after this round                                                         |
| ------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Claim status per item                 | Per-row status labels, "What is not done", explicit non-claims | Evidence matrix with status classes (`evidence-matrix.md`); `docs/limitations.md`  |
| Offline-checkable proof bundle        | Clearing `verify-bundle --online`; Sub Rosa canonical receipts | `receipt-verify.ts` with claim classes; signed receipts; tamper tests              |
| On-chain authority                    | Both use Soroban as the authority for their core property      | Decision recorded in ADR-0004: no contract today (no property it would strengthen) |
| Reference implementation / benchmarks | Clearing: reference crate and a synthetic benchmark            | Frozen previous matcher as a differential reference; measured benchmarks           |

## Guarantee statement

Shortpaid provides **at most one payout per obligation** under these conditions: the payout account is used only by
Shortpaid, the deterministic payout memo is not reused, and the payout account's history on Horizon is readable to its
end when an envelope is built. When the history cannot be read, nothing is sent. It does **not** provide exactly-once
completion at the provider: provider acknowledgement depends on the provider's cooperation and is retried, recorded
and reported as pending until it arrives.
