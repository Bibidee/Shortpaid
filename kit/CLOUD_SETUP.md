# Claude Code Cloud or Codex Cloud — setup and goal

## Common preparation

Select a dedicated Git repository and an environment with a supported Node LTS, package manager, git, and network permission for required dependency registries plus official Stellar testnet endpoints. Both products have per-task/cloud environments; neither guarantees unlimited unattended runs. Account-plan limits, permissions, outages and task time limits can pause or stop work. No additional paid hosting or containers are needed. Cloudflare Free public static site stays separate from the temporary private builder.

Unzip/copy kit files to the repo root (or tell agent exact paths). Merge AGENTS.md/CLAUDE.md with existing repo instructions, keeping only nonconflicting project context. Copy PROGRESS_TEMPLATE.json to progress/status.json only when that file does not already exist. No code or evidence should be overwritten on resumption.

Network access: permit npm registry, the current official Stellar testnet Horizon and Friendbot endpoints (verify hostnames first; commonly horizon-testnet.stellar.org and friendbot.stellar.org), plus only the required deployment or proof domains if authorized. No need to open all Internet or allow mainnet mutation. If a domain is blocked, check environment settings and continue independent work until permission arrives. Use approved secret storage for a limited Cloudflare token if deploying. Generate fresh bounded testnet keys in-session; never place them in chat or Git. A new workspace may not have old SQLite or signer state; never create a second payout to recover an unknown result.

Git access: authorize only dedicated repo, scoped working branch and commands. Public pushes/PRs, production deploys, merge, upstream communications and submit actions require authorization. For an unattended judge-ready deployment, explicitly authorize the named project and free-tier account in the task. An example user authorization if intended: “You may push the Shortpaid feature branch in my selected repo and deploy the Shortpaid public read-only demo to my connected Cloudflare Free account. Do not merge, spend money, or submit the entry.” This is optional and must reflect actual user consent.

## Claude Code Cloud

- Select the repository and cloud environment at claude.ai/code. Configure permitted domains and optional setup script in environment settings. Ensure GitHub connection and subscription/seat supports cloud sessions. Existing subscription excluded from project hosting budget.
- CLAUDE.md gives durable instructions. If skills are installed in the Claude environment, use the slash names; do not assume a skill available in ChatGPT is installed in Claude.
- Set the goal if the installed surface supports /goal, using the goal text below. Send MASTER_PROMPT.md afterwards (omit repeated detail if already present). In supported Claude sessions goal continuation uses a session-scoped completion condition; command and quota limits still apply. If /goal is unavailable, paste MASTER_PROMPT.md as a normal session prompt and resume with its resume section.
- A Stop hook is optional after pnpm check works. Ask the agent to propose an actionable, bounded, non-network, no-spend hook and verify its configuration using actual platform support; do not assume project hooks are applied on all cloud surfaces. Use standard CI and fresh review even when a hook exists.

## Codex Cloud

- Select Work in → Cloud and the dedicated repo/environment. Current Codex Cloud can configure an install script, startup skill, scoped services/network and credentials; choose only needed domains. Legacy Codex Cloud may block agent-phase Internet by default even when setup Internet works, so verify network access during the actual run.
- AGENTS.md supplies persistent repo instructions. Skills are optional; use the spec if a named skill is unavailable.
- If Goal mode or /goal is available in the selected surface, set it. Otherwise use a normal task and later reopen it or launch from the saved Git checkpoint. In supported Codex surfaces, /goal pause, /goal resume, /goal clear control the objective. Do not assume all surfaces have the feature or attempt to enable it via unsupported settings. You can explicitly choose the available goal mode in UI if present.

## Same goal text in either platform when supported

/goal Deliver the Shortpaid project in SHORTPAID_BUILD_SPEC.md and EXECUTION_PROTOCOL.md, continuing until the clean-build checks, actual Stellar testnet evidence, safe recovery/refusal controls, judge walkthrough, and truthful submission package pass their defined acceptance criteria, or a genuine authorization or technical blocker leaves no permitted work. Record progress and evidence after each slice; never bypass permissions, use real funds, or fabricate success. Deployment is optional only when authorization is absent.

Then paste MASTER_PROMPT.md. New independent sessions can use its resume prompt and the saved checkpoint. Explicit goal mode can reduce repeated “keep going” messages, but it will not defeat plan limits or execute through a denied permission.

## Official guidance (accessed Dec 18, 2026)

- Claude Code Cloud [overview](https://code.claude.com/docs/en/claude-code-on-the-web) · [cloud environments](https://code.claude.com/docs/en/cloud-environments) · [Stop hooks and goal behavior](https://code.claude.com/docs/en/hooks)
- Codex Cloud [environments](https://learn.chatgpt.com/docs/environments/cloud-environments) · [goal mode](https://learn.chatgpt.com/docs/use-cases/follow-goals) · [long-running work](https://learn.chatgpt.com/docs/long-running-work) · [AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
