<img src="apps/web/public/logo.svg" alt="" width="128" align="right">

# App Template

A self-hosted web app for you and the people you share it with: accounts with two-factor
authentication, shared workspaces with roles and invitations, one Docker deployment that updates
itself from the System page, signed images, German and English UI.

**This is the template.** It is the platform of [Budget Budget](https://github.com/CritterCorp-HQ/budget-budget)
without its budgeting domain. A new app starts as a clone of it: [docs/template.md](docs/template.md).

**Status:** planned work and bugs live as work items in Leeroy (the app's area, see `CLAUDE.md`);
how we work: [development.md](docs/development.md#workflow).

## Quick start (Docker)

Images are published to `ghcr.io/crittercorp-hq/app-template`: `latest` (stable releases), `beta`,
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
pnpm demo                # complete instance with demo data, no Docker
```

More in [docs/development.md](docs/development.md).

## Documentation

Everything lives in [`docs/`](docs/README.md): vision and requirements, architecture, platform,
operations, and architecture decision records.

## License

[GNU Affero General Public License v3.0 or later](LICENSE): use, change and run it, also
commercially; whoever runs a modified version for others offers them its source. Contributions are
accepted under the same license. Why: [ADR 0033](docs/adr/0033-license-agpl.md).
