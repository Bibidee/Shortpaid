# Shortpaid — autonomous dual-cloud kit (supersedes cloud-only kit)

This is a ready-to-use handoff, not built application code or measured results.

1. Copy kit contents into the dedicated project repo. Merge the two instruction files with existing ones if needed.
2. Choose Claude Code Cloud or Codex Cloud and configure allowed repo and necessary network domains using CLOUD_SETUP.md.
3. Set the documented goal if supported and paste MASTER_PROMPT.md. Do not paste unnecessary repeated project detail.
4. The detailed product requirements are in SHORTPAID_BUILD_SPEC.md. The test/check/resume contract is in EXECUTION_PROTOCOL.md.
5. The agent must implement and run the actual checks. PROGRESS_TEMPLATE.json contains only pending statuses. Any unavailable integration must remain visibly unverified.
6. For interruptions, use the resume prompt in MASTER_PROMPT.md and the saved Git checkpoint + progress state.
