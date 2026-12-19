# Hosting

**Status: deployed to Vercel (Hobby, free) on 2026-12-19 with the owner's explicit authorization:** https://shortpaid-proof.vercel.app (production deployment `dpl_3LETYzisLpikgWsLSyTCdP7fGhjm`, built from commit `cec4878abd` of this repository by Vercel running `pnpm build`). Vercel project `shortpaid-proof`. Cloudflare was not used. No paid plan, custom domain, secret or environment variable is configured. Vercel Hobby is personal/non-commercial: confirm it is acceptable for a prize-bearing event.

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

Vercel configuration lives in `vercel.json` (install `pnpm install --frozen-lockfile`, build `pnpm build`, output
`apps/web/dist`, SPA rewrite, and the same security headers/CSP as `apps/web/public/_headers`, which Vercel ignores).
Verified on the live URL: all routes return 200, the evidence JSON is served, the CSP header is present, the replay
reproduces 18 of 18 recorded evaluations, and `/verify` reads the public testnet Horizon from the browser with no CSP errors.
