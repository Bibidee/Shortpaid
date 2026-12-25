# Hackathon skill applied to Shortpaid (nine stages), with the compliance audit and positioning

The skill is `shaibuafeez/hackathon-skill` (MIT), `skills/competition/SKILL.md`. Each stage lists what the skill asks,
what we did this round, and what is still open. Market facts come from [intel.md](intel.md).

| #   | Stage                | What the skill asks                                          | Done                                                                                                                                       | Open                                                                          |
| --- | -------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| 1   | Brief                | Re-read the event: rubric, deadline, eligibility             | Rubric 30/25/25/20, deadline 29 Dec 20:00 UTC, about 4.5 days left; prize table; KYC and tax forms for winners                             | Owner confirms the official rules page (it refuses automated reads)           |
| 2   | Research             | Competitors, prior art, the judges' expectations             | Two profiles, four other entries, AnchorTrace ([intel.md](intel.md))                                                                       | —                                                                             |
| 3   | Rules and DQ audit   | Eligibility, timeline, reuse                                 | See the audit below: pass                                                                                                                  | Owner: eligibility (age, sanctions), the Vercel Hobby non-commercial question |
| 4   | Positioning          | One sentence a non-expert gets in 15 s; real differentiation | See "Positioning" below; README and video now open on the problem                                                                          | —                                                                             |
| 5   | Demo script          | Five beats: problem, before, trigger, aha, close; aha early  | Narrated video: problem 0:00, consequence 0:12, decision diagram 0:27, aha (refused approval, one payout) **0:52**, proof 1:06, close 1:45 | —                                                                             |
| 6   | Build and refinement | Polish what judges touch; don't add features                 | Fixed the walkthrough's "no run" flash; no new features                                                                                    | Deploying the fix needs the owner's merge                                     |
| 7   | Distribution         | Real domain, product X account, real users, community posts  | Kit written ([distribution-kit.md](distribution-kit.md)); nothing sent or published                                                        | **All of it is owner-only**: account, posts, outreach, usability sessions     |
| 8   | Bounties             | Stack sponsor bounties                                       | Not applicable: the event has no tracks or bounties                                                                                        | —                                                                             |
| 9   | Shipping             | Video and README are the product for async judges            | Video, silent cut, SRT, promo, thumbnail; README rebuilt as a landing page with real screenshots, verified links and current numbers       | YouTube upload; merge; submit                                                 |

## The skill's failure checklist, honestly

| Failure mode                                  | Status                                                                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Free subdomain, no product X account          | **Applies.** `shortpaid-proof.vercel.app`; no X account. A domain costs money, which this round excludes           |
| Nobody outside the team has seen it           | **Applies.** No users, interviews or feedback                                                                      |
| Generic UI                                    | Does not apply: a distinct visual system, checked on desktop and 360 px                                            |
| A polished video hiding an incomplete product | Does not apply: the video's central scene is an uncut live testnet run, and every number in it is re-runnable      |
| AI-written code nobody can explain            | Mitigated: architecture, invariants and ADRs are written down; the owner should still be able to explain them live |
| README buries the problem                     | Fixed this round                                                                                                   |
| No video                                      | Fixed this round                                                                                                   |
| Problem not in the video's first seconds      | Fixed: the first line states it                                                                                    |

## Originality and compliance audit

| Check                                 | Result                                                                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| All work inside the submission period | **Pass.** Every commit is dated 18–25 Dec 2026; the window opened 14 Dec                                                         |
| Code copied from competitors          | **None.** No competitor code was read into the repository; AnchorTrace's code was not even reachable                             |
| Third-party code                      | Open-source dependencies through npm under their licenses (`pnpm-lock.yaml`)                                                     |
| Video assets                          | Original music and effects; Kokoro-82M voice (Apache-2.0); OFL fonts; our own footage ([video/README.md](../../video/README.md)) |
| Testnet only, no real funds           | **Pass.** Mainnet refused in code; this round's video takes moved 10 testnet XLM from Friendbot accounts, all disclosed          |
| Secrets                               | None in Git; generated keys in git-ignored `var/`; evidence passes the redaction gate                                            |
| Disclosure of AI authorship           | README and submission say the code was written by an AI coding agent under the owner's direction                                 |
| Claims                                | No customer, adoption or partnership claims; the fixture, testnet XLM and read-only anchor scope stated wherever results appear  |

## Positioning

**For a judge in 15 seconds:** "The ledger says the customer paid. The provider says pending. Shortpaid finds out what
happened, then pays once, and two operators clicking at the same time still produce one payout."

**For an integrator:** a reconciliation guard for Stellar payment providers that turns "paid on-chain, stuck in our
system" tickets into one evidence-backed, approved, at-most-once recovery with a receipt anyone can verify.

**Not claimed:** that we recovered a payment an independent anchor lost (none was lost during our run); that testnet
XLM is a fiat payout; that "at most once" holds without the assumptions in `docs/invariants.md`; that anyone uses it.
