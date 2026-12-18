# Invalid or superseded attempts (kept for honesty, not verified, not counted)

Live crash/resume scenario (`pnpm demo:crash`). Three attempts preceded the valid run in `evidence/crash/`:

1. `crash-20261218T212303Z-invalid-harness-lease`: the harness ran `resume` immediately after the kill, while the dead
   process still held its 60 s execution lease, so `resume` correctly answered `BUSY` (the fenced lease works as
   designed: another worker may not take over a live-looking lease). Later steps were blocked (`SENDER_BUSY`), no
   recovery completed, nothing was paid out, `all_pass:false`. Defect: the harness did not wait for lease expiry.
2. `crash-20261218T212441Z-harness-assertion`: after the lease fix, all three crash cases completed on the real testnet
   as intended (3 obligations, 3 payouts, one each, no duplicates after repeated `resume` and re-approval). It reported
   `all_pass:false` only because the harness asserted `stored_envelope_hash == outbound_tx_hash`, which compares two
   different quantities (sha256 of the signed envelope vs the Stellar transaction hash). The assertion was wrong.
3. `crash-20261218T212939Z-harness-assertion-repeat`: I re-ran before my edit to that assertion had actually been
   applied (a scripting error on my side), so it repeated attempt 2 with the same result and the same wrong assertion.

The assertion was then replaced by `outbound_hash_stable_across_restart` (the transaction hash recorded before the
crash equals the confirmed one) and the scenario run again. Attempts 2 and 3 are real testnet runs whose on-chain
outcome was correct; they are not counted because their harness verdict was wrong, and the final run is not
presented as the only run that happened. Test XLM spent across all attempts: a few XLM from Friendbot-funded accounts.
