# Founder-level product review (continuation brief step 26)

Written by the agent that built most of this code, so it is a self-review with the bias that implies. It is meant
to help the owner decide what Shortpaid is and what to do next, not to grade the work.

## What Shortpaid actually is today

A reconciliation tool for Stellar payment flows. It compares a provider's transfer records with the ledger, finds
payments the records do not reflect, and refuses whenever the evidence is incomplete or ambiguous. For a provider that
offers an atomic claim, it can run exactly one operator-approved recovery per obligation and prove afterwards, with
a signed receipt anyone can re-check against the ledger, what happened.

The hard part, and the part worth keeping, is **refusal discipline**: incomplete history, an approval past its
window, a restored database, a second instance, a provider that reissues ids, or an envelope of unknown fate all
stop the case rather than pay. These have been reproduced as defects and fixed (`docs/takeover/defects.md`, H1–H10
and R1–R20), checked by property tests over randomized crash and restart schedules (`docs/invariants.md`), and by a
mutation suite that breaks each guard.

## What is strong

- **The safety core.** One obligation key derived from the inbound ledger operation, ledger re-reads before claim and
  before first submission, a provider claim key per approval, and database-enforced transitions. Several duplicate
  payout paths were found only by adversarial tests, which is evidence that the testing approach works.
- **Verifiability.** Receipts and evidence are re-checked against the ledger by a verifier that shares no matching
  code, and the public site does the same in the visitor's browser. Nothing on the site asks to be trusted.
- **Honesty of claims.** The fixture is labelled as a fixture, testnet XLM is not described as fiat, and refusals are
  shown alongside successes.

## What is weak

1. **No evidence anyone has this problem badly enough to adopt a tool.** No interviews, no pilot, no real missed
   payment observed. This is the largest risk and nothing in the code addresses it.
2. **Resolve depends on a provider capability that does not exist.** No real anchor exposes the claim and
   acknowledgement port. Resolve is therefore a design proposal with a reference implementation, not a product.
3. **Observe has never run on the data it is meant for.** It runs on testnet against SDF's reference anchor and our
   own exports. Mainnet is refused in every mode, even read-only.
4. **Single operator, single provider, single process.** Enough for a pilot. Not enough for a team, and there is no
   path to hosted use without access control and tenancy work.
5. **Detection policy needs calibration per provider.** Grace and latency come from very few samples (four for SDF's
   anchor). A wrong grace produces false findings in a healthy flow.
6. **The surface grew quickly.** CLI, API, workspace, public site, SDK, receipts v1/v2, three provider sources. Each
   is tested, but the combination is a lot for one maintainer, and docs written in successive rounds overlap (for
   example `docs/limitations.md` versus `docs/takeover/*`).

## What I would do next, in order

1. **Talk to five teams that reconcile Stellar deposits** (owner action; drafts in `docs/outreach-drafts.md`). Ask
   how they find unreflected payments today and what the last one cost. If no one has the problem, stop building
   Resolve.
2. **Allow read-only mainnet Observe behind an explicit flag**, reviewed separately, so a pilot can run on real data
   without any signing capability present in the process. This needs owner authorization.
3. **Run one Observe pilot** with pre-registered criteria (`docs/commercial/pilot-package.md`) and publish the
   readout, including false findings.
4. **Only then** design the provider claim port with that pilot partner. Resolve is valuable only where a provider
   agrees to build it.
5. **Consolidate the docs** into one current-state document, one evidence index and one historical record.

## What I would not do

- Add more payout features, assets or chains before a single real finding exists.
- Present the testnet recovery as a payout product.
- Present test counts, mutant counts or the site's polish as evidence of product-market fit. They are evidence of
  care, not of demand.

## Verdict

Shortpaid is a credible hackathon entry and a sound technical base for an Observe product. Its safety and
verification work is past what a demo needs. Its commercial case is unproven. The next milestone is not code: it is
one real team running Observe on its own records and confirming one finding.
