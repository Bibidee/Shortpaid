# Progress log (durable; resume from here)

Resume recipe: read `CLAUDE.md`, `kit/SHORTPAID_BUILD_SPEC.md`, `kit/EXECUTION_PROTOCOL.md`, this file and `progress/status.json`; inspect `git log`; rerun `pnpm check`. **Never repeat a verified external payout**: live runs create fresh accounts, keep secrets in git-ignored `var/`, and write redacted evidence to `evidence/`.

## Environment (recorded 2026-12-18)

- Claude Code cloud session, Linux, Node 22.23.5 (spec prefers 24, unavailable; `node:sqlite` is still flagged experimental), pnpm 10.28.0, Playwright 1.63.0 + Chromium.
- Reachable: npm, `horizon-testnet.stellar.org` (protocol 30), `friendbot.stellar.org`. `dorahacks.io` rules page returns HTTP 405: **cutoff and rubric weights are provisional**.
- No Docker, no mainnet, no real funds. Deployment to Vercel Hobby was later authorized by the owner (2026-12-19) for the static site.

## Slices

| #   | Slice                                                     | Status                                                              |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------- |
| 0   | Bootstrap, frozen protocol `SP-VAL-1`                     | done                                                                |
| 1   | `core`                                                    | done                                                                |
| 2   | `store`                                                   | done                                                                |
| 3   | `stellar` + `provider` + feasibility gate on real testnet | done (GO, `docs/gate.md`)                                           |
| 4   | `runner` (scan / propose / approve / resume, fault hooks) | done                                                                |
| 5   | Live batches F and H, crash/resume, mutation, baseline    | done (`docs/results.md`)                                            |
| 6   | `evidence:export` / `evidence:verify`                     | done (independent of the matcher)                                   |
| 7   | Web proof UI, `verify:judge`                              | done; deployed on Vercel Hobby (https://shortpaid-proof.vercel.app) |
| 8   | CI, docs, submission draft                                | done; hosted CI green on `caf8702fa8` (run 50394727328)             |

## UI redesign (user request)

After several iterations with the user, the judge site uses its own design: cream paper, ink, one deep teal and one coral
accent (red only as text for refusals), Bricolage Grotesque display type with Geist body and mono (self-hosted, OFL
licences in `apps/web/src/fonts/`). Home is type-first with an animated, explicitly illustrative proof timeline, the
recorded results as one sentence with count-up numbers, a sticky how-it-works column with a receipt, and ruled link rows.
All motion is disabled under reduced-motion and uses transforms/clip-path only. The CSP is unchanged and there is no behaviour
change. `pnpm check` passes; `verify:judge` passes 30/30 on repeated runs. `verify:judge` now waits for the result numbers
before counting them (an earlier run failed on that race); the assertion still requires at least 3.

## Final hackathon execution (2026-12-19, owner brief)

| Phase          | Outcome                                                                                                                                                                                                                              | Evidence                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| 1 Audit        | Clean-clone `pnpm check` pass; CI green on `4caf5a5`; `evidence:verify` 99/99 live; production deployment byte-matches a clean build; code audit found 1 fail-safe bug (fixed + regression test) and 5 doc discrepancies (corrected) | `docs/audit.md`                                                    |
| 2 Research     | Primary sources for the problem, existing mechanisms, counterevidence; positioning narrowed                                                                                                                                          | `docs/ecosystem-validation.md`                                     |
| 3 Integration  | Read-only SEP-1/10/24 adapter for SDF's testnet reference anchor (independent provider), mapped into the unchanged matcher                                                                                                           | `packages/anchor`, 18 tests                                        |
| 4 Outcomes     | SP-ANCHOR-1 pre-registered, 8/8 as expected; 2 aborted attempts recorded; anchor latency 31–40 s > 30 s grace (disclosed)                                                                                                            | `docs/anchor-results.md`, `evidence/anchor/`, `evidence/attempts/` |
| 5 Judge        | Five-point story on home; `/provider` with live re-read; testnet-down behaviour tested; `verify:judge` 37/37                                                                                                                         | `scripts/verify-judge.ts`                                          |
| 6 Contribution | SEP-24 spec issue drafted (unsent, duplicates unchecked)                                                                                                                                                                             | `docs/contribution-draft.md`                                       |
| 7 Package      | README, judge guide, submission package, rubric map, video script, usability test, outreach drafts, owner checklist                                                                                                                  | `docs/submission.md`                                               |

Incident: a Playwright timeout printed a short-lived interactive-page token for a throwaway testnet account to the
session console (not Git, not evidence). Errors are now scrubbed (`evidence/attempts/anchor-20261219T090302Z-page-timeout`).

## Release round (2026-12-19, second brief)

| Item                | Outcome                                                                                                                                                                                                                              | Evidence                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| Amount verification | Confirmed defect fixed in `/provider` and the verifier: exact stroops, exactly one matching operation; tamper copies (wrong amount, 1 stroop, unlisted file) fail; offline is "NOT verified live"                                    | `tests/amount-verification.test.ts`, `docs/audit.md` |
| Provider grace      | 30 s grace would flag healthy anchor payments (31.6–40.5 s observed): `policyForAnchor()` 120 s for the SDF test anchor, unmeasured anchors refused; SP-ANCHOR-1 stays frozen on `policy-1`                                          | `packages/anchor/src/sep24.ts`, tests                |
| Adversarial review  | Independent reviewer agent; R1 (release-blocking `/verify` claim box), B1–B3 and K3–K4 fixed with tests; K1, K2, K5, K6 disclosed                                                                                                    | `docs/audit.md`, `docs/limitations.md`               |
| Fresh checkout      | `9bd3016`: `pnpm install --frozen-lockfile`, `pnpm check` (186 tests), `evidence:verify` 124/0/0, `verify:judge` 37/37; CI `check` success (run 50478091289)                                                                         | this file                                            |
| Browser             | Preview of `9bd3016` (public, asset names identical to the clean build): six routes desktop + 375 px mobile, no overflow, no console errors; `/provider` live re-read 8/8; `/verify` claims behave; three saved runs "Live verified" | `docs/audit.md`                                      |

## Takeover round (2026-12-21, takeover brief; branch `claude/busy-hamilton-2f955g`, `main` untouched at `6abc491`)

Defect hypotheses were reproduced before being called defects (`docs/takeover/defects.md`, `tests/takeover-repro.test.ts`).

| Slice                                                   | Outcome                                                                                                                                                                                                                                                                                                                                                                               | Evidence                                                                |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| H1–H3 coverage and freshness                            | Partial scans are `LEDGER_COVERAGE_INCOMPLETE`; acknowledgement persists after a crash; omitted provider records re-read or `PROVIDER_UNAVAILABLE`                                                                                                                                                                                                                                    | `59331b3`, M8–M10                                                       |
| H7 policies                                             | `DetectionPolicy` bound by digest; uncalibrated or out-of-scope policies cannot support recovery                                                                                                                                                                                                                                                                                      | `b212198`                                                               |
| H4–H6 revalidation                                      | Re-check before claim and before first submission; envelope decoded before every submission; ledger search for a prior payout survives database loss; review closure guarded                                                                                                                                                                                                          | `6eb5ff9`, `5326721`, M11–M15                                           |
| Reports and receipts                                    | `shortpaid.exception-report/1` (allowlisted shared projection), `shortpaid.resolution-receipt/1`, signed fixture acknowledgements, independent `receipt-verify.ts`                                                                                                                                                                                                                    | `6833c8f`, `5f8f875`, M16–M20                                           |
| Modes and ports                                         | Observe/Review/Resolve; ObservationPort vs ResolutionPort; SEP-24 and import adapters are observation-only; `health()`                                                                                                                                                                                                                                                                | `b8c59a6`, M21–M23                                                      |
| H8 verifier completeness                                | Complete paged histories in the CLI and browser verifiers; N1 is a checked absence                                                                                                                                                                                                                                                                                                    | `86af794`; `evidence:verify` 132/0/0 live; `verify:judge` 37/37         |
| Performance                                             | Matcher indexed: 100k operations × 1,000 intents 11.8 s → 0.3 s on this container; identical verdicts on 5,000 random worlds versus the frozen previous matcher                                                                                                                                                                                                                       | `844fd60`, `evidence/bench/`, `tests/differential-matcher.test.ts`, M25 |
| SP-RECEIPT-1 (testnet)                                  | One 2 XLM recovery: customer tx `2d3f7056…`, payout tx `5d22a395…`, signed receipt verified live by the independent verifier (exit 0), doctored copy rejected (exit 1)                                                                                                                                                                                                                | `evidence/receipts/receipt-20261221T083520Z/`                           |
| SP-RECEIPT-1 v2 + refusals (testnet, 2026-12-21 13:46Z) | One 2 XLM recovery with a v2 receipt (obligation memo `sp:6aaaa146…`, payout tx `26c720fb…`), verified live (exit 0), doctored copy rejected (exit 1). Refusals on the real ledger: underpaid → REVIEW/AMOUNT_MISMATCH, paid twice → REVIEW/AMBIGUOUS_ONE_TO_MANY (proposals refused), database restored from a post-approval backup → REFUSED (already paid), 1 payout on the ledger | `evidence/receipts/receipt-20261221T134650Z/`                           |

| Audit documents | Assessment, evidence matrix, ADR-0001..0004, privacy model, positioning, quickstart, handover | `docs/takeover/` |
| Operator workspace | Loopback-only page: health, inbox, case detail, typed-id approval in resolve mode, receipt; reports no longer recommend a second proposal once a recovery exists | `f53106e`; `pnpm verify:workspace` 16/16 |

At `1034bef`: `pnpm check` pass (242 tests), mutation test 24/24 caught. At `f53106e`: `pnpm check` pass (244 tests),
mutation test 24/24 caught. The fixture remains a controlled fixture and
every payout is a testnet XLM stand-in. These are automated tests and an agent review, not an independent audit.

## Continuation round (2026-12-21, continuation brief; `main` at `0afb5b0` after the authorized merge, work on the branch)

| Slice                                                      | Outcome                                                                                                                | Evidence                                                                                                  |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Verifier false verifications (R1–R6)                       | Exact asset, operation source, disposition and acknowledgement checks; receipt `/2` bound to the proposal snapshot     | `afaa0a2`, M26–M33                                                                                        |
| Approval expiry after claim (R7)                           | Nothing signed past the window; audited renewal; DB-enforced                                                           | `72be990`, M34–M36                                                                                        |
| Obligation identity (R8), concurrent deployments (R9, R10) | Memo from the inbound operation; per-approval claim key; payout history re-read before first submission                | `5f9dc95`, `0e27ea5`, M37–M39                                                                             |
| REVIEW settlement and acknowledgements (R11, R12)          | Settled envelopes are confirmed; append-only acknowledgement log with backoff and dead letters                         | `92b9dec`, M40–M43                                                                                        |
| History completeness (R13)                                 | Absence concluded only from a history that starts at account creation                                                  | `67747ff`, M44–M46                                                                                        |
| Financial invariants                                       | `docs/invariants.md`; 40-seed adversarial model; M47                                                                   | `af7c66a`                                                                                                 |
| Independent providers and onboarding                       | SEP-24 and import in runner configuration; `init` / `doctor`; live read-only SEP-24 observation of SDF's test anchor   | `6fdc97a`, `7c30c4d`                                                                                      |
| Operations and security                                    | Backup/restore, rollback guard, `/readyz`, close-review; DB mode 0600; constant-time CLI token compare (R14–R19)       | `804502f`, `docs/operations.md`, `docs/security.md`                                                       |
| SDK                                                        | Packed ESM + types; an outside project verifies the real receipt                                                       | `3ee6a52`                                                                                                 |
| Testnet validation                                         | v2 receipt plus three refusals on the real ledger                                                                      | `fdb0103`, `evidence/receipts/receipt-20261221T134650Z/`                                                  |
| Workspace and public site                                  | Renew, close-review, ack retry, dead letters, scoped ids; receipts on the Verify page                                  | `b38d2ff`, `f46a7ac`, `bd3fd25`                                                                           |
| Mutation suite                                             | 46/46 caught at `f454d97`; suite green after revert (334 tests)                                                        | `68e0e70`, `evidence/mutation/results.json`                                                               |
| Benchmarks                                                 | Full lifecycle, refusal and crash-resume timings (offline; network time excluded and stated)                           | `docs/benchmarks.md`, `evidence/bench/lifecycle-20261221T141251Z.json`                                    |
| Commercial, review, handover                               | Pilot package (nothing sent), founder review, continuation-brief matrix, updated handover; stale limitations annotated | `docs/commercial/pilot-package.md`, `docs/takeover/founder-review.md`, `docs/takeover/evidence-matrix.md` |

**Merged and deployed (owner authorization, 2026-12-21):** `main` fast-forwarded `0afb5b0` → `50c3ab5`; Vercel production
deployment `dpl_3EzAXNkUzmYSe5MJ9VQH5VUofozt` READY at https://shortpaid-proof.vercel.app. A browser check of the live
site: `/`, `/verify`, `/demo`, `/provider` return 200 with no page errors, and Verify shows the receipts section with
the v2 run. These are automated tests and an agent review, not an independent audit.

## Release-hardening round (2026-12-22, final release brief; baseline `a0a03a2`, work on the branch)

| Item                                           | Result                                                                                                                                                                                                                                                                                                                | Evidence                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| A: approval expiry before the first submission | Fixed (R21)                                                                                                                                                                                                                                                                                                           | `97a7eb8`, `tests/approval-boundaries.test.ts`                        |
| B: duplicates across memo generations          | Fixed (R22)                                                                                                                                                                                                                                                                                                           | `616efdf`, `tests/receipt-verify.test.ts`                             |
| C: a 404 is not "no prior payout"              | Fixed (R23)                                                                                                                                                                                                                                                                                                           | `a51c2fd`, `tests/history-availability.test.ts`                       |
| D1: provider claim release                     | Added (R24, migration 7)                                                                                                                                                                                                                                                                                              | `c6a64bd`, `tests/claim-release.test.ts`                              |
| D2: lease heartbeat and fencing                | Fixed (R25)                                                                                                                                                                                                                                                                                                           | `11f261a`, `tests/lease-heartbeat.test.ts`                            |
| E: restored databases, deployment epochs       | Fixed (R26, migration 8)                                                                                                                                                                                                                                                                                              | `9a7a5ac`, `tests/restored-deployment.test.ts`                        |
| Mutation suite (full, clean tree)              | 63/64 at `9a7a5ac` (M34 redundant, re-pointed, caught); final run at `ea2d82a`: 64/64 caught, suite green after revert (`evidence/mutation/results.json`)                                                                                                                                                             | `evidence/mutation/results-9a7a5ac.json`                              |
| SDK                                            | `@shortpaid/core@0.1.0`, `@shortpaid/receipts@0.1.0` published (owner-authorized); registry bytes equal the build                                                                                                                                                                                                     | `docs/sdk.md`, `evidence/sdk/consumer-registry-20261222T091543Z.json` |
| Testnet validation SP-RELEASE-1                | 6/6 cases, 4 XLM of testnet payouts                                                                                                                                                                                                                                                                                   | `evidence/release-runs/release-20261222T091958Z/`                     |
| Comprehensive checks                           | `pnpm check` 379 tests; evidence:verify 132/0/0 live; verify:judge 39/0/0; verify:workspace 21/0                                                                                                                                                                                                                      | this section                                                          |
| Demo recording                                 | 53 s silent walkthrough of the release build                                                                                                                                                                                                                                                                          | `evidence/demo/`                                                      |
| Release                                        | `v0.1.0`: merged to `main` at `53c1b28` (owner-authorized); production `dpl_8xNgCeN6kuSDzXoAa5CPqKxFSWMg` READY and verified (same bundle as the local build, 6 routes, npm links, live `/provider` 8/8, no errors). Tag not created: this session cannot push tags (403); the owner runs the command in the handover | `docs/takeover/handover.md`                                           |

## Hackathon finishing round (2026-12-25; branch `claude/busy-hamilton-2f955g`, `main` unchanged at `53c1b28`)

| Item                           | Result                                                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Research                       | Rubric, deadline (29 Dec 20:00 UTC), prizes reconfirmed; two profiles, four entries and AnchorTrace reviewed (`docs/hackathon/intel.md`) |
| Rules and DQ audit             | Pass: all commits inside the window; disclosures in place (`docs/hackathon/assessment.md`)                                               |
| Walkthrough fix                | "Could not load evidence: no run" flash: production 5/5 cold loads, branch 0/5                                                           |
| Demo video                     | 1:54 narrated 1080p30 MP4, silent cut, SRT, 30 s promo, thumbnail (`video/out/`); source and licenses in `video/README.md`               |
| Live testnet run for the video | Two operators: `CONCURRENT_APPROVAL`, `BUSY`, same tx on repeat, 1 payout (`evidence/video/`); 5 takes, 10 testnet XLM, all disclosed    |
| README                         | Rebuilt as a landing page: banner, real screenshots, video, scenario, results, real vs simulated, Mermaid diagram; links checked         |
| Distribution kit               | Drafted, nothing sent (`docs/hackathon/distribution-kit.md`, carousel in `docs/hackathon/carousel/`)                                     |
| Checks                         | `pnpm check` 379 tests; evidence:verify 132/0/0 live; verify:judge 39/0/0; verify:workspace 21/0; sdk:consumer pass; 5/5 fresh journeys  |
| Scorecard                      | Self-scored 71/100 with evidence for each deduction (`docs/hackathon/scorecard.md`)                                                      |
| Owner actions                  | `docs/hackathon/owner-actions.md`                                                                                                        |

## Release 2026-12-25 (owner-authorized merge and deploy)

- `main` fast-forwarded `53c1b28` → `ca90b22` → `8bc1337`; CI green on each commit. Production deployment
  `dpl_FpQkXnFpDtUAbJKRNHRHKTdBtmvZ` (https://shortpaid-proof.vercel.app) serves bundles byte-identical to a clean build
  of `8bc1337` on all seven routes, and the video byte-identical to `video/out/shortpaid-demo.mp4`.
- Added before the merge: the `/watch` page and a "Watch demo" button in the navigation; README video links open it.
- Release gate: CI's audit failed on a new axios advisory (GHSA-6746-99mh-37fc, transitive via the Stellar SDK);
  pinned `axios >=1.22` by override. Our code uses only the SDK's signing and transaction builder, not its HTTP client.
- Pre-merge, at `52d9a25`/`ca90b22`: `pnpm check` 379 tests; mutation preflight 64/64; verify:judge 41/0 (adds
  `/watch`); verify:workspace 21/0; sdk:consumer pass; evidence:verify 132/0/0 live; audit clean; no credentials in
  tracked files.
- Video review: 4 frames around every scene boundary; captions within 59 ms of speech on average (worst 203 ms);
  voice 11.4 dB above music during speech; full transcript recovered from the mix. The player showed captions twice
  (burned-in plus default track); the track is now off by default.
- Post-deploy, on production: Watch demo in the first view on desktop and mobile; the video plays start to end;
  5/5 fresh walkthrough journeys without the error flash; the live payout verified on Horizon; SDF anchor re-read
  8 ✓ 0 ✗; 360 px and axe clean on all seven routes; every README link resolves on `main`.
- Not done (this session cannot): the `v0.1.0` tag. Not done (needs separate authorization): DoraHacks submission,
  YouTube upload, social posts.

## Final refinement round (2026-12-25, owner-authorized; branch `claude/busy-hamilton-2f955g`)

- Video, second cut: the repetitive 0:27–0:45 walkthrough pan replaced by a 2D diagram of the live run's own
  evidence (record, ledger operation, exact-match checks, proposal); readable "server response, as recorded" panels on
  the live two-operator scene; an enlarged verifier line on the receipt scene. Live footage, voice and music kept; one
  narration line (L07) rewritten. Phone-size OCR test (640×360, 0:26–1:22, every 0.5 s): 8/10 key values legible
  in 80 frames, versus 5/10 in 23 frames for the first cut, so the new cut replaced it. Loudness −13.6 LUFS (was
  −13.7); transcript recovered in order. Decisive moment now 0:52.
- Docs: `AGENTS.md` rewritten (it pointed to four files that do not exist); README gains "Who it is for", "How to
  run" (renamed), a comparison with Batch Handoff and AnchorTrace, and "The problem in the wild";
  `docs/market-evidence.md` (incident, Anchor Platform fixes, exchange recovery pages, zero customer validation);
  outreach kit, refreshed usability test, `docs/feedback/` log (0 sessions); `docs/submission.md` corrected against
  the official page; rescore 71/100 (`docs/hackathon/scorecard.md`); paste-ready `docs/hackathon/final-package.md`.
- GitHub About description and topics: the API refused (HTTP 403, "Repository settings writes are not permitted");
  owner action.
- Checks before merge: `pnpm check` 379 tests; verify:judge 41/0; evidence:verify 132/0/0 live; no credentials in
  changed files. npm untouched. Nothing submitted or sent.
- Merged (fast-forward `main` → `c3031d8`, CI green, mutation preflight 64/64) and deployed: production
  `dpl_J9RsDL5sGoagCVCxJJoaqcA2TPuG` READY. On production: the video is byte-identical to `video/out` and plays
  (114.7 s); bundle `index-DlB66i6m.js` identical to the clean build; nav "Watch demo" opens `/watch`; 360 px without
  overflow; `/verify` confirms payout `2a557c82…` (ledger 6432575); `/provider` re-read 8 ✓ 0 ✗; no console errors.

## Verified at the 2026-12-19 checkpoint

- `pnpm check` (format, lint, typecheck, 186 tests, build): pass locally (2026-12-19).
- `pnpm verify:judge`: 37 passed, 0 failed, 0 skipped (live Horizon reachable).
- `pnpm evidence:verify`: 124 passed, 0 failed, 0 unavailable (includes SP-ANCHOR-1).
- Live results: `docs/results.md`. Failed or superseded attempts are kept in `evidence/attempts/`.

## Remaining (owner only)

See the owner checklist in `docs/submission.md`: confirm rules; (merge to `main` and production deployment done 2026-12-19);
repository visibility/merge/tag; Vercel Hobby eligibility; video; optional usability test, outreach and contribution;
submit. Status: **READY_FOR_OWNER**.
