# Architecture decision records

Short records of decisions that are hard to reverse. Format: [template.md](template.md).
Status is one of _Proposed_, _Accepted_, _Superseded by NNNN_.

Numbers 0001–0099 are the platform's (shared with the app template, see
[template.md](../template.md#numbering)) and Budget Budget's domain decisions in the gaps; the
app's own decisions from here on start at **0100**. Two files carry 0027, the platform's and the
older one of Budget Budget (API tokens); both stay under that number because code and docs refer
to it.

| #                                                         | Decision                                                              | Status   |
| --------------------------------------------------------- | --------------------------------------------------------------------- | -------- |
| [0001](0001-record-architecture-decisions.md)             | Record architecture decisions                                         | Accepted |
| [0002](0002-typescript-monorepo.md)                       | TypeScript monorepo, server runs on Node type stripping               | Accepted |
| [0003](0003-postgresql.md)                                | PostgreSQL as the only datastore                                      | Accepted |
| [0004](0004-money-as-integer-minor-units.md)              | Money as integer minor units                                          | Accepted |
| [0005](0005-enable-banking-bring-your-own-application.md) | Enable Banking with the user's own application                        | Accepted |
| [0006](0006-single-process-api-and-importer.md)           | API and importer in one process, jobs via pg-boss                     | Accepted |
| [0007](0007-authentication-with-better-auth.md)           | Authentication with better-auth                                       | Proposed |
| [0008](0008-web-stack.md)                                 | Web: React SPA with Vite, TanStack, Mantine                           | Accepted |
| [0009](0009-updates-via-updater-sidecar.md)               | Updates from the admin page via an updater sidecar                    | Accepted |
| [0010](0010-budget-rules.md)                              | Budget rules: negative balances roll over, one RTA pool               | Accepted |
| [0011](0011-imported-transactions.md)                     | Imported transactions: match, apply rules, then approve               | Accepted |
| [0012](0012-transfers.md)                                 | Transfers: two linked transactions                                    | Accepted |
| [0013](0013-scheduled-transactions.md)                    | Scheduled transactions: entered when due, matched by import           | Accepted |
| [0014](0014-split-transactions.md)                        | Split transactions: lines in a child table                            | Accepted |
| [0015](0015-category-targets.md)                          | Category targets: one current definition per category                 | Accepted |
| [0016](0016-credit-card-payment-categories.md)            | Credit card payment categories: opt-in, order independent             | Accepted |
| [0017](0017-ynab-import.md)                               | YNAB import: via the API, always into a new budget                    | Accepted |
| [0018](0018-release-channels.md)                          | Releases and update channels: moving tags, notes in the image         | Accepted |
| [0019](0019-migration-path-check.md)                      | Updates only with a valid migration path, rollback if DB unchanged    | Accepted |
| [0020](0020-debt-categories.md)                           | Debt categories: a category linked to a loan account                  | Accepted |
| [0021](0021-two-factor-authentication-with-totp.md)       | Two-factor authentication with TOTP (optional, per user)              | Accepted |
| [0022](0022-password-rules-and-breach-check.md)           | Password rules: 12 characters, breached passwords rejected            | Accepted |
| [0023](0023-per-account-sign-in-backoff.md)               | Per-account backoff for wrong passwords                               | See 0034 |
| [0024](0024-sessions-and-user-management.md)              | Sessions, disabling and deleting users, one instance owner            | Accepted |
| [0025](0025-signed-images-and-verified-updates.md)        | Signed images, verified by the updater; pinned build inputs           | Accepted |
| [0026](0026-csrf-protection-by-origin.md)                 | CSRF protection: state-changing requests only from the app origin     | Accepted |
| [0027](0027-personal-api-tokens.md)                       | Personal API tokens: per user, per budget, read or write              | Accepted |
| [0027](0027-workspace-as-isolation-boundary.md)           | Workspace as the data boundary (platform; a budget is a workspace)    | Accepted |
| [0028](0028-mcp-endpoint.md)                              | MCP endpoint: stateless, token-authenticated, tools served by the API | Accepted |
| [0029](0029-loan-terms-and-interest-booking.md)           | Loan terms and automatic interest booking (30/360, booked periods)    | Accepted |
| [0030](0030-offline-entry-and-pwa.md)                     | Offline entry and PWA: IndexedDB queue, idempotent create by id       | Proposed |
| [0031](0031-investment-return-model.md)                   | Investment accounts: effective return, contribution vs. gain, booking | Accepted |
| [0032](0032-pending-bank-transactions.md)                 | Pending bank transactions: imported, reconciled with the booking      | Accepted |
| [0033](0033-license-agpl.md)                              | License: AGPL-3.0-or-later, no CLA                                    | Accepted |
| [0034](0034-known-device-backoff.md)                      | Independent password backoff for known devices                        | Accepted |
| [0035](0035-setup-token.md)                               | Require a setup token for the first account                           | Accepted |
| [0100](0100-budget-budget-follows-the-template.md)        | Budget Budget follows the app template; a budget is a workspace       | Accepted |
| [0101](0101-crittercorp-styleguide.md)                    | Budget Budget follows the CritterCorp styleguide                      | Accepted |
| [0102](0102-imf-price-indexes-and-real-return.md)         | Historical inflation: IMF price indexes and the real return           | Accepted |
| [0103](0103-volatility-and-projection-range.md)           | Volatility of investment accounts and the range of the projection     | Accepted |
| [0104](0104-withdrawal-plan-and-taxes.md)                 | Withdrawal plan of investment accounts and the tax model              | Accepted |
