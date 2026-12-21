# ADR-0003: At-most-once payout, not exactly-once completion

Status: accepted (2026-12-21). Source: `apps/runner/src/reconciler.ts` (`priorPayoutOnLedger`,
`stepSubmitAndSettle`), `packages/store/src/schema.ts`.

**Decision.** Shortpaid guarantees at most one payout per obligation and states the conditions (`assessment.md`):

- The deterministic memo `sp:` + idempotency key prefix is searched in the payout account's complete history before
  any envelope is built.
- Only the same signed envelope is ever resubmitted.
- An uncertain outcome is never answered with a second envelope.

Completion at the provider is retried and reported as pending. It is never assumed.

**Rejected.** Claiming exactly-once: it would depend on provider cooperation and on local state surviving.
