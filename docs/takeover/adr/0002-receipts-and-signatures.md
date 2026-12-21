# ADR-0002: Receipts separate ledger facts, signed statements and issuer assertions

Status: accepted (2026-12-21). Source: `packages/receipts/src/*.ts`, `scripts/receipt-verify.ts`.

**Context.** A receipt that mixes chain facts with the issuer's own records invites readers to treat a signature as
proof that something is true.

**Decision.** A receipt has three parts, plus a disposition and stated uncertainty:

- `chainFacts`, which anyone can re-read on the ledger.
- `providerAcknowledgement`, a domain-separated ed25519 statement by the provider.
- `issuerAssertions`, the runner's records (approval, policy, coverage).

Ids are content hashes over canonical JSON. Signatures cover `sha256("<domain>\n<canonical JSON>")` with a distinct
domain per purpose, so a signature cannot be replayed for another purpose.

The verifier assigns every claim exactly one class:

- CHAIN_VERIFIED
- SIGNATURE_VERIFIED (origin only)
- INTERNALLY_CONSISTENT
- ISSUER_ASSERTION
- CONTRADICTED
- INCOMPLETE
- UNAVAILABLE
- UNSUPPORTED

Unavailable or incomplete is never a pass.

**Consequences.** A validly signed receipt that lies about the ledger is still CONTRADICTED (tested). Signing keys are
unfunded statement keys, separate from the payout key (enforced in configuration).
