# Hosting

The site is at https://shortpaid-proof.vercel.app, on Vercel's free Hobby plan. Every push to `main` is built and
deployed; other branches get a preview address. There is no paid plan, custom domain, secret or environment variable.

## What is deployed

- **Static files:** `pnpm build` writes `apps/web/dist/`, including the exported, redacted evidence.
- **One function:** `api/live.js`, for the `/live` page. `pnpm build` bundles `apps/live` into the file it loads. It may
  run for up to 300 seconds; a run normally takes under a minute. It stores nothing: SQLite lives in `/tmp` and is deleted
  when the run ends, and the Testnet keys exist only in memory.

`vercel.json` holds the build command, the function's time limit, the rewrite for the page addresses (which leaves `/api`,
`/evidence`, `/assets` and `/video` alone) and the security headers. The Content-Security-Policy allows only the site
itself and `horizon-testnet.stellar.org`. `apps/web/public/_headers` holds the same policy for hosts that read that file;
`pnpm verify:judge` fails if the two differ.

## Limits of this hosting

- Vercel says the Hobby plan is for personal, non-commercial use.
- `/live` needs Stellar Testnet and Friendbot, two public services. When either is down, the page says so and links to a
  saved run.
- At most 8 runs at a time per server, 2 at a time and 30 an hour per visitor. These are counted in memory, so a new
  server starts from zero.

## Running it elsewhere

`pnpm install && pnpm demo` serves the same site and the same function at http://localhost:4173, with no account. Any
static host can serve `apps/web/dist/`; without the function, `/live` shows only the saved runs.

Never host the operator's runner publicly. It holds a payout key. See [operations.md](operations.md).
