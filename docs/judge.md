# Judge guide (about 3 minutes, no wallet, no sign-in)

Everything here is **testnet**. Labels you will see: `REPLAY` (saved evidence re-evaluated in your browser),
`LIVE TESTNET VERIFICATION` (read from the public Horizon by your browser right now), `CONTROLLED PROVIDER FIXTURE`
(the provider is ours, not an official anchor).

| Step     | Where          | What to look for                                                                                                                                                                                                                                                                      |
| -------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 (30 s) | `/demo`        | Provider sampled ~every 5 s: `pending_sender` in every sample, callback `abandoned` after 3 attempts.                                                                                                                                                                                 |
| 2 (30 s) | `/demo` step 2 | The same payment on the ledger: operation id, tx hash (link to Horizon), exact amount, memo.                                                                                                                                                                                          |
| 3 (45 s) | `/demo` step 3 | Drag the slider: before 30 s the matcher holds (`hold: WITHIN_GRACE`, no proposal); after it, `MATCHED`, proposal yes. Open "Recorded evaluations reproduced": every recorded evaluation is reproduced by the real matcher.                                                           |
| 4 (30 s) | `/demo` step 4 | One recovery tx. Try the sandbox: Operator A approves, Operator B is denied `ALREADY_RECOVERED`, execute returns the same hash, propose creates nothing. Switch the run selector to the Batch F run and pick an adverse case (wrong memo or 1-stroop short): no recovery is possible. |
| 5 (45 s) | `/verify`      | "Check every transaction a saved run declares": live reads from Horizon; then type a wrong amount for one hash and watch it fail.                                                                                                                                                     |

Then, optionally, in a terminal: `pnpm evidence:verify` (independent of the matcher), `pnpm verify:judge` (this path,
automated, including 360 px, keyboard and axe), `pnpm demo:testnet -- --scenario missed-callback --batch spike` (fresh
accounts, new real transactions).

If public testnet has been reset, saved evidence still renders, and verification reports **historical snapshot /
unavailable**, never "verified live".

Deviation from the spec's route sketch: `/record/:runId` lists the cases of one recorded run (rather than one page per
intent); per-run JSON downloads are linked there. The "interrupt callback" control is represented by the recorded
fault (step 1) rather than an interactive toggle.
