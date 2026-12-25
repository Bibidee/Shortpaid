# Final submission package (paste-ready; NOT submitted)

Submitting is the owner's action. Deadline: **29 Dec 2026, 20:00 UTC** (the DoraHacks countdown is the official
clock). Every number below can be re-checked with the command or link next to it.

## GitHub "About" (owner sets this; the API refused it from this session)

- **Description:** Finds Stellar payments a provider missed, proves them from the ledger, refuses ambiguity, and sends
  exactly one recovery. Testnet.
- **Website:** https://shortpaid-proof.vercel.app
- **Topics:** stellar, stellar-hacks, reconciliation, payments, sep-24, typescript, testnet

## Form fields

**Project name:** Shortpaid

**Tagline:** The ledger says paid. The provider says pending. Find out what happened, then pay once.

**Short description (about 150 characters):**
Shortpaid finds Stellar payments a provider missed, proves them from the ledger, refuses to guess, and sends one
recovery: two operators still get one payout.

**Full project description:**
On Stellar, a payment provider learns about a customer's deposit from a callback or a status poll. SEP-24 makes the
callback optional and allows "at most one" attempt. When that signal is lost, the money is on the ledger but the
provider's record still says "waiting for funds", and a support agent has to work it out by hand. If they get it wrong,
or two agents fix the same ticket, the money goes out twice.

Shortpaid reads the provider's record and the public ledger side by side. It flags a missed payment only on exact
evidence (exact amount in stroops, exact memo, no other payment that could match, after a grace period) and sends
anything ambiguous to a person. One authorized operator approves one recovery by typing the transfer id. At most one
payout is sent per inbound ledger payment, even with concurrent operators, double clicks, crashes or restarts, under
the documented assumptions. Every resolution produces a signed receipt that anyone can check against the ledger with an
independent verifier.

Everything runs on Stellar testnet. Recovery is demonstrated against our own provider fixture, and the payout is a
testnet XLM transfer standing in for a real payout. We also ran a pre-registered, read-only experiment against the
Stellar Development Foundation's public test anchor: 8 of 8 cases came out as expected, and the 4 records that
didn't match the ledger were sent to review with zero guesses.

**Problem statement:**
Stellar payment providers (anchors, wallets, payout apps) depend on a callback or a poll to learn that a customer has
paid. SEP-24 callbacks are optional and sent at most once; SEP-29 warns that missing memos "may result in lost funds
and require manual actions from the custodial support staff". When the signal is lost, the customer has paid but the
provider still shows "pending". Support staff then reconcile by hand, and two people fixing the same ticket can pay
out twice. How often this happens in production is unknown; the failure mode is documented in Stellar's own
standards and support material.

**Solution:**

1. Read the provider's record and the account's complete Horizon payment history side by side.
2. Propose a recovery only on an exact match (stroops, canonical memo, a single candidate, past the grace period);
   send anything else to review.
3. One operator approves by typing the transfer id; a concurrent approval is refused (`CONCURRENT_APPROVAL`).
4. Execute once: fenced lease, signed envelope stored before submission, ledger re-read before every send; an
   unknown outcome is settled by its hash, never re-sent. A concurrent resume is told `BUSY`; a repeat returns the
   same transaction.
5. Issue a signed receipt that an independent verifier checks against the ledger.

**Innovation:**
Reconciliation tools report mismatches, and payout tools such as Batch Handoff lock an outbound batch before paying.
Shortpaid starts from the opposite end: money that already arrived and that a third party's record missed. It acts on
that mismatch, and makes acting safe. The obligation is keyed by
the inbound ledger operation, not the provider's id, so a re-issued intent can't create a second payout. The safety
claim is proven live (two concurrent operators, one payout on the ledger) and by mutation testing (64 of 64
deliberately broken safeguards caught). Results come with signed receipts anyone can verify, and the method was tested
in a pre-registered experiment against an anchor we don't control.

**Market opportunity:**
For operations and support teams at Stellar anchors, wallets and payout providers that credit deposits by callback or
polling. The event page notes that monthly payment volume on Stellar grew from $1.8 billion in January to $18.5
billion in October 2026; every additional payment that depends on a callback is one that can go missing.
Documented in the wild: a production bridge reported a correctly memoed 2,500.5 XLM deposit that sat uncredited for
about 104 minutes and never appeared in its registry (hot-dao/omni-sdk#15); SDF's Anchor Platform fixed a defect where
"the customer's payment was never credited" (#2061); exchanges charge fees and take 5–10 business days to recover memo
mistakes (KuCoin, Bitget, CoinZoom). Sources and limits: `docs/market-evidence.md`.
**Honest status:** no users, pilots or interviews yet; prevalence unmeasured. _(Replace this line with real findings
from `docs/feedback/` if you collect any.)_

**Stellar integration:**

- **Horizon:** complete paginated payment history per account; transaction, operation and memo checks.
- **Native payments:** the recovery payout carries a memo derived from the obligation (`sp:` + 16 hex).
- **SEP-1, SEP-10, SEP-24:** a read-only anchor adapter (allow-listed hosts, testnet only, token redaction) that reads
  anchor transaction records and cross-checks the anchor's ledger claims.
- **Friendbot:** funds throwaway testnet accounts. Mainnet is refused in code.

**Technical architecture:**
TypeScript (strict), Node 22, SQLite (`node:sqlite`), Vite/React. `packages/core` is the pure matcher and state
machine; `packages/store` holds SQLite unique constraints and triggers with compare-and-set approval, a fenced lease
and an append-only audit log; `packages/stellar` is the bounded Horizon client and payout builder;
`packages/anchor` is the read-only SEP-1/10/24 adapter; `packages/provider` is the controlled provider fixture;
`packages/receipts` handles receipt signing and the independent verifier; `apps/runner` is the CLI and private
operator workspace; `apps/web` is the static, read-only judge site (CSP limits it to Horizon testnet). Recovery
states: PROPOSED → AUTHORIZED → SUBMISSION_PENDING → FINAL_CONFIRMED, plus UNKNOWN_OUTCOME → RECONCILE, REVIEW and
REVOKED. Diagram: README "Architecture" and `docs/architecture.md`.

**Verified achievements (each re-runnable; checked 25 Dec 2026):**

- 379 automated tests pass (`pnpm check`; CI green on `main`).
- 64 of 64 deliberately broken safeguards caught (`node scripts/mutation-test.ts`; recorded at `ea2d82a`; every
  mutant re-confirmed to apply today).
- 132 of 132 live ledger re-checks of every saved run (`pnpm evidence:verify`).
- SDF's test anchor, read-only: 8 of 8 pre-registered cases as expected; 3 healthy payments left alone; 4 records that
  missed money sent to review; 0 guesses.
- Fixture runs: 7 of 7 missed payments flagged, 0 of 7 healthy ones proposed, 0 duplicate payouts.
- Kill and resume at 3 crash points: exactly 3 payouts.
- Live two-operator testnet run: 1 approval refused, 1 `BUSY`, the repeat returns the same transaction, 1 payout on
  the ledger.

**Transaction evidence (Stellar testnet):**

| What                                             | Hash                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------ |
| Live run (video): customer payment               | `a06b79dce28d0f6504ce9142bf2b900b202e89446e00935353fbecb0eb9937bd` |
| Live run (video): the one recovery payout        | `2a557c82a258ed71d19efd5c87eff72df9d908f2cda81f0aa6a07617373f1383` |
| Fixture: missed customer payment                 | `4a26143f7b066360e4574590d7c200b37cda76f185c46e08ec06e63e17444fbe` |
| Fixture: its one recovery                        | `0b73d29093e20c2cff6b4053963ef355ac0d5e555373aad038c92f90ace876ca` |
| SDF anchor: healthy payment H1                   | `3b5e6c0fa300446a1e875891af191d7dca8805f20a68b586f2d4acf37cc0e350` |
| SDF anchor: wrong-memo payment W1                | `ea26ea479bd13cc932d25cd4405650fd8b4fd8993780ab882bbfe1c4067d34a5` |
| SDF anchor: underpayment A1                      | `10e8022d9d9320e2da06457fa626f4f12ca16c48cc173cf0d8999212794f704d` |
| SDF anchor: double payment D1, unrecorded second | `887832042a3d985b460432c97dfa9decccc888030f023e63984fb089a17278bb` |
| Release run: authorized recovery                 | `b13268ee150a30f0266f2abba5b4cf630656cafcf819a415eb89e8b5958b6055` |
| Release run: recovery resumed after a crash      | `a130ff05da8b2130cbac1675378c58784a52f07cfe49884fdc63e13dea6c3df2` |

Check any of them at `https://shortpaid-proof.vercel.app/verify` or on stellar.expert (testnet).

**Limitations:**

- Testnet only; mainnet is refused in code.
- Recovery is demonstrated only against our own provider fixture; the missed callback is injected on purpose.
- The payout is a testnet XLM transfer standing in for a real payout. No fiat.
- SDF's test anchor is only read, never acted on. It never lost a correctly submitted payment during our run, so we
  have not recovered a payment an independent anchor lost.
- "At most one payout" holds under documented assumptions: one live deployment per database, and a provider that
  enforces its recovery claim (`docs/invariants.md`).
- Small samples; the expected results were written by the same author as the code; no independent security audit.
- No users, pilots or external feedback yet.
- The code was written by an AI coding agent under the owner's direction (disclosed in the README).

**Demo link:** https://shortpaid-proof.vercel.app/watch (1:54, narrated, plays in the browser; MP4:
https://github.com/Bibidee/Shortpaid/blob/main/video/out/shortpaid-demo.mp4)

**GitHub link:** https://github.com/Bibidee/Shortpaid

**Live application link:** https://shortpaid-proof.vercel.app

**How to run (for the form, if asked):** Node 22+ and pnpm 10; no environment variables.
`pnpm install && pnpm demo` serves the site at http://localhost:4173. `pnpm demo:testnet -- --scenario missed-callback
--batch spike` runs a live fixture recovery on testnet with throwaway Friendbot accounts.
