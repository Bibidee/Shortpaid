# ADR-0004: No Soroban contract in this round

Status: accepted (2026-12-21).

**Question.** Would a contract give Shortpaid a property it does not have?

**Considered.**

1. An escrow or "pay once" contract keyed by obligation. Uniqueness is already enforced on the payout account through
   the deterministic memo and the complete-history search, and the property a verifier needs, "exactly one payout
   carries this memo", is already checkable on the classic ledger. A contract would move custody into a new
   component and need audit and deployment, without strengthening detection, which is the product's core.
2. On-chain receipt anchoring (store receipt ids). This gives a timestamp, which the payout transaction already
   provides, because its memo binds the obligation. It adds no truth to issuer assertions.
3. On-chain policy registry. Digests are already bound into every finding and approval.

**Decision.** No contract. Reconsider if a provider wants funds held until its acknowledgement (conditional release),
which classic payments cannot express. Then a contract would add a real property: release only against a provider
signature.
