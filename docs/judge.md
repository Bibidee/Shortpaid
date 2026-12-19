# Judge guide (3 minutes, no wallet, no sign-in)

Site: https://shortpaid-proof.vercel.app. Everything runs on **testnet**. Until the owner promotes the release commit,
production serves `4caf5a5`, which predates `/provider` and the exact-amount checks; the release commit runs locally
with `pnpm build && pnpm --filter @shortpaid/web preview`.

The badges on the site mean:

- `REPLAY`: saved raw evidence, re-run by the real matcher in your browser.
- `LIVE TESTNET VERIFICATION`: your browser read this from the public Horizon just now.
- `CONTROLLED PROVIDER FIXTURE`: a provider we wrote, used to demonstrate recovery.
- `INDEPENDENT TESTNET ANCHOR · SNAPSHOT`: records saved from SDF's public reference anchor, which is not our code.

**In 15 seconds:** the home page states the claim as five numbered steps, and each step links to its proof.

| Time | Where       | What to look for                                                                                                                                                                                                                                                         |
| ---- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0:00 | `/`         | The five steps and two results sentences: the fixture runs, and the real anchor.                                                                                                                                                                                         |
| 0:20 | `/provider` | Press **Re-read every payment on testnet**. All 8 rows should turn ✓. W1, W2 and A1: the money is on the ledger, but the anchor still says `pending_user_transfer_start`, and Shortpaid says REVIEW (no guess). D1: the anchor names only one of two identical payments. |
| 1:00 | `/demo` 1–2 | Our fixture provider says `pending_sender` throughout, and its callback is abandoned. The same payment is on the ledger: tx hash, exact amount, memo.                                                                                                                    |
| 1:30 | `/demo` 3   | Drag the slider. Before 30 s the payment is held; after 30 s it is `MATCHED` with a proposal. Open "Recorded evaluations reproduced" to see the replay.                                                                                                                  |
| 2:00 | `/demo` 4–5 | One recovery transaction. In the sandbox, operator A approves, operator B is denied with `ALREADY_RECOVERED`, and a second execute returns the same hash.                                                                                                                |
| 2:30 | `/verify`   | Paste any hash from the pages above, or type a wrong amount and watch the check fail.                                                                                                                                                                                    |

**Optional, in a terminal:**

- `pnpm evidence:verify`: independent of the matcher; it re-reads every payment and every hash the anchor claims.
- `pnpm verify:judge`: runs this whole path automatically, including 360 px width, keyboard use, axe, and a simulated
  testnet outage.

**If testnet is unreachable or has been reset,** saved evidence still renders. Live checks then show "unreachable" or
"historical snapshot". They never show "verified".
