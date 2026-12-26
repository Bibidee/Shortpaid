# Limits

What Shortpaid does not do, cannot see, or has not shown. Each item is still true today.

## The promise, and what it rests on

**At most one Shortpaid payout per customer payment.** It is not "exactly once", and it does not cover payouts made by
anyone else. It holds when:

- the ledger history Shortpaid reads is complete. If it is not, Shortpaid pays nothing;
- only one deployment runs per payout account, or the provider refuses a second claim on the same request;
- the operator uses `shortpaid restore` for backups and never runs a restored copy beside the original.

## What the "already paid" check cannot see

Before a proposal, before the provider claim, before a renewal and again just before the first submission, Shortpaid
reads the customer's payout account. It stops if that account has received the same amount of the same asset since the
customer's own payment, from any account. It cannot see:

- **a payout outside Stellar**, such as a bank transfer, cash or mobile money;
- **a different amount or asset**, such as a payout after fees, in two parts, or in another currency;
- **a payout to a different account** of the same customer;
- **a claimable balance** that the customer has not claimed, or money that arrived by merging another account;
- **a payment that lands in the last moment**, between the final check and Shortpaid's own transaction (about one
  ledger, 5 seconds);
- **why the customer was paid.** An unrelated payment of exactly the same amount also stops the case. A person then
  decides; Shortpaid has no button to override it. A payout that Shortpaid itself made for another payment by the same
  customer is recognised by its note and does not stop the case.

If the customer's history cannot be read to the end, nothing is proposed or sent.

## Known risks that remain

- **Two live copies of one database.** If a provider does not enforce claims, two deployments can race between their
  last ledger read and their submission, and both can pay. A database copied by hand, not with `shortpaid restore`,
  cannot be told apart from the original. The rule is an operating one: never run two.
- **A very long account history** (over 50 pages of 200 payments in one read) is treated as unknown. Shortpaid then
  pays nothing until it has read the rest, or a person decides.
- **Approvals last 15 minutes.** Evidence can be that old when a payout starts, although the ledger checks run again.
- **Releasing a provider's claim is manual.** An operator does it, after the case is closed as not paid.
- **Private data.** The full exception report holds the provider's references and must be handled like the provider's
  own records. A receipt carries the provider's request id in the signed statement. The ledger itself is public.
- **Keys** sit in the runner's memory and in `.env.local`. There is no hardware key storage.
- **One provider, one operator token, one machine.** The operator workspace listens on loopback only. There is no
  multi-tenant access control. The command line takes the token as an argument, so it can appear in shell history.
- **Testnet resets** erase the accounts behind saved evidence. The verifiers then say so instead of passing.

## What has not been shown

- **No official anchor runs Shortpaid.** Paying is possible only against a provider that we wrote and that we make fail
  on purpose. How often it fails says nothing about real providers.
- **No missed payment was found at a real anchor.** Shortpaid read records from SDF's public Testnet anchor, without
  acting on them. It left healthy payments alone and sent wrong or double ones to a person.
- **A payout is a Testnet XLM transfer.** It stands in for a real payout. It is not a bank delivery, and there are no
  identity or compliance checks. Mainnet is refused.
- **The waiting time must fit the provider.** Our provider gets 30 seconds. SDF's Testnet anchor took 11 to 41 seconds
  in four measurements, so it gets 120 seconds. That number is a judgement from a small sample. A provider that has
  not been measured gets no proposals.
- **The sample is small and self-made.** The same author wrote the code, the cases and the expected results. They show
  that the mechanism works, not how it performs in the wild.
- **Crash tests** stop the process at chosen points, not at every possible instruction. Lost answers and timeouts are
  tested against a simulated Horizon.
- **No independent audit.** There are automated tests and reviews by the AI agent that wrote the code.

## What it matches

Native XLM and issued assets by exact issuer, with text, id and hash memos. Payouts are native XLM only. Muxed
destinations go to a person. Path payments are not accepted as the customer's payment.

## The /live page

- It runs the real engine, but the provider is ours and both operators are the same server using two separate database
  connections.
- It needs Stellar Testnet and Friendbot. If either is down, the page says so and links to a saved run.
- The limits on repeated runs are counted per server and per address. They slow misuse down. They are not a security
  control.
- If a page is reloaded, its run finishes on the server, but the page can only read the result from the ledger.

## Checking tools

- The receipt verifier shares no product code, but it reads the same public Horizon server.
- Checksums on saved evidence catch accidental edits only. That is why the verifiers read the ledger again.
