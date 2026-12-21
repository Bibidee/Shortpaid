# Developer quickstart

Everything here runs offline unless marked "testnet".

```sh
pnpm install --frozen-lockfile
pnpm check                      # format, lint, typecheck, tests, build
pnpm bench -- --no-write        # matcher and store timings on this machine
```

**Check a receipt without Shortpaid's code** (testnet read). `scripts/receipt-verify.ts` imports nothing from this
monorepo. Copy that one file into any Node 22 project and run:

```sh
node scripts/receipt-verify.ts evidence/receipts/receipt-20261221T083520Z/receipt.json \
  --issuer-key GA... --provider-key GB...   # keys: run.json "keys"
```

The exit code is 0 when every checkable claim is verified, 1 on a contradiction, and 3 when something is unavailable.

**Library use** (workspace packages, not published):

```ts
import { evaluate } from '@shortpaid/core'; // pure classification
import { buildExceptionReport, shareReport } from '@shortpaid/receipts';
import { ImportedObservationPort } from '@shortpaid/provider'; // observe from an export
```

**Runner modes.** Set `SHORTPAID_MODE=observe|review|resolve`. Outside `resolve`, do not set `TEST_PAYOUT_SECRET`;
the runner refuses it. Useful commands:

- `health`: indicators
- `report <id> [--shared]`
- `receipt <id>`

**Provider export format** (`shortpaid.provider-export/1`): see `packages/provider/src/imported.ts`. The whole file is
refused on any invalid or duplicate row.
