# Five-minute usability test (script only: not yet run, no results exist)

Goal: can someone who has never seen Shortpaid (a) say what it does within 15 seconds and (b) verify the main claim
within 3 minutes, unaided? Record answers verbatim. Do not coach. Do not count this as user validation of demand.

Setup: a laptop or phone with https://shortpaid-proof.vercel.app open on the home page. A stopwatch. No explanation.

| Time | Prompt (read exactly)                                                                 | Record                                                                   |
| ---- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 0:00 | "Look at this page for 15 seconds, then tell me in one sentence what this tool does." | Their sentence; did it mention ledger vs provider record? recovery once? |
| 0:30 | "Who do you think would use it?"                                                      | Answer verbatim                                                          |
| 1:00 | "Show me that the payment it talks about really exists on Stellar. Think aloud."      | Time to first live ✓; path taken; where they hesitated                   |
| 2:30 | "Show me that a second recovery would be refused."                                    | Did they find the video's live scene, /demo step 5 or the sandbox? Time  |
| 3:30 | "Is anything on these pages not real or not live?"                                    | Did they notice the REPLAY / FIXTURE / SNAPSHOT labels?                  |
| 4:15 | "What one thing confused you most?"                                                   | Verbatim                                                                 |
| 4:45 | "Would this be useful where you work? Why / why not?"                                 | Verbatim (opinion, not demand evidence)                                  |

Success criteria (set before testing): (a) one-sentence answer mentions both "provider record vs ledger" and "one
recovery"; (b) a live ✓ reached in ≤ 3 minutes without help; (c) the participant can name at least one label that marks
something as not live. Report every participant, including failures. Store notes in [`docs/feedback/`](feedback/README.md) with the date and
no personal data beyond a role description.
