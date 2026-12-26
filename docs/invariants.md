# Financial invariants

This document lists what Shortpaid guarantees about money, what each guarantee depends on, and which test or
mutant shows it holds. The executable form is `tests/invariants.test.ts`.

## The invariants

Each one is checked after every step of a random schedule (see "Executable model" below).

| #   | Invariant                                                                                                                                                    | Kind                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| I1  | **At most one Shortpaid payout per customer payment**, counted on the ledger, across every restart, crash, restored database and second deployment           | Safety; Shortpaid with Stellar        |
| I2  | **Nothing is paid unless the customer's payment is on the ledger and the provider did not record it**                                                        | Safety; Shortpaid                     |
| I3  | **A payout equals an operator's approval exactly**: amount, destination, asset and memo                                                                      | Safety; Shortpaid                     |
| I4  | **A deployment that sent a payout never records the case as revoked or unsent**                                                                              | Safety; Shortpaid                     |
| I5  | **FINAL_CONFIRMED means the stored envelope is on the ledger**, and exactly once                                                                             | Safety; Shortpaid with Stellar        |
| I6  | **Recovery states move only along the transition table** (`packages/core/src/state.ts`); the database rejects any other change                               | Safety; Shortpaid                     |
| I7  | **The approved payout and the signed envelope never change once written**                                                                                    | Safety; Shortpaid                     |
| I8  | **A receipt says RESOLVED only for a confirmed payout that the provider acknowledged**                                                                       | Truthfulness; Shortpaid with provider |
| I9  | **Every payout from the payout account belongs to an approved obligation** (no stray payouts)                                                                | Safety; Shortpaid                     |
| L1  | **Nothing stays silently in flight.** Once faults stop, every case holding a signed envelope ends in FINAL_CONFIRMED, or in REVIEW where an operator sees it | Liveness; Shortpaid with Stellar      |

The obligation is fixed by the inbound ledger operation: `obligationKey = sha256(canon({v, network, operationId}))`.
The payout memo is `sp:` followed by its first 16 hex characters. A provider that re-issues the same payment under a
new intent id therefore cannot create a second obligation.

## What each guarantee depends on

Shortpaid enforces some of these alone. Others hold only if the provider or the Stellar network behaves as stated.
They are kept apart so that a correct signature or a passing test is never read as proof of something outside
Shortpaid's control.

**Enforced by Shortpaid alone**

- One recovery per ledger operation and per intent (database `UNIQUE` constraints).
- Compare-and-set approval and claim, with fencing tokens on every state change.
- An immutable approval and an immutable signed envelope (database triggers).
- A state trigger generated from `RECOVERY_TRANSITIONS`.
- Approval windows and renewal only before anything was signed (database-enforced).
- Exact amount and asset checks.
- Revalidation of evidence before the claim.
- A re-read of the payout history before the claim, at renewal, and before the first submission.
- **No payout to a customer who already has the money.** Before a proposal, before the provider claim, at renewal and
  again before the first submission, the customer's own account is read from their payment onwards. A successful credit
  of the same asset and exact amount, from any account, stops the case: no proposal is recorded, or the case goes to
  REVIEW with nothing sent. The operator sees the earlier transaction and the reason. A history that cannot be read to
  the end also stops it. The one credit that does not count is Shortpaid's own payout for a different customer payment,
  recognised by its memo. What this check cannot see is listed in `docs/limitations.md`.
- REVIEW on any ambiguity.
- **Execution ownership (release D2).** The execution lease is renewed by a heartbeat while a worker is alive, and
  re-proved (compare-and-set on fence and holder) before the provider claim, before signing and before every
  submission. A worker that stops renewing loses the lease; the next claim bumps the fence and every later write of
  the stale worker is refused. A request already in flight when ownership is lost cannot be recalled; it is bounded:
  claims are idempotent per key, and a submission is always the single stored envelope.
- **Deployment epochs (release E).** `shortpaid restore` starts a new, append-only deployment epoch. An approval
  inherited from an earlier epoch never starts a payout: execution moves it to REVIEW. Only an explicit takeover
  (renewal with `--original-stopped`, on re-checked evidence) authorizes it again, and only if no provider claim was
  taken before the backup; the takeover claims under a fresh key. An envelope signed before the backup is only
  reconciled, never re-signed. A claim taken before the backup can only be closed and released (D1), with the
  operator confirming the original is stopped.
- **Claim release (release D1).** Only by an operator, only for a case closed without payout, only on complete ledger
  evidence that no payout for the obligation exists and no stored envelope can still apply; never automatic.

**Dependent on the provider**

- **The provider claim.** It is a compare-and-set on the provider's record, keyed by a per-approval claim key. It
  excludes a second deployment only if the provider enforces it.
- **The acknowledgement.** Its signature proves who signed, not that the statement is true. A completion is
  recorded only for a valid statement, or for an unsigned one when the provider declares no signing capability.
- **Restored copies, with claim enforcement (release E).** Inherited approvals are refused, and a takeover claims
  under a new key, so a provider that enforces its compare-and-set lets at most one of the original and the restored
  copy hold the claim, even if the operator wrongly confirmed that the original was stopped.
- **Without claim enforcement,** only the ledger guards stand between two deployments and a second payout. Those
  guards cannot close the window between a deployment's last ledger read and its submission. This is a known risk
  (`docs/limitations.md`), and an operating rule covers it: never run two deployments, or a restored copy alongside
  the original.
- **Raw file copies.** A database copied outside `shortpaid restore` carries no new epoch and cannot be told apart
  from the original. Shortpaid cannot detect it; the operating rule above is the only control.

**Dependent on Stellar and Horizon**

- **Finality** of a ledger-applied transaction.
- **Sequence numbers and envelope time bounds.** An envelope that has expired can no longer apply, which is what
  allows a REVIEW case to be closed as "not paid".
- **Complete account history.** Any conclusion drawn from absence, such as "no earlier payout" or "only one payment
  for this memo", is accepted only from a history that starts at the account's `create_account` record. A server
  that pruned history produces `INCONCLUSIVE / LEDGER_HISTORY_BOUNDARY` or "unknown", never a pass (R13).

## Executable model

`tests/invariants.test.ts` runs seeded random schedules, 40 by default (`INVARIANT_SEEDS` changes the number), of
22 steps each against the real runner, SQLite and fixture provider, with a fake Horizon. Each world draws 1 to 3
cases at random. A case may be paid or not, dropped or not, or underpaid. In a third of the worlds, the provider
accepts every claim and never records completion.

The schedule steps are:

- operator actions: scan, propose, approve, execute, renew, retry acknowledgement, resume
- a crash at any of the five crash points, followed by a restart
- a lost submission response, a submission timeout, a rejected submission, Horizon 503s
- clock jumps past the approval and envelope windows
- a temporary provider outage
- the customer paying again
- a database backup, then the database lost and replaced by that backup
- a second deployment with its own database, acting on its own or racing the first (races run only against a
  provider that enforces claims; see the residual risk above)

After every step, all invariants are checked. After the schedule, the faults stop and L1 is checked. A final test
asserts that the schedules actually reached payouts, crashes, refusals, restores, races and claim-blind providers,
so the model cannot pass by doing nothing.

### What the model catches on its own

These are focused mutation runs: `node scripts/mutation-test.ts --tests tests/invariants.test.ts --only …`. They are
not written to `evidence/mutation/results.json`.

| Mutant | Guard removed                                                                 | Model alone                        |
| ------ | ----------------------------------------------------------------------------- | ---------------------------------- |
| M37    | Payout memo from the inbound operation (memo from the provider id instead)    | **Caught** (25 failing)            |
| M47    | Both payout-history guards (before the claim and before the first submission) | **Caught** (seeds 7 and 23: I1)    |
| M14    | The guard before the claim only                                               | Survives: the second guard holds   |
| M39    | The guard before the first submission only                                    | Survives: the first guard holds    |
| others | M1, M3, M5, M6, M11, M12, M13, M15, M35, M41, M45, each on its own            | Survive: another layer holds I1–I9 |

The check that the customer was already paid is not part of the random model, because the model's provider never pays
from another account. `tests/already-paid.test.ts` tests it directly, and mutants M66 to M71 each remove one part of it.

A single guard surviving here is expected. The layers are redundant on purpose, and each layer has its own
targeted test that the full mutation run requires to fail (`evidence/mutation/results.json`). The model shows the
system-level property instead: with the ledger layer removed entirely and a provider that does not enforce claims,
a second payout appears, and I1 reports it.

## Not claimed

- That a customer is paid at most once by everyone. Shortpaid controls its own payouts only.
- That the provider's records are true. Shortpaid reports disagreements; it does not settle them.
- That a testnet payout is a fiat payout.
- That automated tests or this review amount to an independent professional audit.
