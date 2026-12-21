# Ecosystem validation

Sources were accessed on 2026-12-19. **Fact** means a source says it. **Inference** means it is our reading. **Unknown**
means we could not check it. Research was done by a separate agent; its claims were spot-checked where they matter to
the build. For example, the test anchor's `stellar.toml`, its SEP-6 info and its SEP-24 behaviour were re-observed
directly during SP-ANCHOR-1.

## 1. Is "the ledger has the payment but the provider record does not" a documented problem?

**Fact.** The standards expect that callbacks may be missing, and they leave reconciliation to the wallet.

- SEP-24 (Active, v3.8.0, 2025-09-10):
  - `on_change_callback` is "(optional)".
  - "Anchors may make _at most one request_ … to `callback`."
  - Wallets "either poll the `/transaction` endpoint … or register a callback".
  - https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0024.md
- SEP-6 (Active, v4.3.0, 2025-09-10): wallets "poll the anchor's `GET /transactions` endpoints and match the
  transaction object using the `memo` and `memo_type`".
- SEP-31 (Active, v3.1.0): the sender "must wait until it receives a callback request or poll".
- **Inference.** No SEP defines a state meaning "the payment is on the ledger but the anchor still says pending". Each
  integrator has to work that out alone.

**Fact.** Missing or wrong memos are a long-standing operational problem.

- SEP-29 (Active): "Users frequently forget to fill in a memo … may result in lost funds and requires manual actions
  from the custodial support staff."
- SDF blog, "Fixing memo-less payments" (undated): a "long-standing issue".
  https://stellar.org/blog/developers/fixing-memo-less-payments
- Kraken support (updated 2026-12-14): missing memos lead to "significant delays in crediting" and can be
  "irretrievable in certain cases". https://support.kraken.com/articles/360000184543-memo-for-stellar-lumens-xlm-deposits

**Fact.** Outside Stellar, webhook delivery is at-least-once and unordered. The provider's advice is to "use the API
to retrieve any missing objects", and retries stop after three days. https://docs.stripe.com/webhooks

**Fact, used only as evidence that the failure mode exists, not as evidence of demand.** Recent fixes in the
deprecated Anchor Platform describe this exact gap:

- PR #2091 (merged 2026-11-13): an underpayment was dropped, so "funds sat … with no record and no signal to the
  anchor". After the fix, "crediting remains a manual operator decision".
- PR #2010 (2026-09-09): "an incoming payment … is never matched back to the transaction".

**Our own observation (SP-ANCHOR-1, `docs/anchor-results.md`).** This is not evidence of prevalence.

- At SDF's public test anchor, three user-side mistakes left the public SEP-24 record unchanged while the funds sat in
  the anchor's account:
  - a wrong memo (twice)
  - a 1.5 XLM underpayment
  - a second identical payment
- The record still read `pending_user_transfer_start` in the first three cases. In the fourth it named only the first
  payment.
- The second case matches the PR #2091 description at the level of the public record: an operator would have to notice
  the underpayment themselves.
- We cannot see the anchor's internal state.

## 2. What already exists, and where Shortpaid fits

| Mechanism                                 | What it does                                       | What it does not do (inference)                                                                       |
| ----------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Horizon cursors and streaming             | Observe payments to an account                     | Compare them with a provider's record. Horizon is also "nearing end-of-life", and RPC is recommended. |
| SEP-6/24 polling and `on_change_callback` | Lets the wallet see anchor status                  | Tell the wallet that the ledger disagrees                                                             |
| Wallet SDK `Watcher`                      | Polls transaction status ("no bail-out condition") | Use ledger evidence                                                                                   |
| Anchor Platform payment observer          | Matches inbound payments inside the anchor         | It is deprecated, and the operator's crediting is manual (PR #2091)                                   |
| SEP-29 and muxed accounts                 | Prevent memo-less deposits                         | Recover them                                                                                          |
| Stellar Disbursement Platform             | Outbound disbursements, plus its own SEP-10/24     | We found no unmatched-inbound reconciliation (unknown)                                                |

**Where Shortpaid adds something.** It reads the provider record and the ledger side by side and labels each case:

- consistent
- waiting
- needs review (with the reason)
- a provider record that did not reflect an exact on-ledger payment

Every label comes with an evidence digest, and Shortpaid refuses to guess when the attribution is ambiguous. Execution
of a single, duplicate-safe recovery is a separate, authorized step. In this repository it is wired only to our own
fixture.

## 3. Counterevidence and unknowns

- **Counterevidence:** we found no public report from an outside exchange or anchor operator describing a missed
  callback in production. The GitHub issue search API was blocked in this session, so this is unknown either way.
- **Counterevidence:** the memo problem is partly solved upstream by SEP-29, muxed accounts and the SEP-10 JWT `sub`.
- **Counterevidence:** anchors already run their own observers. Shortpaid is most useful to the party that does
  **not** run the anchor (a wallet, an integrator, or a support or operations team), or as a second opinion.
- **Unknown:** how often this happens, what it costs, and whether anyone would adopt Shortpaid. We make no claim about
  any of these. No users were contacted.
- **Unknown:** the test anchor's future. It appears to run the deprecated Anchor Platform 5.0.1 (its `/health` reports
  version 5.0.1), and the Anchor Platform reaches end of life no earlier than the end of Q1 2027. It is not named in
  SDF's docs as a supported test service; SRT is described as "for demonstration and testing purposes".
- **Measured risk:** the test anchor took 31.6, 36.5 and 40.5 s (and 11.0 s once) to record healthy payments. A fixed
  30 s grace would produce false "missed" flags at that provider; a regression test shows it. The adapter's
  `policyForAnchor()` gives that anchor 120 s and refuses unmeasured anchors.

**The configured runner against the same anchor (post-takeover §11,
`evidence/independent/sep24-observe-20261221T133829Z`).** Two days after SP-ANCHOR-1, an unchanged runner was
pointed at the SDF test anchor through configuration only: `SHORTPAID_PROVIDER=sep24`, `SHORTPAID_MODE=observe`,
the eight tracked transaction ids, and the earlier run's SEP-10 user key.

- `doctor` passed: network, Horizon, the account history starting at its creation, 8 readable records, observe mode,
  and the anchor's measured policy.
- The first seven scans stopped at the 50-page budget on the anchor's busy account. Every verdict was then
  `INCONCLUSIVE / LEDGER_COVERAGE_INCOMPLETE`: nothing was concluded from a partial read.
- The eighth scan reached the latest ledger. All eight cases came out with the same reason and the same ledger
  operations as SP-ANCHOR-1: 3 already processed, 2 memo mismatches, 1 amount mismatch, 1 ambiguous duplicate,
  and 1 waiting.
- No transaction was sent. No anchor miss was observed, and none is claimed.

## 4. Positioning after the research

We narrowed the claim. Shortpaid is an **evidence-first second opinion** that sits between a Stellar provider's
records and the ledger. It flags records that do not reflect on-ledger payments and refuses to attribute ambiguous
funds. Separately, it shows how an operator can run exactly one recovery when the operator controls the provider. We
dropped any implication that providers commonly lose correct payments. What the evidence supports is that user-side
mistakes (memo, amount, duplicates) produce exactly these gaps, and that the standards leave detecting them to the
integrator.

## 5. Hackathon rules (secondary sources only)

- The official DoraHacks pages returned HTTP 405 (a human-verification page) through both WebFetch and curl.
- Secondary sources (devgrantsdaily, which says it checked against the organizer page on 2026-12-15; lumenloop;
  Eventbrite) report:
  - submissions close **2026-12-29 20:00 UTC**
  - no required technology; the project must run on Stellar testnet or mainnet
  - a public repo with a README, plus tx hashes or contract IDs
  - judging weights: working product 30, innovation 25, market fit 25, code quality 20
  - **"Only work done during the submission period counts."**
- This repository's first commit is dated 2026-12-18, inside the reported window (opens 2026-12-14). The owner must
  confirm all of the above on the official page.
