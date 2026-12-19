# Outreach drafts (NOT SENT; sending requires the owner)

No one has been contacted. These are drafts for the owner to adapt and send personally, if at all. Do not claim
any reply that has not actually been received.

## 1. Stellar developer forum / Discord (public post)

> **Detecting provider records that don't reflect on-ledger payments (testnet tool, feedback wanted)**
>
> We built Shortpaid during Stellar Hacks: Full Orbit. It compares a provider's transfer records (e.g. SEP-24) with
> the ledger and flags payments the record doesn't reflect: wrong memo, underpayment, a second identical payment, or
> a lost callback. It refuses to guess when funds are ambiguous, and recovery (when you control the provider) is
> exactly-once. Read-only test against SDF's testnet anchor: https://shortpaid-proof.vercel.app/provider
>
> Questions for anyone running an anchor, wallet or exchange integration: how do you find payments your records
> missed today? Is a 30–60 s grace realistic for your provider? What would you need before trusting a tool like this?

## 2. Direct note to an anchor or wallet integrator (owner to choose recipients)

> Hi <name>, I'm working on a small open-source tool that cross-checks a provider's SEP-24/SEP-6 records against the
> Stellar ledger and flags transfers whose record doesn't reflect a payment that's already on-chain (wrong memo,
> underpaid, duplicate). It's testnet-only for now. Would you spare 10 minutes to tell me how your team handles these
> cases today? I'm not selling anything; I'd like to know whether this is a real problem for you or already solved.

## 3. Follow-up for anyone who agrees

Send the five-minute script in `docs/usability-test.md`, or ask the two questions: "How do you detect it today?" and
"What did the last such case cost you in time?" Record answers verbatim in `docs/feedback/`.
