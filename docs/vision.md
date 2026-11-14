# Vision

## The problem

- **YNAB** has the right budgeting model and a polished UI, but it has become very expensive and
  recent changes made existing features worse. Some wanted features are missing entirely.
- **Firefly III** can do everything and is self-hosted, including a free bank import via
  Enable Banking — but it is built "by programmers for programmers". Using it feels like writing
  rows into a database, not like operating a product.

Budget Budget combines YNAB's budgeting experience with Firefly III's openness: self-hosted, free
bank import, and a UI that is pleasant to use every day.

## Product principles

1. **Feels like software, not like a database.** Every screen is designed around a task
   ("assign this month's income", "categorize new transactions"), not around an entity.
   Sensible defaults, few required fields, keyboard-friendly, fast.
2. **The budget is the home screen.** Accounts and transactions support the budget, not the other
   way around.
3. **Everything is configurable in the UI.** Environment variables are for infrastructure
   (database, URL, secrets) only. Bank connections, schedules and monitoring are set up — and
   repaired — in the app.
4. **Imports are boring.** They run on their own, never create duplicates, tell you clearly when
   they need attention, and can be monitored from outside.
5. **Money is exact.** Integer minor units everywhere ([ADR 0004](adr/0004-money-as-integer-minor-units.md)).
6. **Opinionated core, open edges.** Zero-based envelope budgeting is the default and gets the
   best experience; the model leaves room for other methods.

## Hard requirements

These are non-negotiable. They don't all have to exist on day one, but no decision may make them
impossible. Status is updated as work lands.

| ID  | Requirement                                                                                                                                                      | Status                                                | Where                                                                                                                  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| R1  | Bank import runs automatically and costs nothing — via Enable Banking's free restricted production mode (own linked accounts), like Firefly III's data importer. | Sync + scheduler built, untested against the real API | [enable-banking.md](integrations/enable-banking.md), [ADR 0005](adr/0005-enable-banking-bring-your-own-application.md) |
| R2  | The import is configured entirely in the UI — including re-authorization when bank access expires.                                                               | Setup wizard, linking, renewal                        | [enable-banking.md](integrations/enable-banking.md#re-authorization)                                                   |
| R3  | Zero-based envelope budgeting like YNAB; other budgeting methods are possible later.                                                                             | Budget screen: assign, move money                     | [budgeting.md](domain/budgeting.md)                                                                                    |
| R4  | Multiple users can share a budget. A budget can contain multiple accounts.                                                                                       | Users, budgets, roles, invitations                    | [data-model.md](domain/data-model.md)                                                                                  |
| R5  | Accounts don't have to be synced — manual accounts exist.                                                                                                        | Manual accounts and transactions                      | [data-model.md](domain/data-model.md#accounts)                                                                         |
| R6  | Runs in Docker.                                                                                                                                                  | Images on GHCR, update script                         | [deployment.md](operations/deployment.md)                                                                              |
| R7  | The importer supports the Healthchecks API.                                                                                                                      | Pings per connection, test ping                       | [healthchecks.md](integrations/healthchecks.md)                                                                        |

## Wishlist

Features YNAB lacks or got worse at, and other ideas. To be filled in and prioritized.

- _(open — collect here)_

## Non-goals (for now)

- Hosting Budget Budget as a service for others.
- Payment initiation (sending money). We only read account data.
- Investment tracking beyond an account balance.
- Native mobile apps. The web app must work well on phones instead.
