# Market evidence (25 Dec 2026)

This page separates three things that are easy to blur:

1. **Documented problems.** Others have written that the failure happens. This is evidence that the problem
   exists, not that anyone would use Shortpaid.
2. **Our own observations.** What we measured at SDF's public test anchor. This is evidence of the failure mode, not
   of how often it happens.
3. **Customer validation.** People who would use or pay for Shortpaid. **There is none yet.** No users, interviews,
   pilots or letters of intent. Section 5 is the plan for collecting it honestly.

Each source was opened and read on 25 Dec 2026 unless marked otherwise. Quotes are exact. The earlier standards and
support-page research is in [ecosystem-validation.md](ecosystem-validation.md) (19 Dec 2026).

## 1. Documented operational incidents (things that happened)

| Source                                                                                                                                               | Type                                                                       | What it says                                                                                                                                                                                                                                                                              | Relevance and limits                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [hot-dao/omni-sdk#15](https://github.com/hot-dao/omni-sdk/issues/15), opened 17 Nov 2026                                                             | Production incident report on a cross-chain bridge, with a mainnet tx hash | "A Stellar deposit sent to the omni deposit address with the quoted MEMO sat uncredited for ~104 minutes while other deposits in the same window cleared in ≤10 minutes. The deposit never appears anywhere in the bridge registry." The payment was 2,500.5386355 XLM, memo id 242303655 | We confirmed the transaction on public mainnet Horizon (successful, 2026-11-17 17:30:22 UTC, memo id 242303655). The closest real-world match to Shortpaid's case: the payment is on the ledger with the right memo, the provider's record doesn't show it. One case; it was eventually credited after a delay; we don't know its cost |
| [Santander UK, 25 Dec 2021](https://www.cbsnews.com/news/santander-bank-seeks-to-recover-175-million-christmas-mistake/) (CBS News/AFP, 30 Dec 2021) | Bank incident, press coverage                                              | "75,000 payments by some 2,000 corporate and commercial account holders were made twice to their recipients"; £130m ($175m); the bank blamed "a scheduling issue" and had to ask other banks to recover the money                                                                         | Not Stellar. Shows what a duplicate payout costs and why "pay once" matters                                                                                                                                                                                                                                                            |

## 2. Defects fixed in software that anchors and wallets run (things that could happen)

| Source                                                                                                          | Type                                                            | What it says                                                                                                                                | Relevance and limits                                                                              |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [stellar/anchor-platform#2061](https://github.com/stellar/anchor-platform/pull/2061), 22 Oct 2026               | Fix in SDF's reference anchor software, from a HackerOne report | "a valid memo spelled differently (base64 hash, 007) was never matched and the customer's payment was never credited"                       | Exactly the record-versus-ledger gap, in widely used software. A defect, not a count of incidents |
| [stellar/anchor-platform#2100](https://github.com/stellar/anchor-platform/pull/2100), 24 Nov 2026               | Fix in SDF's reference anchor software                          | A withdrawal without `amount_expected` meant "a one-stroop payment was credited as full funding"                                            | The opposite error (over-crediting). Shows that matching amounts to records is error-prone        |
| [stellar/anchor-platform#2091](https://github.com/stellar/anchor-platform/pull/2091), 13 Nov 2026 (read 19 Dec) | Fix in SDF's reference anchor software                          | An underpayment left "funds sat … with no record and no signal to the anchor"; after the fix "crediting remains a manual operator decision" | Manual crediting is the step Shortpaid structures                                                 |
| [Fx-Remit/Fx-Remit#100](https://github.com/Fx-Remit/Fx-Remit/issues/100), 24 Aug 2026                           | Code-review finding in an open-source remittance app            | "Persist writes hash but status stays PENDING forever — no SEP-24 → Prisma status mapping"                                                  | A design risk found by review, **not** an observed incident                                       |
| [StellarEdu/StellarEduPay#2261](https://github.com/StellarEdu/StellarEduPay/issues/2261), 17 Dec 2026           | Code-review finding in an open-source payments app              | "Restart or deploy. Every in-flight SEP-24 deposit stops being polled … the student's balance is never credited by this route"              | A design risk found by review, **not** an observed incident                                       |

## 3. Manual recovery is an operating cost today (exchange support pages)

| Exchange                                                                                                                          | Exact wording                                                                                                                                   | Fee and time                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [KuCoin](https://www.kucoin.com/support/8353401857945) (updated 13 Jul 2026)                                                      | "If you forgot or fill in the wrong Memo when making a deposit to KuCoin, the funds will not arrive in your account."                           | A service fee; "we will complete the recovery within 5 working days"            |
| [Bitget](https://www.bitget.com/support/articles/12560603811939) (published 28 Jun 2024)                                          | "If a required tag/memo is missing, your deposit will not be automatically credited. You must submit a request for manual recovery."            | "A handling fee may apply"; "typical timeline for recovery is 10 business days" |
| [CoinZoom](https://coinzoom.freshdesk.com/support/solutions/articles/43000688830-destination-tag-memo-faqs) (modified 4 Nov 2025) | "If you send funds without a memo or with an incorrect memo, your funds cannot be credited to your account."                                    | "$250 if successful"; "There is no guarantee that it will be successful"        |
| [Kraken](https://support.kraken.com/articles/360000184543-memo-for-stellar-lumens-xlm-deposits) (updated 14 Dec 2026)             | Leaving out the memo "will lead to significant delays in crediting the transaction to your account, and can be irretrievable in certain cases." | Not stated; recovery starts with a support chat                                 |

These pages cover memo mistakes by the customer. Shortpaid flags those for **review** (it never auto-recovers them),
and proposes a recovery only when the evidence is exact. The pages show that support teams already spend time on
deposits that are on the ledger but not in the record.

## 4. Our own observations

At SDF's public test anchor (`docs/anchor-results.md`), four of eight pre-registered payments left the public SEP-24
record out of step with the ledger: two wrong memos, one underpayment and one unrecorded duplicate. Shortpaid sent
all four to review with zero guesses and left the three healthy ones alone. The anchor never lost a correctly made
payment during our run, so this shows the failure mode, not its frequency.

## 5. Customer validation: none yet, and how to collect it

| What we have                                       | Count |
| -------------------------------------------------- | ----- |
| Users or pilots                                    | 0     |
| Interviews with wallet, anchor or payout-app teams | 0     |
| Usability sessions                                 | 0     |
| Outreach messages sent                             | 0     |

Ready to run, by the owner: [the five-minute usability test](usability-test.md) and
[the outreach kit](hackathon/outreach-kit.md). Report every result in
[`docs/feedback/`](feedback/README.md), including silence and negative answers. Never present an opinion as adoption.

## Counterevidence

- Anchors run their own payment observers, and SEP-29 and muxed accounts reduce memo mistakes upstream.
- One documented production incident is not a measure of frequency or cost.
- The reference Anchor Platform is deprecated; the set of teams running it will shrink.
- We have not spoken to a single operations team.
