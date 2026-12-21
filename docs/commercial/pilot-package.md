# Commercial readiness: pilot package (continuation brief step 22)

**Status of everything in this document: prepared, not used.** Shortpaid has no customers, pilots, letters of intent,
interviews, partners, revenue or demand data. Nobody has been contacted. Prices below are untested hypotheses, not
quotes. Sending anything in this package, or offering a pilot, needs the owner's decision and the owner's own name.

## 1. What a pilot buyer would get

| Mode    | What it does                                                                                                                       | What it needs from the provider                                                     | Ready today                                                                                                                                                      |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Observe | Reads the provider's records (SEP-24 API or a JSON/CSV export) and the Stellar ledger; reports payments the records do not reflect | Read access (SEP-10 auth for SEP-24) or a periodic export; no keys, no write access | **Yes, on testnet.** Exercised against SDF's public testnet anchor (`evidence/independent/sep24-observe-20261221T133829Z`) and against exports in tests          |
| Review  | Observe, plus a case queue for an operator to confirm or close findings                                                            | Same as Observe                                                                     | **Yes, on testnet** (operator workspace, CLI, exception reports)                                                                                                 |
| Resolve | One authorized operator approves exactly one recovery per obligation; Shortpaid pays, then records the provider's acknowledgement  | An atomic claim (compare-and-set) and an acknowledgement endpoint at the provider   | **Only against our own fixture**, and only with testnet XLM standing in for the provider's payout. No real provider exposes the claim port Shortpaid needs today |

Observe is the pilot offer. Resolve is a later conversation that depends on the provider building a claim port
(`docs/anchor-protocol.md`).

## 2. Who to pilot with (hypotheses to test, not findings)

1. **Anchors and on/off-ramps on SEP-24/SEP-6** that reconcile deposits by callback or polling. The test question:
   how many deposits a month reach the ledger without the record moving, and how they find them today.
2. **Payment providers or merchants taking Stellar payments against invoices with memos.** The test question: what
   wrong-memo, underpaid and paid-twice cases cost them in support time.
3. **Wallets integrating several anchors.** These are a weaker fit, because they do not own the record.

Disqualifiers: mainnet-only teams who will not run a testnet trial first; teams wanting Shortpaid to move real funds
in the pilot; teams needing a multi-tenant hosted service (`docs/takeover/defects.md` H9).

## 3. Pilot plan (four weeks, Observe only)

| Week | Activity                                                                                                        | Output                                                                    |
| ---- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 0    | Owner and pilot agree on success criteria in writing **before** any data is read (below). Data agreement signed | Criteria document; data handling agreement                                |
| 1    | `shortpaid init` / `doctor` on the pilot's own infrastructure; testnet first, then read-only mainnet if agreed  | `doctor` output; history-origin check per receiving account               |
| 1–2  | Calibrate `DetectionPolicy` from ≥ 3 observed callback latencies (`docs/limitations.md`, grace)                 | A signed policy file with its samples                                     |
| 2–4  | Scheduled scans; every finding reviewed with the pilot's operations staff                                       | Exception reports (allowlisted projection, `docs/takeover/privacy.md`)    |
| 4    | Readout against the pre-registered criteria, including the findings that were wrong                             | A written readout that both sides may quote only with the other's consent |

**Pre-registered success criteria (proposed defaults):**

- At least one finding the pilot confirms as a real missed or mis-recorded payment.
- Zero findings that a correct provider record contradicts (false positives are counted and published in the readout).
- No case is ever proposed on incomplete history (`INCONCLUSIVE` is counted, not hidden).
- Operator time per finding is measured by the pilot, not estimated by us.

**Stop conditions:** a finding contradicted by a correct record, an unexplained `INCONCLUSIVE` rate above an agreed
level, or any request to move funds during the pilot.

Read-only observation of mainnet data is permitted by the brief for integration research, but only with the
account holder's authorization. Shortpaid's configuration refuses mainnet in every mode (`apps/runner/src/config.ts`);
a mainnet Observe pilot would need a reviewed code change allowing mainnet in observe-only mode, which has not been
made and needs the owner's authorization.

## 4. Deployment and data handling for a pilot

- **Where it runs:** on the pilot's infrastructure, as a single Node process with a SQLite file (`docs/operations.md`).
  Shortpaid (the project) receives no data. The operator API binds to loopback and must never be exposed publicly.
- **What it stores:** provider intent snapshots, ledger operations it read, verdicts, approvals and the audit log.
  The DB is created mode 0600. Shared reports use an allowlist and salted commitments for provider references.
- **What it needs:** read access to the provider records and Horizon. No signing key in Observe or Review.
- **Retention and deletion:** the database file is the whole state; deleting it plus its backups deletes everything.
  The pilot should set its own retention.

## 5. Pricing hypotheses (untested; no one has seen or accepted these)

| Option                    | Hypothesis                                                      | What must be learned first                                                       |
| ------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Open-source self-hosted   | Free; the project earns from support                            | Whether anyone runs it without help                                              |
| Supported pilot           | Fixed fee for the four-week Observe pilot including the readout | What a missed payment costs the pilot today (support time, refunds, chargebacks) |
| Per-receiving-account fee | Monthly fee per monitored account after a successful pilot      | Account counts and finding rates from real pilots                                |

No number is proposed, because no cost or value data exists. The first pilot readout is what makes a price
defensible.

## 6. What a buyer will ask, and the honest answer today

| Question                                  | Answer today                                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Has it found a real missed payment?       | No. It has found the deliberate discrepancies we created on SDF's testnet anchor and refused them correctly. No real missed record has been observed |
| Has it been audited?                      | No independent audit. There are automated tests, a mutation suite, property tests and an agent-performed review (`docs/security.md`)                 |
| Does it work on mainnet?                  | It does not run on mainnet. Configuration refuses it                                                                                                 |
| Can it pay out real money?                | No. Resolve pays testnet XLM against our own provider fixture                                                                                        |
| Can several of our teams use it?          | One operator token, one provider per process. No multi-tenant access control                                                                         |
| What happens if it crashes mid-payout?    | Pending and unknown outcomes are preserved and reconciled from the ledger before anything else is sent (`docs/invariants.md`; crash evidence)        |
| How do we check a recovery independently? | A signed resolution receipt plus a verifier that re-reads the ledger and shares no matching code (`pnpm receipt:verify`; SDK consumer test)          |

## 7. Owner actions before any pilot (none have been taken)

1. Decide whether to offer pilots at all, and under whose name or entity.
2. Choose and contact prospects personally (`docs/outreach-drafts.md` holds unsent drafts).
3. Commission an independent security review before any mainnet use, and put a data-handling agreement in place.
4. Decide the licence and support terms.
5. For Resolve: agree a claim and acknowledgement port with a real provider (`docs/anchor-protocol.md`), and take
   legal advice on who bears the payout.
