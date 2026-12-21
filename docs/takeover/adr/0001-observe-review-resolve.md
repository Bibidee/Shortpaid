# ADR-0001: Observe, Review and Resolve are separate capabilities

Status: accepted (2026-12-21). Source: `apps/runner/src/reconciler.ts` (`RunnerMode`, `resolver()`),
`packages/provider/src/port.ts`.

**Context.** Most adopters first need to see their exceptions; only some may ever let software move money. A single
runner that always held the payout key, and a provider interface that always offered claim and complete, made every
deployment a potential payer.

**Decision.**

- Observe: classify and report; holds no signing key.
- Review: also records proposals; holds no signing key and names the payout account by its public key only.
- Resolve: an authorized operator may approve one recovery.
- A process outside Resolve refuses to start with a payout key.
- Resolve refuses a provider port that does not implement resolution.
- Observation-only adapters (SEP-24, imported files) have no claim or complete methods at all.

**Consequences.** A read-only adapter cannot be given execution authority by configuration. Findings on such providers
recommend escalating to the provider, never recovery.
