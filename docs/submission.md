# Submission package. Status: READY_FOR_OWNER (not submitted; release v0.1.0)

Submitting requires the owner's explicit authorization. Event: Stellar Hacks: Full Orbit.

**Requirements as provided by the owner (2026-12-19, copied from the event page).** The DoraHacks page itself still
returns HTTP 405 to this environment, and the separate Official Rules (who can enter, how winners are paid) were not
seen.

| Requirement                                                                                                          | Status                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Public repo with full source and a README: what it does, who it is for, how to run; say what is mocked               | Repo is public. README has the claim, "Who it is for", "How to run", and limitations naming the provider fixture as ours |
| Runs on Stellar testnet or mainnet, with contract IDs or transaction hashes                                          | Testnet only (mainnet refused in code); hashes in the README, below, and in `evidence/manifest.json`                     |
| "How to run": setup, environment variables (no secrets), the one command that starts the demo; a live link works too | `pnpm install && pnpm demo`; no environment variables needed; live link in README (production serves the release build)  |
| Demo video                                                                                                           | Narrated 1:54 MP4 at `video/out/shortpaid-demo.mp4` (owner to upload to YouTube for the form); source in `video/`        |
| Only work done during the hackathon is scored (submissions open 2026-12-14)                                          | First commit 2026-12-18                                                                                                  |
| Deadline 2026-12-29                                                                                                  | The page gives the date only; 20:00 UTC comes from a secondary source                                                    |
| Judging: working product 30, innovation 25, market fit 25, code quality 20                                           | Matches the rubric map below                                                                                             |

## Submission description (paste-ready, about 120 words)

> Stellar's transfer standards make anchor callbacks optional ("at most one" request) and leave reconciliation to
> integrators. When a provider's record says "waiting for funds" but the ledger already has the payment, someone has to
> notice. Shortpaid reads provider records and the public ledger side by side. It flags records that don't reflect
> on-ledger payments, refuses to guess when funds are ambiguous, and lets one authorized operator run exactly one
> recovery. A second approval, a replay or a crash does not cause a second payout (under the assumptions in
> `docs/invariants.md`); a live testnet run with two operators shows it. We tested it read-only against SDF's
> public testnet reference anchor: 8 of 8 pre-registered cases, 4 real record/ledger gaps refused for review, 0
> guesses. Recovery is demonstrated on testnet against our own provider fixture. Every number can be re-checked from
> the browser or with `pnpm evidence:verify`.

## Short description (one line, about 150 characters)

> Shortpaid finds Stellar payments a provider missed, proves them from the ledger, refuses ambiguity, and sends one
> recovery: two operators still get one payout.

## Technical explanation for judges (about 250 words)

> **Detection.** A pure matcher (`packages/core`, `evaluate()`) compares the provider's record with the account's
> complete Horizon payment history. It proposes only on an exact match in stroops and a canonical memo, with no other
> candidate payment and after a grace period. Anything else (wrong memo, wrong amount, one payment that could fund two
> transfers) is REVIEW, never a proposal.
>
> **One recovery.** The obligation is keyed by the inbound ledger operation, so the provider cannot create a second
> one by re-issuing an intent. SQLite `UNIQUE` constraints and generated state triggers back a compare-and-set
> approval; execution holds a fenced lease renewed by heartbeat; the payout envelope is signed and stored before
> submission, the payout history is re-read before every send, and an unknown outcome is settled by hash rather than
> re-sent. The live run in the video shows the visible result: a concurrent approval refused (`CONCURRENT_APPROVAL`),
> a concurrent resume told `BUSY`, a repeat returning the same hash, one payout on the ledger.
>
> **Proof.** Each resolution produces a signed receipt. `@shortpaid/receipts` (npm) verifies its signatures and
> re-reads the ledger, including the full payout history for that obligation, without Shortpaid's code.
>
> **Assumptions.** One live deployment per database, and a provider that enforces its claim against a second one
> (`docs/invariants.md`). Testnet only, enforced in code. Recovery is shown against our own fixture; SDF's test anchor
> is only read (8/8 pre-registered cases).

## What each kind of evidence is (read this before any number)

| Kind                                           | What it is                                                                                                                                                                                                                         | Where                                                               |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Real testnet transactions                      | Every customer payment and every recovery payout is a real Stellar **testnet** transaction from dedicated, bounded accounts. Re-readable by hash. No mainnet, no customer funds.                                                   | `evidence/manifest.json`, `evidence/anchor/*/run.json`              |
| Independently sourced reference-anchor records | SEP-24 records written by SDF's public testnet reference anchor (`testanchor.stellar.org`), not by us. Authenticated snapshots; the ledger side is re-checkable, the records are not re-fetchable without the run's throwaway key. | `evidence/anchor/anchor-20261219T090519Z`                           |
| Controlled provider failures                   | Lost callbacks, wrong memos, underpayments and duplicates in **our own provider fixture**. We wrote the fixture and its failure modes.                                                                                             | Batches F and H (`docs/results.md`)                                 |
| Read-only reconciliation                       | Against the real anchor Shortpaid only reads and classifies. It never writes to the anchor and never pays.                                                                                                                         | SP-ANCHOR-1                                                         |
| Recovery against the fixture                   | Every recovery payout (a testnet XLM transfer standing in for a payout) was made for a fixture obligation, never for an anchor record. No fiat, no real payout.                                                                    | Batches F and H, crash runs                                         |
| Measured results                               | Counts the verifier re-derives from the ledger (124 checks pass live on 2026-12-19), the anchor's observed recording latency (11.0–40.5 s, four samples), test and judge-suite results.                                            | `pnpm evidence:verify`, `docs/results.md`, `docs/anchor-results.md` |
| Unvalidated assumptions                        | How often providers miss payments in production, whether anyone would adopt this, whether 120 s grace fits the anchor beyond four samples, and that the rules below are current.                                                   | `docs/limitations.md`, `docs/ecosystem-validation.md`               |

## Problem statement (research-backed; full sources in `docs/ecosystem-validation.md`)

**Facts from the sources:**

- SEP-24 makes `on_change_callback` optional and lets an anchor send "at most one request".
- SEP-6 tells wallets to poll and to match transactions by memo.
- SEP-29 says missing memos "may result in lost funds and require manual actions from the custodial support staff".
- Kraken's support page (updated 2026-12-14) says missing memos delay crediting and can make funds "irretrievable".
- Recent fixes in the deprecated Anchor Platform describe underpayments that sat "with no record and no signal to the
  anchor". This shows the failure mode exists. It is not evidence of demand.

**Not known:**

- How often this happens.
- Who would adopt Shortpaid. No users were contacted.

## Architecture

The diagrams are in `docs/architecture.md`. In short:

1. The ledger and provider records feed into a pure, frozen matcher.
2. The matcher outputs one of: proposal, refusal or waiting.
3. A single, compare-and-set operator approval follows.
4. The signed envelope is stored before it is submitted.
5. Unknown outcomes are settled by looking up the stored hash.

The real-anchor adapter (`packages/anchor`) maps SEP-24 records into the same matcher and never acts on the anchor.

## Implementation summary

- TypeScript strict, Node 22, `node:sqlite`. No Docker.
- **Packages and apps:**
  - core: the matcher
  - store: SQLite constraints, triggers and CAS
  - stellar: Horizon access and payouts
  - anchor: SEP-1/10/24, read-only
  - provider: the fixture
  - runner: the CLI and the loopback API
  - web: the static judge site
- **Tests:** 379 (at `v0.1.0`), including:
  - a 6-process approval race
  - 40 frozen matcher cases
  - runner fault injection
  - an anchor adapter suite with SEP-10 signature checks
  - exact-stroop payment verification for the browser and the verifier, including a 1-stroop tamper and multi-operation transactions
- **Mutation testing:** every financial guard is broken once on a clean tree (64 mutants at `v0.1.0`;
  `evidence/mutation/`); a surviving mutant is analyzed and recorded, never hidden.
- **SDK on npm:** `@shortpaid/core@0.1.0`, `@shortpaid/receipts@0.1.0`; verify a receipt with
  `npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json` (`docs/sdk.md`).
- **CI:** GitHub Actions runs `pnpm check`.

## Transaction references (testnet; re-check at `https://horizon-testnet.stellar.org/transactions/<hash>`)

| What                                                      | Hash                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------ |
| Fixture: missed customer payment (H-M1)                   | `4a26143f7b066360e4574590d7c200b37cda76f185c46e08ec06e63e17444fbe` |
| Fixture: its one recovery                                 | `0b73d29093e20c2cff6b4053963ef355ac0d5e555373aad038c92f90ace876ca` |
| Anchor: healthy payment H1 (anchor completed it)          | `3b5e6c0fa300446a1e875891af191d7dca8805f20a68b586f2d4acf37cc0e350` |
| Anchor: wrong-memo payment W1 (anchor still pending)      | `ea26ea479bd13cc932d25cd4405650fd8b4fd8993780ab882bbfe1c4067d34a5` |
| Anchor: underpayment A1 (anchor still pending)            | `10e8022d9d9320e2da06457fa626f4f12ca16c48cc173cf0d8999212794f704d` |
| Anchor: double payment D1, unrecorded second              | `887832042a3d985b460432c97dfa9decccc888030f023e63984fb089a17278bb` |
| Release run: authorized recovery (case A)                 | `b13268ee150a30f0266f2abba5b4cf630656cafcf819a415eb89e8b5958b6055` |
| Release run: recovery resumed after a crash (C)           | `a130ff05da8b2130cbac1675378c58784a52f07cfe49884fdc63e13dea6c3df2` |
| Release run: original's payout beside a restored copy (E) | `af6322eaae74720c754167b92465cad4ecb23dccb6512684c9d484b41b571915` |

Every hash is listed in `evidence/manifest.json`, `evidence/anchor/*/run.json` and
`evidence/release-runs/*/run.json`.

## Verification instructions

1. **Browser:**
   - On `/provider`, press "Re-read every payment on testnet".
   - On `/verify`, paste any hash above.
2. **Terminal:** run `pnpm install && pnpm evidence:verify`. The latest run (2026-12-22) reported 132 passed, 0 failed,
   0 unavailable. A tampered file causes it to report MISMATCH.
3. **Receipts, no checkout:** `npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json` on any receipt under
   `evidence/receipts/` or `evidence/release-runs/` (exit 0 verified, 1 contradicted, 3 unavailable).
4. **Full re-run:** run `pnpm check` and `pnpm verify:judge`. To create new real transactions, run `pnpm anchor:run`.

## Before and after

| Situation                                                         | Without Shortpaid                                                                        | With Shortpaid                                                                              |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Fixture provider abandons its callback (8 missed payments)        | 0 of 8 resolved on their own within the window                                           | 7 of 7 counted cases flagged after the grace period; 7 recoveries; 0 duplicates             |
| Real anchor record does not reflect money on the ledger (4 cases) | The public record stays `pending_user_transfer_start`, or names only one of two payments | All 4 surfaced with the exact ledger operations; all refused for review; 0 guesses          |
| Healthy payments (3 real anchor + 7 fixture)                      | n/a                                                                                      | All left alone; 0 false proposals                                                           |
| Second approval, replay, or crash mid-recovery                    | n/a                                                                                      | Denied (`ALREADY_RECOVERED`) or resumed by stored hash. One payout per obligation on-chain. |

The baseline and the fixture are both ours. Operator steps are counted, not timed. We make no claim about time saved.

## Limitations

The full list is in `docs/limitations.md`. Repeat these in the form:

- Testnet only.
- Recovery is shown only against our own provider fixture.
- The payout is a testnet XLM transfer standing in for a real payout. No fiat.
- The real anchor is read-only. It runs the deprecated Anchor Platform, so it serves as a test environment, not as
  evidence of demand.
- It never lost a correct payment during our run.
- The anchor took up to 40.5 s to record payments, longer than the frozen 30 s grace. The adapter now carries a
  measured 120 s grace for that anchor and refuses unmeasured anchors; SP-ANCHOR-1 itself is reported under the
  frozen policy.
- Samples are small and expected results were written by the same author who wrote the code.
- No users or external feedback.
- Hosting is a static site on Vercel Hobby, a personal plan. The owner must confirm this is eligible.

## Three-minute judge walkthrough

See `docs/judge.md`.

## Demo video

Done: `video/out/shortpaid-demo.mp4` (1:54, 1920×1080, 30 fps, narrated, subtitles), plus a silent version, an SRT
file, a 30-second promo cut and a thumbnail. The script is `video/narration.json`; what each scene is (live, recorded
or illustration) is in `video/README.md`; the live run's evidence and every recording take are in
`evidence/video/README.md`. The decisive moment (one approval refused, one payout) lands at 0:53.

## Rubric to evidence (reported weights; this maps claims to evidence and is not a self-score)

| Criterion            | Evidence                                                                                                                                                                                                                       | Candid weakness                                                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Working product (30) | Live site; real testnet runs; one recovery per obligation, verified on-chain; crash and resume; read-only run against an independent anchor, 8/8; judge suite 37/37 including a testnet outage; exact-amount live verification | Recovery runs only against our fixture; no real provider lost a correct payment                                                               |
| Innovation (25)      | Ledger-versus-provider reconciliation that refuses ambiguity; one recovery that stores the envelope first and settles by hash; an anchor-claim cross-check                                                                     | Reconciliation as an idea is not new; what's new here is the safety boundary and the evidence behind it                                       |
| Market fit (25)      | Standards and support pages that document the gap (`ecosystem-validation.md`); real record/ledger gaps observed at SDF's anchor                                                                                                | **No users, interviews or feedback.** Prevalence unknown. Anchors run their own observers.                                                    |
| Code quality (20)    | Strict TypeScript; pure matcher; DB-level guards; 379 tests; full mutation suite; independent verifier published on npm; 26 reproduced-and-fixed defects (R1–R26); CI green                                                    | Self-review, not an independent audit; at-most-once depends on provider claim enforcement and complete Horizon history (`docs/invariants.md`) |

## Deployment

- **Production now:** `main` at `53c1b28` (release v0.1.0), deployment `dpl_8xNgCeN6kuSDzXoAa5CPqKxFSWMg`, bundle
  `index-B2RCJzSs.js`. The video, README and the walkthrough fix on `claude/busy-hamilton-2f955g` are **not** deployed
  yet; they need the owner's go-ahead to merge.
- **History:** https://shortpaid-proof.vercel.app (Vercel Hobby, static), built automatically from `main`. With the
  owner's authorization (2026-12-19) the release branch was fast-forwarded into `main` at `868c0b6`, which produced
  production deployment `dpl_Cdt2awB1wDDiFGwe9TGUqb55pwD9`. All six routes serve `index-BV3fE3f-.js` / `index-BR0zrnc3.css`, identical to a clean build;
  the live `/provider` re-read gave 8/8. The bundle contains no secret keys, tokens, loopback addresses or operator
  endpoints.
- **Alternative:** Cloudflare Workers static assets (free plan) is prepared (`apps/web/wrangler.jsonc`,
  `docs/hosting.md`) and not deployed.

## Owner checklist

- [ ] Confirm the official rules, cutoff, eligibility, the prior-work rule and the submission fields on DoraHacks.
- [x] Merge into `main` and deploy to production (authorized and done 2026-12-19, `868c0b6`).
- [x] Release v0.1.0 merged into `main` and deployed (authorized 2026-12-22, `53c1b28`).
- [ ] Create the tag `v0.1.0` (command in `docs/takeover/handover.md`; this session could not push tags).
- [ ] Confirm that Vercel Hobby (non-commercial) is acceptable for a prize event.
- [x] Narrated demo video rendered (`video/out/`).
- [x] Video playable in the browser at https://shortpaid-proof.vercel.app/watch (and as `video/out/shortpaid-demo.mp4`).
- [ ] Optional: upload to YouTube if the form requires a YouTube link.
- [ ] Authorize merging `claude/busy-hamilton-2f955g` into `main` (deploys the site fix; README and video go live on GitHub).
- [ ] Optionally run the 5-minute usability test (`docs/usability-test.md`) with real people and record what they
      actually say.
- [ ] Optionally send the outreach drafts (`docs/outreach-drafts.md`) and the contribution draft
      (`docs/contribution-draft.md`). Both are unsent.
- [ ] Submit on DoraHacks.
