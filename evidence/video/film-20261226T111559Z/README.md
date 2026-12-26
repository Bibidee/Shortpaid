# The two runs in the film

Both runs happened on the public page, https://shortpaid-proof.vercel.app/live, on Stellar Testnet on 26 December 2026. The site
was at commit `1a29cf5`. `video/capture/live.ts` pressed the button and recorded the screen. Nothing was edited.

| File                 | What it is                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| `missed.jsonl`       | The first run, exactly as the page received it. Two operators approved at once                        |
| `already-paid.jsonl` | The second run. The provider had already paid the customer                                            |
| `npx-verify.txt`     | The published npm checker's full output for the first run's receipt, run in an empty folder          |
| `checksums.json`     | SHA-256 of the two run files                                                                          |

| Run            | Customer's payment | Payouts from Shortpaid's account | Transaction                  |
| -------------- | ------------------ | -------------------------------- | ---------------------------- |
| `missed`       | [`adc572af…b70c`](https://stellar.expert/explorer/testnet/tx/adc572afbe445f91b5e43740fa85ef53761a01ff2d021b5b3e937a5d8ecbb70c)           | 1                                | Shortpaid's payout: [`f41ef863…19ad`](https://stellar.expert/explorer/testnet/tx/f41ef863b7a585420e5204fbe9c4343b618b9faf031692d99d2db03162e719ad) |
| `already-paid` | [`5aeba17e…411c`](https://stellar.expert/explorer/testnet/tx/5aeba17eb25f82b0c37a31faedb7230b957116bdc53efafe3cd60fa3d8f1411c)           | 0                                | The provider's own payment: [`404aa77e…fe7f`](https://stellar.expert/explorer/testnet/tx/404aa77e671d46423b8195387d03921ea961f2d9db84e8b09fc302da90aafe7f) |

`pnpm evidence:verify` reads both payout accounts again and counts what left them.

The provider is the project's own test provider, and its status update fails on purpose. The payout is test XLM.

Earlier takes the same day are not kept here: a draft made on a preview of the site, and two takes on the public site in
which the finished page was taller than the recording window. They were dropped for the picture, not for their results.
