# 0001 — Record architecture decisions

- **Status:** Accepted
- **Date:** 2026-11-13

## Context

Budget Budget is a long-running personal project. Months later, nobody remembers why something was
done a certain way — including the person who did it.

## Decision

Decisions that are hard to reverse (technology choices, data representation, integration
approach) are recorded as short ADRs in `docs/adr/`, using [template.md](template.md). ADRs are
not edited after acceptance except for their status; a changed decision gets a new ADR that
supersedes the old one.

## Consequences

A few minutes of writing per decision. In return, the reasoning survives.
