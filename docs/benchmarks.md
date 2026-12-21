# Benchmarks (continuation brief step 19)

Measurements on one machine, not targets or guarantees. Single runs on a shared cloud container (Intel Xeon
2.10 GHz, 4 cores, 16 GiB, Node 22.23.5) at revision `68e0e70` plus the uncommitted lifecycle script, which was
committed right after the run. Expect run-to-run variance; the 1-recovery row is a single sample.

## Full lifecycle (`pnpm bench:lifecycle`)

`evidence/bench/lifecycle-20261221T141251Z.json`. The real runner (Reconciler, SQLite files) drives the provider
fixture and a fake Horizon over loopback HTTP. Every run checks its outcome: exactly N payouts on the ledger and N
acknowledgements, no payout on the refusal path, and exactly one payout after crash and resume.

| Recoveries in one world | Scan (ms) | Propose + approve + execute per recovery, median / p95 (ms) | Execute alone, median (ms) |
| ----------------------- | --------- | ----------------------------------------------------------- | -------------------------- |
| 1                       | 14.5      | 63.6 / 63.6                                                 | 48.9                       |
| 10                      | 20.8      | 45.1 / 50.9                                                 | 32.0                       |
| 50                      | 33.2      | 53.9 / 60.8                                                 | 33.4                       |

Execute includes both ledger guards (before the claim and before the first submission), the provider claim, signing,
submission, confirmation and the provider acknowledgement.

- **Refusal** (underpaid payment, 10 repetitions): scan median 6.8 ms; the proposal is refused in a median 3.3 ms, and
  nothing is paid.
- **Crash after submission, then resume** (10 repetitions): median 8.3 ms, p95 11.2 ms, ending with one payout. The
  crash is simulated in-process, so the execution lease is released on the way out. A killed process leaves the lease
  held, and a real resume first waits up to 60 s for it (`docs/limitations.md`); that wait is not in these numbers.

**What these numbers exclude:** Stellar network time. On testnet a ledger closes about every 5 s, and every guard is
a Horizon round trip. The detection grace (30 s for the fixture, 120 s for SDF's test anchor) dominates the time to
flag. The bounded testnet run `evidence/receipts/receipt-20261221T134650Z` took 85 s from start to finish, including
the grace, three refusal scenarios and receipt verification. Shortpaid's own processing is milliseconds; time to
recovery is set by the grace, the operator and the network.

## Matcher and store at ledger scale (`pnpm bench`)

`evidence/bench/bench-20261221T141254Z.json` (1,000 intents):

| Ledger operations | Ingest (ms) | Evaluate (ms) | Load + evaluate + save (ms) |
| ----------------- | ----------- | ------------- | --------------------------- |
| 10,000            | 87.8        | 45.4          | 114.8                       |
| 100,000           | 829.2       | 193.4         | 881.5                       |

Earlier runs (`evidence/bench/bench-20261221T08*.json`) are kept unchanged.
