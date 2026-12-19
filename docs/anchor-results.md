# SP-ANCHOR-1 results: reconciliation against an independent provider

Protocol: `docs/anchor-protocol.md` (committed `876df50` and amended `5955c0f` **before** the counted run).
Counted run: `evidence/anchor/anchor-20261219T090519Z/` at revision `5955c0f`, clean tree. Re-check:
`pnpm evidence:verify` (re-reads every payment and every hash the anchor claims from Horizon).

Provider: SDF's public testnet reference anchor `testanchor.stellar.org` (SEP-1/10/24; signing key
`GCHLHDBO…233PR`). Records were created by SDF's software, read with SEP-10 authentication from a throwaway account.
Withdrawals were opened through the anchor's own interactive page, filled headlessly with synthetic test data.

## Outcome (final reading ≥ 60 s after the last payment)

| Case | Ledger (re-readable)                                   | Anchor record                       | Shortpaid                                   | Expected |     |
| ---- | ------------------------------------------------------ | ----------------------------------- | ------------------------------------------- | -------- | --- |
| H1   | 2 XLM, correct memo `3b5e6c0f…`                        | completed, names `3b5e6c0f…`        | ALREADY_PROCESSED · claim CONSISTENT        | same     | ✔   |
| H2   | 2 XLM, correct memo `d1719f0d…`                        | completed, names `d1719f0d…`        | ALREADY_PROCESSED · claim CONSISTENT        | same     | ✔   |
| H3   | 2 XLM, correct memo `a664444e…`                        | completed, names `a664444e…`        | ALREADY_PROCESSED · claim CONSISTENT        | same     | ✔   |
| W1   | 2 XLM, **wrong memo** `ea26ea47…`                      | still `pending_user_transfer_start` | REVIEW / MEMO_MISMATCH, no proposal         | same     | ✔   |
| W2   | 2 XLM, **wrong memo** `8196e432…`                      | still `pending_user_transfer_start` | REVIEW / MEMO_MISMATCH, no proposal         | same     | ✔   |
| A1   | **1.5 XLM**, correct memo `10e8022d…`                  | still `pending_user_transfer_start` | REVIEW / AMOUNT_MISMATCH, no proposal       | same     | ✔   |
| D1   | 2 XLM **twice**, correct memo `829257ac…`, `88783204…` | completed, names only `829257ac…`   | REVIEW / AMBIGUOUS_ONE_TO_MANY, no proposal | same     | ✔   |
| N1   | nothing                                                | `pending_user_transfer_start`       | WAITING                                     | same     | ✔   |

8 / 8 as pre-registered. 15.5 testnet XLM spent from a Friendbot account. 124 independent verifier checks pass.

## What this measures

- **Provider records that do not reflect the ledger, at a provider we do not control:** 4 of 8 cases (W1, W2, A1 leave
  the anchor waiting while the user's funds are on its account; D1's second 2 XLM appears nowhere in the record).
  These were induced by the user-side mistakes listed, not by an anchor fault.
- **Healthy payments untouched:** 3 of 3 (and every anchor-claimed hash is a real exact payment: 4 of 4 consistent).
- **Ambiguity refused:** 4 of 4 discrepancies went to REVIEW; 0 proposals. Shortpaid did not guess which withdrawal
  a wrong-memo payment belonged to.
- **Genuine anchor-side miss of a correct payment:** 0 observed. We cannot cause one; the path is unit-tested on
  real record shapes only.

## Measured caveat: grace

The anchor left `pending_user_transfer_start` 31.6 s, 36.5 s and 40.5 s after the H payments (D1: 11.0 s), measured with
3 s polling. That exceeds the frozen 30 s grace: a reading at exactly 30 s would have reported healthy payments as
missed. Counted readings were taken after 60 s. For any real provider, grace must be set from observed latency.

## Not shown

Production anchors, real users, fiat, any recovery against the anchor, more than one anchor implementation, prevalence.
The anchor appears to run the deprecated Anchor Platform 5.0.1; it is used as a test environment, not as demand.
