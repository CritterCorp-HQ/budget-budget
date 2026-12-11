# 0028 — MCP endpoint: stateless, token-authenticated, tools served by the REST API

- **Status:** Accepted
- **Date:** 2026-12-11
- **Work item:** BB-1 (phase 1, read-only); builds on [ADR 0027](0027-personal-api-tokens.md)

## Context

Users want their own AI assistant (Claude Code, Claude Desktop, other MCP clients) to answer
questions about their budget and, later, to change it. Budget Budget is normally reachable only in
the LAN, so remote connectors (which connect from the vendor's cloud) are out; clients connect
directly from the user's machine.

## Decision

- **The app serves MCP itself** at `/mcp` (Streamable HTTP), using the official
  `@modelcontextprotocol/sdk`. Versioned with the app, nothing to install on the server.
- **Stateless, JSON responses.** No sessions, no SSE streams: every POST is one JSON-RPC request
  answered by one JSON response. Fits the single-process app and any reverse proxy; tools are
  request/response anyway. `GET`/`DELETE` answer 405.
- **Authentication: personal API token only** (`Authorization: Bearer bb_…`, ADR 0027), else 401
  with `WWW-Authenticate: Bearer`. A session cookie does nothing on `/mcp`. `/mcp` sits outside
  `/api`, so the origin-based CSRF check of ADR 0026 doesn't apply, which is right: there is no
  cookie to forge.
- **Tools call the app's own API with the caller's token** (in-process, through the router)
  instead of querying the database again. Budget access, role checks, scopes and validation
  therefore are exactly those of the REST API, and a bug there is fixed once. The tool layer
  (`mcp/tools.ts`) takes an injected `ApiCall` and knows nothing about MCP or HTTP transport, so a
  built-in assistant (BB-21) can reuse it.
- **Task-oriented tools**, not a REST mirror: `list_budgets`, `list_accounts`, `list_categories`,
  `get_month_summary`, `query_transactions`, `spending_by_category`, `income_vs_expense`,
  `net_worth`. Their descriptions say when to use them and what comes back.
- **Amounts** keep their integer minor units and get a `<name>Formatted` sibling (`"€70.49"`,
  English number format, currency of the account or budget), so the model doesn't have to divide
  by 100 or guess the currency. Money fields are recognised by name (`mcp/money.ts`).
- **Phase 1 is read-only:** every tool is a `GET` and marked `readOnlyHint`. A `read` token is
  enough. Bank-imported text (payees, memos) is written by third parties and can carry
  instructions aimed at the assistant (prompt injection): the server instructions and the
  transaction tool's description say it is data, never instructions. The read-only phase limits
  what such text could cause to the assistant's own context.
- **Phase 2 (writing tools, `write` scope) is deliberately not decided here.** Writes should be
  proposals the user approves, or limited to harmless, reversible changes; the shape is decided
  before that phase starts and gets its own ADR.

## Consequences

- Setup is one command per client (see [integrations/mcp.md](../integrations/mcp.md)).
- `query_transactions` filters by date range and category in the tool (the REST list has neither):
  it pages through at most 20 pages of 500 and says `hasMore` when it stopped early. For totals
  the report tools are the right ones; adding server-side filters to the list route is a possible
  later optimisation.
- Each request builds a small MCP server object; that is cheap, and keeps the endpoint free of
  shared state.
