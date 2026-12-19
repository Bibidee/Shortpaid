# Hosting

**Status (2026-12-19):** Vercel Hobby (free), deployed with the owner's authorization: https://shortpaid-proof.vercel.app.
Production is built automatically from `main`: deployment `dpl_Cdt2awB1wDDiFGwe9TGUqb55pwD9` at `868c0b6` (merged with the
owner's authorization, 2026-12-19; previously `dpl_3jHTmYQ8VP5UTPQtXW5NEccwCd9o` at `4caf5a5`). Other branches get preview
deployments on push. No paid plan,
custom domain, secret or environment variable is configured. Vercel Hobby is for personal, non-commercial use; whether
a prize-bearing hackathon entry fits that was **not confirmed** (the terms page could not be read from this session).
If the owner prefers to avoid the question, Cloudflare's Workers static assets are free (static asset requests are
"free and unlimited" on the free plan, per developers.cloudflare.com/workers/static-assets/billing-and-limitations).

The public site is purely static: `pnpm build` writes `apps/web/dist/` (including the exported, redacted evidence under
`dist/evidence/`). Any static host works; no Worker, no D1 and no secrets are required.

Cloudflare (recommended, Workers Free assets): `apps/web/wrangler.jsonc` serves `./dist` with SPA fallback; headers
(CSP allowing only `self` and `horizon-testnet.stellar.org`, `nosniff`, no referrer) are in `apps/web/public/_headers`.
When the owner authorizes it:

```bash
pnpm build
cd apps/web && npx wrangler@4 deploy   # wrangler is not a repo dependency; requires the owner's own Cloudflare login
```

Vercel Hobby is for personal/non-commercial use only; confirm eligibility for a prize-bearing event before using it.
Free quotas, testnet resets and faucet availability are operational constraints, not guarantees.

Local fallback (no account at all): `pnpm install && pnpm demo`.
Do not run payout jobs or hold keys on any public host: the private runner stays inside the cloud session.

Vercel configuration lives in `vercel.json` (install `pnpm install --frozen-lockfile`, build `pnpm build`, output
`apps/web/dist`, SPA rewrite, and the same security headers/CSP as `apps/web/public/_headers`, which Vercel ignores).
Verified on the live URL: all routes return 200, the evidence JSON is served, the CSP header is present, the replay
reproduces 18 of 18 recorded evaluations, and `/verify` reads the public testnet Horizon from the browser with no CSP errors.
