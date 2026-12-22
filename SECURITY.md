# Security policy

Shortpaid is Stellar **testnet** tooling. It must never be pointed at mainnet funds, and the operator service that
can sign testnet payouts must never be exposed to the public internet (`docs/operations.md`).

## Reporting a vulnerability

Please report privately through GitHub: the repository's **Security** tab → **Report a vulnerability**
(https://github.com/Bibidee/Shortpaid/security/advisories/new). If that option is not available, open an issue that
asks the maintainers for a private contact, without any details of the problem.

Do not include secret keys, tokens or personal data in a report. Testnet keys used by this project are throwaway and
are never committed.

## Supported versions

| Package                          | Supported |
| -------------------------------- | --------- |
| `@shortpaid/core` 0.1.x          | yes       |
| `@shortpaid/receipts` 0.1.x      | yes       |
| the runner and web app on `main` | yes       |

## What has and has not been reviewed

The financial safety properties are specified in `docs/invariants.md` and checked by automated tests, a randomized
lifecycle model and mutation testing (`docs/security.md`). No independent professional security audit has been
performed.
