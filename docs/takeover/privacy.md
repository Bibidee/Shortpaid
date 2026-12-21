# Privacy threat model (takeover §15, H10)

**Assets.**

- Provider-internal references: intent id, external order id, customer recipient account.
- Operator tokens.
- Signing keys.
- Signed-but-unsubmitted envelopes.

**Public by nature.** Everything on the Stellar ledger: accounts, amounts, memos, hashes, times. Shortpaid cannot make
these private and does not claim to.

| Threat                                               | Control                                                                                                                    | Check                                       |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| A shared report leaks provider references            | Shared projection built from an allowlist; references replaced by commitments `sha256(domain, 32-byte random salt, value)` | `receipts.test.ts`, M20                     |
| Guessing a low-entropy reference from its commitment | Random 32-byte salt per field and per share; never a deterministic hash of the value                                       | "fresh random salts" test                   |
| Linking two shares of the same report                | Fresh salts per share                                                                                                      | same test                                   |
| Secrets in evidence, logs or the site                | Redaction gate refuses Stellar secret shapes and run tokens; secrets only in ignored `var/` (mode 0600)                    | `scripts/lib/evidence.ts`; grep of evidence |
| Signed unsubmitted envelope exposed                  | Envelopes live only in the private SQLite file; never in reports, receipts or evidence                                     | receipt schema has no envelope field        |
| Private runner exposed                               | Operator API binds 127.0.0.1, bearer token, origin check, no CORS                                                          | `apps/runner/src/server.ts`                 |
| Anchor bearer tokens and interactive URLs            | `SEP24_REDACT` removes `url`, `more_info_url` and `token` before storage                                                   | `anchor.test.ts`                            |

**Residual.**

- The full (private) report contains the references, so it must be handled like the provider's own records.
- Receipts carry the fixture's intent id inside the signed acknowledgement; for a real provider this field should be
  a commitment. Not done.
