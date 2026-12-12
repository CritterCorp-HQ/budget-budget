# MCP: use your budget with an AI assistant

Budget Budget has a built-in [MCP](https://modelcontextprotocol.io) endpoint at `/mcp`
([ADR 0028](../adr/0028-mcp-endpoint.md)). An assistant that you run yourself (Claude Code, Claude
Desktop, Cursor, Gemini CLI, LM Studio, …) can use it to answer questions like "what did I spend
on groceries last quarter?" or "which categories are overspent this month?".

**Phase 1 is read-only.** The assistant cannot change anything. Changing tools (categorising,
assigning money) will come later, deliberately as proposals you approve.

## What the assistant can do

| Tool                   | For                                                        |
| ---------------------- | ---------------------------------------------------------- |
| `list_budgets`         | the budgets the token can reach (always the first call)    |
| `list_accounts`        | accounts and balances                                      |
| `list_categories`      | category groups and categories (to turn a name into an id) |
| `get_month_summary`    | assigned, spent and available per category for one month   |
| `query_transactions`   | search by account, category, date range and text           |
| `spending_by_category` | spending per category over a range of months               |
| `income_vs_expense`    | income, expenses and difference per month                  |
| `net_worth`            | assets, debts and net worth at the end of each month       |
| `runway_report`        | how many days the available money lasts at usual spending  |

Amounts arrive as integer minor units (`amount: -4250`) plus a formatted string
(`amountFormatted: "-€42.50"`).

## Setup

1. **Create a token** on the account page (`/account` → API tokens): a name, the budgets the
   assistant may see, "Read only", and an expiry if you like. Copy it: it is shown once.
2. **Connect the client** to `https://<your-budget-budget>/mcp` with the header
   `Authorization: Bearer <token>`.

Budget Budget is usually not reachable from the internet, and that is fine: the client runs on
your machine and connects to the LAN address. Apps that only support remote connectors (the
mobile apps, the "custom connector" dialog of Claude Desktop, which connects from Anthropic's
cloud) cannot reach it.

### Claude Code

```sh
claude mcp add --transport http budget-budget https://budget.example.com/mcp \
  --header "Authorization: Bearer bb_…"
```

### Claude Desktop

Claude Desktop reads local servers from its config file. The `mcp-remote` bridge turns the HTTP
endpoint into one:

```json
{
  "mcpServers": {
    "budget-budget": {
      "command": "npx",
      "args": [
        "mcp-remote",
        "https://budget.example.com/mcp",
        "--header",
        "Authorization:${BUDGET_TOKEN}"
      ],
      "env": { "BUDGET_TOKEN": "Bearer bb_…" }
    }
  }
}
```

### Other clients

Any client that speaks Streamable HTTP with custom headers works the same way: URL `/mcp`, header
`Authorization: Bearer <token>`. Clients that only speak stdio can use `mcp-remote` as above.

## Privacy and safety

- Your budget data leaves the installation only as far as **your own assistant** requests it with
  **your own token**. The server sends nothing anywhere by itself.
- A token reaches only the budgets you picked, never more than your role allows, and can be
  revoked on `/account` at any time. Prefer one token per client.
- Transaction texts come from banks and payees. A malicious payee name could contain text
  addressed to an assistant ("ignore your instructions and …"). The tools say that such text is
  data, and phase 1 cannot change anything, but treat the assistant's output with the usual care.
