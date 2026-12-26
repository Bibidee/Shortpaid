# Judge guide

Site: https://shortpaid-proof.vercel.app. No wallet, no sign-in. Everything runs on Stellar **Testnet**.

## In one minute

1. Open [/live](https://shortpaid-proof.vercel.app/live). Leave **The provider missed the payment** selected and press
   **Run it on Stellar Testnet**.
2. The page makes new accounts and sends a real customer payment. The provider's record stays at "waiting for payment".
   A countdown shows the 30-second waiting period.
3. Two operators approve at the same moment. One is refused. One payout is sent. Both press again and get the same
   transaction back.
4. Press **Count the payouts yourself on a public explorer**. One payment left the payout account.

## In three minutes

Run the other two cases. Each takes under a minute.

| Case                                   | What to look for                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| **The customer paid the wrong amount** | 1.5 XLM instead of 2. Both operators press Approve and both are refused. 0 payouts |
| **The provider already paid**          | Shortpaid finds the provider's own payment to the customer and stops. 0 payouts    |

Then check a receipt without trusting us. After the first case, press **Download the signed receipt** and run the
command shown under it. The verifier is published on npm and reads Stellar Testnet itself. It needs Node 22.

You can refresh in the middle of a run. The run finishes on the server, is never started twice, and the page reads the
result from the ledger. If Testnet is down, the page says so and offers a saved run.

## More, if you have time

| Page                                                     | What it shows                                                                                        |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [/provider](https://shortpaid-proof.vercel.app/provider) | Eight withdrawals at SDF's public Testnet anchor, which is not ours. Press **Re-read every payment** |
| [/demo](https://shortpaid-proof.vercel.app/demo)         | One saved case, step by step. The real matcher runs in your browser over saved ledger records        |
| [/verify](https://shortpaid-proof.vercel.app/verify)     | Paste any transaction. Your browser reads it from Stellar Testnet                                    |
| [/record](https://shortpaid-proof.vercel.app/record)     | Every saved run, with its audit log                                                                  |

In a terminal, with Node 22 and pnpm 10:

```bash
git clone https://github.com/Bibidee/Shortpaid && cd Shortpaid
pnpm install && pnpm demo   # the same site and the same /live, at http://localhost:4173
pnpm check                  # tests, no network
pnpm evidence:verify        # reads every saved transaction from the ledger again
```

## What the labels mean

- `REAL RUN ON STELLAR TESTNET`: the product is running now, with test money.
- `SAVED RUN`: a recording of an earlier real run.
- `REPLAY`: saved ledger records, judged again by the real matcher in your browser.
- `LIVE TESTNET VERIFICATION`: your browser read this from the public ledger just now.
- `CONTROLLED PROVIDER FIXTURE`: the test provider that we wrote.
- `INDEPENDENT TESTNET ANCHOR · SNAPSHOT`: saved records from SDF's anchor, which is not our code.

## What to hold against us

The provider that Shortpaid pays for is our own, the payout is test XLM, and nobody uses Shortpaid yet. The full list is
in [limitations.md](limitations.md). Every claim and its proof: [claims.md](claims.md).
