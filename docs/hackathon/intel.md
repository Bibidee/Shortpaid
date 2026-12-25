# Competitive intelligence (25 Dec 2026)

Sources: public GitHub profiles and READMEs, npm, web search. **Verified** means seen directly on a primary page
during this research. **Inferred** is our reading of it and may be wrong. Nothing here was obtained by contacting
anyone. Pages that refused automated access are marked.

## The event

| Fact                                                                                                 | Status                                                                         |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Stellar Hacks: Full Orbit, DoraHacks; $10K in XLM: 3,000 / 2,000 / 1,250 / 1,000 / 750, 6th–10th 400 | Secondary sources (lumenloop, devgrantsdaily); DoraHacks returns HTTP 405 here |
| Rubric: working product 30, innovation 25, market fit 25, code quality 20                            | Owner-provided copy of the event page and secondary sources agree              |
| Deadline 29 Dec 2026, 20:00 UTC (about 4.5 days from 25 Dec)                                         | Date on the page; the hour from a secondary source                             |
| Only work during the submission period (opened 14 Dec) counts                                        | Owner-provided copy                                                            |
| No tracks, no bounties; testnet or mainnet both accepted                                             | Secondary sources                                                              |
| Winners pass an ID check (Didit) and a W-9/W-8BEN; 18+; sanctions exclusions                         | Secondary sources; **owner to confirm on the official rules**                  |

## Profiles the owner asked about

### jennycruzy

| Verified                                                                                                                                  | Inferred                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| About 155 public repositories                                                                                                             | A prolific, hackathon-oriented builder who ships many entries                                               |
| `pendiente`: Stellar, meal cards, a `/proof` page and a no-wallet practice mode                                                           | Likely a Full Orbit entry; overlaps with our "no wallet" and "proof page" judge experience, not our problem |
| `showme`, `trueup`, `pledgebook`, `heirloom`: READMEs with "honest limits" sections, "for judges, start here", evidence with denominators | A deliberate judge-first README style; the same honesty pattern we use, so honesty alone won't separate us  |
| No win was found in the repositories we read                                                                                              | Not evidence of no wins                                                                                     |

### MrNetwork0001

| Verified                                                                                                                                                                 | Inferred                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Profile bio says "17x Hackathon Winner"                                                                                                                                  | Self-reported; we could not verify the count                                  |
| `Truvian` README claims 2nd place, Season I Applications (Telegraph); 3-minute YouTube video; "Judges, start here"; "What's real and what's simulated"; Mermaid diagrams | A strong presentation template: video first, real-vs-simulated table, diagram |
| `Salda` (Fiber hackathon): badges, screenshots, a 2:53 YouTube video, "Check it yourself in 90 seconds"                                                                  | Same template, polished                                                       |
| `ShieldSuite` claims 3rd place (no link)                                                                                                                                 | Unverified                                                                    |
| No original Stellar repository found                                                                                                                                     | May not be in this event, or may enter late                                   |

## Other Full Orbit entries found

| Entry       | What it is (verified from its README) | Presentation                         |
| ----------- | ------------------------------------- | ------------------------------------ |
| HedgeUSD    | Soroban vault                         | Banner only                          |
| Haircut     | RWA risk oracle                       | `docs/demo.mp4` (2:18), SVG diagrams |
| PensionRail | Pension payments                      | No video                             |
| OrbitPay    | USDC invoices with AI reconciliation  | No video                             |

## AnchorTrace (the closest idea)

| Verified                                                                                                                                               | Inferred                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| npm package `@anas.abubakar/anchortrace-sdk` exists (npm site refuses automated reads; search results seen)                                            | —                                                                                                 |
| Search snippets describe a read-only TS SDK, CLI and studio that classifies SEP-24 transactions (matched, pending, discrepant, ambiguous, unsupported) | Overlaps with Shortpaid's detection half                                                          |
| Its GitHub repositories now return 404                                                                                                                 | Moved, made private or deleted; we can't inspect the code, so we make no claims about its quality |

**Where Shortpaid differs**, and only where we can show it: AnchorTrace (as described) reports. Shortpaid also
**acts**: one authorized recovery, at most one payout per obligation under documented assumptions, signed receipts and
an independent verifier on npm, plus a pre-registered read-only run against SDF's anchor. We do not claim to have
invented ledger-versus-provider reconciliation.

## Intelligence matrix

| Dimension                  | Shortpaid                               | jennycruzy entries | MrNetwork0001 template    | AnchorTrace         | Other Full Orbit |
| -------------------------- | --------------------------------------- | ------------------ | ------------------------- | ------------------- | ---------------- |
| Narrated video             | Yes, 1:54, live testnet scene (2nd cut) | Not seen           | Yes, about 3 min, YouTube | Unknown             | 1 of 4           |
| Live no-wallet site        | Yes                                     | Yes (pendiente)    | Yes                       | Studio (unverified) | Mixed            |
| Real vs simulated stated   | Yes, per scene and per claim            | Yes                | Yes                       | Unknown             | Rarely           |
| Independent-party evidence | SDF test anchor, read-only, 8/8         | Not seen           | Not seen                  | Likely (SEP-24)     | Not seen         |
| Published package          | 2 on npm                                | Not seen           | Not seen                  | 1 on npm            | Not seen         |
| Users or customers         | **None**                                | Not seen           | Not seen                  | Unknown             | Not seen         |
| Product X account, domain  | **None** (vercel.app)                   | Unknown            | Unknown                   | Unknown             | Unknown          |

**Conclusion.** The judge-first template (video, "start here", real-vs-simulated, diagram) is now table stakes among
strong entrants, so Shortpaid had to match it; this round did. Our separators are the live concurrency proof, the
independent anchor run and the published verifier. Our weakest dimension against everyone is market evidence: no
users, no outside feedback, no product presence.

## Batch Handoff, in depth (25 Dec 2026, from its public README and live site; we did not run its code)

The Full Orbit entry closest to Shortpaid in vocabulary ("exactly once", "reconciliation", "receipts").

|                | Batch Handoff                                                                             | Shortpaid                                                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direction      | Outbound: a business pays its own contractors                                             | Inbound: a customer paid, a third party's record missed it                                                                                                  |
| Starting point | An owner-approved CSV batch                                                               | A provider record that disagrees with the ledger                                                                                                            |
| Exactly-once   | Soroban contract: a single-execution lock (duplicate rejected with `#1`), atomic rollback | Off-chain: obligation keyed by the inbound ledger operation, DB constraints, compare-and-set approval, fenced lease, envelope before submit, ledger re-read |
| Roles          | Owner and bookkeeper via OpenZeppelin smart-account delegation                            | Operators with a typed-id approval; a second approval refused                                                                                               |
| Reconciliation | Compares the paid batch with the original CSV in the browser                              | Decides whether a missed payment exists at all, and refuses ambiguity                                                                                       |
| Third party    | Circle testnet USDC, Varial wallet                                                        | SDF's test anchor, read-only, pre-registered                                                                                                                |
| Proof          | Public receipts, CSV download, Stellar Expert links                                       | Signed receipts, an independent verifier on npm, 132 ledger re-checks                                                                                       |
| Who it is for  | Small agencies paying contractors in USDC                                                 | Wallet, anchor and payout-app operations teams                                                                                                              |

**Where Batch Handoff is stronger:** on-chain enforcement, Stellar-native depth (Soroban, smart accounts), a polished
receipt and help site, a daily testnet workflow in CI.
**Where Shortpaid is different:** it handles money that already arrived and was missed, which Batch Handoff does not
attempt; it refuses ambiguous cases; it has been run against a provider it does not control. The two solve different
problems, so neither replaces the other. A judge comparing "exactly once" claims should see that one is enforced
on-chain for a planned batch and the other off-chain for an unplanned recovery.

## Full Orbit facts (official page, read 25 Dec 2026)

1,129 builds and 2,025 hackers registered; the gallery is private. Open-ended: "No required theme, no required
tech." Rubric 30/25/25/20; judges clone and run; claims they cannot confirm count as not done; ties go to working
product. Earlier Stellar Hacks events were themed (ZK, agents, Blend), so their winners are a guide to presentation,
not to scope.
