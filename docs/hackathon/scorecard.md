# Rubric scorecard (25 Dec 2026, after the final refinement pass)

Our own estimate against the official Full Orbit rubric, scored the way a skeptical judge would. It is not a judge's
score and not a security audit. Rules applied: Full Orbit is open-ended ("No required theme, no required tech"), so
optional technologies (Soroban, smart accounts, ZK) are not treated as requirements; earlier themed events (ZK,
agents, Blend) are not used as the yardstick; no points are taken for a heading name when the information is there.

Starting point: the independent assessment earlier on 25 Dec gave **67/100** (working product 25, innovation 15,
market fit 11, code quality 16). Changes below move only where new evidence exists.

## Working product: 25 / 30 (unchanged)

- **For:** live no-wallet site; a live testnet run with two concurrent operators and one payout, re-checkable at
  `/verify`; 132/132 ledger re-checks; judge suite in a real browser; `pnpm install && pnpm demo` from a fresh clone.
- **−3** Recovery only ever runs against our own provider fixture; no provider we don't control has been recovered.
- **−2** The operator workspace is local (it holds keys), so a judge must clone it or trust the video.
- The video revision makes the product easier to follow, but the rubric scores the product, not the video, so no
  change.

## Innovation: 17 / 25 (+2)

- **For:** the full path from a third party's wrong record about an inbound payment to one approved, re-checkable
  recovery; at-most-once keyed by the inbound ledger operation; ambiguity refusal; envelope stored before submit;
  independent verifier on npm; a pre-registered read-only run against SDF's anchor.
- **+2** versus the earlier assessment: that score deducted for "no Soroban, no new Stellar primitive". The official
  page requires no technology, so that deduction is withdrawn.
- **−5** Ledger-versus-record reconciliation is a known idea; AnchorTrace classified SEP-24 records, and Batch Handoff
  enforces exactly-once payouts on-chain for outbound batches. Shortpaid's novelty is the safety boundary and the
  inbound recovery path, which is real but less visible than an on-chain contract.
- **−3** Judges looking for Stellar-specific depth will see Horizon, SEP-1/10/24 and native payments, used well but
  not extended.

## Market fit: 12 / 25 (+1)

- **For:** "Who it is for" is explicit; a documented production incident (a correctly memoed 2,500.5 XLM deposit
  uncredited for about 104 minutes and absent from a bridge's registry), a recent fix in SDF's Anchor Platform where
  customer payments were "never credited", and exchanges that charge fees and take days to recover memo mistakes
  (`docs/market-evidence.md`).
- **+1** versus the earlier assessment, for the incident evidence and the explicit buyer.
- **−8** No users, interviews, pilots or usability sessions. The test and outreach kit are ready, not run.
- **−3** Frequency and cost are unknown; anchors run their own observers; the reference Anchor Platform is deprecated.
- **−2** No public presence beyond the repo and site (nothing posted).

## Code quality: 17 / 20 (+1)

- **For:** strict TypeScript, pure matcher, database-level guards, 379 tests, 64/64 mutants caught, randomized
  invariant model, CI, two packages on npm.
- **+1** versus the earlier assessment: `AGENTS.md` pointed to four files that do not exist; it now gives accurate,
  runnable instructions and a repository map.
- **−2** Every review was done by the same AI agent that wrote the code; no independent audit.
- **−1** At most one payout depends on operating rules the code cannot enforce alone (`docs/invariants.md`).

## Total: 71 / 100

| Criterion       | Earlier today | Now    |
| --------------- | ------------- | ------ |
| Working product | 25            | 25     |
| Innovation      | 15            | 17     |
| Market fit      | 11            | 12     |
| Code quality    | 16            | 17     |
| **Total**       | **67**        | **71** |

## What would still move it (owner only)

| Action                                                                                | Likely effect       |
| ------------------------------------------------------------------------------------- | ------------------- |
| Run the five-minute usability test with 3–5 real people and log every result honestly | Market fit +2 to +4 |
| Send the outreach kit to a handful of integrators; log replies, including silence     | Market fit +1 to +3 |
| Set the GitHub About description and topics                                           | Discoverability     |
| Be ready to explain the at-most-once design in your own words                         | Protects the score  |
