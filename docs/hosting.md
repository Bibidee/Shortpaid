# Hosting (prepared, not deployed)

**Status: not deployed. No deployment authorization has been given.** Nothing in this repo has been published to
Cloudflare, Vercel or anywhere else, and no account, token or paid plan is used.

The public site is purely static: `pnpm build` writes `apps/web/dist/` (including the exported, redacted evidence under
`dist/evidence/`). Any static host works; no Worker, no D1 and no secrets are required.

Cloudflare (recommended, Workers Free assets): `apps/web/wrangler.jsonc` serves `./dist` with SPA fallback; headers
(CSP allowing only `self` and `horizon-testnet.stellar.org`, `nosniff`, no referrer) are in `apps/web/public/_headers`.
When the owner authorizes it:

```bash
pnpm build
cd apps/web && pnpm exec wrangler deploy   # requires the owner's own Cloudflare login
```

Vercel Hobby is for personal/non-commercial use only; confirm eligibility for a prize-bearing event before using it.
Free quotas, testnet resets and faucet availability are operational constraints, not guarantees.

Local fallback (no account at all): `pnpm build && pnpm --filter @shortpaid/web preview`.
Do not run payout jobs or hold keys on any public host: the private runner stays inside the cloud session.
