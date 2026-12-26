# Changelog

All notable changes to Shortpaid. Shortpaid runs on Stellar **testnet** only; the provider in every resolution
workflow is the controlled fixture in this repository, and payouts are testnet XLM stand-ins, not fiat.

## 2026-12-26

- **A customer who already has the money is never paid again.** Before a proposal, before the provider claim, before a
  renewal and before the first submission, Shortpaid reads the customer's account. It stops if the same amount has
  arrived there since the customer's own payment, from any account, and shows that payment. What this cannot see:
  `docs/limitations.md`.
- **`/live`**: the real product on Stellar Testnet, from the public site, with no wallet and no sign-in. Three cases.
- `pnpm demo` serves the site together with `/live`.
- Internal working documents were removed.
- The npm packages did not change.

## v0.1.0 (2026-12-22): first release

The first release of the npm packages. Release notes: `docs/releases/v0.1.0.md`.

### SDK

- `@shortpaid/core@0.1.0` and `@shortpaid/receipts@0.1.0` published to npm (first publication). `@shortpaid/receipts`
  ships the standalone receipt verifier: `npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json`.
  Checksums and the release process: `docs/sdk.md`. Future releases: Trusted Publishing with provenance
  (`.github/workflows/release-sdk.yml`).

### Financial safety

- **Approval expiry before the first submission.** The window is re-checked just before signing; the envelope's
  ledger time bound never exceeds the approval; an envelope never submitted before its approval ended is never
  submitted (REVIEW).
- **Duplicates across memo generations.** The receipt verifier checks payouts for the obligation under every
  derivable memo, not only the receipt's own.
- **Unavailable history.** A Horizon 404 is unavailable evidence, never "no prior payout"; scans and proposals
  refuse on it.
- **Provider claim release.** `release-claim`: explicit, operator-only, on complete ledger evidence that nothing
  was paid and nothing signed can still apply; provider compare-and-set on the claim key, or a recorded manual
  release. Database migration 7.
- **Lease heartbeat and fencing.** The execution lease is renewed while a worker is alive and re-proved before
  every external step.
- **Restored databases.** Deployment epochs: inherited approvals fail closed; takeover is explicit and claims
  under a fresh key. Database migration 8.

### Validation

- Bounded testnet run SP-RELEASE-1 (`evidence/release-runs/release-20261222T091958Z/`): 6/6 cases on the real ledger.
- Full mutation suite on a clean tree: `evidence/mutation/results.json`.

### Upgrading

`pnpm shortpaid backup …`, deploy, `pnpm shortpaid migrate` (applies migrations 7 and 8), `pnpm shortpaid doctor`.
Older code refuses the migrated database (`docs/operations.md`, "Upgrade and rollback").
