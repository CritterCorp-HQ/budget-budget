# The template

This repository is the platform of [Budget Budget](https://github.com/CritterCorp-HQ/budget-budget)
without its budgeting domain: accounts with 2FA and session management, workspaces with roles and
invitations, the System page with the self-updating, signature-verifying updater, CI with
end-to-end update tests, releases with channels, the demo instance, German and English UI, and the
way of working (work items in Leeroy, ADRs, docs with every change).

A new app is a **clone of the template with its history**, renamed. The template stays a remote of
the app, so platform improvements reach every app with `git merge template/main` instead of being
copied by hand.

## Starting an app

With Claude Code, the `new-project` skill (in `~/.claude/skills/`) runs these steps and the
[checklist after renaming](#after-renaming), with a short interview about the app first.

1. **Create the repository** on GitHub, private, empty (no README, no license):
   `gh repo create CritterCorp-HQ/<slug> --private`.
2. **Clone the template and point it at the new repository.** Not GitHub's "Use this template":
   it drops the history, and without a shared history template updates can't be merged.

   ```sh
   gh repo clone CritterCorp-HQ/budget-budget <slug> -- --origin template && cd <slug>
   git remote add origin "$(git remote get-url template | sed 's/budget-budget/<slug>/')"
   ```

3. **Rename** (owner defaults to `CritterCorp-HQ`; pass `--owner` for another one):

   ```sh
   node scripts/new-app.ts <slug> "<Display Name>" [--owner <owner>]
   corepack pnpm install && corepack pnpm fix
   corepack pnpm test && corepack pnpm typecheck && corepack pnpm check
   git commit -am "Rename the template to <Display Name>"
   ```

4. **Push and set up GitHub**: `git push -u origin main`, then
   `scripts/github-setup.sh [--self-hosted]` for the pull request labels of the release notes and,
   with `--self-hosted`, CI on self-hosted runners ([development.md#ci](development.md#ci)). The
   first CI run on `main` publishes `ghcr.io/<owner>/<slug>:edge`; the package is private like the
   repository.
5. **Set up the issue tracker**: work items live in Leeroy, not in GitHub issues
   ([development.md#workflow](development.md#workflow)). Create the app's area in Leeroy (in the
   UI: key, name, the types Feature, Issue, Task and Epic) and a topic label per area of the
   domain that doesn't exist yet (`create_label`). Put the area's key into `CLAUDE.md` ("Issue
   tracker", replacing `<KEY>`).
6. **Make it the app** — see the next section. Then deploy it ([deployment.md](operations/deployment.md))
   and cut `v0.1.0` ([releasing.md](operations/releasing.md)) so the Stable channel exists.

## After renaming

What the app replaces or fills in, in this order:

- [ ] `CLAUDE.md`: the first sentence (what the app does), app-specific rules.
- [ ] `README.md`: what the app is and why; drop the "This is the template" paragraph.
- [ ] `docs/vision.md`: the problem, principles, the app's hard requirements (R1 …), non-goals.
- [ ] The first decisions as ADRs from **0100** on (see [Numbering](#numbering)), listed under
      "App" in `docs/adr/README.md`.
- [ ] `apps/web/public/logo.svg` and `favicon.svg` are placeholders: replace them with the app's
      logo (another format: adjust `index.html`, `router.tsx` and `README.md`); `common.tagline`
      in `apps/web/src/i18n/`.
- [ ] Whether people share at all. If not, switch on single-person mode: `SINGLE_PERSON_MODE`
      in `packages/core/src/app.ts` ([platform.md](platform.md#single-person-mode)).
- [ ] What a workspace is called in this app (a household, a garden, a club): the German and
      English texts in `apps/web/src/i18n/` (`workspaces`, `workspace`, `shell`, `roleHints`,
      `members`, `invite`, `users`). Code and tables keep the word `workspace`.
- [ ] The domain, area by area, at the [extension points](#extension-points), with
      `docs/domain/*.md` and the demo data growing alongside.

## Extension points

The app's code lives next to the platform's, not inside it. The places where the two meet are
few, so template updates merge without conflicts as long as the app only adds there:

| Where                                                     | What the app adds                                                                                                  |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `apps/server/src/db/schema.ts`, "Domain" section          | its tables, each in a workspace ([ADR 0027](adr/0027-workspace-as-isolation-boundary.md); `schema.test.ts` checks) |
| `apps/server/src/<area>/routes.ts` (+ tests)              | one directory per area; routes under `/:workspaceId/…` with `requireWorkspaceRole`                                 |
| `apps/server/src/app.ts`, "Domain routes" comment         | one `.route("/workspaces", <area>Routes({ db, mw }))` per area                                                     |
| `apps/server/src/workspaces/create.ts`, `createWorkspace` | starter data of a new workspace, in the same transaction                                                           |
| `packages/core/src/<area>.ts` (+ tests)                   | pure domain logic, exported from `index.ts`                                                                        |
| `apps/web/src/routes/<area>/`                             | screens; `WorkspaceOverviewPage` in `workspaces.tsx` is the placeholder start page                                 |
| `apps/web/src/router.tsx`, "The app's own screens"        | routes as children of `workspaceRoute`                                                                             |
| `apps/web/src/routes/workspace-nav.tsx`                   | navigation links                                                                                                   |
| `apps/web/src/i18n/de.ts`, `en.ts`                        | one section per screen, after the platform's                                                                       |
| `apps/server/src/demo/dataset.ts`, `seed.ts`              | demo data per workspace, loaded through the API                                                                    |
| `docs/domain/`, `docs/integrations/`                      | the app's documentation, linked from `docs/README.md`                                                              |

Platform files outside these places (auth, lib, system, updater, CI, Dockerfile, compose) are
changed in the template, not in the app — then merged. A fix that is found in an app goes to the
template first (or at the same time).

## Taking template updates

```sh
git fetch template
git switch -c chore/template-update
git merge template/main
node scripts/new-app.ts <slug> "<Display Name>" [--owner <owner>]   # renames what came in
corepack pnpm install && corepack pnpm fix
corepack pnpm test && corepack pnpm typecheck && corepack pnpm check
```

Then a pull request as usual (`type: chore`), merged when CI is green, **with a merge commit**
(`gh pr merge --merge`), never squashed or rebased: only a real merge keeps the template's commits
in the app's history, so the next `git merge template/main` starts from there instead of replaying
(and conflicting with) everything it already brought. The same holds for a feature pull request
that contains a template merge. Conflicts are usually one of these:

- **A line the app renamed and the template changed** (it contains `budget-budget` or
  `Budget Budget`): take the template's side, the rename script fixes the name.
- **The rename script renames too much**: it replaces every `budget-budget` and `Budget Budget`,
  also in the app's own text (a link to the template in the README, for example). Refer to the
  template without those spellings ("the app template", `docs/template.md`).
- **Migrations.** The template's `0000_init` is shared; every later template migration collides
  with the app's own numbering in `apps/server/drizzle/meta/_journal.json`. Keep the app's
  migrations, drop the template's new SQL file, snapshot and journal entry, keep its `schema.ts`
  change, and run `db:generate` to create the same change as the app's next migration. CI's
  migration check makes sure the result is a valid path from every release.
- **i18n**: both sides added keys to the same section; keep both.

## Numbering

- **ADRs**: 0001–0099 are the platform's (they keep the numbers they got in Budget Budget, so
  "ADR 0024" means the same everywhere), 0100 and up are the app's.
- **Migrations**: see above; the journal is per app.
- **Work items** are per app (its area in Leeroy, identifiers `KEY-42`); **releases** are per
  repository, the template has its own releases only for its CI to stay exercised.

## Not in the template

Budget Budget has more platform-like pieces that the template left out because no app needs them
yet. Take them over from there when one does (and then into the template, if a second app wants
them):

| Piece                                                    | In Budget Budget                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Background jobs and schedules in PostgreSQL (pg-boss)    | ADR 0006, `apps/server/src/bank/scheduler.ts`, `importer.ts`                          |
| Healthchecks pings with SSRF protection and an allowlist | `apps/server/src/integrations/healthchecks/`, `system/healthchecks-allowlist.ts`      |
| Money as integer minor units, amount entry with formulas | ADR 0004, `packages/core/src/money.ts`, `formula.ts`, `apps/web/src/amount-input.tsx` |
| Drag and drop sorting                                    | `apps/web/src/dnd.tsx` (`@dnd-kit`)                                                   |
| Charts                                                   | `apps/web/src/routes/reports/` (`@mantine/charts`)                                    |
| Importing from another product via its API               | `apps/server/src/ynab/`, ADR 0017                                                     |
