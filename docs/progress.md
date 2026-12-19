# Progress log (durable; resume from here)

Resume recipe: read `CLAUDE.md`, `kit/SHORTPAID_BUILD_SPEC.md`, `kit/EXECUTION_PROTOCOL.md`, this file and `progress/status.json`; inspect `git log`; rerun `pnpm check`. **Never repeat a verified external payout**: live runs create fresh accounts, keep secrets in git-ignored `var/`, and write redacted evidence to `evidence/`.

## Environment (recorded 2026-12-18)

- Claude Code cloud session, Linux, Node 22.23.5 (spec prefers 24, unavailable; `node:sqlite` is still flagged experimental), pnpm 10.28.0, Playwright 1.63.0 + Chromium.
- Reachable: npm, `horizon-testnet.stellar.org` (protocol 30), `friendbot.stellar.org`. `dorahacks.io` rules page returns HTTP 405: **cutoff and rubric weights are provisional**.
- No Docker, no mainnet, no real funds, **no deployment authorization**.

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

## Verified at the last checkpoint

- `pnpm check` (format, lint, typecheck, 133 tests, build): pass locally and in a fresh clone; hosted CI success.
- `pnpm verify:judge`: 30 passed, 0 failed, 0 skipped (live Horizon reachable).
- `pnpm evidence:verify`: 99 passed, 0 failed, 0 unavailable.
- Live results: `docs/results.md`. Failed or superseded attempts are kept in `evidence/attempts/`.

## Remaining (owner only)

Confirm the official rules/cutoff; confirm Vercel Hobby (non-commercial) is acceptable for the event; record the video
(script in `docs/submission.md`); collect any real feedback; decide on a release tag; submit manually.
