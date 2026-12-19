# Submission package (DRAFT: not submitted; submission needs the owner's explicit authorization)

Event: Stellar Hacks: Full Orbit (reported window Dec 14–29, 2026). The official rules page could not be retrieved
(HTTP 405), so the **cutoff (reported 20:00 UTC Dec 29), rubric weights, eligibility and submission fields are
provisional**: a human must confirm them on the official rules before submitting. Plan: submit-ready well before the
cutoff, as the spec advises at least 24 hours.

## Short description

A customer pays on Stellar and the ledger confirms it, but the payout provider still says "waiting for funds".
Shortpaid compares the public ledger with the provider's record, surfaces the missed payment with chain evidence,
refuses anything ambiguous, and lets one authorized operator run exactly one recovery. Demonstrated on Stellar testnet
against a controlled provider fixture; the recovery is a testnet XLM transfer standing in for a payout.

## What to look at

- Public proof site (static, no wallet): live URL https://shortpaid-proof.vercel.app (Vercel Hobby, static, read-only); local:
  `pnpm build && pnpm --filter @shortpaid/web preview`.
- Real testnet hashes, from `evidence/manifest.json` / the Record page. Examples: Batch H case H-M1 customer payment
  `4a26143f7b066360e4574590d7c200b37cda76f185c46e08ec06e63e17444fbe` and recovery `0b73d29093e20c2cff6b4053963ef355ac0d5e555373aad038c92f90ace876ca`
  (explorer: `https://horizon-testnet.stellar.org/transactions/<hash>`).
- `pnpm evidence:verify` (independent re-read), `pnpm verify:judge`, `pnpm check`.
- Results with failures and non-counted attempts: `docs/results.md`.

## Rubric mapping (provisional weights; this is a map to evidence, not a self-score)

| Criterion (reported weight) | Evidence in the repo                                                                                                                                                                                                                                        | Honest caveat                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Working product (30)        | One real chain-backed journey on testnet: missed callback, detection after grace, one authorized recovery, replay refused; live kill/resume at 3 points, one payout each; public no-wallet judge path verified in a browser.                                | Provider is a fixture; payout is a proxy.                                                        |
| Innovation (25)             | Reconciliation from the ledger independent of the provider, with refusal under uncertainty (ambiguity, mismatch, stale provider) instead of retrying callbacks; recovery that stores the signed envelope first and settles unknown outcomes by stored hash. | The idea of reconciliation is not new; the contribution is the safety boundary and its evidence. |
| Market fit (25)             | Documented operator workflow (baseline 6 manual steps vs 3 commands, counted not timed) and cited, closed historical reports of missed-processing classes.                                                                                                  | **No operator or customer feedback was collected.** Demand is an unconfirmed hypothesis.         |
| Code quality (20)           | Strict TypeScript, pure matcher, DB unique constraints and triggers, 133 tests including a real multi-process race, 7/7 guard mutants caught, frozen-case lock, CI definition, docs.                                                                        | Hosted CI had not run when this was drafted; see the hand-off for the actual status.             |

## Disclosures to repeat in the submission form

Controlled provider fixture (official Anchor Platform deprecated and not run) · testnet only, no mainnet, no real
funds · outbound payment is a testnet proxy, not bank/fiat delivery · small developer-run sample, expected values
self-authored · no customers or external feedback · work done during the event window by an AI coding agent under the
owner's direction · Node 22 · static site on Vercel Hobby (personal/non-commercial plan).

## Video script (90–150 s). A video could NOT be recorded here; this is a script for the owner to record.

1. (0:00–0:15) Show the terminal: `pnpm demo:testnet -- --scenario missed-callback --batch spike`. Say: "Stellar testnet,
   fresh accounts, a provider fixture we control."
2. (0:15–0:40) A real payment lands; the provider shows `pending_sender` for 90 s and its callback is `abandoned`.
3. (0:40–1:05) Shortpaid flags it after the 30 s grace; open the proposal and the Horizon link for the exact operation.
4. (1:05–1:30) Approve once; show the recovery transaction. Try a second approval and a second execute: refused, same hash.
5. (1:30–1:50) Show the deliberate failures: wrong memo and 1-stroop underpayment are refused; the kill/resume run.
6. (1:50–2:10) `pnpm evidence:verify` and the judge site `/verify` page; end on the limitations line.

## Owner checklist (all require the owner)

- [ ] Confirm the official rules, cutoff, eligibility and submission fields.
- [ ] Decide whether to make the repository public and whether to create a release/tag (none created).
- [x] Static site deployed on Vercel Hobby (done 2026-12-19, owner-authorized). Confirm Hobby is acceptable for a prize-bearing event.
- [ ] Record the video; ask at least one person to run the judge path and record their actual feedback.
- [ ] Submit manually.
