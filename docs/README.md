# Documentation

| Document                                                         | What's in it                                                               |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [vision.md](vision.md)                                           | Why this exists, product principles, hard requirements and their status    |
| [roadmap.md](roadmap.md)                                         | Milestones and what's next                                                 |
| [architecture.md](architecture.md)                               | System overview, repository layout, runtime                                |
| [domain/budgeting.md](domain/budgeting.md)                       | How zero-based envelope budgeting works here, and how other methods fit in |
| [domain/data-model.md](domain/data-model.md)                     | Entities, relationships, conventions                                       |
| [domain/reports.md](domain/reports.md)                           | Spending, income vs. expense and net worth reports                         |
| [integrations/enable-banking.md](integrations/enable-banking.md) | Bank import: setup, linking, re-authorization, sync                        |
| [integrations/healthchecks.md](integrations/healthchecks.md)     | Monitoring imports with Healthchecks                                       |
| [integrations/ynab.md](integrations/ynab.md)                     | Migrating a YNAB budget: how to import, what is mapped, what differs       |
| [operations/deployment.md](operations/deployment.md)             | Running Budget Budget with Docker                                          |
| [operations/releasing.md](operations/releasing.md)               | Cutting releases, release notes, update channels                           |
| [development.md](development.md)                                 | Local setup, commands, conventions                                         |
| [adr/](adr/)                                                     | Architecture decision records                                              |

Docs are part of the code: a change that alters behaviour described here updates the doc in the
same commit. Decisions that are hard to reverse get an ADR.
