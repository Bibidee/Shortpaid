# Distribution kit (drafts: NOTHING HAS BEEN SENT OR POSTED)

The shortest, current version for immediate use is [outreach-kit.md](outreach-kit.md).

Everything here is for the owner to send, post or run. Do not add customer names, quotes or numbers that did not
happen. Replace `<video link>` once the video is on YouTube.

## 1. Outreach message (to a wallet, anchor or payout-app integrator; owner picks recipients)

> Hi <name>, I built a small open-source tool for one specific Stellar headache: a customer's payment is confirmed on
> the ledger, but the provider's record still says "waiting for funds", and support has to sort it out by hand.
> Shortpaid flags those cases from the public ledger, refuses to guess when a payment is ambiguous, and lets one
> operator send one recovery, with a receipt anyone can verify. It runs on testnet only for now.
>
> I'm not selling anything. I'd value 15 minutes on whether this problem shows up for you, and how you handle it
> today. A 2-minute video: <video link>. Live, no wallet needed: https://shortpaid-proof.vercel.app

## 2. Discovery questionnaire (for those conversations; record answers verbatim, with permission)

1. In the last three months, how often did a customer's payment land on-chain while your system still showed it
   pending? (A number or "never", not a guess about others.)
2. How do you find out: customer complaint, monitoring, a reconciliation job, something else?
3. Who resolves it, and roughly how long does one case take?
4. Has a case ever been paid or refunded twice? What stopped or caused it?
5. What evidence does your team need before releasing money on such a case?
6. Which part would you never let a tool do automatically?
7. If a tool proposed the recovery and a person approved it, what would make you trust the proposal?
8. Do you use SEP-24 or SEP-6 callbacks, polling, or both?
9. What would we have to show before you'd try it on testnet?
10. Who else should we ask?

## 3. Five-minute usability test

The script is [`docs/usability-test.md`](../usability-test.md) (not run yet; there are no results). Summary:
participant opens the live site cold; task 1 (1 min): "Tell me what this product does"; task 2 (2 min): walk the
5-step walkthrough and say when a recovery is allowed; task 3 (1 min): verify one transaction on `/verify`; debrief
(1 min): "What would stop you trusting this?". Record what they say and where they hesitate; report every session,
including bad ones.

## 4. X launch post

> When the ledger says paid but the payment provider says pending, someone has to figure it out, and someone can pay
> twice.
>
> Shortpaid finds those payments on Stellar, refuses to guess, and sends one recovery. Two operators, same click,
> one payout. Live on testnet ⬇️
>
> <video link>
> Try it, no wallet: shortpaid-proof.vercel.app
> #Stellar #StellarHacks

## 5. X thread

1. A customer pays. Stellar confirms it in seconds. The provider's record still says "waiting for funds". On Stellar,
   SEP-24 callbacks are optional, so this can happen. Then support has to work it out by hand. 🧵
2. Shortpaid reads the provider's record and the public ledger side by side. It proposes a recovery only on exact
   evidence: exact amount, exact memo, nothing else that could match.
3. Anything ambiguous goes to a person. We ran it read-only against SDF's public test anchor: 8 of 8 pre-registered
   cases, 4 mismatches sent to review, 0 guesses.
4. Then the hard part: paying once. In a live testnet run, two operators approve the same recovery at the same
   moment. One is refused. Both press resume: one payout, the other is told "busy". Pressing again returns the same
   transaction. <video link>
5. Every resolution gets a signed receipt. Anyone can check it against the ledger: `npx -p @shortpaid/receipts
shortpaid-verify-receipt receipt.json`
6. What it isn't (yet): testnet only; recovery shown against our own provider fixture; testnet XLM, not fiat; no
   users yet. If you run a Stellar payment flow, I'd like to hear how you handle this today.
7. Code (MIT): github.com/Bibidee/Shortpaid · Live: shortpaid-proof.vercel.app · Built for #StellarHacks Full Orbit

## 6. Carousel (real screenshots)

`docs/hackathon/carousel/slide-1.png` … `slide-5.png` (1080×1350), built by `video/capture/carousel.ts` from real
screenshots of the live site and real frames of the testnet run:

1. The problem: "The ledger says paid. The provider says pending."
2. The walkthrough: what the provider said, what the ledger says, what Shortpaid decided.
3. Two operators, one payout (live testnet frame).
4. Refuses to guess (SDF test anchor, read-only).
5. Check it yourself: links, npm command, scope line.

## 7. Discord / Telegram intro (Stellar developer channels; follow each channel's rules on self-promotion)

> Hey all. I built Shortpaid for Stellar Hacks: Full Orbit: it catches payments that are confirmed on the ledger but
> still "pending" in a provider's records, refuses ambiguous cases, and allows exactly one approved recovery (two
> operators clicking at once still get one payout, shown live on testnet). Read-only check against SDF's test anchor
> included. Testnet only, open source.
> Video: <video link> · Live: shortpaid-proof.vercel.app · Code: github.com/Bibidee/Shortpaid
> If you integrate anchors or run payouts, how do you handle "paid on-chain, stuck in our system" today?

## Not done, by design

- No messages sent, no posts published, no accounts created, no domain bought.
- No customers, interviews, testimonials or adoption numbers exist; none are implied anywhere above.
