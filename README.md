# Shortpaid

A customer pays a provider on Stellar. The ledger confirms the payment, but the provider still shows **waiting for
funds**. Shortpaid compares settlement evidence on the public ledger with the provider's own record, surfaces the
payment the provider missed, shows a reviewable proposal, and lets one authorized operator run **exactly one** recovery.
On Stellar **testnet** this has been demonstrated end to end (see [docs/results.md](docs/results.md)); every number
there can be re-checked against the live ledger.

> **Scope, stated plainly.** The "provider" is a **controlled fixture** we wrote (the official Stellar Anchor Platform is
> deprecated and was **not** run). The recovery is a **testnet XLM transfer standing in for a payout**: not bank or fiat
> delivery. Testnet only, no mainnet, no real funds, not production-hardened, no customers, developer-run. See
> [docs/limitations.md](docs/limitations.md).

## For judges (about 3 minutes, no wallet)

1. Open the site (local: `pnpm build && pnpm --filter @shortpaid/web preview`, or the hosted URL if the owner has
   deployed one; **no deployment has been authorized or made by the author of this repo yet**).
2. **Walkthrough** (`/demo`): provider says "pending" for 90 s, the ledger already holds the payment; the real matcher
   runs in your browser on saved raw records and flags it only after the 30 s grace; one recovery, second approval refused.
3. **Verify** (`/verify`): your browser asks the public testnet Horizon directly about the recorded transactions, and a
   deliberately wrong claim is shown to fail.
4. Command line, independent of the matcher: `pnpm evidence:verify` (re-reads Horizon, checks checksums, detects
   tampering, says "historical snapshot, not verified live" if testnet was reset or unreachable).

Full guide: [docs/judge.md](docs/judge.md).

## What runs

| Part                | Where                 | What it does                                                                                            |
| ------------------- | --------------------- | ------------------------------------------------------------------------------------------------------- |
| `packages/core`     | pure TS               | exact stroop amounts, canonical memo identity, the matcher `evaluate()`, recovery state machine         |
| `packages/store`    | `node:sqlite`         | schema with unique constraints and triggers, compare-and-set approval, fenced leases, append-only audit |
| `packages/stellar`  | SDK + Horizon         | bounded read-only Horizon client, payment parser, payout builder/submit                                 |
| `packages/provider` | loopback Node process | the controlled provider fixture (intents, callbacks, fault injection, atomic recovery claim)            |
| `apps/runner`       | CLI + private API     | scan / inspect / propose / approve / resume, testnet-only, token-protected                              |
| `apps/web`          | static Vite site      | read-only proof UI: replay, record, live verify. Holds no keys and has no mutation route                |
| `scripts/`          | Node                  | live testnet runs, evidence export/verify, mutation check, judge-path verifier                          |

## Setup and commands

Requirements: Node 22+ (built and tested on 22.23; Node 24 is preferred by the spec but was not available), pnpm 10.

```bash
pnpm install
pnpm check            # format, lint, typecheck, tests (133), build. No public network, no payments, no secrets.
pnpm verify:judge     # drives the built site in Chromium: replay, live Horizon verify, 360 px, keyboard, axe, read-only
pnpm evidence:verify  # independent re-read of every declared transaction from the public testnet
pnpm demo:seed        # offline: load a saved run into var/demo.sqlite
pnpm demo:testnet -- --scenario missed-callback --batch spike   # LIVE testnet run (fresh Friendbot accounts, ~3 XLM)
pnpm demo:crash       # LIVE kill/resume scenario (three kill points)
pnpm verify:testnet -- --network testnet --i-understand-testnet-only   # bounded live run + independent verification
node --disable-warning=ExperimentalWarning scripts/mutation-test.ts    # R15: break guards one at a time, suite must go red
```

Frozen live batches (`--batch frozen|holdout`) refuse to run from a dirty git tree so evidence names a real commit.
Secrets (generated testnet keys, session tokens) live only in git-ignored `var/` and are never printed or exported; the
evidence writer has a redaction gate and the exporter re-scans. See `.env.example` for placeholders.

## Proof

- [docs/results.md](docs/results.md): raw numbers, failures found and fixed, attempts that did not count
- [docs/validation.md](docs/validation.md) + `docs/validation.lock`: the protocol frozen before the runs
- [docs/gate.md](docs/gate.md): feasibility gate (GO) from the exploratory real-testnet spike
- `evidence/manifest.json`, `evidence/runs/`, `evidence/crash/`, `evidence/attempts/`, `evidence/mutation/`
- [docs/architecture.md](docs/architecture.md): trust boundaries and invariants
- [docs/hosting.md](docs/hosting.md): free static hosting, prepared but **not deployed**

## Status

Continuous integration is defined in `.github/workflows/ci.yml` (runs `pnpm check`). Hosted CI status is reported in
the final hand-off only after it has actually run. Upstream: Anchor Platform is deprecated (EOL announced no earlier than
end of Q1 2027); it is cited as background only and nothing depends on it. MIT licensed.
