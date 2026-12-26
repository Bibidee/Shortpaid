# Saved runs of the /live page

Three real runs on Stellar Testnet, one for each case, made on 26 December 2026 by the deployed `/api/live` function at
commit `63410c3` (a preview deployment of this repository). Each file holds the events exactly as the function sent
them, one JSON object per line. Nothing was edited. The keys were made for each run and thrown away when it ended.

The page shows these when Testnet is down: `/live?saved=missed`, `/live?saved=wrong-amount`,
`/live?saved=already-paid`. `pnpm evidence:verify` reads each payout account again and counts what left it.

| Case           | Payouts from Shortpaid's account |
| -------------- | -------------------------------- |
| `missed`       | 1                                |
| `wrong-amount` | 0                                |
| `already-paid` | 0                                |
