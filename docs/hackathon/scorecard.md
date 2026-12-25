# Adversarial rubric scorecard (25 Dec 2026)

Scored the way a skeptical judge would, against the published weights. Every deduction cites evidence. This is our
own estimate; it is not a judge's score and it is not a security audit.

## Working product: 24 / 30

| For                                                                                                                  | Deduction                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live site, no wallet; judge suite 39/39 on the branch build; 5 of 5 fresh desktop and mobile journeys with no errors | **−3** Recovery is only ever run against our own provider fixture (`README`, "What is real"). A judge can't see it recover from a provider we don't control                                       |
| Live testnet recovery with two concurrent operators, one payout counted on Horizon (`evidence/video/`)               | **−2** The operator workspace is a local loopback app: a judge must clone and run it, or trust the video. There is no hosted operator experience by design (it holds keys)                        |
| 132/132 live ledger re-checks today; receipt verified by the published npm verifier from an empty folder (exit 0)    | **−1** Production still shows "Could not load evidence" for a moment on every cold load of the walkthrough (5 of 5 measured today); fixed on the branch, 0 of 5, but not deployed until the merge |

## Innovation: 18 / 25

| For                                                                                                                                               | Deduction                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acts, not only reports: an at-most-once recovery keyed by the inbound ledger operation, fenced leases, envelope-before-submit, settlement by hash | **−4** Ledger-versus-provider reconciliation is not a new idea, and a close tool exists (AnchorTrace, read-only SEP-24 classification; [intel.md](intel.md)). The novelty is in the safety boundary, which is harder to see |
| Signed receipts with an independent verifier published on npm; pre-registered read-only experiment against SDF's anchor                           | **−3** No Soroban, no new Stellar primitive: uses Horizon, SEP-1/10/24 and native payments. Judges looking for on-chain novelty will mark this down                                                                         |

## Market fit: 12 / 25

| For                                                                                                                                         | Deduction                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The problem is documented in Stellar's own standards (callbacks optional, "at most one") and support pages (`docs/ecosystem-validation.md`) | **−6** No users, interviews, pilots or outside feedback ([assessment.md](assessment.md), failure checklist)                                                                              |
| Real record/ledger mismatches observed at SDF's test anchor (4 cases, sent to review)                                                       | **−4** Prevalence unknown. SDF's anchor never lost a correct payment during our run; the headline scenario (provider loses a good payment) was never observed at an independent provider |
| Clear buyer: teams integrating anchors and payout providers                                                                                 | **−3** No product presence: free subdomain, no X account, nothing posted (distribution kit drafted, unsent)                                                                              |

## Code quality: 17 / 20

| For                                                                                                                                                                  | Deduction                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Strict TypeScript, pure matcher, database-level guards; 379 tests; 64/64 mutants caught (`ea2d82a`); randomized invariant model; CI; 26 reproduced-and-fixed defects | **−2** All reviews are self-reviews by the same AI agent that wrote the code; no independent audit                                                                              |
|                                                                                                                                                                      | **−1** "At most one payout" depends on operating rules (one live deployment per database; provider claim enforcement) that the code cannot enforce alone (`docs/invariants.md`) |

## Total: 71 / 100

## What would move the score, and who can do it

| Action                                                                                                 | Likely effect           | Who                               |
| ------------------------------------------------------------------------------------------------------ | ----------------------- | --------------------------------- |
| Merge the branch (deploys the walkthrough fix; README and video live on GitHub)                        | Working product +1      | Owner authorizes                  |
| Upload the video to YouTube; link it in the form and README                                            | Ensures judges watch it | Owner                             |
| Run the 5-minute usability test with 3–5 real people and report what they said, good and bad           | Market fit +2 to +4     | Owner                             |
| Send the outreach message to a handful of real integrators; report replies honestly, including silence | Market fit +1 to +3     | Owner                             |
| Post the launch thread from a product account                                                          | Market fit +1           | Owner                             |
| Be able to explain the at-most-once design in your own words if judges ask                             | Protects code quality   | Owner (read `docs/invariants.md`) |
