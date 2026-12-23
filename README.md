<img src="apps/web/public/logo.png" alt="" width="128" align="right">

# Budget Budget

> Budget budget budget budget budget budget budget budget budget budget budget budget — **mushroom, mushroom.**

A self-hosted envelope budgeting app that should feel like a real product, not like a database
with a form in front of it. Zero-based budgeting à la YNAB, automatic bank import for free via
[Enable Banking](https://enablebanking.com), shared budgets, and a single Docker deployment.

**Status:** in daily use. Planned work and bugs live as work items in Leeroy (area `BB`, see
`CLAUDE.md`); how we work: [development.md](docs/development.md#workflow).

## Why

- YNAB got expensive and started making existing features worse.
- Firefly III can do everything, but it feels like writing into a database.
- Budget Budget aims for YNAB's ease of use with Firefly III's openness.

The hard requirements and the reasoning behind them are in [docs/vision.md](docs/vision.md).

## Quick start (Docker)

Images are published to `ghcr.io/crittercorp-hq/budget-budget`: `latest` (stable releases), `beta`,
`edge` (every commit on `main`). Pick the channel on the System page. Every image is signed by CI
(Sigstore), and the updater only installs signed ones.

```sh
cp .env.example .env    # set APP_URL, APP_SECRET and POSTGRES_PASSWORD
docker compose up -d
open http://localhost:3000
./update.sh             # later: back up, pull the newest image, restart
```

Details: [docs/operations/deployment.md](docs/operations/deployment.md).

## Development

```sh
corepack enable          # uses the pnpm version pinned in package.json
pnpm install
pnpm db:up               # PostgreSQL in Docker on localhost:5432
cp .env.example .env
pnpm dev                 # API on :3000, web on http://localhost:5173
```

More in [docs/development.md](docs/development.md).

## Documentation

Everything lives in [`docs/`](docs/README.md): vision and requirements, architecture, domain model,
integrations, operations, and architecture decision records.

## Data sources

The inflation comparison of investment accounts uses consumer price indexes of the
[International Monetary Fund](https://data.imf.org/en/datasets/IMF.STA:CPI), fetched by your
server ([details](docs/integrations/imf.md), can be turned off).

## License

[GNU Affero General Public License v3.0 or later](LICENSE): use, change and run it, also
commercially; whoever runs a modified version for others offers them its source. Contributions are
accepted under the same license. Why: [ADR 0033](docs/adr/0033-license-agpl.md).
