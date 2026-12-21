# Owner handover

**State.**

- `main` and production are at `0afb5b0` (merged and deployed with the owner's authorization on 2026-12-21).
- Branch `claude/busy-hamilton-2f955g` holds everything since then (continuation brief). It is pushed and CI is
  green; it is **not** merged or deployed.
- Progress: `docs/progress.md`, `progress/status.json`. Requirements and evidence:
  `docs/takeover/evidence-matrix.md`. Defects: `docs/takeover/defects.md`. Product view:
  `docs/takeover/founder-review.md`.

**Decisions only the owner can make.**

1. Merge the branch into `main`. This deploys production on Vercel (the public site gains the receipts section).
   Read the defect register and the matrix first.
2. Submit the hackathon entry. Confirm the official rules yourself (the rules page could not be retrieved here).
3. Contact any provider, anchor or prospective pilot (`docs/commercial/pilot-package.md`,
   `docs/outreach-drafts.md`; nothing has been sent).
4. Publish the SDK packages (`pnpm sdk:pack` builds them; `private: true` stops an accidental publish).
5. Allow read-only mainnet observation, if ever: today configuration refuses mainnet in every mode.
6. Commission an independent security review before any real-money use.

**Secrets.**

- Testnet keys exist only in this cloud container's git-ignored `var/`. They are not in Git, CI or the public site,
  and they hold testnet XLM only. The container is ephemeral: treat those keys as disposable. Do not try to copy them
  out. To run testnet flows yourself, generate new keys (`pnpm shortpaid init` writes a template with blank keys,
  mode 0600) and fund them from Friendbot.
- The public site holds no secrets; nothing needs rotating for production.
- The operator API binds to loopback only. Never expose `serve` publicly (`docs/operations.md`).

**Run it.**

```sh
pnpm install --frozen-lockfile && pnpm check   # format, lint, typecheck, tests, build
pnpm shortpaid init && pnpm shortpaid doctor    # configure a runner: fixture, sep24 or import provider
pnpm dev                                        # private operator workspace on 127.0.0.1 (token required)
```

**Re-verify the evidence.**

```sh
pnpm evidence:verify                                             # live testnet re-read of every saved run
pnpm receipt:verify evidence/receipts/receipt-20261221T083520Z/receipt.json   # v1 receipt
pnpm receipt:verify evidence/receipts/receipt-20261221T134650Z/receipt.json   # v2 receipt
pnpm sdk:pack && pnpm sdk:consumer                               # SDK outside the monorepo
pnpm build && pnpm verify:judge && pnpm verify:workspace         # public site and operator workspace
node --disable-warning=ExperimentalWarning scripts/mutation-test.ts   # every guard broken once (clean tree)
pnpm bench && pnpm bench:lifecycle
```

**Operations.** Backups, restore (`--original-stopped`), upgrade and rollback, probes and the incident table are in
`docs/operations.md`.

**Not done, stated plainly.**

- No commercial or independent provider has been used. SDF's testnet anchor was observed read-only.
- Resolve works only against our own provider fixture; no real provider offers the claim port it needs.
- The SDK is not published. The branch work is not in production.
- Provider claims are not released when a case ends without a payout; the operator must release them at the provider.
- The execution lease is not renewed during a long submission loop (a second worker can only resubmit the same
  stored envelope).
- No independent security audit has been performed. The reviews here are automated tests and an agent's review.
