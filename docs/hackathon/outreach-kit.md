# Outreach kit (drafts: NOTHING HAS BEEN SENT)

The owner chooses recipients and sends. Nothing here counts as validation until someone replies; record replies in
[`docs/feedback/`](../feedback/README.md). Never quote a reply publicly without permission.

**Who to ask:** support or operations leads at Stellar wallets, anchors and payout apps; engineers who integrate
SEP-24 or SEP-6. Public places: the Stellar developer Discord (follow its self-promotion rules), Stellar Stack
Exchange (ask a real question, not an ad), the maintainers of open-source Stellar payment apps.

## 1. Direct message (about 90 words)

> Hi <name>, a quick question from someone building on Stellar. When a customer's deposit is on the ledger but your
> system or anchor still shows it pending, how do you find and fix it today?
>
> I built an open-source testnet tool for that case: it compares the provider's record with the ledger, refuses to
> guess when a payment is ambiguous, and lets one person approve one recovery, with a receipt anyone can check.
> 2-minute video: https://shortpaid-proof.vercel.app/watch
>
> Not selling anything. Would 15 minutes, or a two-line reply, be possible?

## 2. Five questions (record answers verbatim, with permission)

1. In the last three months, how many times was a payment on the ledger while your record said pending? ("Never" is
   a useful answer.)
2. How did you find out, and who fixed it?
3. Roughly how long did one case take?
4. Has a case ever been paid or refunded twice?
5. What would a tool have to show before you let it propose a recovery?

## 3. Developer channel post

> Question for anyone running SEP-24/SEP-6 deposits: how do you catch payments that land on-chain while the anchor's
> record stays at `pending_user_transfer_start`? We measured this at SDF's test anchor (wrong memos, an underpayment,
> an unrecorded duplicate) and built an open-source testnet checker that refuses ambiguous cases:
> https://github.com/Bibidee/Shortpaid. Interested in how others handle it in production.

## 4. Five-minute usability test

The script is [`docs/usability-test.md`](../usability-test.md). Invite: "Could you give me five minutes to try a web
page and think aloud? There are no wrong answers; I'm testing the page, not you."
