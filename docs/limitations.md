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
- **Grace must fit the provider.** SDF's test anchor took 31.6, 36.5 and 40.5 s to record three healthy payments (and
  11.0 s for a fourth; 3 s polling), longer than the frozen 30 s grace. A reading at 30–40 s under `policy-1` would
  have proposed a recovery for a healthy payment (a regression test shows this). SP-ANCHOR-1 itself used `policy-1`
  with a reading ≥ 60 s after payment, as pre-registered, and is reported that way. Since 2026-12-19 the adapter
  provides `policyForAnchor()`: 120 s for this anchor (about 3× the largest observed latency, from four samples) and
  no policy at all for an anchor whose latency has not been measured. 120 s is a judgement, not a guarantee.
  SP-ANCHOR-1 stays frozen on `policy-1`. _Update 2026-12-21:_ the runner now observes a SEP-24 anchor or an import
  (`SHORTPAID_PROVIDER`) with this policy, read-only (`evidence/independent/sep24-observe-20261221T133829Z`).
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
- **Audit risks (2026-12-19)**: the 60 s execution lease is not renewed during a long submit loop (a second
  worker can take over, but can only resubmit the same stored envelope) — _fixed later_ (release finding D2: a
  heartbeat renews the lease while a worker is alive, renewal is a compare-and-set on fence and holder, and a worker
  re-proves ownership before the provider claim, signing and every submission; a paused worker loses it); the outbound `sp:` memo is not
  read back from the ledger, so duplicate protection depends on the SQLite file surviving — _fixed later_ (H5, R8,
  R10: the payout account's complete history is searched for the obligation memo before the claim and before the first
  submission); a provider claim is not released when a recovery ends in REVIEW — _fixed later_ (release finding D1: an
  operator releases it after the case is closed, only on complete ledger evidence of no payout and no live envelope,
  through the provider's `resolve.release` capability or recorded as a manual release at the provider; never
  automatic); `resolveReview` does not check envelope expiry — _fixed later_ (H6: refused while a stored envelope
  could still apply; exposed as `close-review` since R18).
- **Second review risks (2026-12-19, disclosed, not changed)**: on `/provider`, a case with no payment to read (N1)
  shows ✓ because there is nothing to contradict; neither the page nor the verifier looks for _undeclared_ payments
  from the run's user account. The verifier's payout-account count reads one page of 200 plain payments (the runs
  made far fewer). _Both fixed later (H8): complete paged histories and an undeclared-payment check._ The operator CLI takes its token as an argument, so it can appear in shell history and process
  lists. Evidence checksums detect accidental edits only: anyone can recompute them, which is why the verifier
  re-reads the ledger instead of trusting them.
- **Security**: the private API is token-protected on loopback; this is not a penetration-tested system and the repo
  makes no production-security claim.
- **Independence**: the verifier shares Horizon as data source and Node built-ins with the product; it shares no
  matching code.
- **Hosting**: the static site is deployed on Vercel Hobby (https://shortpaid-proof.vercel.app). Hobby is personal/non-commercial; eligibility for a prize event is unconfirmed. `wrangler.jsonc` (Cloudflare) remains prepared, not deployed.
- **Not done / not possible here**: Node 24 (22 used), a narrated video (a silent walkthrough recording is in `evidence/demo/` since 2026-12-22; the script is in `docs/submission.md`), the release tag (`v0.1.0` is prepared and needs the owner's merge authorization), external feedback, confirmation of the official rules page (it was not
  retrievable: HTTP 405), so the cutoff and rubric weights remain provisional.
