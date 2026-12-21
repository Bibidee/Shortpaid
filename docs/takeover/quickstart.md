# Developer quickstart

Everything here runs offline unless marked "testnet".

```sh
pnpm install --frozen-lockfile
pnpm check                      # format, lint, typecheck, tests, build
pnpm bench -- --no-write        # matcher and store timings on this machine
pnpm bench:lifecycle -- --no-write   # full recoveries, refusals and crash-resume (offline)
```

**Check a receipt without Shortpaid's code** (testnet read). `scripts/receipt-verify.ts` imports nothing from this
monorepo. Copy that one file into any Node 22 project and run:

```sh
node scripts/receipt-verify.ts evidence/receipts/receipt-20261221T083520Z/receipt.json \
  --issuer-key GA... --provider-key GB...   # keys: run.json "keys"
```

The exit code is 0 when every checkable claim is verified, 1 on a contradiction, and 3 when something is unavailable.

**Use the SDK from another project** (built and packed, not published):

```sh
pnpm sdk:pack       # dist/sdk/shortpaid-core-0.1.0.tgz, shortpaid-receipts-0.1.0.tgz (ESM + .d.ts), artifacts.json
pnpm sdk:consumer   # a fresh project outside the repo installs both, strict-typechecks, and verifies a real receipt
```

`npm install ./shortpaid-core-0.1.0.tgz ./shortpaid-receipts-0.1.0.tgz` works in any Node 22.18+ project. Both
packages keep `"private": true`, so `npm publish` refuses them; publishing needs the owner's authorization.

**Library use** (inside this workspace):

```ts
import { evaluate } from '@shortpaid/core'; // pure classification
import { buildExceptionReport, shareReport } from '@shortpaid/receipts';
import { ImportedObservationPort } from '@shortpaid/provider'; // observe from an export
```

**Run it against your own provider records** (no source changes). Pick where provider records come from:

| `SHORTPAID_PROVIDER` | Records from                                              | Can resolve                    |
| -------------------- | --------------------------------------------------------- | ------------------------------ |
| `fixture` (default)  | the controlled loopback fixture                           | yes, testnet only              |
| `sep24`              | an allowlisted anchor's SEP-24 records, read after SEP-10 | no: observation and escalation |
| `import`             | a provider export file (JSON or CSV)                      | no: observation and escalation |

```sh
pnpm shortpaid init --provider import   # writes .env.local (mode 600): generated token, blank keys
$EDITOR .env.local                      # receiving account, export file
pnpm shortpaid doctor                   # read-only checks: network, Horizon, account history, provider, mode, policy
pnpm shortpaid scan                     # findings; `escalate` says why this runner will not propose
pnpm shortpaid report <id>              # the canonical exception report to send to the provider
```

For SEP-24, `TEST_DESTINATION` is the anchor's withdrawal account, and `SEP24_TRACKED_IDS` lists the transactions
you opened with that anchor. `SEP24_AUTH_SECRET` is your own testnet login key; it must differ from every other key.
An independent provider is never acted on: the configuration refuses `resolve` and a payout key for it.

**Runner modes.** Set `SHORTPAID_MODE=observe|review|resolve`. Outside `resolve`, do not set `TEST_PAYOUT_SECRET`;
the runner refuses it. Useful commands:

- `health`: indicators
- `report <id> [--shared]`
- `receipt <id>`

**Provider export format** (`shortpaid.provider-export/1`): see `packages/provider/src/imported.ts`. The whole file is
refused on any invalid or duplicate row.
