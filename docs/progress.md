# Progress log (durable; resume from here)

Resume recipe: read `CLAUDE.md`, `kit/SHORTPAID_BUILD_SPEC.md`, `kit/EXECUTION_PROTOCOL.md`, this file and `progress/status.json`; inspect `git log`; rerun `pnpm check`. Never repeat a verified external payout: runs are keyed by run id and persist their envelopes in `var/` (ignored by Git) and their redacted public evidence in `evidence/runs/`.

## Environment (recorded 2026-12-18)

- Claude Code cloud session, Linux, Node 22.23.5 (spec prefers 24; 22 is the available LTS — type stripping and `node:sqlite` both work, `node:sqlite` is still flagged experimental), pnpm 10.28.0, Playwright 1.63.0 + Chromium preinstalled.
- Reachable: npm registry, `horizon-testnet.stellar.org` (protocol 30, passphrase `Test SDF Network ; September 2015`), `friendbot.stellar.org`. `dorahacks.io` rules page returns HTTP 405 through the session proxy (not retrievable).
- No Docker, no mainnet, no real funds, no deployment authorization given in the task.

## Rules preflight (rules-and-cloud-preflight)

- Rise In event page (retrieved 2026-12-18): Dec 14 – Dec 29, 2026, online, $10,000 in XLM to the top ten; no required theme or tech.
- Official DoraHacks rules page: **not retrievable** (405). Rubric weights (30/25/25/20) and the 20:00 UTC Dec 29 cutoff come from the specification's secondary sources and stay **provisional**. Plan: submission-ready ≥ 24 h before; a human must confirm the cutoff, eligibility and submission fields.

## Slices

| #   | Slice                                                        | Status                        |
| --- | ------------------------------------------------------------ | ----------------------------- |
| 0   | Bootstrap, frozen protocol `SP-VAL-1`                        | done                          |
| 1   | `core`: amounts, canonical memo, matcher, state machine      | done                          |
| 2   | `store`: SQLite schema, constraints, CAS, outbox             | done                          |
| 3   | `stellar` + `provider` + feasibility gate on real testnet    | done (gate: GO, docs/gate.md) |
| 4   | `runner`: scan / propose / approve / resume, fault injection | done                          |
| 5   | Live batches F and H, baseline, evidence                     | pending                       |
| 6   | `evidence:export` / `evidence:verify`                        | verifier done; export pending |
| 7   | Web proof UI, `verify:judge`                                 | pending                       |
| 8   | Mutation tests, CI, docs, submission draft                   | pending                       |

## Next action

Run frozen Batch F from a clean tree; then mutation tests (R15), code freeze, Batch H, `evidence:export`, web proof UI, CI, docs. Last verified: 131 offline tests pass; spike evidence verifies live (15/15).
