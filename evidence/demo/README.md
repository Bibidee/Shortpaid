# Demo recording

`walkthrough-v0.1.0.mp4` (53 s, 1280x800, silent): a headless-browser (Playwright) screen recording of
the v0.1.0 release build of the public site, served locally with `pnpm --filter @shortpaid/web preview` on
2026-12-22. It shows the home page, `/provider` re-reading SDF's testnet anchor payments live from Horizon, the
`/demo` walkthrough, `/verify` and `/docs` (with the npm SDK section).

It shows the public, read-only site only: no keys, no operator workspace, no tokens. It has no voice-over; the
narrated script is in `docs/submission.md`. It was recorded before the release was deployed to production, so it is
the release build, not the production URL.
