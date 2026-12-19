# SP-ANCHOR-1 attempt anchor-20261219T090358Z: aborted before any payment (not counted)

- Throwaway testnet account `GAUA5W44G65RVWUFS2YX7NVW5HJLG4L4AVU7HNBWWWE4T3HBD2FPKNDU` was funded and authenticated.
- The first withdrawal (H1) stayed `incomplete` for 30 s after the headless form submit: the form was filled before
  the anchor page's scripts had attached, so the submit did nothing. The script stopped. **No payment was made.**
- Fix: wait after the form appears, confirm the anchor's own "Transaction information" result screen, and reload and
  retry (up to 3 times) otherwise.
