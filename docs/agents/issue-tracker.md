# Issue tracker: Leeroy

Issues and specs for this repo live as **work items** in the owner's Leeroy, in this app's area.
The area's key is in `CLAUDE.md` ("Issue tracker"); work items are named by it (`KEY-42`). Use
the `leeroy` MCP server for all operations (configured for the owner's user, not per repository).
Pull requests, CI and releases stay on GitHub (`gh`). The rules (types, statuses, labels,
priority, refinement) are in [development.md#workflow](../development.md#workflow).

## Conventions

- **Learn the setup**: `list_structure` (areas, which types an area allows), `list_types`
  (statuses per type), `list_labels`. Names are matched case-insensitively; an unknown name is an
  error that lists the allowed values.
- **Create a work item**: `create_work_item` with `area` (the key), `title`, `type`, `status`,
  `priority`, `labels` and a Markdown `description`. Labels must exist: `create_label` adds a
  missing topic label. The MCP server can't delete work items yet, so check with
  `find_work_items` (`text`) that it doesn't exist before creating it; a mistake is set to
  `Cancelled`.
- **Read a work item**: `get_work_item` with the identifier (`KEY-42`): description, parent,
  children, relations, `blocked`/`blocking`.
- **List work items**: `find_work_items` with `area` and e.g. `statusGroup`
  (`backlog`/`unstarted`/`started`/`completed`/`cancelled`), `type`, `label`, `priority`,
  `blocked`, `parent`, `text`. It returns compact items without descriptions.
- **Make a work item a child of another**: `update_work_item` with `parent` (or `parent` on
  create).
- **Comment**: Leeroy has no comments yet. Append to the description instead, under a
  `## Notes` heading at the end, each note with its date and author (`**2026-12-11, Claude:**`).
  Never rewrite what is already there to add a note.
- **Change status, labels, priority**: `update_work_item` (`status`, `addLabels`/`removeLabels`,
  `priority`). Statuses belong to the type: a Feature is `Implemented`, an Issue `Resolved`, a
  Task `Done`.
- **Close**: set the completed status (or `Cancelled`, for an Issue `Wont fix`,
  `Can not reproduce` or `Not a problem`) and add a note why when it isn't obvious.
- **Relations**: `set_relation` (`blocks`, `blocked_by`, `relates_to`, `duplicate_of`,
  `duplicated_by`; one relation per pair, a new one replaces the old), `remove_relation`.

`#42` is a GitHub pull request; work items are always referred to by their identifier
(`KEY-42`), in code, docs, commits and pull requests.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs are triaged on GitHub, and what is accepted becomes a work item:

- **Read a PR**: `gh pr view <number> --comments` and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

## When a skill says "publish to the issue tracker"

Create a work item in the app's area (see **Create a work item** above).

## When a skill says "fetch the relevant ticket"

Read it as in **Read a work item** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a work item of type Epic with **child** work items as
tickets.

- **Map**: an Epic in the app's area, holding the Notes / Decisions-so-far / Fog body.
- **Child ticket**: a work item with the map as `parent`, type Task (or Feature/Issue where that
  fits). Its kind (`research`/`prototype`/`grilling`/`task`) is the first word of the title
  (`Research: …`). Once claimed, the ticket is assigned to the driving member.
- **Blocking**: `set_relation` with `blocked_by` (the child is blocked by the blocker).
  `blocked: true` in `find_work_items` / `get_work_item` means an open blocker exists, the live
  gate. A ticket is unblocked when every blocker is in a completed or cancelled status.
- **Frontier query**: `find_work_items` with `parent` = the map, `statusGroup` `backlog` and
  `unstarted`, `blocked: false`, `assignee: "none"`; first in the returned order wins.
- **Claim**: `update_work_item` with `assignee` (the token's member, by name) and status
  `In Progress`, the session's first write.
- **Resolve**: append the answer to the ticket's description (`## Notes`), set its completed
  status, then append a context pointer (gist + identifier) to the map's Decisions-so-far.
