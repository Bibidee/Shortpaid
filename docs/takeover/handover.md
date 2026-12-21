# Owner handover

**State.**

- Branch `claude/busy-hamilton-2f955g` holds every takeover change.
- `main` and production are unchanged at `6abc491`.
- Progress: `docs/progress.md`, `progress/status.json`.

**Decisions only the owner can make.**

1. Merge the branch into `main`. This deploys production on Vercel. Read `docs/takeover/defects.md` and
   `evidence-matrix.md` first.
2. Submit the hackathon entry. Confirm the official rules yourself (the rules page could not be retrieved here).
3. Contact any provider or anchor for a pilot (`positioning.md`).
4. Publish packages, if wanted.

**Secrets.**

- Testnet keys exist only in this container's ignored `var/` and are not in Git. They hold testnet XLM only.
- Nothing needs rotating for production: the public site holds no secrets.

**Operator workspace.** Run `pnpm dev` (the runner's `serve` command; needs the runner environment from `CLOUD_SETUP.md`)
and open the printed loopback URL; paste the operator token. Screenshot: `docs/takeover/img/operator-workspace.png`.

**Re-verify on your own machine.**

```sh
pnpm install --frozen-lockfile && pnpm check
pnpm evidence:verify            # live testnet re-read of all saved runs
node scripts/receipt-verify.ts evidence/receipts/receipt-20261221T083520Z/receipt.json
pnpm build && pnpm verify:judge
```

**Not done, stated plainly.**

- Published SDK.
- SEP-24 port wired into the CLI.
- Callback dead-letter handling.
- Real-provider receipts with committed references.
- No independent security audit has been performed.
