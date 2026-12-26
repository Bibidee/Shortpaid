# Operations

How to run, check, back up, restore, roll back and investigate a Shortpaid runner. Everything here is testnet-only.
The runner is a private process: its operator API listens on 127.0.0.1 only and needs the operator token.

## Never expose resolution

**A runner in `resolve` mode holds a payout key.** Never publish its operator API, never put it behind a public
proxy, and never run it on shared hosting. The public site's `/live` page is not an exception: each run makes new
Testnet keys in memory, accepts no address or amount from the visitor, and throws the keys away at the end. Use `observe` or `review` wherever a key is not needed: the configuration refuses a payout key
outside `resolve`, and for every provider except the controlled fixture.

## Starting

```sh
pnpm shortpaid init --provider fixture|sep24|import   # template .env.local, mode 600
pnpm shortpaid doctor                                 # read-only checks; exit 1 on any FAIL
pnpm shortpaid migrate                                # create or upgrade the schema
pnpm shortpaid serve                                  # loopback operator API and workspace
```

## Health and readiness

| Probe                   | Auth  | Answers                                                                                               |
| ----------------------- | ----- | ----------------------------------------------------------------------------------------------------- |
| `GET /readyz`           | none  | `{ready}` only. 200 when the database is usable at this code's schema version, otherwise 503          |
| `GET /api/health`       | token | Mode, provider (scope, capabilities, last refresh), ledger coverage, history origin, policy, outcomes |
| `pnpm shortpaid health` | local | Same as `/api/health`                                                                                 |

Watch these indicators in `health`:

- `ledger.coverage.complete` is false: findings are INCONCLUSIVE until a scan reaches the latest ledger. Scans
  resume from the checkpoint, so run `scan` again.
- `ledger.historyOrigin.kind` is `boundary`: Horizon has pruned older history. Intents created before that time
  cannot be matched; use an archive Horizon or treat them by hand.
- `outcomes.unresolved` stays above 0: an envelope may be on the network. Run `resume`. Never build a new payout.
- `outcomes.review` is above 0: cases wait for an operator (see "Incidents").
- `outcomes.acknowledgementDeadLetter` is above 0: the provider refused or contradicted the acknowledgement 12
  times, or answered with a conflict. Fix it at the provider, then run `ack-retry <id>`.
- `policy.supportsRecovery` is false: this provider's findings are escalations only.

The runner writes its audit log to the database (`audit_events`, append-only). It does not write secrets to stdout,
stderr or the database. Tests check this for the payout key and the operator API.

## Backup

```sh
pnpm shortpaid backup var/backups/shortpaid-$(date -u +%Y%m%dT%H%M%SZ).sqlite
```

A backup is a consistent copy taken while the runner runs (`VACUUM INTO`). It must pass an integrity check. A
manifest is written beside it (`<file>.json`: schema version, size, sha256). A backup never overwrites a file. The
database and its backups are created readable by their owner only.

Take a backup before every upgrade, and keep it with the release it came from.

## Restore

**Stop every process that uses the database first.** A restored copy running beside the original shares the
original's approvals and provider claim keys, so the provider cannot tell the two apart. The pre-submission ledger
re-read narrows that window, but cannot close it (`docs/limitations.md`). Never start a
restored copy while the original might still run, on this machine or any other.

```sh
pnpm shortpaid restore <backup.sqlite> --original-stopped
```

The restore refuses in these cases:

- without `--original-stopped`
- while a `-wal` or `-shm` file shows that the database is still open
- when the backup does not match its manifest
- when the backup fails its integrity check

The replaced database is renamed, not deleted, and the restore is written to the audit log.

**Deployment epochs (release finding E).** Every restore starts a new deployment epoch (`/healthz` →
`deployment.epoch`, `deployment.inheritedOpen`). What the restored copy inherited cannot start a payout by itself:

- An approval made before the backup, with nothing signed, goes to REVIEW (`INHERITED_FROM_BACKUP`) when it is
  executed. To take it over, renew it with `--original-stopped`; the renewal re-reads the ledger and the provider and
  claims under a fresh key. If the original deployment is in fact still running and claimed first, the provider
  refuses the takeover.
- A provider claim taken before the backup cannot be taken over (`INHERITED_CLAIM`). Close the case
  (`close-review`), then `release-claim … --original-stopped` hands the obligation back to the provider.
- An envelope signed before the backup is only reconciled: the restored copy re-sends that same envelope and never
  signs another.

A database copied by hand (not with `shortpaid restore`) starts no new epoch, and Shortpaid cannot tell it apart
from the original. Use `shortpaid restore`.

## Releasing a provider claim (release finding D1)

A case closed as no payout keeps its provider claim, so the provider does not process the obligation on its own.
To hand it back:

```sh
pnpm shortpaid release-claim <intent-id> --confirm <intent-id> --note "<why>" --operator-token <token> [--manual]
```

The release is refused unless the case is closed (REVOKED), still holds a claim, and the payout account's complete
history shows no payout for the obligation under any memo the runner derives, and any stored envelope failed or
expired with the ledger past its time bound. Unreadable history refuses. A provider with the `resolve.release`
capability releases by compare-and-set on the claim key; for a provider without it, release the claim at the
provider and record it with `--manual` (the same ledger checks run first). Nothing is ever released automatically.

After a restore, the runner has forgotten whatever happened after the backup was taken. The ledger has not. Before
any new payout, the runner re-reads the payout account's history for this obligation's memo: before the provider
claim, at renewal, and before the first submission. A payout made after the backup ends the obligation (REVOKED or
REVIEW, never a second payout). `tests/operations.test.ts` shows this, and the invariant model runs it at random
(`docs/invariants.md`).

## Upgrade and rollback

1. `pnpm shortpaid backup …`
2. Deploy the new revision, then run `pnpm shortpaid migrate`. Migrations run in transactions and are recorded in
   `schema_migrations`.
3. `pnpm shortpaid doctor`, then check `/readyz`.

**Rollback.** Older code refuses a database written by a newer release: `migrate` fails with "newer than this
code", and `/readyz` answers 503. That is deliberate, because the newer schema may hold rules (triggers,
constraints) that the old code would not respect. To roll back:

1. Stop the runner.
2. Restore the backup taken before the upgrade (see "Restore").
3. Start the old revision.

Work done after the upgrade is in the replaced file. The ledger guards still prevent a second payout for it.

## Incidents

| What you see                                             | What it means                                                                   | What to do                                                                                                                                                                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A case in REVIEW with a signed envelope                  | Outcome unknown: the envelope may still apply until it expires                  | Wait for `validUntil`, then `resume`. If it applied, the case is confirmed automatically. If it did not, `close-review <id> --confirm <id> --note … --operator-token …` closes it as "no payout" (refused while the envelope could still apply) |
| A case in REVIEW, `APPROVAL_EXPIRED`, nothing signed     | The approval ended after the provider claim                                     | `renew <id> --confirm <id> --network testnet --operator-token …` re-checks everything first                                                                                                                                                     |
| `PRIOR_PAYOUT_ON_LEDGER`                                 | A payout for this obligation already exists on the ledger                       | Do not pay. Reconcile with the provider; the earlier payout stands                                                                                                                                                                              |
| `CUSTOMER_ALREADY_PAID`                                  | The customer has received this amount since their own payment, from any account | Do not pay. Open the transaction shown in the case, and correct the provider's record if it was the payout                                                                                                                                      |
| `LEDGER_COVERAGE_INCOMPLETE`, or partial scans           | The scan budget ran out before the latest ledger                                | Run `scan` again until coverage completes                                                                                                                                                                                                       |
| `LEDGER_HISTORY_BOUNDARY`                                | Horizon pruned the history the match depends on                                 | Use a full-history Horizon, or resolve the case by hand with the provider                                                                                                                                                                       |
| Acknowledgement dead letter                              | The provider refused, contradicted or did not answer                            | Fix it at the provider, then `ack-retry <id>`                                                                                                                                                                                                   |
| A runner process may have run twice on one database copy | Two live copies                                                                 | Stop both. Keep the newer database. Check the payout account's history before resuming                                                                                                                                                          |

Every operator action is recorded with its actor in `audit_events`. To investigate a case, use
`inspect <id>` (evidence and audit trail), `report <id>` (canonical exception report) and `receipt <id>`.

## Release checks

CI (`.github/workflows/ci.yml`) runs on every push:

- the mutation preflight
- `pnpm check`: format, lint, typecheck, tests, build
- `pnpm audit --prod --audit-level=high`

Run the full mutation suite (`node scripts/mutation-test.ts`) before a release. It takes about 20 minutes and
records `evidence/mutation/results.json` against the commit it ran on.
