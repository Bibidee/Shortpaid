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

| Package                                                                    | Version | sha256 of the tarball                                              | npm `dist.integrity`                                                                              |
| -------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| [`@shortpaid/core`](https://www.npmjs.com/package/@shortpaid/core)         | 0.1.0   | `98ce138e1234c4d091a7238d8ee87ea5744a16afd748617125de5fb175d0b360` | `sha512-PEMe2JzjFDIzH2NFNKjgsoqCrAkLBNAITphqtNWuaV4qN26MMaoVf3RkV19houqytYsET9uspHN4Q8KC77wr/w==` |
| [`@shortpaid/receipts`](https://www.npmjs.com/package/@shortpaid/receipts) | 0.1.0   | `1498568a157c342062aa708fb37699189fa87ed526cc2c46fd478a43ff42f166` | `sha512-RCVRwG7y6Btc/2J+r21+1kueJRs0Pf+Fzi4hqyjcy+uWlm26AiuRU6WXi2SL+MMjYXmonsq0olCHJS8YFKRt0w==` |

Published 2026-12-22 (core 09:14:57Z, receipts 09:15:20Z UTC) from commit `3f55190`, by the owner's npm account, from
the tarballs built by `scripts/pack-sdk.ts`. The first publish of each new package was briefly held by npm as a
staged release (a `0.0.0-stage` placeholder) and released by npm without further action; `latest` is `0.1.0`.

- **No provenance statement.** These versions were published from a development machine with a token, not from CI,
  so npm holds no provenance attestation for them. Future versions go through Trusted Publishing (below).
- **Checked after publication** (`evidence/sdk/consumer-registry-20261222T091543Z.json`): the registry's integrity
  equals the local build; a fresh project outside the repository installs both from the registry, strict-typechecks,
  runs ESM and CommonJS consumers, verifies a real receipt (testnet: exit 0), rejects a tampered one (exit 1), and
  `npx -p @shortpaid/receipts shortpaid-verify-receipt` verifies the v2 receipt from an empty directory.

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
