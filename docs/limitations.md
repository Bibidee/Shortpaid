# Limitations (precise status)

- **Provider is a fixture.** We wrote it, including its retry/abandon behaviour. Baseline results (0 of 8 missed
  payments self-recovered) measure that fixture under our scenario; they are not evidence about any real provider.
- **No official Anchor Platform deployment of our own.** The Anchor Platform is deprecated (README: EOL no earlier than
  end of Q1 2027) and we never ran it. SP-ANCHOR-1 reads records from SDF's public **testnet** reference anchor
  (`testanchor.stellar.org`), which appears to run Anchor Platform 5.0.1 (its `/health`). That anchor is used as an
  independent test environment, not as evidence of demand, and nothing claims a bug in it.
- **The real-anchor integration is read-only.** Shortpaid never acts on the anchor. Recovery execution exists only
  against our own fixture. No genuine anchor-side missed record of a correct payment was observed in SP-ANCHOR-1; the
  observed discrepancies (wrong memo, underpayment, double payment) were correctly refused for review.
- **Grace must fit the provider.** SDF's test anchor took 31–40 s to record three healthy payments (3 s polling),
  longer than the frozen 30 s grace. A reading at exactly 30 s would have flagged healthy payments. Counted results use
  readings taken at least 60 s after payment; a real deployment needs a per-provider grace.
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
- **Audit risks (2026-12-19, not fixed)**: the 60 s execution lease is not renewed during a long submit loop (a second
  worker can take over, but can only resubmit the same stored envelope); the outbound `sp:` memo is not read back from
  the ledger, so duplicate protection depends on the SQLite file surviving; a provider claim is not released when a
  recovery ends in REVIEW; `resolveReview` does not check envelope expiry (it is not exposed by the CLI or API).
- **Security**: the private API is token-protected on loopback; this is not a penetration-tested system and the repo
  makes no production-security claim.
- **Independence**: the verifier shares Horizon as data source and Node built-ins with the product; it shares no
  matching code.
- **Hosting**: the static site is deployed on Vercel Hobby (https://shortpaid-proof.vercel.app). Hobby is personal/non-commercial; eligibility for a prize event is unconfirmed. `wrangler.jsonc` (Cloudflare) remains prepared, not deployed.
- **Not done / not possible here**: Node 24 (22 used), a recorded video (script provided in `docs/submission.md`), a release tag, external feedback, confirmation of the official rules page (it was not
  retrievable: HTTP 405), so the cutoff and rubric weights remain provisional.
