# Execution protocol — persistent work with verifiable completion

The goal is to finish a bounded project through autonomous execution and durable evidence across context windows. A prompt alone cannot override usage limits, user permissions, network controls or interrupted sessions. Avoid routine confirmations and finish independent work before reporting a genuine blocker.

## Bootstrap: first context window

- Inspect the repo, preserve existing work, and record revision, available tooling, environment type, current verified event rules, official SDK docs and access preflight. Write docs/progress.md with the actual next action. Copy PROGRESS_TEMPLATE.json to progress/status.json and update it as real work occurs. Keep short notes, not conversation transcripts.
- Create a reproducible dependency/lockfile workflow, environment placeholders, .gitignore and test commands; no secrets in tracked files. Commit or checkpoint within authorized Git scope. Avoid unnecessary instructions and excessive scaffolding.
- Put the specification's acceptance cases in a versioned docs/validation.md and machine-readable progress/status.json before running comparative experiments. Record defined baseline, ground truth, thresholds, provider fixture conditions, allowed network/asset scope and known confounds. Changes to expectations must be explicit, justified, dated and reviewed. Never weaken a test to make a feature pass.
- Build the real testnet vertical slice and run the feasibility gate before building screens. If a genuinely necessary service is unavailable, complete the independent local controls and label the blocked integration. Do not substitute simulated chain records as proof.

## Work loop for each slice

1. Read the first unresolved acceptance item, latest progress note and actual Git diff.
2. Implement the smallest coherent change. Run the directly relevant tests. If they fail, inspect the failure and fix the underlying code; vary approach if repeated attempts are unproductive.
3. Run the check command appropriate to the slice, then update status and evidence locations with exact command, exit code, environment, revision and observation. Preserve failing and skipped cases, label exploratory vs frozen tests. Never fill in fake success.
4. Create a coherent checkpoint in the authorized branch or keep the actual workspace changes if push/commit is not authorized. Update progress note: what works, what is blocked, next executable command, and risks. Prefer this compact state to giant prompts.
5. Continue the next unresolved item. Save progress before automatic context compaction or time/usage interruption. New sessions start by reading the state and checking it against Git.

Do not entrust multiple agents with concurrent edits to the same files or share signer state across independent tasks. A fresh reviewer can independently inspect a committed revision if the tool and permissions allow it. Reviewer does not approve deployment/merge on behalf of the user. If parallel review is unavailable, do a separate review pass with clear distinction between independent and self-review.

## Required executable checks

Implement a single fast, deterministic command such as pnpm check, aggregating format/lint as configured, typecheck, unit tests, real local SQLite integration tests, and production build. Use the actual package scripts and pin runtime/dependencies. It must exit nonzero for any required failed or missing check and log which command failed. Keep this command free of public network calls, payment effects or live credentials. Add a distinct pnpm verify:judge (or exact documented equivalent) that starts the app in an isolated process, runs core browser journey and one negative path, verifies accessibility essentials, exits, and tears down. If browser tooling is unavailable, record exact substitute and limitation.

Add pnpm verify:testnet separately, explicit testnet-only and bounded amount, no real-money keys, with operator and durable outbox requirements from the spec. The final evidence verifier reads public transaction/operation evidence independently. Stop hooks and PR CI must never initiate transfers by default.

Configure GitHub Actions for the same deterministic check command on PRs and pushes to the permitted branch, with pinned action revisions or documented trusted versions, least-privilege read permissions and no prod secrets. Use the same lockfile and version as local/cloud. Never mark CI green until actual status is observed; local success is not hosted CI success.

## Prepare optional platform completion guard

Claude Code: if supported, use /goal with the bounded objective in CLOUD_SETUP.md. A repository Stop hook may optionally run the fast, local-only check when the project has a usable check command and the user wants it enabled. Read the current hook docs and ensure the active surface loads that config. Avoid hooking every intermediate change or running heavy testnet commands. Return the documented blocking failure status only while a fix is actionable; cap repeat attempts (e.g. three repeated identical failures), record failures and allow an honest blocked report. This does not bypass user interrupts, rate limits, API failures, access approval or explicit user requests to stop. Do not silently modify user's existing hooks or permissions. A prompt-based goal and executable CI complement each other.

Codex: use Goal mode where offered, or an ordinary task plus a resume from checkpoint. Use AGENTS.md, the check command and CI; do not assume Claude hook settings apply to Codex. Goal mode does not grant autonomy beyond the actual environment and approval policy.

For both: protect check definitions through review (and branch protection if repo owner explicitly wants that); review diffs to tests and frozen validation expectations before merging. Do not use a stop guard to rerun payment effects, hide failures or prevent the user from stopping.

## Completion gate and status semantics

Every applicable item has status pending, in_progress, passed, failed, blocked or scope_reduced. Only 'passed' with actual evidence is success. Any blocked or reduced criterion remains visible along with the reason and next permission or test needed. Completion is one of:
- VERIFIED: all critical accepted scope checks pass with evidence, including real testnet flow, safe recoverability, fresh local build and judge walkthrough. Optional deployment may remain ready but not deployed if unauthorized.
- REDUCED_SCOPE: approved or necessary safe smaller claim, fully checked for that reduced scope, original unmet claim listed. Never label equivalent to VERIFIED full recovery.
- BLOCKED: no permitted remaining work can advance the unresolved critical criterion. Report exact constraint and how to resume. If optional items are blocked, still finish required items.
- IN_PROGRESS: remaining work exists, keep going.

Review the final feature/evidence map, source diff, proof artifact redaction, CLI commands, metadata and UX from a clean checkout. Run pnpm check, judge verifier and authorized testnet verifier as separate actual commands; preserve result logs and revision. Freeze final artifact manifest with checksums, independent transaction/operation checks, limitations and truthful rubric mapping. Review build vs spec and safety constraints. Keep publishing/merging/submitting under the actual user-granted permission. Provide actual live URL only if deployed and checked. Prepared configuration is a valid output when deployment is not authorized.

## Source methods

Anthropic [prompt engineering overview](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview), [prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices) and [Rethinking Claude Code best practices](https://claude.dev/blog/rethinking-claude-code-best-practices/) (Dec 16, 2026) recommend explicit success criteria, incremental state, context management, safe environment setup, runnable checks, consistent CI and fresh review. This protocol adapts those methods to Shortpaid and Codex; it does not contain a guarantee of infinite execution.
