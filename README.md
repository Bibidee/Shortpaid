# Shortpaid

**A payment the provider missed. One recovery. Never two.**

A user pays a provider on Stellar and the ledger confirms it, yet the provider's record still says _waiting for
funds_. Stellar's own standards leave it to whoever integrates to notice this: SEP-24 callbacks are optional, and an
anchor makes "at most one" callback. Shortpaid reads the provider's record and the public ledger side by side, flags
the gap with evidence, refuses to guess when the money could belong to more than one transfer, and lets one
authorized operator run **exactly one** recovery.

**Who it is for:** teams that integrate Stellar anchors or payment providers (wallets, exchanges, payout and
remittance apps) and today reconcile "paid on-chain, still pending in the provider" by hand. We have not yet spoken to
any of them; see [docs/limitations.md](docs/limitations.md).

**Runs on Stellar testnet only.** Mainnet is refused in code (the CLI, the reconciler and the anchor client all reject
a non-testnet network). Every transaction is a dedicated, bounded testnet transaction; hashes are listed below and in
`evidence/manifest.json`.

**Live judge site (no wallet, read-only):** https://shortpaid-proof.vercel.app

| The claim                                        | Where to check it yourself                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------- |
| 1. A payment exists on Stellar                   | `/verify`: your browser reads the testnet ledger directly                          |
| 2. The provider's record does not reflect it     | `/provider`: real records from SDF's testnet anchor, plus `/demo` for our fixture  |
| 3. Shortpaid identifies the discrepancy          | `/demo` step 3: the real matcher replays the saved raw ledger data in your browser |
| 4. The operator gets an evidence-backed proposal | `/demo` step 4                                                                     |
| 5. A duplicate recovery is prevented             | `/demo` step 5 and `pnpm evidence:verify` (one payout per obligation on-chain)     |

## Results (Stellar testnet, 2026-12-18/19)

- **Against SDF's public testnet reference anchor, an independent provider we don't control (read-only):**
  - 8 of 8 pre-registered cases came out as expected.
  - 3 healthy payments were left alone, and the anchor's ledger claims were consistent.
  - 4 anchor records did not reflect money that was on the ledger (wrong memo ×2, underpayment, double payment). All 4
    were sent to review, with 0 guesses.
  - Details are in [docs/anchor-results.md](docs/anchor-results.md).
- **Recovery, run against our own controlled provider fixture:**
  - 7 of 7 missed payments flagged in the counted batches.
  - 0 of 7 healthy payments wrongly proposed.
  - 7 recoveries, 0 duplicate payouts.
  - A live kill and resume at 3 crash points still produced exactly 3 payouts.
  - 7 of 7 deliberately broken safety guards were caught.
  - Details are in [docs/results.md](docs/results.md).
- **Verification:** `pnpm evidence:verify` re-reads every declared transaction from Horizon without importing any
  product code. The latest run reported 124 passed, 0 failed.

**Scope, stated plainly.**

- Testnet only.
- Recovery is shown only against a provider fixture we wrote. The payout is a testnet XLM transfer standing in for a
  real payout, not bank or fiat delivery.
- The real anchor is only read; Shortpaid never acts on it. That anchor never lost a correct payment during our run.
- Small, developer-run samples. No users or external feedback so far.
- The test anchor took up to 40.5 s to record a healthy payment, longer than the frozen 30 s grace. The adapter now
  carries a measured 120 s grace for that anchor and refuses anchors it has not measured. See
  [docs/limitations.md](docs/limitations.md).

## How to run

Requirements: Node 22+, pnpm 10. No Docker, no wallet, no accounts, **no environment variables or secrets needed** for
the demo or the checks.

**One command for the demo** (builds everything and serves the judge site at http://localhost:4173):

```bash
pnpm install && pnpm demo
```

Everything else:

```bash
pnpm check            # format, lint, typecheck, 186 tests, build — no public network, no payments, no secrets
pnpm verify:judge     # drives the built site in Chromium: replay, live verify, real-provider page, testnet-down, axe, 360 px
pnpm evidence:verify  # independent re-read of every declared transaction from the public testnet
pnpm anchor:run       # LIVE: SP-ANCHOR-1 against SDF's testnet anchor (throwaway account, ≤20 testnet XLM)
pnpm demo:testnet -- --scenario missed-callback --batch spike   # LIVE: fixture run with one real recovery
pnpm demo:crash       # LIVE: kill the process mid-recovery at three points, resume, count payouts
```

Optional environment variables (none are secrets): `STELLAR_HORIZON_URL` (default
`https://horizon-testnet.stellar.org`); `PROVIDER_*` and `SHORTPAID_*` variables are set internally by the live
fixture scripts. The live commands generate and fund their own throwaway testnet accounts with Friendbot.

Secrets (generated testnet keys, tokens) live only in the git-ignored `var/` directory. Evidence passes a
redaction gate, and the exporter scans it again before anything is published.

## How it is built

| Part                | What it does                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `packages/core`     | Pure matcher `evaluate()`: exact stroops, canonical memo, ambiguity refusal, grace; recovery state machine |
| `packages/store`    | SQLite with unique constraints and triggers, compare-and-set approval, fenced lease, append-only audit     |
| `packages/stellar`  | Bounded Horizon client, payment parser, payout builder (signed envelope stored before submit)              |
| `packages/anchor`   | Read-only SEP-1/10/24 adapter: allow-listed hosts, testnet only, token redaction, anchor-claim cross-check |
| `packages/provider` | The controlled provider fixture (callbacks, fault injection, atomic recovery claim)                        |
| `apps/runner`       | CLI and loopback operator API: scan, propose, approve (token), resume                                      |
| `apps/web`          | Static judge site: no keys, GET-only, CSP-locked to Horizon testnet                                        |

Architecture and invariants: [docs/architecture.md](docs/architecture.md).

**SDK on npm:** [`@shortpaid/core`](https://www.npmjs.com/package/@shortpaid/core) and
[`@shortpaid/receipts`](https://www.npmjs.com/package/@shortpaid/receipts) 0.1.0 (no funds, no keys). Verify a
receipt with no checkout: `npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json`. Install, checksums and
releases: [docs/sdk.md](docs/sdk.md).

## Documents

- [docs/judge.md](docs/judge.md): the 3-minute judge path.
- [docs/submission.md](docs/submission.md): the submission package, rubric map, video script and owner checklist.
- [docs/ecosystem-validation.md](docs/ecosystem-validation.md): the problem, with primary sources and counterevidence.
- [docs/audit.md](docs/audit.md): an independent re-run and a code audit.
- [docs/anchor-protocol.md](docs/anchor-protocol.md): the anchor-run protocol, pre-registered before the run.
- [docs/validation.md](docs/validation.md): the fixture-run protocol (SP-VAL-1), frozen before the runs.
- [docs/limitations.md](docs/limitations.md): limitations.
- Evidence lives in `evidence/` (runs, anchor, crash, mutation, attempts). Aborted attempts are kept there and not
  counted.

MIT licensed. Built during Stellar Hacks: Full Orbit (December 2026) by an AI coding agent under the owner's direction.
