# Shortpaid SDK

Two npm packages under the `@shortpaid` scope, owned by the project's npm organization:

| Package               | What it is                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@shortpaid/core`     | Pure, deterministic matching of provider records against Stellar payments: amounts, memos, canonical JSON, obligation keys, recovery states. No I/O, no keys. |
| `@shortpaid/receipts` | Exception reports, shared (redacted) reports, resolution receipts, Ed25519 attestations, and the standalone receipt verifier.                                 |

Neither package holds or moves funds. Both are Stellar **testnet** tooling. Registry pages, versions and checksums
are under "Published versions" below.

## Install

```sh
npm install @shortpaid/core @shortpaid/receipts
```

Requirements: Node.js 22.18 or later. The packages are ES modules with TypeScript declarations. CommonJS code can
`require()` them on Node 22.12 or later (require of ES modules); the consumer test checks this.

## Use

```ts
import { evaluate, obligationKey, obligationMemo, parseStroops } from '@shortpaid/core';

const [verdict] = evaluate({
  intents: [intent], // the provider's records
  ops: [operation], // ledger payments to the receiving account
  provider: { [intent.id]: { state: 'pending_sender', version: 1 } },
  now: new Date().toISOString(),
  ledger: 'ok', // only from complete history; anything else never proposes a recovery
  policy: { version: 'mine', graceMs: 30_000 },
});
// verdict.classification: MATCHED, UNDERPAID, OVERPAID, WRONG_ASSET, … and verdict.proposal (a recovery is warranted)

obligationKey('testnet', operation.operationId); // the obligation's identity: from the inbound operation only
obligationMemo('testnet', operation.operationId); // the memo a recovery payout for it carries
```

```ts
import { receiptIdValid, verifyReceiptSignature } from '@shortpaid/receipts';

receiptIdValid(signed.receipt); // the receipt id is the digest of its canonical JSON
verifyReceiptSignature(signed); // the issuer key signed exactly this receipt (who said it, not that it is true)
```

## Verify a receipt

```sh
npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json            # re-reads Stellar testnet
npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json --offline  # signatures and consistency only
```

| Exit code | Meaning                                                                                |
| --------- | -------------------------------------------------------------------------------------- |
| 0         | every checkable claim verified (issuer assertions are listed, not verified)            |
| 1         | a contradiction: tampering, a wrong signature, or the ledger disagrees                 |
| 3         | something could not be read or was incomplete, including the chain in `--offline` mode |

Each claim is classified as CHAIN_VERIFIED, SIGNATURE_VERIFIED, INTERNALLY_CONSISTENT, ISSUER_ASSERTION,
CONTRADICTED, INCOMPLETE, UNAVAILABLE or UNSUPPORTED. Duplicate payouts are checked twice: payouts carrying the
receipt's memo, and payouts for the obligation under every memo derivable from the receipt (release finding B). The
verifier imports nothing from the other packages and no Stellar SDK (`scripts/receipt-verify.ts` in this repository);
it is also importable as `@shortpaid/receipts/verify` (`verifyReceipt`, `exitCodeFor`).

## Published versions

Filled from the registry after publication; see "Release" for how each version was published.

## Release

**Build and check** (any machine):

```sh
pnpm sdk:pack       # dist/sdk/*.tgz and dist/sdk/artifacts.json: sha256, npm integrity, file list; refuses secrets
pnpm sdk:consumer   # a fresh project outside the repository installs the tarballs and checks them
pnpm sdk:consumer -- --registry   # the same against the published versions; their integrity must equal the build
```

**Publish (future releases): npm Trusted Publishing.** `.github/workflows/release-sdk.yml` publishes from GitHub
Actions with OIDC and npm provenance: no npm token exists anywhere. The owner sets it up once:

1. On npmjs.com, for each package: Settings → Trusted publishing → GitHub Actions; repository `Bibidee/Shortpaid`,
   workflow `release-sdk.yml`, environment `npm-release`.
2. In the repository settings, create the `npm-release` environment with required reviewers.
3. Bump `SDK_VERSION` in `scripts/pack-sdk.ts`, merge, then push the tag `sdk-v<version>`.

npm refuses to publish over an existing version; nothing is ever unpublished without the owner.

## Security

See `SECURITY.md`. The packages contain no credentials: `scripts/pack-sdk.ts` scans every file of every tarball for
secret seeds, npm and GitHub tokens and private keys, and refuses to pack if it finds one.
