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

## Verified at the last checkpoint

- `pnpm check` (format, lint, typecheck, 186 tests, build): pass locally (2026-12-19).
- `pnpm verify:judge`: 37 passed, 0 failed, 0 skipped (live Horizon reachable).
- `pnpm evidence:verify`: 124 passed, 0 failed, 0 unavailable (includes SP-ANCHOR-1).
- Live results: `docs/results.md`. Failed or superseded attempts are kept in `evidence/attempts/`.

## Remaining (owner only)

See the owner checklist in `docs/submission.md`: confirm rules; authorize promoting the release preview to production (or choose Cloudflare);
repository visibility/merge/tag; Vercel Hobby eligibility; video; optional usability test, outreach and contribution;
submit. Status: **READY_FOR_OWNER**.
