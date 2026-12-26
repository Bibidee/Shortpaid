# Submission text

Ready to paste into DoraHacks. The owner submits it; nothing here has been submitted.

## Name

Shortpaid

## One line

> The customer paid on Stellar, but the record says pending. Shortpaid checks the ledger and lets you pay out once.

## Tags

Stellar, Payments, Anchors, Horizon, SEP-24, Reconciliation, Fintech, Developer Tools, TypeScript

## Links

| What   | Link                                              |
| ------ | ------------------------------------------------- |
| Try it | https://shortpaid-proof.vercel.app/live           |
| Site   | https://shortpaid-proof.vercel.app                |
| Film   | https://shortpaid-proof.vercel.app/watch          |
| Code   | https://github.com/Bibidee/Shortpaid              |
| npm    | https://www.npmjs.com/package/@shortpaid/receipts |

## Description

**The problem**

A customer pays on Stellar. The ledger confirms it. But the payout company's own payment watcher or status update missed
it, so its record still says "waiting for payment". Someone now decides by hand whether to pay the customer. Pay twice
and the money is gone.

Shortpaid is for the anchor or payout company that sends the payouts. Wallets can use the read-only mode.

**Try it: no wallet, no sign-in**

Open /live and press one button. The real product runs on Stellar Testnet in front of you:

- The provider missed the payment. Two operators approve at once. One is refused and one payout is sent.
- The customer paid the wrong amount. Shortpaid refuses and sends the case to a person.
- The provider already paid. Shortpaid stops and shows that earlier payment.

**How it works**

1. It reads the provider's record and the Stellar ledger side by side.
2. It looks for an exact match: account, asset, amount, memo and time.
3. It waits 30 seconds, in case the provider catches up.
4. It checks that the customer has not already received the same amount.
5. One operator approves. Shortpaid sends the payout and signs a receipt.

**Key features**

- At most one Shortpaid payout per customer payment, even when operators click together or the program crashes.
- It refuses when anything is unclear, and says why.
- Signed receipts that anyone can check with the verifier on npm.
- Read-only support for Stellar anchors (SEP-1, SEP-10, SEP-24).

**Tech stack**

TypeScript, Node 22, SQLite, Stellar SDK, Horizon, Friendbot, React, Vite, one Vercel Function.

**What is real**

The accounts, payments, approvals and refusals are real Testnet activity, and every transaction can be opened in a public
explorer. 406 automated tests pass. We broke 70 safeguards on purpose and the tests caught all 70. SDF's public Testnet
anchor was read in 8 test cases, and all 8 ended as we had written down beforehand.

**Limits**

- Testnet only. The payout is test XLM, not money in a bank.
- The provider that Shortpaid pays for is our own test provider, and we make it miss payments on purpose.
- It cannot see a payout made by bank, in another asset, for a different amount or to another account.
- The promise needs one running copy per payout account, or a provider that refuses a second claim.
- No independent audit, and no users yet.

Built during the event by an AI coding agent under the owner's direction.
