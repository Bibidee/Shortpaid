# AGENTS.md: how to run and check Shortpaid

For anyone (a judge, a developer or a coding agent) who has just cloned this repository. Everything below runs on
Stellar **testnet** only; mainnet is refused in code. No Docker, no accounts, no API keys, no environment variables.

## Requirements

- Node 22 or newer (`.nvmrc`), pnpm 10
- A Chromium for the browser checks (Playwright's, installed with the dev dependencies)
- Internet access for the live commands (Horizon testnet and Friendbot)

## The demo, in one command

```bash
pnpm install && pnpm demo     # builds everything and serves the public site at http://localhost:4173
```

The same site is at https://shortpaid-proof.vercel.app (no wallet). `/live` runs the real product on Stellar Testnet:
pick a case and press the button. The film plays at `/watch`.

## Check the claims

| Command                                                         | What it does                                                                 | Network        |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------- |
| `pnpm check`                                                    | Format, lint, typecheck, 406 tests, build                                    | none           |
| `pnpm verify:judge`                                             | Drives the built site in Chromium, with all three `/live` cases run for real | writes testnet |
| `pnpm evidence:verify`                                          | Re-reads every saved transaction from public testnet, without product code   | reads testnet  |
| `node scripts/mutation-test.ts`                                 | Breaks each financial safeguard once and expects a test to fail (clean tree) | none           |
| `pnpm demo:testnet -- --scenario missed-callback --batch spike` | **Live**: fixture provider misses a payment; one real testnet recovery       | writes testnet |
| `pnpm demo:crash`                                               | **Live**: kill mid-recovery at three points, resume, count payouts           | writes testnet |
| `pnpm anchor:run`                                               | **Live**, read-only run against SDF's public test anchor                     | writes testnet |

"Writes testnet" commands create and fund their own throwaway accounts with Friendbot. Generated keys stay in the
git-ignored `var/` folder; evidence passes a redaction gate before it is written to `evidence/`.

## Where things are

| Path                                                     | What it is                                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `packages/core`                                          | Pure matcher and recovery state machine                                      |
| `packages/store`                                         | SQLite guards: unique constraints, triggers, compare-and-set approval, lease |
| `packages/stellar`                                       | Horizon client, payment parser, payout builder                               |
| `packages/anchor`                                        | Read-only SEP-1/10/24 adapter                                                |
| `packages/provider`                                      | The controlled provider fixture (we wrote it and its failure modes)          |
| `packages/receipts`                                      | Receipt signing and the independent verifier                                 |
| `apps/runner`                                            | CLI and private operator workspace (loopback only)                           |
| `apps/web`                                               | The public site                                                              |
| `apps/live`, `api/live.js`                               | The `/live` page's server side: the real product in one Vercel Function      |
| `evidence/`                                              | Saved runs, receipts and the manifest that `pnpm evidence:verify` re-checks  |
| `video/`                                                 | Demo video source: capture, composition, narration and audio scripts         |
| `docs/judge.md`, `docs/claims.md`, `docs/limitations.md` | Judge path, every claim with its proof, and the limits                       |

## Rules for changes

- Testnet only; never add mainnet endpoints or real funds.
- The promise is "at most one Shortpaid payout per customer payment", with the conditions in `docs/invariants.md`.
- SEP-24 callbacks go from the anchor to the wallet. A provider learns of a deposit from its own payment watcher.
- Never commit keys, tokens or `.env` files; secrets live only in git-ignored `var/`.
- Evidence under `evidence/` is historical: add new runs, never edit old ones.
- Recovery is shown against our own provider fixture, and the payout is testnet XLM standing in for a payout. Don't
  describe it as an independent provider or as fiat delivery.
- Run `pnpm check` before committing; CI runs the same gate plus a dependency audit.
