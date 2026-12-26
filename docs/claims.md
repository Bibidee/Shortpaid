# Claims and proof

Every number and claim made in the README, on the site, in the submission text and in the film, with the command or link
that proves it. If something is not here, or its proof fails, do not believe it.

## The promise

| Claim                                                                                       | Proof                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| At most one Shortpaid payout per customer payment                                           | [/live](https://shortpaid-proof.vercel.app/live), first case. `tests/invariants.test.ts` plays 40 random schedules of 22 steps each. Conditions: [invariants.md](invariants.md) |
| Two operators approve at once; one is refused and one payout is sent                        | The same case. Then open the payout account in the explorer and count                                                                                                           |
| Pressing again returns the same transaction                                                 | The same case, last step                                                                                                                                                        |
| A wrong amount is refused and sent to a person                                              | /live, second case                                                                                                                                                              |
| If the provider already paid, Shortpaid stops and shows that payment                        | /live, third case; `tests/already-paid.test.ts`                                                                                                                                 |
| The same check runs before a proposal and again just before sending                         | `tests/already-paid.test.ts`; safeguards M66 to M71 in `evidence/mutation/results.json`                                                                                         |
| The payout is tied to the customer's payment, not to the provider's request number          | `tests/obligation-identity.test.ts`                                                                                                                                             |
| The signed transaction is stored before it is sent, and a crash does not cause a second one | `pnpm demo:crash`; [evidence/crash](../evidence/crash)                                                                                                                          |
| If the ledger cannot be read to the end, nothing is sent                                    | `tests/history-boundary.test.ts`, `tests/history-availability.test.ts`                                                                                                          |
| It matches account, asset, amount, memo and time exactly                                    | `tests/core-cases.test.ts`; rules in [validation.md](validation.md)                                                                                                             |
| It waits 30 seconds for the provider                                                        | The countdown on /live; `GRACE_MS` in `apps/live/src/run.ts`                                                                                                                    |

## The /live page

| Claim                                                                 | Proof                                                                                                       |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| It runs the code in this repository, not a copy                       | `apps/live/src/run.ts` imports `Reconciler`, `Store` and the provider; `scripts/build-live.ts` bundles them |
| Each operator has a separate database connection                      | `apps/live/src/run.ts`                                                                                      |
| New accounts for every run; keys are never returned, logged or stored | `tests/live-run.test.ts`                                                                                    |
| At most 2 XLM is sent at a time, on Testnet only                      | `tests/live-run.test.ts`                                                                                    |
| A run takes under a minute                                            | Press the button. The time is on it                                                                         |
| A refresh does not stop or repeat a run                               | `pnpm verify:judge` reloads the page in the middle of a run and counts the payouts                          |
| If Testnet is down, the page says so and links to a saved run         | `pnpm verify:judge`; saved runs: [evidence/live](../evidence/live)                                          |

## Numbers

| Claim                                                                                                                       | Proof                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 406 tests pass                                                                                                              | `pnpm check`                                                                                     |
| 70 of 70 safeguards broken on purpose are caught                                                                            | `node scripts/mutation-test.ts`; `evidence/mutation/results.json`                                |
| 159 checks of saved evidence pass against the ledger                                                                        | `pnpm evidence:verify`                                                                           |
| 75 checks of the site pass, with all three live cases, a reload and an outage                                               | `pnpm verify:judge`                                                                              |
| Stopped at three points during a real payout and restarted: 3 cases, 3 payouts                                              | `pnpm demo:crash`; [evidence/crash](../evidence/crash)                                           |
| Saved batches: 7 of 7 missed payments found, 0 of 7 healthy ones proposed, 0 duplicates in 7 payouts                        | `evidence/manifest.json`; [results.md](results.md)                                               |
| SDF's Testnet anchor: 8 of 8 cases as written down beforehand; 3 healthy payments left alone, 4 sent to a person, 0 guesses | [/provider](https://shortpaid-proof.vercel.app/provider); [anchor-results.md](anchor-results.md) |

## Receipts and packages

| Claim                                                                    | Proof                                                                                                                |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Anyone can check a receipt with the published verifier                   | `npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json` on a receipt downloaded from /live                |
| The verifier reads the ledger itself and shares no code with the product | `scripts/receipt-verify.ts` (its imports)                                                                            |
| The two packages are on npm                                              | [core](https://www.npmjs.com/package/@shortpaid/core), [receipts](https://www.npmjs.com/package/@shortpaid/receipts) |

## The problem

| Claim                                                                                    | Proof                                                                                                   |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A bridge left a 2,500.5 XLM deposit with the right memo uncredited for about 104 minutes | [The report](https://github.com/hot-dao/omni-sdk/issues/15), with the transaction hash                  |
| SDF's Anchor Platform fixed a bug where "the customer's payment was never credited"      | [The fix](https://github.com/stellar/anchor-platform/pull/2061)                                         |
| A UK bank sent 75,000 payments twice in 2021, about £130 million                         | [CBS News](https://www.cbsnews.com/news/santander-bank-seeks-to-recover-175-million-christmas-mistake/) |
| These show that it happens, not how often                                                | [market-evidence.md](market-evidence.md)                                                                |

## The film

| Claim                                                                        | Proof                                                                                                                                                                    |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Both runs are real, on Testnet, recorded on the public site                  | [evidence/video/film-20261226T111559Z](../evidence/video/film-20261226T111559Z): the events the page received                                                            |
| First run: one operator approved, one refused, one payout                    | The payout: [`f41ef863…`](https://stellar.expert/explorer/testnet/tx/f41ef863b7a585420e5204fbe9c4343b618b9faf031692d99d2db03162e719ad); `pnpm evidence:verify` counts it |
| Second run: the provider had already paid, both operators refused, no payout | The earlier payment: [`404aa77e…`](https://stellar.expert/explorer/testnet/tx/404aa77e671d46423b8195387d03921ea961f2d9db84e8b09fc302da90aafe7f); the same command        |
| The published checker confirms exactly one payout                            | `npx-verify.txt` in the same folder, or run it on the receipt inside `missed.jsonl`                                                                                      |
| 406 tests pass; 70 of 70 safeguards broken on purpose were caught            | As under Numbers                                                                                                                                                         |

What is recorded, sped up or drawn: [video/README.md](../video/README.md).

## What we do not claim

- That Shortpaid pays exactly once, or that it can stop a payout made by someone else.
- That any anchor or company uses it, has tried it or has asked for it.
- That it recovered a payment lost by a real anchor. SDF's anchor never lost a correct payment while we watched.
- That the payout is money. It is Testnet XLM, standing in for a payout.
- That anyone outside the project has audited it.
