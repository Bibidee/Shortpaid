# Feasibility gate (real Stellar testnet) - result: GO

Run: `evidence/runs/spike-20261218T205524Z/` (exploratory, `counted:false`, 3 cases, code at commit `f14b277`).
Purpose: before investing in the frozen batches and the proof UI, confirm the core claim can be produced on the real
public testnet with the controlled provider fixture.

| Question                                                                                  | Observation                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can a real testnet payment be missed by the fixture's callback while the ledger shows it? | Yes. S2: provider callback `abandoned` after 3 attempts; provider state stayed `pending_sender` in all 18 baseline samples; ledger op `27147371586523137` successful.                                             |
| Does Shortpaid flag it from the ledger alone?                                             | Yes, at 32.9 s after the op's ledger close time (grace G = 30 s).                                                                                                                                                 |
| Does a healthy payment stay quiet?                                                        | S1: `ALREADY_PROCESSED`, 0 false proposals.                                                                                                                                                                       |
| Is a wrong-memo payment refused?                                                          | S3: `REVIEW / MEMO_MISMATCH`, never proposed.                                                                                                                                                                     |
| One recovery only?                                                                        | Concurrent approvals: one approved, one denied. Replay approve denied; re-execute returned the same hash; re-propose `created:false`.                                                                             |
| Is the payout real and single?                                                            | `5198c8a9b737888b8846a594c4be600e956c91ddc69e24f705ef45a807e34f45`: one successful native payment, payout account -> recipient, 1.5 XLM, memo `sp:2e36fbf433a098a9`. The payout account sent exactly one payment. |
| Is it independently re-verifiable?                                                        | `pnpm evidence:verify` (shares no code with the matcher) re-reads Horizon: 15 passed, 0 failed. Tampering with a saved amount makes it fail; `--offline` refuses to claim "verified live".                        |

Decision: **GO**. Nothing here is counted toward the frozen results; Batch F and Batch H are separate runs from a clean tree.

Caveats recorded at gate time: expected values were authored by the implementer; the provider is a controlled fixture
(official Anchor Platform not run); the payout is a testnet XLM transfer, not bank delivery; ledger/container clock
offset was about 4.7 s.
