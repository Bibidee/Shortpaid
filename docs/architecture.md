# Architecture, trust boundaries and invariants

```
                      public                                              private (an operator's machine, loopback)
   browser ── static site ── saved evidence JSON                 CLI / operator API ── Reconciler ── SQLite
      │                                                                       │            │
      └── direct GET ──► Stellar testnet Horizon ◄── read-only GET ───────────┘            ├── provider port ──► controlled provider fixture
                              ▲                                                            └── signs + submits the ONE payout (runner only)
                              │ read-only GET
   scripts/anchor-run.ts ─────┴── packages/anchor ── SEP-10 login + SEP-24 GET ──► SDF testnet reference anchor (independent; never acted on)
                                        └── maps records into the same frozen evaluate()
```

```mermaid
flowchart LR
  L[(Stellar testnet ledger)] -->|payments, read-only| E[evaluate - frozen matcher]
  P1[Provider fixture - ours] -->|record| E
  P2[SDF test anchor - independent] -->|SEP-24 record, read-only| A[packages/anchor] --> E
  E -->|MATCHED + grace elapsed| PR[Proposal with evidence digest]
  E -->|ambiguous / mismatch| RV[REVIEW - refused]
  PR -->|one operator approval, CAS| X[Execute once: envelope stored before submit]
  X -->|fixture only| L
  X -.->|replay / 2nd approval| D[DENIED: ALREADY_RECOVERED]
```

- **Public site**: static assets plus exported, redacted evidence, and one server function, `POST /api/live`. The
  "approve" control on `/demo` is an isolated in-browser simulation. The browser may talk only to the site itself and to
  Horizon (the CSP in `vercel.json` allows only `self` and `horizon-testnet.stellar.org`).
- **`/live`** (`apps/live`, `api/live.js`): one function call runs the real provider fixture, `Store` and `Reconciler` in
  one process, with SQLite in a temporary folder and a separate database connection for each operator. The visitor
  chooses one of three cases and nothing else: no address, no amount, no key. Every run makes new Testnet keys in memory;
  an event that contained one would be refused before it was sent. Mainnet is refused, a payment is at most 2 XLM, and
  repeated runs are limited. The steps are streamed to the page; if the page goes away, the run finishes by itself.
- **Private runner**: ordinary Node process. Operator API binds to loopback, requires a bearer token, restricts
  Origin, validates ids, caps bodies at 4 KB, never returns the signed envelope. CLI `approve` requires
  `--network testnet`, `--confirm <intent-id>` and the operator token; `propose` and `resume` take no token (they create
  reviewable proposals and execute only recoveries that were already approved), so whoever can run the CLI is trusted. Network is forced to testnet; the Horizon host
  is allow-listed; payouts are capped (default 10 XLM).
- **Provider fixture**: separate process; its fault-injection and admin routes need a separate admin token and are never
  published. It owns the atomic recovery claim.

## Decision (pure, `packages/core/src/match.ts`)

`evaluate()` has no clock, I/O or vendor API. Precedence (frozen in `docs/validation.md` §3): ledger health, memo
identity required, candidates by canonical memo identity, stray-payment fallback, satisfying set, mismatch reasons
(network, operation type, muxed, destination, asset+issuer, exact amount, window), ambiguity (one-to-many,
many-to-one), provider state, grace. Ambiguity or missing evidence is `REVIEW`/`INCONCLUSIVE`, never a proposal. Sticky
ambiguity holds cannot be cleared by a weaker later reading. Amounts are integer stroops; asset type/code/issuer are exact.

## Recovery lifecycle

`PROPOSED → AUTHORIZED → SUBMISSION_PENDING → FINAL_CONFIRMED`; `SUBMISSION_PENDING → UNKNOWN_OUTCOME → RECONCILE →
FINAL_CONFIRMED | REVIEW`; `PROPOSED|AUTHORIZED → REVOKED`. The SQL trigger is generated from the same
`RECOVERY_TRANSITIONS` table the code uses (a test compares every state pair).

## What stops a second payout

`scripts/mutation-test.ts` breaks these safeguards one at a time and expects a test to fail
(`evidence/mutation/results.json`). The assumptions are in `docs/invariants.md`.

1. One accepted intent per ledger operation (partial unique index) and one recovery per operation, per intent, and one
   live recovery per sender account (unique indexes).
2. Approval is a compare-and-set inside `BEGIN IMMEDIATE`; the loser is denied and audited (`CONCURRENT_APPROVAL`,
   or `ALREADY_RECOVERED` once final). A 6-process race test uses a real database file.
3. The approved payload is immutable (triggers). Approval re-reads the ledger and provider and requires the same
   evidence digest (which covers the provider version) and an unchanged intent version; a changed record revokes the
   proposal.
4. Execution takes a fenced lease (60 s). A stale worker's writes are rejected. After a crash the new process must wait
   for the lease; an early `resume` answers `BUSY`.
5. The signed envelope and its hash are stored **before** submit. Unknown outcomes are settled by looking up the
   stored hash on the ledger. If the envelope can no longer be valid, the case goes to `REVIEW` for an operator; a second
   envelope is never built automatically.
6. The provider claim is atomic (`/recovery-claim`, expected version + deterministic claim key). If the provider
   processed the intent first, the claim is refused and nothing is sent.
7. The outbound memo is `sp:` and 16 hex characters derived from the customer's payment on the ledger, not from the
   provider's request id. An earlier Shortpaid payout for the same payment is recognised by it, even after the database
   is lost.
8. The customer's own account is read before a proposal, before the claim, before a renewal and just before the first
   submission. If the same amount has already arrived there since the customer paid, from any account, nothing is sent
   and the earlier transaction is shown.

## Evidence and independence

`evidence:verify` (`scripts/evidence-verify.ts`) imports nothing from `packages/`: no matcher, no SDK. It parses raw
Horizon JSON itself. Shared dependencies, disclosed: Horizon testnet as the data source and Node's `fetch`/`sha256`.
Hashes prove saved bytes are unchanged; they do not authenticate off-chain facts (provider records are snapshots of a
fixture we control).
