# Demo video: live testnet run

> This is the first film's run, kept as it was. The current film uses the two runs in
> [film-20261226T111559Z](film-20261226T111559Z).

The "two operators" scene in the demo video is screen footage of a real run on **Stellar testnet** on 25 Dec 2026,
recorded by `video/capture/operator-live.ts`. Nothing in that scene is staged or edited into the footage. The
callouts drawn over it ("Approved", "Refused", "Busy", "Same transaction") are read from this folder's `run.json`.

What was real and what was controlled:

| Part                           | Real or controlled                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Stellar ledger, Horizon        | Real: public Stellar **testnet**                                                                       |
| Customer and payout wallets    | Real testnet accounts, created fresh for each take and funded by Friendbot                             |
| Payment provider               | **Controlled fixture** that we run. Its callback was deliberately dropped to create the missed payment |
| Payout                         | A **testnet XLM** transfer standing in for a payout. Not fiat, not real money                          |
| Two operator sessions          | Two real browser sessions against one local operator workspace, pressing at the same moment            |
| Shortpaid runner and workspace | The real code from this repository, unmodified                                                         |

## The run used in the video

`video-operator-20261225T081414Z/`

- `run.json`: intent, customer payment, what each session was told, the final recovery and the on-ledger payout count.
- `receipt.json`: the signed resolution receipt.
- `npx-verify.txt`: the published verifier run from an empty folder:
  `npx -p @shortpaid/receipts@0.1.0 shortpaid-verify-receipt receipt.json` (exit code 0).

| What                      | Value                                                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Customer payment (2 XLM)  | [`a06b79dc…37bd`](https://stellar.expert/explorer/testnet/tx/a06b79dce28d0f6504ce9142bf2b900b202e89446e00935353fbecb0eb9937bd), ledger 6432564      |
| Approve, session 1        | `{"approved":true,"state":"AUTHORIZED"}`                                                                                                            |
| Approve, session 2        | `{"approved":false,"denial":"CONCURRENT_APPROVAL"}`                                                                                                 |
| Resume, session 1         | `{"status":"BUSY"}`                                                                                                                                 |
| Resume, session 2         | `CONFIRMED`, tx `2a557c82…1383`                                                                                                                     |
| Resume again, session 1   | `CONFIRMED`, the **same** tx `2a557c82…1383`                                                                                                        |
| Payout (2 XLM, one only)  | [`2a557c82…1383`](https://stellar.expert/explorer/testnet/tx/2a557c82a258ed71d19efd5c87eff72df9d908f2cda81f0aa6a07617373f1383), memo `sp:59e69e0bc6c07ed1` |
| Payouts with that memo    | 1 (counted from Horizon after the run)                                                                                                              |

## Every take, disclosed

Recording took several takes. Each take created **new** testnet accounts and a **new** obligation, so each payout
below belongs to a different obligation, and each obligation was paid exactly once. Earlier takes were discarded
for camera reasons (a button off screen, a status line out of view, an ffmpeg path error), not because of a
wrong result. Their local databases stay out of Git (`var/video/`, which also holds the throwaway testnet keys).

| Take (UTC)     | Outcome                        | Payout tx (testnet, 2 XLM)                                                                                                     |
| -------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 08:02          | Script stopped before approval | none                                                                                                                           |
| 08:04          | Script stopped before approval | none                                                                                                                           |
| 08:06          | Discarded (ffmpeg error)       | [`5f24072d…1b81`](https://stellar.expert/explorer/testnet/tx/5f24072dcd6e348e3223d6c63ae15548dddb27983bb0ae40c134c43225c71b81) |
| 08:08          | Discarded (framing)            | [`de0f9934…1943`](https://stellar.expert/explorer/testnet/tx/de0f9934d14d35957eee6ac3c47183382718fca2d3c440d9d17378ccdbfc1943) |
| 08:10          | Discarded (framing)            | [`df878c74…7b78`](https://stellar.expert/explorer/testnet/tx/df878c74dd16322e5e2532e29a692b264458c795084ad8f0c01f1f4e31747b78) |
| 08:12          | Discarded (framing)            | [`aa51c874…ea04`](https://stellar.expert/explorer/testnet/tx/aa51c87476d3f9d18238588186c58096534005b1c8aab60f27cd0e5c39fdea04) |
| 08:14 (in use) | **Used in the video**          | [`2a557c82…1383`](https://stellar.expert/explorer/testnet/tx/2a557c82a258ed71d19efd5c87eff72df9d908f2cda81f0aa6a07617373f1383) |

Total moved across all takes: 10 testnet XLM, all from Friendbot-funded throwaway accounts. No mainnet, no real funds.

A screen recording of two sessions shows what happened on that run. It is not a proof that the guarantee holds in
every interleaving; the automated tests and the documented assumptions in `docs/invariants.md` cover that.
