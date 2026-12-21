# UI review with the demo instance

How agents look at the UI and how the owner gives visual feedback on it. Background:
[development.md#demo-instance](../development.md#demo-instance).

## Starting the demo

Run `pnpm demo` in a terminal the owner can see, not as a hidden background job: in Orca,
`orca terminal create --title Demo --command "pnpm demo"` in the worktree. Wait for the
"Budget Budget demo is running" banner; it prints the URL (`http://<worktree>.localhost:<port>`)
and the logins. Only one demo runs per worktree; a second start says so and exits. If the
database was left running (`pnpm demo` reports it, or the port is taken), `pnpm demo --stop`
cleans up.

The data is fixed and realistic, so screenshots are comparable between runs. Use
`pnpm demo --reset` after changing `apps/server/src/demo/` or when the data has aged (it is
relative to the day it was seeded). Never "fix" the data by hand in the UI for a screenshot:
extend the data set instead, so the next run shows the same.

## Looking at pages

Use Orca's built-in browser (the `orca-cli` skill, `references/browser.md`): open the URL with
`orca tab create`, log in as `demo@example.com` (password `demo-demo-demo`, fill it with
`--value-stdin`), then `orca screenshot` / `orca full-screenshot` and read the PNG. Check light mode only, at desktop
width and a phone width (`orca viewport --width 390 --height 844 --mobile`) when the
change is visual. The UI is German first: review German texts.

## Feedback from the owner

The owner opens the same worktree in Orca, opens the demo URL in its browser tab and leaves
notes directly on the page (Orca browser annotations). Notes they send arrive in the chat; notes
they left but did not send can be read with `orca tab annotations --page <browserPageId>`. Treat
each note as a change request for the element it points at, make the change (the demo
hot-reloads), take a new screenshot and say what changed.
