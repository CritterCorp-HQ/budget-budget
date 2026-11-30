# 0005 — Enable Banking with the user's own application

- **Status:** Accepted
- **Date:** 2026-11-13

## Context

Requirement R1: automatic bank import at no cost. GoCardless (Nordigen) closed its free tier to new
sign-ups. Enable Banking lets anyone register a production application and activate it in
**restricted mode** for free by linking their own accounts; the application can then read only
those accounts. Firefly III's data importer and Actual Budget use exactly this.

## Decision

- Enable Banking is the first and, for now, only bank provider.
- Each installation (per budget) uses the user's **own** Enable Banking application: they register
  it, and enter the application ID and private key in Budget Budget's UI. We never operate a shared
  application.
- The private key is stored encrypted (AES-256-GCM, key derived from `APP_SECRET`).
- The provider is modelled with a `provider` column and a small client interface so that other
  aggregators can be added later.

## Consequences

- Setup involves an external sign-up; the UI must guide through it step by step (see
  `docs/integrations/enable-banking.md`).
- In restricted mode, every account to be imported has to be linked in Enable Banking's control
  panel as well — a partner's accounts too. The wizard must say so.
- We depend on Enable Banking keeping the free restricted mode. If it goes away, the provider
  abstraction and manual/CSV import are the fallback.
