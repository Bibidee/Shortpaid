# Limitations (precise status)

- **Provider is a fixture.** We wrote it, including its retry/abandon behaviour. Baseline results (0 of 8 missed
  payments self-recovered) measure that fixture under our scenario; they are not evidence about any real provider.
- **No official Anchor Platform.** It is deprecated (EOL announced no earlier than end of Q1 2027) and was not run.
  Nothing claims a missing upstream feature or any bug in it.
- **Payout is a testnet proxy.** A native XLM payment from a dedicated payout account to a dedicated recipient account.
  Not bank delivery, not fiat, no KYC, no compliance.
- **Testnet only.** Mainnet is refused in configuration. Testnet can reset; saved evidence is then a historical snapshot.
- **Small, self-authored sample.** 3 + 10 + 6 live cases and 3 crash cases; expected values were written by the same
  agent that wrote the code (self-review). No prevalence, accuracy-in-the-wild, security or adoption claim.
- **Time to flag is mostly the 30 s grace.** Operator steps are counted, not timed. No worker-savings claim.
- **Crash testing**: live runs exit the process at hook points (not an arbitrary-instruction SIGKILL). Lost submit
  response and submit timeouts are covered offline against a fake Horizon, not live. After a crash, `resume` must wait
  for the 60 s lease.
- **Matching scope**: native XLM and issued assets by exact issuer; text/id/hash memos; muxed destinations are flagged
  unsupported; path payments are not treated as satisfying.
- **Replica lag** of 1–3 ledgers is tolerated (found live in Batch F); larger regressions are refused.
- **Security**: the private API is token-protected on loopback; this is not a penetration-tested system and the repo
  makes no production-security claim.
- **Independence**: the verifier shares Horizon as data source and Node built-ins with the product; it shares no
  matching code.
- **Hosting**: the static site is deployed on Vercel Hobby (https://shortpaid-proof.vercel.app). Hobby is personal/non-commercial; eligibility for a prize event is unconfirmed. `wrangler.jsonc` (Cloudflare) remains prepared, not deployed.
- **Not done / not possible here**: Node 24 (22 used), a recorded video (script provided in `docs/submission.md`), a release tag, external feedback, confirmation of the official rules page (it was not
  retrievable: HTTP 405), so the cutoff and rubric weights remain provisional.
