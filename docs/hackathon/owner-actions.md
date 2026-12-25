# Owner-only actions (in order)

Nothing below has been done by the agent: each needs your account or your explicit authorization.

| #   | Action                                                                                                                                                                               | Why                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| 1   | **Revoke the npm token** that was pasted in chat (npmjs.com → Access Tokens). Optionally set up Trusted Publishing for future releases                                               | It was exposed in a conversation                                             |
| 2   | Review the branch `claude/busy-hamilton-2f955g` and **authorize the merge into `main`**                                                                                              | Deploys the walkthrough fix; puts the README and video on the default branch |
| 3   | Optional: also upload `video/out/shortpaid-demo.mp4` to YouTube if the DoraHacks form asks for a YouTube link. The site already plays it at https://shortpaid-proof.vercel.app/watch | Some forms only accept YouTube links                                         |
| 4   | Create the tag `v0.1.0` on `53c1b28`: GitHub → Releases → Draft a new release → tag `v0.1.0`, target `53c1b28` (notes: `docs/releases/v0.1.0.md`)                                    | This session's GitHub access cannot create tags or releases                  |
| 5   | Confirm on DoraHacks: deadline hour, eligibility (18+, sanctions), KYC and tax forms, and that Vercel Hobby (non-commercial) is acceptable                                           | The pages refuse automated reads                                             |
| 6   | Optional, high value: run the 5-minute usability test with 3–5 people ([distribution-kit.md](distribution-kit.md) §3) and add what they actually said                                | Market fit is the weakest score ([scorecard.md](scorecard.md))               |
| 7   | Optional: send the outreach message; post the X thread and the Discord/Telegram intro from your accounts                                                                             | Nothing has been sent                                                        |
| 8   | Turn on GitHub private vulnerability reporting (Settings → Security)                                                                                                                 | `SECURITY` contact path                                                      |
| 9   | **Submit on DoraHacks** before 29 Dec 2026, 20:00 UTC, using `docs/submission.md` (description, short description, technical explanation, links, tx hashes)                          | Submission is yours to make                                                  |

Avoid: buying a domain or paid services for this round (not authorized), mainnet, and any claim of users or results
that didn't happen.
