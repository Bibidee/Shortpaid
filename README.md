<p align="center"><img src="docs/img/banner.png" alt="Shortpaid: the ledger says paid, the provider says pending. Find out what happened, then pay once." width="100%"></p>

<p align="center">
  <a href="https://shortpaid-proof.vercel.app/live"><b>Try it live (no wallet)</b></a> ·
  <a href="https://shortpaid-proof.vercel.app/watch"><b>▶ Watch the film</b></a> ·
  <a href="docs/judge.md">Judge guide</a> ·
  <a href="https://www.npmjs.com/package/@shortpaid/receipts">npm</a> ·
  Stellar <b>Testnet</b> only
</p>

A customer pays on Stellar. The ledger confirms it. The payout company's own record still says "waiting for payment".
Someone now has to decide by hand whether to pay the customer, and a second payout cannot be taken back.

**Shortpaid checks the public ledger, then lets one operator send one payout.** If the amount is wrong, or the customer
has already been paid, it stops and shows why.

It is for **the anchor or payout company that sends the payouts**. Wallets can use the read-only mode.

## Try it live

Open **[shortpaid-proof.vercel.app/live](https://shortpaid-proof.vercel.app/live)**, pick what went wrong and press one
button. No wallet, no sign-in, under a minute.

| What went wrong                    | What Shortpaid does                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| The provider missed the payment    | Two operators approve at once. One is refused, one payout is sent, and pressing again returns the same transaction |
| The customer paid the wrong amount | Refuses to pay and sends the case to a person                                                                      |
| The provider already paid          | Stops and shows the earlier payment                                                                                |

The page runs the code in this repository on Stellar Testnet, with new accounts and test money. Every transaction
links to a public explorer.

## The film

[![Watch the Shortpaid film](video/out/shortpaid-thumbnail.png)](https://shortpaid-proof.vercel.app/watch)

## The problem

A provider learns about a deposit from its own payment watcher, or from a status update inside its own systems. Either
can miss a payment. The money is on the ledger, but the record never moves.

- A cross-chain bridge left a **2,500.5 XLM** deposit with the right memo uncredited for about 104 minutes
  ([report](https://github.com/hot-dao/omni-sdk/issues/15)).
- Stellar's own Anchor Platform fixed a bug where "the customer's payment was never credited"
  ([fix](https://github.com/stellar/anchor-platform/pull/2061)).
- Paying twice is costly too: in 2021 a UK bank sent 75,000 payments twice, about £130 million
  ([news](https://www.cbsnews.com/news/santander-bank-seeks-to-recover-175-million-christmas-mistake/)).

These show that it happens, not how often ([sources](docs/market-evidence.md)). Shortpaid has no users yet.

## What it does

1. Reads the provider's record and the Stellar ledger side by side.
2. Looks for an exact match: account, asset, amount, memo and time.
3. Waits 30 seconds, in case the provider catches up.
4. Checks that the customer has not already received the same amount, from any account.
5. Proposes one payout. A person approves it.
6. Sends it, and signs a receipt that anyone can check.

Anything unclear goes to a person. Shortpaid never guesses.

**What is different:** it does not stop at reporting a mismatch. It takes the risky step, the payout, and makes it safe
to take. It also says no when it cannot be sure, and it leaves proof that others can check without trusting it.

## How it avoids paying twice

The promise is **at most one Shortpaid payout per customer payment**.

- **One payment, one payout.** The payout is tied to the customer's payment on the ledger, not to the provider's request
  number. A repeated request changes nothing.
- **One approval wins.** The database accepts the first approval and refuses the second.
- **Save first, then send.** The signed transaction is stored before it is sent. After a crash, Shortpaid looks for that
  same transaction instead of making a new one.
- **Look again before sending.** It reads its own payout account and the customer's account once more.
- **No full history, no payout.** If the ledger cannot be read to the end, nothing is sent.

What this rests on is written down in [docs/invariants.md](docs/invariants.md).

## Check it yourself

Check a receipt from the live page with the verifier published on npm. It reads the ledger itself:

```bash
npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json
```

Run everything (Node 22 and pnpm 10; no accounts, keys or environment variables):

```bash
git clone https://github.com/Bibidee/Shortpaid && cd Shortpaid
pnpm install && pnpm demo     # the whole site, with /live, at http://localhost:4173
```

| Command                         | What it checks                                                                            | Last result        |
| ------------------------------- | ----------------------------------------------------------------------------------------- | ------------------ |
| `pnpm check`                    | Format, lint, types, tests and build                                                      | 406 tests pass     |
| `node scripts/mutation-test.ts` | Breaks each safeguard on purpose and expects a test to fail                               | 70 of 70 caught    |
| `pnpm evidence:verify`          | Reads every saved transaction from the ledger again                                       | 151 checks pass    |
| `pnpm verify:judge`             | Drives the site in a browser, with all three live cases, a reload and an outage           | 75 checks pass     |
| `pnpm demo:crash`               | Stops Shortpaid at three points during a real Testnet payout, restarts it, counts payouts | 3 cases, 3 payouts |

Every claim with its proof: [docs/claims.md](docs/claims.md).

## How it is built

TypeScript on Node 22, SQLite, and the Stellar SDK. Payments are read from Horizon. The provider side has a read-only
SEP-1, SEP-10 and SEP-24 adapter, tried against SDF's public Testnet anchor: 8 of 8 cases ended as written down
beforehand ([results](docs/anchor-results.md)). More in [docs/architecture.md](docs/architecture.md).

## Limits

- **Testnet only.** Mainnet is refused in code.
- **The provider is ours.** We wrote the test provider that Shortpaid pays for, and we make it miss payments on purpose.
  SDF's anchor is only read, and it never lost a correct payment while we watched.
- **The payout is test XLM.** It stands in for a real one. Nothing reaches a bank.
- **It cannot see everything.** A payout by bank, in another asset, for a different amount or to a different account is
  invisible to it.
- **The promise has conditions**: one running copy per payout account, or a provider that refuses a second claim.
- **No independent audit.** The tests and reviews are our own.

The full list is in [docs/limitations.md](docs/limitations.md).

## Documents

[Judge guide](docs/judge.md) · [Claims and proof](docs/claims.md) · [Submission text](docs/submission.md) ·
[Safety rules](docs/invariants.md) · [Limits](docs/limitations.md) · [Security](docs/security.md) ·
[Operations](docs/operations.md) · [SDK](docs/sdk.md) · [Test results](docs/results.md) · [Film](video/README.md) ·
[For coding agents](AGENTS.md)

## License and disclosure

MIT. Built in December 2026 for Stellar Hacks: Full Orbit by an AI coding agent (Claude Code) under the owner's
direction. The film's narration is a synthetic voice.
