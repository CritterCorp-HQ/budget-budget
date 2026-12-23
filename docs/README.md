# Documentation

| Document                                                         | What's in it                                                               |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [vision.md](vision.md)                                           | Why this exists, product principles, hard requirements and their status    |
| [architecture.md](architecture.md)                               | System overview, repository layout, runtime                                |
| [platform.md](platform.md)                                       | Users, workspaces, roles, invitations: what the app template provides      |
| [template.md](template.md)                                       | Taking updates from the app template, numbering rules                      |
| [domain/budgeting.md](domain/budgeting.md)                       | How zero-based envelope budgeting works here, and how other methods fit in |
| [domain/data-model.md](domain/data-model.md)                     | Entities, relationships, conventions                                       |
| [domain/reports.md](domain/reports.md)                           | Spending, income vs. expense and net worth reports                         |
| [domain/loans.md](domain/loans.md)                               | Loan accounts: terms, interest booking, projection, planner                |
| [domain/investments.md](domain/investments.md)                   | Investment and savings accounts: return, projection, simulator             |
| [integrations/imf.md](integrations/imf.md)                       | Consumer price indexes for the inflation comparison                        |
| [integrations/enable-banking.md](integrations/enable-banking.md) | Bank import: setup, linking, re-authorization, sync                        |
| [integrations/healthchecks.md](integrations/healthchecks.md)     | Monitoring imports with Healthchecks                                       |
| [integrations/ynab.md](integrations/ynab.md)                     | Migrating a YNAB budget: how to import, what is mapped, what differs       |
| [integrations/mcp.md](integrations/mcp.md)                       | Using your budget with an AI assistant through the built-in MCP endpoint   |
| [operations/deployment.md](operations/deployment.md)             | Running Budget Budget with Docker                                          |
| [operations/releasing.md](operations/releasing.md)               | Cutting releases, release notes, update channels                           |
| [development.md](development.md)                                 | Local setup, commands, conventions                                         |
| [adr/](adr/)                                                     | Architecture decision records                                              |

Docs are part of the code: a change that alters behaviour described here updates the doc in the
same commit. Decisions that are hard to reverse get an ADR.
