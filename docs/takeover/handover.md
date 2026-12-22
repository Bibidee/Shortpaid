# Owner handover (release v0.1.0, 2026-12-22)

**State.**

- Branch `claude/busy-hamilton-2f955g` holds the release-hardening round (findings A–E as R21–R26, SDK release,
  release-run evidence, demo recording, docs). `main` and production are still at `50c3ab5` until the owner
  authorizes the merge; the tag `v0.1.0` is prepared for the merged commit.
- Progress: `docs/progress.md`, `progress/status.json`. Requirements and evidence: `docs/takeover/evidence-matrix.md`.
  Defects: `docs/takeover/defects.md`. Release notes: `CHANGELOG.md`, `docs/releases/v0.1.0.md`.

**npm.**

| Package               | Version | Page                                              |
| --------------------- | ------- | ------------------------------------------------- |
| `@shortpaid/core`     | 0.1.0   | https://www.npmjs.com/package/@shortpaid/core     |
| `@shortpaid/receipts` | 0.1.0   | https://www.npmjs.com/package/@shortpaid/receipts |

- Owner: npm user `imanimoney`, organization `shortpaid` (owner role). Checksums and integrity: `docs/sdk.md`.
- **Revoke the publish token now.** The token used for 0.1.0 was pasted into a chat, so treat it as exposed: on
  npmjs.com → Access Tokens, delete it (it was listed as "Publish token", created 2026-12-22). It was stored only in
  this cloud container's git-ignored `var/npm/.npmrc` (mode 0600), never printed, committed, packed or logged; the
  container is ephemeral. After revocation nothing in the project depends on it.
- **Future releases: Trusted Publishing.** Configure it once per package on npmjs.com (Settings → Trusted publishing →
  GitHub Actions, repository `Bibidee/Shortpaid`, workflow `release-sdk.yml`, environment `npm-release`), create the
  `npm-release` environment with required reviewers in the repository settings, then release by pushing a tag
  `sdk-v<version>`. No npm token is needed or stored; npm records provenance. After that, consider setting each
  package to "require two-factor authentication and disallow tokens".
- Never unpublish or overwrite a version without deciding it yourself; npm refuses to publish over one anyway.

**Decisions only the owner can make.**

1. Merge the branch into `main` (this deploys production on Vercel) and push the tag `v0.1.0`.
2. Submit the hackathon entry (`docs/submission.md`). Confirm the official rules yourself.
3. Contact any provider, anchor or prospective pilot (`docs/commercial/pilot-package.md`; nothing has been sent).
4. Allow read-only mainnet observation, if ever: today configuration refuses mainnet in every mode.
5. Commission an independent security review before any real-money use.
6. Enable GitHub private vulnerability reporting (Settings → Code security), which `SECURITY.md` points to; it is
   currently off.

**Secrets.**

- Testnet keys exist only in this container's git-ignored `var/`. They hold testnet XLM only; treat them as
  disposable. To run testnet flows yourself, generate new keys (`pnpm shortpaid init`) and fund them from Friendbot.
- The public site and the npm packages hold no secrets (the SDK build scans every packed file and refuses on a match).
- The operator API binds to loopback only. Never expose `serve` publicly (`docs/operations.md`).

**Run it.**

```sh
pnpm install --frozen-lockfile && pnpm check   # format, lint, typecheck, 379 tests, build
pnpm shortpaid init && pnpm shortpaid doctor    # configure a runner: fixture, sep24 or import provider
pnpm dev                                        # private operator workspace on 127.0.0.1 (token required)
```

**Re-verify the evidence.**

```sh
pnpm evidence:verify                                             # live testnet re-read of every saved run
npx -p @shortpaid/receipts shortpaid-verify-receipt evidence/receipts/receipt-20261221T134650Z/receipt.json
pnpm sdk:pack && pnpm sdk:consumer && pnpm sdk:consumer -- --registry
pnpm build && pnpm verify:judge && pnpm verify:workspace         # public site and operator workspace
node --disable-warning=ExperimentalWarning scripts/mutation-test.ts   # every guard broken once (clean tree)
node --disable-warning=ExperimentalWarning scripts/release-run.ts     # new bounded testnet run (fresh Friendbot keys)
```

**Operations.** Backups, restore and deployment epochs, takeover (`renew --original-stopped`), claim release
(`release-claim`), upgrade (migrations 7 and 8) and rollback: `docs/operations.md`.

**Not done, stated plainly.**

- No commercial or independent provider has been used. SDF's testnet anchor was observed read-only.
- Resolve, claim release and restore takeover work only against our own provider fixture; no real provider offers
  the claim, acknowledgement and release ports they need.
- At most one payout per obligation depends on the provider enforcing its claim compare-and-set and on Horizon
  serving complete history; a database copied by hand (not via `shortpaid restore`) cannot be detected
  (`docs/invariants.md`). Unconditional exactly-once is not claimed.
- 0.1.0 of the SDK has no npm provenance statement (published with a token, not from CI).
- No independent security audit has been performed. The reviews here are automated tests and an agent's review.
