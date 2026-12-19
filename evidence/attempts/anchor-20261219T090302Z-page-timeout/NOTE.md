# SP-ANCHOR-1 attempt anchor-20261219T090302Z: aborted before any payment (not counted)

- Throwaway testnet account `GARWBLR6D2BB4HS4VPBVEFSZLTVVVLGZSQU7FPHMIWR4W25MQBD7XTZU` was funded by Friendbot and
  authenticated with SEP-10. One SEP-24 withdrawal was opened (`b1ace5a2-8552-454f-bf74-5423b2070453`).
- Loading the anchor's interactive page timed out after 30 s waiting for `networkidle`; the script stopped. **No
  payment was made**; no verdict was produced.
- Incident: the Playwright timeout message printed the interactive URL, which carries a short-lived (≈10 min) bearer
  token for that throwaway account, to the session console. It was not written to Git or evidence. The script now
  scrubs the URL and any JWT from errors, waits for the form instead of `networkidle`, and retries the page load.
