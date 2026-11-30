# Vision

<!--
Template: replace this file's placeholders when starting the app (docs/template.md). Keep the
platform requirements P1–P6 unless the app deliberately gives one up (then say why, in an ADR).
-->

## The problem

_What is painful today, and what exists already (and why it doesn't fit)?_

## Product principles

1. **Feels like software, not like a database.** Every screen is designed around a task, not
   around an entity. Sensible defaults, few required fields, keyboard-friendly, fast.
2. **Everything is configurable in the UI.** Environment variables are for infrastructure
   (database, URL, secrets) only. Integrations, schedules and monitoring are set up — and
   repaired — in the app.
3. **Shared by design.** What a person creates belongs to a workspace that others can be invited
   to, with roles.
4. **Self-hosting is boring.** One `docker compose up`, updates from the System page, backups
   before every update, signed images.
5. _(the app's own principles)_

## Hard requirements

These are non-negotiable. They don't all have to exist on day one, but no decision may make them
impossible. Status is updated as work lands.

### Platform (from the template)

| ID  | Requirement                                                                           | Status                                        | Where                                                               |
| --- | ------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------- |
| P1  | Runs in Docker, one container plus PostgreSQL.                                        | Images on GHCR, releases with update channels | [deployment.md](operations/deployment.md)                           |
| P2  | Updates from the UI, with a database backup first and no unsafe migration path.       | Updater sidecar, migration path check         | [ADR 0009](adr/0009-updates-via-updater-sidecar.md)                 |
| P3  | Only images built by this repository's CI are installed.                              | Keyless signatures, verified by the updater   | [ADR 0025](adr/0025-signed-images-and-verified-updates.md)          |
| P4  | Several people share a workspace, with roles; new people join by invitation only.     | Workspaces, members, roles, invitations       | [platform.md](platform.md)                                          |
| P5  | Accounts are protected: strong passwords, optional TOTP, backoff, session management. | ADRs 0021–0024                                | [architecture.md](architecture.md#authentication-and-authorization) |
| P6  | German and English UI, German first.                                                  | i18n with typed keys                          | [development.md](development.md#conventions)                        |

### The app

| ID  | Requirement | Status | Where |
| --- | ----------- | ------ | ----- |
| R1  | _…_         |        |       |

## Wishlist

- _(open — collect here)_

## Non-goals (for now)

- Hosting the app as a service for others.
- Native mobile apps. The web app must work well on phones instead.
