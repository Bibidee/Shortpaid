<p align="center"><img src="docs/img/banner.png" alt="Shortpaid: the ledger says paid, the provider says pending. Find out what happened, then pay once." width="100%"></p>

<p align="center">
  <a href="https://shortpaid-proof.vercel.app"><b>Live site (no wallet)</b></a> ·
  <a href="https://shortpaid-proof.vercel.app/watch"><b>▶ Watch the demo (1:54)</b></a> ·
  <a href="docs/judge.md">3-minute judge path</a> ·
  <a href="https://www.npmjs.com/package/@shortpaid/receipts">npm</a> ·
  Stellar <b>testnet</b> only
</p>

**A customer pays on Stellar. The ledger confirms it. The payment provider still says "waiting for funds".**
Shortpaid finds those payments, proves them from the public ledger, refuses to guess when the evidence is ambiguous,
and lets one authorized operator send **one** recovery. Two operators clicking at once still produce one payout.

[![Watch the demo: two operators approve the same recovery at once; one is refused, one payout is sent](video/out/shortpaid-thumbnail.png)](https://shortpaid-proof.vercel.app/watch)

<p align="center"><b><a href="https://shortpaid-proof.vercel.app/watch">▶ Play the narrated demo in your browser</a></b> (no account, no download) ·
<a href="video/out/shortpaid-demo.mp4">MP4 file</a> · <a href="video/out/shortpaid-promo-30s.mp4">30 s cut</a></p>

<sub>The video's live scene is a real Stellar testnet run (25 Dec 2026) against our own controlled provider fixture;
the payout is testnet XLM, not fiat. Every scene is labelled live, recorded or illustration.
[What is real in the video](video/README.md#what-is-real-recorded-or-illustrated).</sub>

## The problem

Stellar payment providers (anchors, wallets, payout apps) learn about a deposit from a callback or a status poll. On
Stellar, SEP-24 callbacks are optional, and an anchor sends "at most one". When that signal is lost, the money is on
the ledger but the provider's record never moves. Today a support agent works it out by hand: right amount? right
memo? did the customer pay twice? If they get it wrong, or two agents fix the same ticket, the money goes out twice.
Sources and counterevidence: [docs/ecosystem-validation.md](docs/ecosystem-validation.md).

## Who it is for

Operations and support teams at Stellar **wallets, anchors and payout apps** that credit customer deposits from a
callback or a status poll, and the integrators who build their reconciliation. It is most useful to the party that
does **not** run the anchor (a wallet, an integrator, a support team), or as a second opinion beside an anchor's own
payment observer. It is not a wallet and not a consumer app; end customers never see it.

## What Shortpaid does

| Step | What happens                                                                                                                       |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Reads the provider's record and the public ledger side by side                                                                     |
| 2    | Flags a payment the provider missed only on exact evidence: exact amount in stroops, exact memo, nothing else that could match     |
| 3    | Sends anything ambiguous (wrong memo, underpayment, one payment that could belong to two transfers) to a person, with zero guesses |
| 4    | Proposes one recovery with the evidence attached; an operator approves it by typing the transfer id                                |
| 5    | Sends at most one payout per ledger payment, even with concurrent operators, crashes, restarts or a restored database              |
| 6    | Issues a signed receipt that anyone can check against the ledger with a published verifier                                         |

![The walkthrough: what the provider said, what the ledger says, what Shortpaid decided](docs/img/decided.jpg)

## A scenario, live on testnet

From the run in the video ([evidence](evidence/video/README.md)):

1. Ada's provider expects **2.0000000 XLM** with memo `sp-fc14bd1c76`. She pays; the ledger confirms it in
   [`a06b79dc…37bd`](https://stellar.expert/explorer/testnet/tx/a06b79dce28d0f6504ce9142bf2b900b202e89446e00935353fbecb0eb9937bd).
   The provider's callback is dropped, so its record stays at `pending_sender`.
2. After the grace period Shortpaid finds the exact match and proposes one recovery.
3. Two operator sessions approve at the same moment. One gets `AUTHORIZED`; the other is refused with
   `CONCURRENT_APPROVAL`.
4. Both press resume. One sends the payout; the other is told `BUSY`. Pressing again returns the **same**
   transaction, [`2a557c82…1383`](https://stellar.expert/explorer/testnet/tx/2a557c82a258ed71d19efd5c87eff72df9d908f2cda81f0aa6a07617373f1383).
5. The published verifier, run from an empty folder, confirms the receipt's signatures and that the ledger holds
   exactly one payout for this obligation.

## Why it is different

Reconciliation tools report mismatches. Shortpaid also **acts on one**, and makes acting safe:

- **It refuses ambiguity.** A payment that could belong to two transfers is never recovered automatically.
- **At most one payout per obligation.** The obligation is fixed by the inbound ledger operation, not by the
  provider's id, so a re-issued intent cannot create a second one. Database constraints, compare-and-set approval, a
  fenced execution lease, a signed envelope stored before submission and a ledger re-read before every send enforce
  it. What this depends on is written down: [docs/invariants.md](docs/invariants.md).
- **Proof anyone can re-run.** Signed receipts, checked by
  [`@shortpaid/receipts`](https://www.npmjs.com/package/@shortpaid/receipts) without trusting Shortpaid.
- **Tried against a provider we don't control.** Against SDF's public test anchor, read-only, with the expected
  results written down before the run.

**Next to the closest work we could find** (public READMEs, read 25 Dec 2026; we have not run their code):

|                                                                            | Starts from                                                       | Ends with                                                                | Exactly-once enforced by                                                                |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| **Shortpaid**                                                              | A third party's record that is wrong about an **inbound** payment | One approved recovery and a receipt anyone can verify against the ledger | Off-chain guards keyed by the ledger operation, plus a ledger re-read before every send |
| AnchorTrace (described in search results; its repositories now return 404) | SEP-24 records                                                    | A classification (matched, pending, discrepant, ambiguous)               | Does not pay                                                                            |
| Batch Handoff (Full Orbit entry)                                           | The business's own **outbound** payroll batch                     | A delegated, one-time batch payout and a CSV comparison                  | A Soroban contract and smart-account delegation                                         |

The part we could not find elsewhere is the whole path: detect the missed inbound payment from public data, refuse
when it is ambiguous, then perform one approved recovery whose result anyone can re-check. Batch Handoff's on-chain
exactly-once for outbound batches is a genuine strength Shortpaid does not have; the two solve different problems.

## Verified results

| Result                                                                                               | How to re-check                                                    | Source                                                                |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| **379** automated tests pass                                                                         | `pnpm check` (no network, no secrets)                              | re-run 25 Dec 2026                                                    |
| **64 of 64** deliberately broken safeguards caught                                                   | `node scripts/mutation-test.ts` (clean tree)                       | [evidence/mutation](evidence/mutation) (commit `ea2d82a`, 0 survived) |
| **132 of 132** ledger checks of every saved run pass, live                                           | `pnpm evidence:verify`                                             | re-run 25 Dec 2026, 0 failed, 0 unavailable                           |
| **8 of 8** pre-registered cases as expected against SDF's test anchor (read-only)                    | `/provider` page, "Re-read every payment"                          | [docs/anchor-results.md](docs/anchor-results.md)                      |
| On that anchor: 3 healthy payments left alone; 4 records that missed money sent to review, 0 guesses | same                                                               | same                                                                  |
| Fixture runs: 7 of 7 missed payments flagged, 0 of 7 healthy ones proposed, 0 duplicate payouts      | `pnpm demo:testnet`                                                | [docs/results.md](docs/results.md)                                    |
| Kill and resume at 3 crash points: exactly 3 payouts                                                 | `pnpm demo:crash`                                                  | [evidence/crash](evidence/crash)                                      |
| Live two-operator run: 1 approval refused, 1 `BUSY`, repeat returns the same tx, 1 payout on ledger  | `npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json` | [evidence/video](evidence/video/README.md)                            |

![SDF's test anchor, re-read live: healthy payments left alone, mismatches sent to review](docs/img/anchor.jpg)

## What is real and what is simulated

| Real                                                                      | Controlled or simulated                                                     |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Stellar **testnet** ledger and Horizon; every hash in this README         | The provider that Shortpaid **recovers** against is our own fixture         |
| SDF's public test anchor, which we only **read**                          | The payout is a **testnet XLM** transfer standing in for a payout. Not fiat |
| The matcher, state machine, store, runner and verifier in this repository | The missed callback is injected on purpose                                  |
| Two real browser sessions in the live run                                 | Demo customers ("Ada") are illustrations                                    |

We have **not** recovered a correctly submitted payment that an independent anchor lost: that anchor never lost one
during our run, and we cannot cause it to. We have no users or pilots yet.

## The problem in the wild

Documented by others (sources and their limits: [docs/market-evidence.md](docs/market-evidence.md)):

- A production bridge reported a **2,500.5 XLM** mainnet deposit with the correct memo that sat uncredited for about
  104 minutes and never appeared in its registry ([hot-dao/omni-sdk#15](https://github.com/hot-dao/omni-sdk/issues/15)).
- SDF's own Anchor Platform fixed a defect where a valid memo written in another form meant "the customer's payment
  was never credited" ([anchor-platform#2061](https://github.com/stellar/anchor-platform/pull/2061)).
- Exchanges run manual recovery desks for missing memos: KuCoin "the funds will not arrive in your account"
  (a fee, 5 working days); Bitget "will not be automatically credited" (about 10 business days); CoinZoom charges
  $250 per attempt.
- Outside Stellar, a scheduling fault made Santander UK pay 75,000 payments twice on Christmas Day 2021, about £130m
  ([CBS News](https://www.cbsnews.com/news/santander-bank-seeks-to-recover-175-million-christmas-mistake/)).

**What this is not:** customer validation. Nobody has used Shortpaid, and we don't know how often the problem costs
money. We have no users, interviews or pilots yet.

## How it fits Stellar

- **Horizon**: complete paginated payment history per account; transaction, operation and memo checks; the payout
  is a native payment with a memo derived from the obligation (`sp:` + 16 hex).
- **SEP-1, SEP-10, SEP-24**: a read-only anchor adapter (allow-listed hosts, testnet only, token redaction) that
  reads transaction records and cross-checks the anchor's own ledger claims.
- **Friendbot** funds throwaway testnet accounts for the live scripts. Mainnet is refused in code.

## Architecture

```mermaid
flowchart TD
  P[Provider record<br/>fixture or SEP-24 anchor] --> M
  H[Horizon<br/>Stellar testnet] --> M
  M[Matcher<br/>exact amount, memo,<br/>ambiguity refusal, grace] -->|exact match| R[Proposal]
  M -->|ambiguous| V[REVIEW: a person decides]
  R -->|operator approves, typed id| A[AUTHORIZED]
  A -->|claim, sign, store envelope,<br/>re-read ledger| S[SUBMISSION_PENDING]
  S --> F[FINAL_CONFIRMED]
  S -->|unknown outcome| U[RECONCILE] --> F
  F --> RC[Signed receipt] --> VF[Published verifier<br/>reads Horizon]
```

| Part                | What it does                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `packages/core`     | Pure matcher `evaluate()`: exact stroops, canonical memo, ambiguity refusal, grace; recovery state machine |
| `packages/store`    | SQLite with unique constraints and triggers, compare-and-set approval, fenced lease, append-only audit     |
| `packages/stellar`  | Bounded Horizon client, payment parser, payout builder (signed envelope stored before submit)              |
| `packages/anchor`   | Read-only SEP-1/10/24 adapter                                                                              |
| `packages/provider` | The controlled provider fixture (callbacks, fault injection, atomic recovery claim)                        |
| `packages/receipts` | Receipt signing and the independent verifier published on npm                                              |
| `apps/runner`       | CLI and private operator workspace (loopback, token): scan, propose, approve, resume                       |
| `apps/web`          | Public site: static, no keys, read-only, CSP-locked to Horizon testnet                                     |

More: [docs/architecture.md](docs/architecture.md).

## Check it yourself

No wallet, no account, no secrets:

1. Open **https://shortpaid-proof.vercel.app**, watch the demo, then follow the 5-step walkthrough.
2. On `/verify`, paste a hash from this README. Your browser asks Horizon directly.
3. On `/provider`, press "Re-read every payment on testnet" to re-check the anchor cases live.
4. Verify a receipt without cloning anything:
   ```bash
   npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json   # receipt.json from evidence/video/<run>/
   ```

## How to run

Requirements: Node 22+ and pnpm 10. No Docker, no environment variables.

```bash
pnpm install && pnpm demo     # builds everything and serves the site at http://localhost:4173
```

| Command                                                         | What it does                                                                     |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `pnpm check`                                                    | Format, lint, typecheck, 379 tests, build. No network, no payments, no secrets   |
| `pnpm verify:judge`                                             | Drives the built site in Chromium: replay, live verify, anchor page, axe, 360 px |
| `pnpm evidence:verify`                                          | Re-reads every declared transaction from public testnet, without product code    |
| `pnpm anchor:run`                                               | **Live**, read-only run against SDF's test anchor (throwaway account)            |
| `pnpm demo:testnet -- --scenario missed-callback --batch spike` | **Live** fixture run with one real testnet recovery                              |
| `pnpm demo:crash`                                               | **Live**: kill mid-recovery at three points, resume, count payouts               |

Live commands create and fund their own throwaway testnet accounts with Friendbot. Generated keys stay in the
git-ignored `var/` folder; evidence passes a redaction gate before it is written.

## SDK

[`@shortpaid/core`](https://www.npmjs.com/package/@shortpaid/core) (the matcher and state machine) and
[`@shortpaid/receipts`](https://www.npmjs.com/package/@shortpaid/receipts) (receipt types and the verifier), version
0.1.0. Neither holds keys or moves funds. Install and checksums: [docs/sdk.md](docs/sdk.md).

## Security assumptions and limits

- **Testnet only**, enforced in code. No mainnet, no real funds.
- "At most one payout" holds under the stated assumptions: one live deployment per database (a restored copy must go
  through `shortpaid restore`), and, against a second deployment, a provider that enforces its claim. Without that,
  the residual window is documented in [docs/takeover/defects.md](docs/takeover/defects.md).
- A grace period is a detection policy, not a promise that the provider won't process the payment later. SDF's test
  anchor took up to 40.5 s to record a healthy payment; its adapter uses a measured 120 s grace and refuses anchors it
  has not measured.
- Automated tests and agent-run reviews are not an independent professional security audit.
- Full list: [docs/limitations.md](docs/limitations.md), [docs/security.md](docs/security.md).

## Documents

[Judge path](docs/judge.md) · [Submission](docs/submission.md) · [Invariants](docs/invariants.md) ·
[Anchor protocol](docs/anchor-protocol.md) · [Anchor results](docs/anchor-results.md) · [Fixture results](docs/results.md) ·
[Operations](docs/operations.md) · [Audit](docs/audit.md) · [Video source](video/README.md) ·
[Hackathon notes](docs/hackathon/README.md)

## License and disclosure

MIT. Built during **Stellar Hacks: Full Orbit** (December 2026), by an AI coding agent (Claude Code) working under
the owner's direction; every commit is in the window and in this history. The demo narration is a synthetic voice.
