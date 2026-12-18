# Shortpaid — autonomous implementation prompt

Copy the following into a Claude Code or Codex Cloud task after placing this kit in the selected repository. If goal mode is available, use the matching command in CLOUD_SETUP.md first, then provide this prompt. The specification and protocol are the detailed context, so do not paste them again if the agent can read them.

---

## Mission

Own the delivery of Shortpaid for Stellar Hacks: Full Orbit. Build, test and package the project from the repository's SHORTPAID_BUILD_SPEC.md. Use the installed hackathon-build-02 skill if available, with hackathon-validate-02 for the early feasibility gate and hackathon-prove-02 for final evidence. If they are unavailable, use the self-contained specification and EXECUTION_PROTOCOL.md.

Our product helps a Stellar payment operator detect an actual testnet payment missed by a controlled provider callback, verify its identity against the ledger, and demonstrate an authorized one-time recovery. The public judge experience must let someone inspect the recorded failure, verify real Stellar operation/transaction hashes and understand why duplicate recovery is refused. A controlled provider fixture is expected; the deprecated official Anchor Platform is historical context, not a running dependency.

## Operating scope

Work in the selected Claude Code Cloud or Codex Cloud environment with ordinary Node processes, TypeScript and SQLite. No Docker, VPS, laptop, mainnet, real funds or new paid services. Target Cloudflare Free for the static judge site; Vercel Hobby is optional if eligible. Use only the repository and narrow network/credential access already authorized. Deploy or publish only if the user has explicitly authorized the target. Public endpoints must be read-only or isolated demonstration state.

## Work and verification

Read the entire specification, EXECUTION_PROTOCOL.md, and the relevant cloud setup instructions. Confirm the competition rules and deadline, inspect actual SDK/docs and environment readiness, then implement in dependency order. The first slice must prove the core hypothesis using genuine Stellar testnet transfers and a deliberately missed callback, before investing in UI. Use a healthy baseline, frozen acceptance cases and a separate verifier. If recovery is not safe, refuse it and narrow the product claim to reconciliation. Record the reason. Do not claim official-anchor execution, fiat delivery, production security or customer adoption.

Create the repository's check command, CI, evidence index, progress records and acceptance checklist as described in EXECUTION_PROTOCOL.md. Treat failed checks as work to fix. Preserve the original expectation when fixing a defect. Use exact integer amounts and real database constraints. Run normal, bad-input, duplicate, race, restart and ambiguous-submit cases. Run the product as a stranger would, including one deliberate failure and the recovery/refusal path. Preserve actual commands, outcomes, testnet receipts and limitations.

Continue working through all remaining independent tasks without routine permission requests. Update durable progress and test status at each completed slice and before a context transition. Resume from those files and Git rather than starting over. Change approach when a tool fails. If access is genuinely missing, describe the precise blocker, complete independent work, preserve evidence, and ask only for the missing permission or decision. Do not retry unsafe external effects or try to bypass restrictions.

## Done means

A clean checkout installs, builds and passes the executable checks; core genuine testnet evidence is independently verifiable; the provider fixture's baseline and fault behavior are reproducible; safety and replay tests have documented outcomes; a stranger can use the honest judge demo; README, architecture, evidence manifest, source, judge walkthrough, deployment configuration and submission draft are complete. Verify the actual deployment if authorized and possible. A blocked or reduced claim must be explicitly named, not treated as success. Do not mark a failing or unexecuted critical check as passed.

Finish with the revision, actual check results, links or file paths to evidence, precise verified scope, unresolved limitations and actual deployment status. Leave the repository ready for human review and submission. Keep working until this bounded definition is met or no permitted independent work remains.

---

## Resume prompt

Read AGENTS.md or CLAUDE.md, SHORTPAID_BUILD_SPEC.md, EXECUTION_PROTOCOL.md, docs/progress.md and progress/status.json. Inspect Git and rerun the relevant checks. Continue from the first unresolved acceptance case. Keep previous evidence and decisions intact. Complete the remaining authorized work and record actual outcomes; do not restart the project or repeat a verified external payout.
