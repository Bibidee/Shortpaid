# Ecosystem contribution draft (NOT SUBMITTED; publishing needs the owner)

## Why this one

During SP-ANCHOR-1 (`docs/anchor-results.md`) the public SEP-24 record of a withdrawal stayed
`pending_user_transfer_start` after the user had sent a 1.5 XLM underpayment with the correct memo, and after
wrong-memo payments of the exact amount. SEP-24 defines no way for an anchor to tell the wallet "a payment arrived for
this transaction but did not satisfy it", so a wallet sees no difference between "not paid" and "paid wrong". This is
a spec-level gap, not a bug report against the deprecated Anchor Platform, and the observation is reproducible
(`pnpm anchor:run`).

**Before posting:** search `stellar/stellar-protocol` issues and discussions for "partial payment", "underpayment",
"amount_in mismatch", "unmatched payment"; GitHub search was not available from this session, so duplicates are
unchecked. If one exists, add the observation there instead.

## Draft issue for `stellar/stellar-protocol` (SEP-24 / SEP-6)

**Title:** SEP-24/SEP-6: let the transaction record show a received-but-unsatisfying payment

**Body:**

> When a user pays a withdrawal with the right memo but the wrong amount, the transaction can remain in
> `pending_user_transfer_start` with no indication that funds arrived. On SDF's testnet reference anchor
> (testanchor.stellar.org, 2026-12-19) a 1.5 XLM payment to a 2 XLM withdrawal left the record in that state;
> ledger tx `10e8022d9d9320e2da06457fa626f4f12ca16c48cc173cf0d8999212794f704d`. Wallets polling `GET /transaction`
> cannot distinguish "not paid" from "paid incorrectly", so users wait and support has to find the payment by hand.
>
> Suggestion (non-breaking, optional): when an anchor observes a payment that references a transaction but does not
> satisfy it, include it in the record, e.g. a `received_payments` array of `{ stellar_transaction_id, amount, asset,
memo }` and/or a `message`, without changing `status`. Wallets could then tell the user what happened.
>
> Happy to help with wording. Reproduction script and evidence: <public repo link, if made public>.

Owner decisions: whether to post, under which account, and whether the repo is public first.
